import { and, count, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/modules/audit";
import { withTransaction } from "@/server/db";
import { hmacSha256Hex, randomOtpCode, safeEqual } from "@/server/crypto";
import { getAuthEnv } from "@/server/env";
import { ConflictError, RateLimitedError, ValidationError } from "@/server/errors";
import type { RoleName } from "@/shared/permissions";
import { getOtpSender, maskPhone, type OtpSender } from "./otp-provider";
import { createSession } from "./sessions";
import { otpRequests, users } from "./schema";

export const OTP_TTL_SECONDS = 5 * 60;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_MAX_REQUESTS_PER_HOUR = 5;
export const OTP_RESEND_COOLDOWN_SECONDS = 30;

export const phoneSchema = z
  .string()
  .trim()
  .regex(/^[6-9]\d{9}$/, "Enter a 10-digit Indian mobile number.");
const codeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "Enter the 6-digit code.");

function codeHash(phone: string, code: string): string {
  return hmacSha256Hex(getAuthEnv().OTP_PEPPER, `${phone}:${code}`);
}

/** Serialises OTP work for one counter key (a phone, an IP hash or the global key) inside a transaction. */
const lockKey = (key: string) => sql`select pg_advisory_xact_lock(hashtext(${"otp:" + key}))`;

/**
 * Request limits, all in the existing `otp_requests` table (no new table): a row per request under three keys.
 * - the phone number itself (real code rows for known numbers, an already-consumed decoy row for unknown numbers,
 *   so both are limited identically and the response never reveals whether the number exists);
 * - `i` + 9 hex characters of a peppered HMAC of the caller's IP (the raw address is never stored; `phone` is a
 *   10-character column and a real phone number never starts with a letter, so the keys cannot collide);
 * - one global key, a ceiling on SMS cost and abuse for the whole shop.
 * Rows other than the phone's are written already consumed and expired, so no code can ever match them.
 */
export const OTP_MAX_REQUESTS_PER_IP_PER_HOUR = 20;
export const OTP_MAX_REQUESTS_GLOBAL_PER_HOUR = 300;
const GLOBAL_KEY = "GLOBAL-KEY";
const RATE_LIMITED_MESSAGE = "Too many sign-in attempts. Please try again in a little while.";

/** A short, non-reversible key for a caller IP, or null when no IP is known (the IP limit is then skipped). */
export function ipKey(ip: string | null | undefined): string | null {
  const clean = ip?.trim().slice(0, 64);
  if (!clean) return null;
  return "i" + hmacSha256Hex(getAuthEnv().OTP_PEPPER, `ip:${clean}`).slice(0, 9);
}

type Tx = Parameters<Parameters<typeof withTransaction>[0]>[0];

async function windowOf(tx: Tx, key: string) {
  const [row] = await tx
    .select({ total: count(), latest: sql<Date | null>`max(${otpRequests.createdAt})` })
    .from(otpRequests)
    .where(and(eq(otpRequests.phone, key), gt(otpRequests.createdAt, sql`now() - interval '1 hour'`)));
  return { total: row?.total ?? 0, latest: row?.latest ? new Date(row.latest) : null };
}

const recordCounter = (tx: Tx, key: string) =>
  tx.insert(otpRequests).values({ phone: key, codeHash: "counter", expiresAt: sql`now()`, consumedAt: sql`now()` });

/**
 * Sends a sign-in code. The response is the same whether or not the number belongs to a user: same success shape,
 * same limits, same messages, so the form cannot be used to discover staff numbers. Limits: one request per number
 * every 30 s and five per hour per number, 20 per hour per IP and 300 per hour overall. A failure of the counters
 * (database unavailable) is an error, never a bypass. Requesting a new code invalidates older unused codes.
 */
export async function requestSignInCode(
  input: { phone: string; ip?: string | null },
  deps: { sender?: OtpSender; defer?: (task: () => Promise<void>) => void } = {},
): Promise<{ resendAfterSeconds: number; demoCode?: string }> {
  const phone = phoneSchema.parse(input.phone);
  const sender = deps.sender ?? getOtpSender();
  const ip = ipKey(input.ip);

  const code = await withTransaction(async (tx) => {
    // Always the same lock order (phone, ip, global), so concurrent requests cannot deadlock.
    await tx.execute(lockKey(phone));
    if (ip) await tx.execute(lockKey(ip));
    await tx.execute(lockKey(GLOBAL_KEY));

    const [known] = await tx.select({ id: users.id }).from(users).where(and(eq(users.phone, phone), eq(users.isActive, true))).limit(1);

    const mine = await windowOf(tx, phone);
    if (mine.latest && Date.now() - mine.latest.getTime() < OTP_RESEND_COOLDOWN_SECONDS * 1000) {
      const wait = Math.ceil((OTP_RESEND_COOLDOWN_SECONDS * 1000 - (Date.now() - mine.latest.getTime())) / 1000);
      throw new RateLimitedError(RATE_LIMITED_MESSAGE, wait);
    }
    if (mine.total >= OTP_MAX_REQUESTS_PER_HOUR) throw new RateLimitedError(RATE_LIMITED_MESSAGE, 3600);
    if (ip && (await windowOf(tx, ip)).total >= OTP_MAX_REQUESTS_PER_IP_PER_HOUR) throw new RateLimitedError(RATE_LIMITED_MESSAGE, 3600);
    if ((await windowOf(tx, GLOBAL_KEY)).total >= OTP_MAX_REQUESTS_GLOBAL_PER_HOUR) throw new RateLimitedError(RATE_LIMITED_MESSAGE, 600);

    if (ip) await recordCounter(tx, ip);
    await recordCounter(tx, GLOBAL_KEY);

    // Known and unknown numbers run the same statements (invalidate older codes, generate and hash a code, insert one
    // row) so the database work, and therefore the response time, is the same. An unknown number's row is written
    // already consumed and expired: it counts toward the limits and can never match a sign-in.
    await tx
      .update(otpRequests)
      .set({ consumedAt: sql`now()` })
      .where(and(eq(otpRequests.phone, phone), isNull(otpRequests.consumedAt)));
    const newCode = randomOtpCode();
    await tx.insert(otpRequests).values({
      phone,
      codeHash: codeHash(phone, newCode),
      expiresAt: known ? sql`now() + make_interval(secs => ${OTP_TTL_SECONDS})` : sql`now()`,
      ...(known ? {} : { consumedAt: sql`now()` }),
    });
    return known ? newCode : null;
  });

  // Delivered after commit, so a code is never sent for a request that did not persist. The only step that differs
  // between a known and an unknown number is the SMS call (hundreds of milliseconds on a real provider), so when the
  // caller supplies `defer` (the sign-in action passes Next.js `after`) the SMS runs after the response is sent and
  // the response time no longer reveals whether the number exists. The demo sender is instant and must hand its code
  // back to the page, so it stays inline. A deferred failure is logged without the code and cannot reach the caller.
  let sent: void | { displayCode: string } | undefined;
  if (code && deps.defer && sender.name !== "demo") {
    deps.defer(async () => {
      try {
        await sender.send({ phone, code });
      } catch {
        console.error(JSON.stringify({ level: "error", event: "otp_delivery_failed", provider: sender.name, phone: maskPhone(phone) }));
      }
    });
  } else if (code) {
    sent = await sender.send({ phone, code });
  }
  return { resendAfterSeconds: OTP_RESEND_COOLDOWN_SECONDS, ...(sent && "displayCode" in sent ? { demoCode: sent.displayCode } : {}) };
}

export type SignInFailure = "invalid_code" | "expired" | "too_many_attempts" | "no_active_code";

export class SignInError extends ValidationError {
  constructor(
    readonly reason: SignInFailure,
    message: string,
    readonly attemptsLeft?: number,
  ) {
    super(message, { reason, attemptsLeft });
  }
}

const FAILURE_MESSAGES: Record<SignInFailure, string> = {
  invalid_code: "That code is not right.",
  expired: "This code has expired. Ask for a new one.",
  too_many_attempts: "Too many wrong attempts. Ask for a new code.",
  no_active_code: "No active code for this number. Ask for a new one.",
};

type VerifyOutcome =
  | { ok: true; token: string; expiresAt: Date; user: { id: string; shopId: string; role: RoleName; name: string } }
  | { ok: false; reason: SignInFailure; attemptsLeft?: number };

/**
 * Verifies a code and, in the same transaction, consumes it and creates a new session.
 * The OTP row is locked FOR UPDATE, so a code can be used once even under concurrent requests.
 * Wrong attempts are counted (and committed) before the error is returned.
 */
export async function signInWithCode(input: { phone: string; code: string }): Promise<{
  token: string;
  expiresAt: Date;
  user: { id: string; shopId: string; role: RoleName; name: string };
}> {
  const phone = phoneSchema.parse(input.phone);
  const code = codeSchema.parse(input.code);

  const outcome = await withTransaction<VerifyOutcome>(async (tx) => {
    const [otp] = await tx
      .select()
      .from(otpRequests)
      .where(and(eq(otpRequests.phone, phone), isNull(otpRequests.consumedAt)))
      .orderBy(desc(otpRequests.createdAt))
      .limit(1)
      .for("update");

    if (!otp) return { ok: false, reason: "no_active_code" };
    if (otp.expiresAt.getTime() <= Date.now()) return { ok: false, reason: "expired" };
    if (otp.attempts >= OTP_MAX_ATTEMPTS) return { ok: false, reason: "too_many_attempts" };

    if (!safeEqual(otp.codeHash, codeHash(phone, code))) {
      const attempts = otp.attempts + 1;
      await tx.update(otpRequests).set({ attempts }).where(eq(otpRequests.id, otp.id));
      return attempts >= OTP_MAX_ATTEMPTS
        ? { ok: false, reason: "too_many_attempts" }
        : { ok: false, reason: "invalid_code", attemptsLeft: OTP_MAX_ATTEMPTS - attempts };
    }

    await tx.update(otpRequests).set({ consumedAt: sql`now()` }).where(eq(otpRequests.id, otp.id));

    const matches = await tx
      .select({ id: users.id, shopId: users.shopId, role: users.role, name: users.name })
      .from(users)
      .where(and(eq(users.phone, phone), eq(users.isActive, true)))
      .limit(2);
    if (matches.length !== 1) {
      if (matches.length > 1) {
        throw new ConflictError("MULTIPLE_ACCOUNTS", "This number belongs to more than one shop. Contact support.");
      }
      return { ok: false, reason: "no_active_code" };
    }
    const user = { ...matches[0]!, role: matches[0]!.role as RoleName };
    const session = await createSession(tx, user);
    await recordAudit(tx, { shopId: user.shopId, userId: user.id, role: user.role }, {
      action: "auth.sign_in",
      entityType: "session",
      entityId: session.sessionId,
      after: { method: "otp", expiresAt: session.expiresAt },
    });
    return { ok: true, token: session.token, expiresAt: session.expiresAt, user };
  });

  if (!outcome.ok) {
    throw new SignInError(outcome.reason, FAILURE_MESSAGES[outcome.reason], outcome.attemptsLeft);
  }
  return outcome;
}

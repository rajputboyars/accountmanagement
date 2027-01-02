import { and, count, eq, gt, sql } from "drizzle-orm";
import { hmacSha256Hex } from "@/server/crypto";
import { withTransaction } from "@/server/db";
import { getAuthEnv } from "@/server/env";
import { RateLimitedError } from "@/server/errors";
import { otpRequests } from "./schema";

/**
 * Abuse protection for the first-run setup token. Only WRONG tokens count (a person who types it right the first time is never
 * limited), and they are counted in the existing `otp_requests` counter table (no new table; no shop exists yet at setup):
 *   - per caller IP: 5 wrong tokens in 15 minutes (the key is `s` + 9 hex characters of a peppered HMAC; the raw address is not stored);
 *   - overall: 60 wrong tokens in an hour, which stops guessing spread over many addresses.
 * The limit is checked BEFORE the token is compared, so a blocked caller cannot learn whether a guess was right. The token itself is 32+
 * random characters, so these limits are a second layer, not the only defence. Rows are written already consumed and expired, so no
 * sign-in code can ever match them. The IP is the trusted one from `clientIpFromRequest` (forged forwarding headers do not choose it).
 */
export const SETUP_MAX_WRONG_PER_IP = 5;
export const SETUP_IP_WINDOW_MINUTES = 15;
export const SETUP_MAX_WRONG_GLOBAL = 60;
const GLOBAL_KEY = "SETUP-FAIL"; // 10 characters: the `phone` column is varchar(10)

function ipCounterKey(ip: string | null | undefined): string | null {
  const clean = ip?.trim().slice(0, 64);
  return clean ? "s" + hmacSha256Hex(getAuthEnv().OTP_PEPPER, `setup-ip:${clean}`).slice(0, 9) : null;
}

const lock = (key: string) => sql`select pg_advisory_xact_lock(hashtext(${"setup:" + key}))`;

async function wrongInWindow(tx: Parameters<Parameters<typeof withTransaction>[0]>[0], key: string, minutes: number) {
  const [row] = await tx.select({ total: count() }).from(otpRequests).where(and(eq(otpRequests.phone, key), gt(otpRequests.createdAt, sql`now() - make_interval(mins => ${minutes})`)));
  return row?.total ?? 0;
}

/**
 * Checks one setup-token attempt. Throws RateLimitedError when this caller (or the server as a whole) has used up its wrong-token
 * attempts; otherwise runs `isCorrect()` and returns its answer, counting a wrong one. Limit check, comparison and counting happen
 * in ONE transaction under per-caller and global advisory locks, so parallel guesses cannot all pass the check before any is counted.
 */
export async function checkSetupToken(ip: string | null | undefined, isCorrect: () => boolean): Promise<boolean> {
  const key = ipCounterKey(ip);
  return withTransaction(async (tx) => {
    if (key) await tx.execute(lock(key)); // always the caller's lock, then the global one
    await tx.execute(lock(GLOBAL_KEY));
    if (key && (await wrongInWindow(tx, key, SETUP_IP_WINDOW_MINUTES)) >= SETUP_MAX_WRONG_PER_IP) {
      throw new RateLimitedError(`Too many incorrect setup tokens. Wait ${SETUP_IP_WINDOW_MINUTES} minutes and try again.`, SETUP_IP_WINDOW_MINUTES * 60);
    }
    if ((await wrongInWindow(tx, GLOBAL_KEY, 60)) >= SETUP_MAX_WRONG_GLOBAL) {
      throw new RateLimitedError("Too many incorrect setup tokens were entered on this server. Wait an hour, then try again.", 3600);
    }
    if (isCorrect()) return true;
    const row = (counter: string) => ({ phone: counter, codeHash: "counter", expiresAt: sql`now()`, consumedAt: sql`now()` });
    if (key) await tx.insert(otpRequests).values(row(key));
    await tx.insert(otpRequests).values(row(GLOBAL_KEY));
    return false;
  });
}

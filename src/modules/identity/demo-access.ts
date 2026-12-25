import { and, count, eq, gt, sql } from "drizzle-orm";
import { recordAudit } from "@/modules/audit";
import { withTransaction } from "@/server/db";
import { hmacSha256Hex } from "@/server/crypto";
import { getAuthEnv, isDemoMode } from "@/server/env";
import { ConfigurationError, NotFoundError, RateLimitedError } from "@/server/errors";
import { createSession } from "./sessions";
import { otpRequests, users } from "./schema";

/**
 * "Explore the demo": the only way into the public demo. It takes NO input from the browser. The server resolves
 * one fixed synthetic identity: the owner of the shop whose settings say `demo: true` (written only by the demo seed),
 * with that owner's fixed fictional phone number. A deployment without DEMO_MODE=true refuses it as if the route
 * did not exist. Sessions are short-lived (2 hours) and counted per caller and overall, in the existing
 * `otp_requests` counter table (rows under keys that cannot be a phone number).
 */
export const DEMO_OWNER_PHONE = "9000000001";
export const DEMO_SESSION_TTL_SECONDS = 2 * 60 * 60;
export const DEMO_SESSIONS_PER_IP_PER_HOUR = 6;
export const DEMO_SESSIONS_GLOBAL_PER_HOUR = 120;
const GLOBAL_KEY = "DEMO-GLOB"; // 9 characters: never a 10-digit phone

type Tx = Parameters<Parameters<typeof withTransaction>[0]>[0];

const demoIpKey = (ip: string | null | undefined): string | null => {
  const clean = ip?.trim().slice(0, 64);
  return clean ? "d" + hmacSha256Hex(getAuthEnv().OTP_PEPPER, `demo-ip:${clean}`).slice(0, 9) : null;
};
const lock = (key: string) => sql`select pg_advisory_xact_lock(hashtext(${"demo:" + key}))`;
const used = async (tx: Tx, key: string) =>
  (await tx.select({ n: count() }).from(otpRequests).where(and(eq(otpRequests.phone, key), gt(otpRequests.createdAt, sql`now() - interval '1 hour'`))))[0]?.n ?? 0;
const record = (tx: Tx, key: string) => tx.insert(otpRequests).values({ phone: key, codeHash: "counter", expiresAt: sql`now()`, consumedAt: sql`now()` });

export async function startDemoSession(input: { ip?: string | null }): Promise<{ token: string; expiresAt: Date; role: "owner" }> {
  if (!isDemoMode()) throw new NotFoundError("This page is not available.");
  const ip = demoIpKey(input.ip);
  return withTransaction(async (tx) => {
    if (ip) await tx.execute(lock(ip));
    await tx.execute(lock(GLOBAL_KEY));
    if (ip && (await used(tx, ip)) >= DEMO_SESSIONS_PER_IP_PER_HOUR) throw new RateLimitedError("Too many demo sessions from your network. Please try again in a little while.", 3600);
    if ((await used(tx, GLOBAL_KEY)) >= DEMO_SESSIONS_GLOBAL_PER_HOUR) throw new RateLimitedError("The demo is busy right now. Please try again in a few minutes.", 600);

    const [demoOwner] = await tx
      .select({ id: users.id, shopId: users.shopId })
      .from(users)
      .where(and(eq(users.phone, DEMO_OWNER_PHONE), eq(users.role, "owner"), eq(users.isActive, true), sql`exists (select 1 from shops s where s.id = ${users.shopId} and s.settings ->> 'demo' = 'true')`))
      .limit(1);
    if (!demoOwner) throw new ConfigurationError("The demo data has not been set up on this server.");

    if (ip) await record(tx, ip);
    await record(tx, GLOBAL_KEY);
    const session = await createSession(tx, { id: demoOwner.id, role: "owner" }, { ttlSeconds: DEMO_SESSION_TTL_SECONDS });
    await recordAudit(tx, { shopId: demoOwner.shopId, userId: demoOwner.id, role: "owner" }, { action: "demo.session_started", entityType: "session", entityId: session.sessionId });
    return { token: session.token, expiresAt: session.expiresAt, role: "owner" as const };
  });
}

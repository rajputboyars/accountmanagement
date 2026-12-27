import { count, like, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { SETUP_MAX_WRONG_GLOBAL, SETUP_MAX_WRONG_PER_IP } from "@/modules/identity";
import { otpRequests } from "@/modules/identity/schema";
import { runFirstTimeSetup, type SetupInput } from "@/modules/settings";
import { shops } from "@/modules/settings/schema";
import { clientIpFromRequest } from "@/server/client-ip";
import { ForbiddenError, RateLimitedError } from "@/server/errors";
import { randomPhone } from "../helpers/factories";
import { setupTestDatabase } from "../helpers/test-db";

/** The setup token is guarded per caller and overall, without ever refusing a correct first attempt. */
const db = setupTestDatabase();
const input = (overrides: Partial<SetupInput> & { ip?: string | null } = {}) => ({
  setupToken: process.env.SETUP_TOKEN!, shopName: "Sharma Sanitary & Hardware", stateCode: "08", ownerName: "Rakesh Sharma", ownerPin: "4829", ownerPhone: randomPhone(), ...overrides,
});
const wrong = (ip: string | null) => runFirstTimeSetup(input({ setupToken: "x".repeat(40), ip }));
const shopCount = async () => (await db.owner.select({ n: count() }).from(shops))[0]!.n;
const resetCounters = () => db.owner.execute(sql`delete from otp_requests where phone like 's%' or phone = 'SETUP-FAIL'`);
const proxied = (xff: string) => clientIpFromRequest(new Headers({ "x-forwarded-for": xff }), {}); // one trusted proxy, as in the Compose install

describe("/setup token abuse protection", () => {
  it("refuses a caller after repeated wrong tokens, even when the next guess is the correct token, and creates nothing", async () => {
    await resetCounters();
    for (let i = 0; i < SETUP_MAX_WRONG_PER_IP; i += 1) await expect(wrong("203.0.113.7")).rejects.toBeInstanceOf(ForbiddenError);
    const blocked = await runFirstTimeSetup(input({ ip: "203.0.113.7" })).catch((e: unknown) => e);
    expect(blocked).toBeInstanceOf(RateLimitedError);
    expect((blocked as RateLimitedError).retryAfterSeconds).toBe(900);
    expect(await shopCount()).toBe(0);
  });

  it("does not lock out a legitimate setup: another address still succeeds, and one slip before a correct token is fine", async () => {
    await resetCounters();
    for (let i = 0; i < SETUP_MAX_WRONG_PER_IP; i += 1) await expect(wrong("203.0.113.7")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(wrong("198.51.100.20")).rejects.toBeInstanceOf(ForbiddenError); // one honest typo from the owner's address
    await expect(runFirstTimeSetup(input({ ip: "198.51.100.20" }))).resolves.toMatchObject({ shopId: expect.any(String) });
    expect(await shopCount()).toBe(1);
    await expect(runFirstTimeSetup(input({ ip: "198.51.100.20" }))).rejects.toMatchObject({ code: "SETUP_COMPLETE" }); // one shop, ever
    expect(await shopCount()).toBe(1);
  });

  it("cannot be bypassed with forged forwarding headers: the bucket is the address the trusted proxy saw", async () => {
    await resetCounters();
    const ips = Array.from({ length: SETUP_MAX_WRONG_PER_IP }, (_, i) => proxied(`10.0.0.${i + 1}, 203.0.113.9`)); // forged left entries, real one last
    expect(new Set(ips).size).toBe(1);
    for (const ip of ips) await expect(wrong(ip!)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(wrong(proxied("172.16.5.5, 203.0.113.9")!)).rejects.toBeInstanceOf(RateLimitedError);
    expect(proxied("203.0.113.9")).toBe("203.0.113.9");
  });

  it("limits guesses spread across many addresses with a server-wide ceiling", async () => {
    await resetCounters();
    const before = await shopCount();
    await db.owner.execute(sql`insert into otp_requests (id, phone, code_hash, expires_at, consumed_at) select gen_random_uuid(), 'SETUP-FAIL', 'counter', now(), now() from generate_series(1, ${SETUP_MAX_WRONG_GLOBAL})`);
    await expect(wrong("192.0.2.200")).rejects.toBeInstanceOf(RateLimitedError);
    expect(await shopCount()).toBe(before);
  });

  it("serialises parallel guesses: twenty at once from one address are counted, none slips past the limit", async () => {
    await resetCounters();
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => wrong("203.0.113.50")));
    expect(results.filter((r) => r.status === "rejected" && r.reason instanceof ForbiddenError)).toHaveLength(SETUP_MAX_WRONG_PER_IP);
    expect(results.filter((r) => r.status === "rejected" && r.reason instanceof RateLimitedError)).toHaveLength(20 - SETUP_MAX_WRONG_PER_IP);
  });

  it("allows the caller again once the window has passed, and stores no raw address or usable code", async () => {
    await resetCounters();
    for (let i = 0; i < SETUP_MAX_WRONG_PER_IP; i += 1) await expect(wrong("203.0.113.77")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(wrong("203.0.113.77")).rejects.toBeInstanceOf(RateLimitedError);
    const rows = await db.owner.select().from(otpRequests).where(like(otpRequests.phone, "s%"));
    expect(rows.length).toBe(SETUP_MAX_WRONG_PER_IP);
    for (const row of rows) { expect(row.phone).toMatch(/^s[0-9a-f]{9}$/); expect(row.consumedAt).not.toBeNull(); expect(JSON.stringify(row)).not.toContain("203.0.113.77"); }
    await db.owner.execute(sql`update otp_requests set created_at = now() - interval '16 minutes' where phone like 's%'`);
    await expect(wrong("203.0.113.77")).rejects.toBeInstanceOf(ForbiddenError); // counted afresh, not blocked
  });
});

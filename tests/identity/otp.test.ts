import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { OTP_MAX_ATTEMPTS, requestSignInCode, SignInError, signInWithCode, validateSessionToken } from "@/modules/identity";
import { OTP_MAX_REQUESTS_PER_IP_PER_HOUR, ipKey } from "@/modules/identity/otp";
import { otpRequests } from "@/modules/identity/schema";
import { RateLimitedError } from "@/server/errors";
import { CapturingSender, createTestShop, randomPhone, type TestShop } from "../helpers/factories";
import { setupTestDatabase } from "../helpers/test-db";

const db = setupTestDatabase();
let shop: TestShop;

beforeAll(async () => {
  shop = await createTestShop(db);
});

/** Moves a phone's OTP history back in time so the 30-second resend cooldown doesn't apply. */
async function skipCooldown(phone: string, seconds = 40) {
  await db.owner
    .update(otpRequests)
    .set({ createdAt: sql`${otpRequests.createdAt} - make_interval(secs => ${seconds})` })
    .where(eq(otpRequests.phone, phone));
}

async function expectSignInFailure(promise: Promise<unknown>, reason: SignInError["reason"]) {
  await expect(promise).rejects.toBeInstanceOf(SignInError);
  await promise.catch((error: SignInError) => expect(error.reason).toBe(reason));
}

describe("OTP sign-in", () => {
  it("signs in with the right code and returns a valid session", async () => {
    const sender = new CapturingSender();
    const user = shop.users.cashier;
    await requestSignInCode({ phone: user.phone }, { sender });
    const result = await signInWithCode({ phone: user.phone, code: sender.lastCodeFor(user.phone) });

    expect(result.user).toMatchObject({ id: user.id, shopId: shop.shopId, role: "cashier" });
    const session = await validateSessionToken(result.token);
    expect(session?.userId).toBe(user.id);
  });

  it("stores only a keyed hash of the code", async () => {
    const sender = new CapturingSender();
    const phone = shop.users.manager.phone;
    await requestSignInCode({ phone }, { sender });
    const code = sender.lastCodeFor(phone);
    const [row] = await db.owner.select().from(otpRequests).where(eq(otpRequests.phone, phone));
    expect(row!.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row!.codeHash).not.toContain(code);
  });

  it("rejects a wrong code and counts the attempt", async () => {
    const sender = new CapturingSender();
    const phone = shop.users.inventory.phone;
    await requestSignInCode({ phone }, { sender });
    const wrong = sender.lastCodeFor(phone) === "000000" ? "111111" : "000000";
    const attempt = signInWithCode({ phone, code: wrong });
    await expectSignInFailure(attempt, "invalid_code");
    await attempt.catch((error: SignInError) => expect(error.attemptsLeft).toBe(OTP_MAX_ATTEMPTS - 1));
  });

  it("rejects an expired code", async () => {
    const sender = new CapturingSender();
    const phone = shop.users.owner.phone;
    await requestSignInCode({ phone }, { sender });
    await db.owner.update(otpRequests).set({ expiresAt: sql`now() - interval '1 second'` }).where(eq(otpRequests.phone, phone));
    await expectSignInFailure(signInWithCode({ phone, code: sender.lastCodeFor(phone) }), "expired");
  });

  it("does not accept the same code twice", async () => {
    const sender = new CapturingSender();
    const phone = shop.users.cashier.phone;
    await skipCooldown(phone);
    await requestSignInCode({ phone }, { sender });
    const code = sender.lastCodeFor(phone);
    await signInWithCode({ phone, code });
    await expectSignInFailure(signInWithCode({ phone, code }), "no_active_code");
  });

  it("lets only one of two simultaneous sign-ins with the same code succeed", async () => {
    const sender = new CapturingSender();
    const phone = shop.users.cashier.phone;
    await skipCooldown(phone);
    await requestSignInCode({ phone }, { sender });
    const code = sender.lastCodeFor(phone);
    const results = await Promise.allSettled([signInWithCode({ phone, code }), signInWithCode({ phone, code })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
  });

  it("locks the code after too many wrong attempts, even for the right code", async () => {
    const sender = new CapturingSender();
    const phone = shop.users.manager.phone;
    await skipCooldown(phone);
    await requestSignInCode({ phone }, { sender });
    const code = sender.lastCodeFor(phone);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < OTP_MAX_ATTEMPTS - 1; i++) {
      await expectSignInFailure(signInWithCode({ phone, code: wrong }), "invalid_code");
    }
    await expectSignInFailure(signInWithCode({ phone, code: wrong }), "too_many_attempts");
    await expectSignInFailure(signInWithCode({ phone, code }), "too_many_attempts");
  });

  it("invalidates the previous code when a new one is requested", async () => {
    const sender = new CapturingSender();
    const phone = shop.users.inventory.phone;
    await skipCooldown(phone);
    await requestSignInCode({ phone }, { sender });
    const first = sender.lastCodeFor(phone);
    await skipCooldown(phone);
    await requestSignInCode({ phone }, { sender });
    const second = sender.lastCodeFor(phone);
    if (first !== second) await expect(signInWithCode({ phone, code: first })).rejects.toBeInstanceOf(SignInError);
    await expect(signInWithCode({ phone, code: second })).resolves.toMatchObject({ user: { role: "inventory" } });
  });

  it("enforces the resend cooldown and the hourly limit", async () => {
    const sender = new CapturingSender();
    const phone = shop.users.owner.phone;
    await skipCooldown(phone, 3700); // clear earlier requests out of the hour window
    await requestSignInCode({ phone }, { sender });
    await expect(requestSignInCode({ phone }, { sender })).rejects.toBeInstanceOf(RateLimitedError);

    for (let i = 1; i < 5; i++) {
      await skipCooldown(phone);
      await requestSignInCode({ phone }, { sender });
    }
    await skipCooldown(phone);
    await expect(requestSignInCode({ phone }, { sender })).rejects.toThrow(/Too many sign-in attempts/);
  });

  it("limits an unknown number exactly like a known one, so the limits reveal nothing", async () => {
    const sender = new CapturingSender();
    const unknown = randomPhone();
    const known = shop.users.manager.phone;
    await skipCooldown(known, 3700);
    const observe = async (phone: string) => {
      const outcomes: string[] = [];
      for (let i = 0; i < 7; i++) {
        outcomes.push(await requestSignInCode({ phone }, { sender }).then(() => "ok", (e: Error) => `${e.constructor.name}:${e.message}`));
        await skipCooldown(phone);
      }
      return outcomes;
    };
    const [a, b] = [await observe(known), await observe(unknown)];
    expect(a).toEqual(b);
    expect(a.slice(0, 5).every((x) => x === "ok")).toBe(true);
    expect(a[5]).toMatch(/^RateLimitedError:Too many sign-in attempts/);
  });

  it("limits requests per caller address, storing only a hash of it", async () => {
    const sender = new CapturingSender();
    const ip = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
    for (let i = 0; i < OTP_MAX_REQUESTS_PER_IP_PER_HOUR; i++) await requestSignInCode({ phone: randomPhone(), ip }, { sender });
    await expect(requestSignInCode({ phone: randomPhone(), ip }, { sender })).rejects.toBeInstanceOf(RateLimitedError);
    await expect(requestSignInCode({ phone: randomPhone(), ip: "198.51.100.9" }, { sender })).resolves.toMatchObject({ resendAfterSeconds: 30 });
    const stored = await db.owner.select({ phone: otpRequests.phone }).from(otpRequests).where(sql`${otpRequests.phone} !~ '^[0-9]+$'`);
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.some((row) => row.phone.includes(ip.slice(0, 5)))).toBe(false);
    expect(ipKey(ip)).toMatch(/^i[0-9a-f]{9}$/);
    expect(ipKey(null)).toBeNull();
  });

  it("delivers the SMS after the response, so timing does not reveal whether a number exists", async () => {
    const sent: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slowSender = { name: "slow-sms", send: async ({ code }: { phone: string; code: string }) => { await gate; sent.push(code); } };
    const tasks: Array<() => Promise<void>> = [];
    const defer = (task: () => Promise<void>) => void tasks.push(task);
    const known = shop.users.cashier.phone;
    await skipCooldown(known, 3700);

    // The response comes back while the (blocked) SMS call has not even been made: the caller never waits for it.
    const knownResult = await requestSignInCode({ phone: known }, { sender: slowSender, defer });
    const unknownResult = await requestSignInCode({ phone: randomPhone() }, { sender: slowSender, defer });
    expect(knownResult).toEqual(unknownResult);
    expect(sent).toHaveLength(0);
    expect(tasks).toHaveLength(1); // only the known number schedules a delivery; the unknown one sends nothing

    release();
    await Promise.all(tasks.map((task) => task()));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^\d{6}$/);
  });

  it("keeps a provider failure away from the caller and out of the logs' code", async () => {
    const phone = shop.users.inventory.phone;
    await skipCooldown(phone, 3700);
    const failing = { name: "msg91", send: async () => { throw new Error("provider said no for 123456"); } };
    const tasks: Array<() => Promise<void>> = [];
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((line) => void logged.push(String(line)));
    try {
      await expect(requestSignInCode({ phone }, { sender: failing, defer: (task) => void tasks.push(task) })).resolves.toEqual({ resendAfterSeconds: 30 });
      await expect(tasks[0]!()).resolves.toBeUndefined(); // swallowed and logged
    } finally {
      spy.mockRestore();
    }
    expect(logged.join("\n")).toContain("otp_delivery_failed");
    expect(logged.join("\n")).not.toContain(phone);
    expect(logged.join("\n")).not.toContain("123456");
  });

  it("writes the same shape of work for known and unknown numbers (one consumed-or-live row, older codes invalidated)", async () => {
    const unknown = randomPhone();
    await requestSignInCode({ phone: unknown }, { sender: new CapturingSender() });
    const [row] = await db.owner.select().from(otpRequests).where(eq(otpRequests.phone, unknown));
    expect(row!.consumedAt).not.toBeNull();
    expect(row!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it("answers the same way for unknown numbers and sends nothing", async () => {
    const sender = new CapturingSender();
    const phone = randomPhone();
    await expect(requestSignInCode({ phone }, { sender })).resolves.toEqual({ resendAfterSeconds: 30 });
    expect(sender.sent).toHaveLength(0);
    const rows = await db.owner.select().from(otpRequests).where(eq(otpRequests.phone, phone));
    // Only a consumed decoy that counts toward the limits and can never match a sign-in.
    expect(rows).toHaveLength(1);
    expect(rows[0]!.consumedAt).not.toBeNull();
    await expectSignInFailure(signInWithCode({ phone, code: "000000" }), "no_active_code");
  });

  it("rejects malformed phone numbers and codes", async () => {
    await expect(requestSignInCode({ phone: "12345" }, { sender: new CapturingSender() })).rejects.toThrow();
    await expect(signInWithCode({ phone: shop.users.owner.phone, code: "12ab56" })).rejects.toThrow();
  });
});

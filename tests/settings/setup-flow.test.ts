import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { count, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { auditLog } from "@/modules/audit/schema";
import { requestSignInCode, signInWithCode, validateSessionToken } from "@/modules/identity";
import { sessions, users } from "@/modules/identity/schema";
import { isSetupComplete, runFirstTimeSetup, SETUP_CLOSED_PATH, SETUP_DONE_PATH, type SetupInput } from "@/modules/settings";
import { shops } from "@/modules/settings/schema";
import { homePathForRole } from "@/server/auth";
import { ConflictError } from "@/server/errors";
import { CapturingSender, randomPhone } from "../helpers/factories";
import { setupTestDatabase } from "../helpers/test-db";

// The first seed of the shop (default units) is made to fail once, to prove a failed setup leaves nothing behind.
const failures = vi.hoisted(() => ({ seedUnits: 0 }));
vi.mock("@/modules/catalog", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/modules/catalog")>();
  return {
    ...original,
    seedDefaultUnits: (...args: Parameters<typeof original.seedDefaultUnits>) => {
      if (failures.seedUnits > 0) {
        failures.seedUnits -= 1;
        return Promise.reject(new Error("simulated failure while seeding"));
      }
      return original.seedDefaultUnits(...args);
    },
  };
});

const db = setupTestDatabase();
const phone = randomPhone();
const input = (overrides: Partial<SetupInput> = {}): SetupInput => ({
  setupToken: process.env.SETUP_TOKEN!,
  shopName: "Setup Flow Traders",
  stateCode: "08",
  ownerName: "First Owner",
  ownerPin: "4829",
  ownerPhone: phone,
  ...overrides,
});
const rows = async (table: typeof shops | typeof users | typeof auditLog) => (await db.owner.select({ n: count() }).from(table))[0]!.n;
const src = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("first-administrator flow", () => {
  it("a failed setup leaves no shop, owner or audit row, and the same details work on retry", async () => {
    failures.seedUnits = 1;
    await expect(runFirstTimeSetup(input())).rejects.toThrow("simulated failure");
    expect(await rows(shops)).toBe(0);
    expect(await rows(users)).toBe(0);
    expect(await rows(auditLog)).toBe(0);
    expect(await isSetupComplete()).toBe(false);

    const created = await runFirstTimeSetup(input());
    expect(created.ownerId).toBeTruthy();
    expect(await rows(shops)).toBe(1);
    expect(await rows(users)).toBe(1);
  });

  it("the owner has an approval PIN (set at setup) and no session until they sign in, and signing in uses a real one-time code", async () => {
    const [owner] = await db.owner.select().from(users);
    expect(owner).toMatchObject({ role: "owner", isActive: true, pinHash: expect.stringMatching(/^\$argon2id\$/), phone });
    expect(await db.owner.select({ n: count() }).from(sessions).where(eq(sessions.userId, owner!.id))).toEqual([{ n: 0 }]);

    const sender = new CapturingSender();
    await requestSignInCode({ phone }, { sender });
    await expect(signInWithCode({ phone, code: "000000" })).rejects.toThrow();
    const signedIn = await signInWithCode({ phone, code: sender.lastCodeFor(phone) });
    expect(signedIn.user).toMatchObject({ id: owner!.id, role: "owner", shopId: owner!.shopId });
    expect((await validateSessionToken(signedIn.token))?.userId).toBe(owner!.id);
    expect(homePathForRole(signedIn.user.role)).toBe("/dashboard");
  });

  it("setup cannot create a second owner or shop, even with the right token", async () => {
    await expect(runFirstTimeSetup(input({ ownerPhone: randomPhone() }))).rejects.toBeInstanceOf(ConflictError);
    expect(await rows(shops)).toBe(1);
    expect(await rows(users)).toBe(1);
  });

  it("sends the new owner to sign-in, and sends later visitors of /setup there too, never to a not-found screen", () => {
    expect(SETUP_DONE_PATH).toBe("/login?setup=done");
    expect(SETUP_CLOSED_PATH).toBe("/login");
    expect(existsSync(join(process.cwd(), "src/app/(auth)/login/page.tsx"))).toBe(true);
    expect(existsSync(join(process.cwd(), "src/app/(app)/dashboard/page.tsx"))).toBe(true);
    expect(src("src/app/(auth)/setup/actions.ts")).toContain("redirect(SETUP_DONE_PATH)");
    const page = src("src/app/(auth)/setup/page.tsx");
    expect(page).toContain("if (await isSetupComplete()) redirect(SETUP_CLOSED_PATH)");
    expect(page).not.toContain("notFound");
    // The form is only rendered after that guard.
    expect(page.indexOf("isSetupComplete()")).toBeLessThan(page.indexOf("<SetupForm"));
  });

  it("protected pages require a server-verified session", async () => {
    for (const token of [undefined, null, "", "short", "x".repeat(40), "x".repeat(200)]) expect(await validateSessionToken(token)).toBeNull();
    const layout = src("src/app/(app)/layout.tsx");
    expect(layout).toContain("requireSession");
    expect(src("src/server/auth.ts")).toMatch(/if \(!session\) redirect\("\/login"\)/);
  });
});

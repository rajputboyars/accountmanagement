import { count } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { auditLog } from "@/modules/audit/schema";
import { users } from "@/modules/identity/schema";
import { numberSeries, shops } from "@/modules/settings/schema";
import { setupTestDatabase } from "../helpers/test-db";

/**
 * Founder decision D2, form level: if the PIN and its confirmation differ, first-run setup is refused and nothing at all is
 * created (no shop, owner, number series or audit row), even with the correct setup token. The PIN is never echoed back.
 */
const db = setupTestDatabase();
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "203.0.113.50" }) }));

const form = (pin: string | null, confirm: string | null) => {
  const data = new FormData();
  const fields: Record<string, string> = { shopName: "Mismatch Traders", stateCode: "08", gstin: "", ownerName: "Mismatch Owner", ownerPhone: "9876500011", setupToken: process.env.SETUP_TOKEN! };
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  if (pin !== null) data.set("ownerPin", pin);
  if (confirm !== null) data.set("confirmPin", confirm);
  return data;
};
const rows = async () => {
  const one = async (table: typeof shops | typeof users | typeof numberSeries | typeof auditLog) => (await db.owner.select({ n: count() }).from(table))[0]!.n;
  return { shops: await one(shops), users: await one(users), series: await one(numberSeries), audit: await one(auditLog) };
};

describe("setup form: PIN and confirmation", () => {
  it.each([
    ["differs by one digit", "4829", "4820"],
    ["confirmation left empty", "4829", ""],
    ["confirmation field missing", "4829", null],
    ["PIN empty but confirmation filled", "", "4829"],
    ["both strong but different", "4829", "7351"],
  ])("refuses setup and creates nothing when the confirmation %s", async (_name, pin, confirm) => {
    const { setupAction } = await import("@/app/(auth)/setup/actions");
    const state = await setupAction({}, form(pin, confirm));
    expect(state.error).toMatch(/do not match/i);
    expect(JSON.stringify(state)).not.toContain("4829"); // the PIN is never echoed back in the form state
    expect(JSON.stringify(state)).not.toContain("7351");
    expect(await rows()).toEqual({ shops: 0, users: 0, series: 0, audit: 0 });
  });

  it("also refuses matching but weak or missing PINs and creates nothing", async () => {
    const { setupAction } = await import("@/app/(auth)/setup/actions");
    for (const pin of ["1234", "1111", "abcd", "12", ""]) {
      const state = await setupAction({}, form(pin, pin));
      expect(state.error, pin).toBeTruthy();
      expect(await rows()).toEqual({ shops: 0, users: 0, series: 0, audit: 0 });
    }
  });
});

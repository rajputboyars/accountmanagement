import { describe, expect, it, vi } from "vitest";
import { SETUP_MAX_WRONG_PER_IP } from "@/modules/identity";
import { setupTestDatabase } from "../helpers/test-db";

/** The setup form's server action takes the caller's address from the trusted-proxy rules, not from a header the visitor can forge. */
setupTestDatabase();
let forwarded = "";
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": forwarded }) }));

describe("setup action wiring", () => {
  it("counts wrong tokens by the proxy-seen address even when the visitor forges the left of X-Forwarded-For", async () => {
    const { setupAction } = await import("@/app/(auth)/setup/actions");
    const attempt = async (leftmost: string) => {
      forwarded = `${leftmost}, 203.0.113.99`; // the trusted proxy appended the real address last
      const form = new FormData();
      for (const [k, v] of Object.entries({ shopName: "Sharma Hardware", stateCode: "08", gstin: "", ownerName: "Rakesh Sharma", ownerPhone: "9876543210", setupToken: "w".repeat(40) })) form.set(k, v);
      return (await setupAction({}, form)).error ?? "";
    };
    for (let i = 0; i < SETUP_MAX_WRONG_PER_IP; i += 1) expect(await attempt(`10.1.1.${i}`)).toMatch(/setup token is not correct/i);
    expect(await attempt("10.9.9.9")).toMatch(/Too many incorrect setup tokens/);
  });
});

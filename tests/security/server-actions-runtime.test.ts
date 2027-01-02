import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestShop, signInAs, type TestShop } from "../helpers/factories";
import { setupTestDatabase } from "../helpers/test-db";

/**
 * Runtime check of the server actions that the source-text guard flagged as needing a closer look: the real action
 * functions are called with the real session code, a real database, and a cookie store the test controls. No cookie, an
 * unknown token and a role without the permission must each be refused, and nothing may be written.
 */
const cookie = { value: undefined as string | undefined };
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name.includes("session") && cookie.value ? { name, value: cookie.value } : undefined), set: () => undefined, delete: () => undefined }),
  headers: async () => new Headers({ "accept-language": "en" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined, updateTag: () => undefined, refresh: () => undefined }));

const db = setupTestDatabase();
let shop: TestShop;
beforeAll(async () => {
  shop = await createTestShop(db, "Runtime action shop");
});
beforeEach(() => {
  cookie.value = undefined;
});

const writes = async () =>
  (await db.owner.execute(sql`select (select count(*) from audit_log)::int as audit, (select count(*) from invoices)::int as invoices, (select count(*) from journals)::int as journals`)).rows[0];
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};
const ID = randomUUID();

/** An action "refuses" when it redirects to sign-in or reports an error; it must never report success. */
async function outcome(run: () => Promise<unknown>): Promise<"redirect" | "error" | "success"> {
  try {
    const result = (await run()) as { error?: string; ok?: boolean; invoiceId?: string; bill?: unknown; creditNoteId?: string; text?: string; linked?: number } | undefined;
    if (result?.error) return "error";
    return result?.ok || result?.invoiceId || result?.bill || result?.creditNoteId || result?.text || typeof result?.linked === "number" ? "success" : "error";
  } catch (error) {
    return String((error as { digest?: string }).digest ?? "").startsWith("NEXT_REDIRECT") ? "redirect" : "error";
  }
}

async function actions() {
  const billing = await import("@/app/(app)/billing/actions");
  const returns = await import("@/app/(app)/billing/returns/actions");
  const stock = await import("@/app/(app)/inventory/stock/actions");
  const language = await import("@/app/(app)/language-actions");
  const customers = await import("@/app/(app)/customers/actions");
  const purchases = await import("@/app/(app)/purchases/actions");
  const payload = { customerId: null, lines: [], paymentMode: "cash" } as never;
  return {
    previewBill: () => billing.previewBillAction(payload),
    saveBill: () => billing.saveBillAction({ ...(payload as object), idempotencyKey: `k_${randomUUID().replace(/-/g, "")}`, expectedTotalPaise: 0, expectedRates: [] } as never),
    prepareBillMessage: () => billing.prepareBillMessageAction(ID, "en"),
    cancelInvoice: () => billing.cancelInvoiceAction({}, form({ invoiceId: ID, reason: "test" })),
    findInvoice: () => returns.findInvoiceAction({}, form({ invoice: "X" })),
    previewReturn: () => returns.previewReturnAction({ invoiceId: ID, lines: [] } as never),
    saveReturn: () => returns.saveReturnAction({ invoiceId: ID, lines: [], idempotencyKey: `k_${randomUUID().replace(/-/g, "")}`, expectedTotalPaise: 0 } as never),
    rebuildCache: () => stock.rebuildCacheAction({}, form({ productId: ID })),
    setLanguage: () => language.setLanguageAction("hi"),
    customerLanguage: () => customers.saveCustomerLanguageAction(ID, "hi"),
    linkSupplierProducts: () => purchases.linkSupplierProductsAction(ID, [ID]),
  };
}

describe("server actions refuse callers without a valid session", () => {
  it("no cookie: every flagged action redirects to sign-in or errors, and nothing is written", async () => {
    const before = await writes();
    for (const [name, run] of Object.entries(await actions())) expect(await outcome(run), name).not.toBe("success");
    expect(await writes()).toEqual(before);
  });

  it("an unknown or malformed token is treated like no session", async () => {
    const before = await writes();
    for (const token of ["not-a-real-token", "a".repeat(64), "' OR 1=1 --"]) {
      cookie.value = token;
      for (const [name, run] of Object.entries(await actions())) expect(await outcome(run), `${name} with ${token.slice(0, 8)}`).not.toBe("success");
    }
    expect(await writes()).toEqual(before);
  });

  it("the cookie-less actions that do redirect really redirect to sign-in", async () => {
    const all = await actions();
    for (const name of ["previewBill", "cancelInvoice", "rebuildCache", "linkSupplierProducts", "saveReturn"] as const) expect(await outcome(all[name]), name).toBe("redirect");
  });
});

describe("a signed-in role without the permission is refused", () => {
  it("a cashier cannot cancel an invoice or rebuild a stock cache, and nothing is written", async () => {
    cookie.value = (await signInAs(shop.users.cashier)).token;
    const before = await writes();
    const all = await actions();
    expect(await outcome(all.cancelInvoice)).toBe("error");
    expect(await outcome(all.rebuildCache)).toBe("error");
    expect(await outcome(all.linkSupplierProducts)).toBe("error");
    const cancelled = (await (await import("@/app/(app)/billing/actions")).cancelInvoiceAction({}, form({ invoiceId: ID, reason: "x" }))) as { error?: string };
    expect(cancelled.error).toMatch(/access/i);
    expect(await writes()).toEqual(before);
  });
});

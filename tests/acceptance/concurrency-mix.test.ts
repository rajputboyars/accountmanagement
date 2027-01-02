import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createProduct } from "@/modules/catalog";
import { recordOpeningStock } from "@/modules/inventory";
import { createCustomer } from "@/modules/parties";
import { recordCustomerReceipt } from "@/modules/payments";
import { cancelInvoice, createInvoice, previewBill, type BillInput } from "@/modules/sales";
import { indiaDate } from "@/shared/financial-year";
import { createTestShop, signInAs } from "../helpers/factories";
import { setupTestDatabase } from "../helpers/test-db";

/**
 * A busy counter: bills, cancellations and receipts for the SAME customer and product all running at once. Whatever the
 * interleaving, no request may fail with a deadlock or serialization error, and afterwards the caches must equal their journals.
 */
const db = setupTestDatabase();
const key = () => `k_${randomUUID().replace(/-/g, "")}`;
const rows = async <T>(query: ReturnType<typeof sql>) => (await db.owner.execute(query)).rows as T[];

describe("mixed concurrent workload on one customer and one product", () => {
  it("never deadlocks, and leaves stock, balances and journals exactly reconciled", async () => {
    const shop = await createTestShop(db, "Concurrency shop");
    const session = (await signInAs(shop.users.owner)).session;
    const { id: productId } = await createProduct(session, { name: "Fitting", sku: "FT-1", baseUnit: "pc", hsn: "8481", gstRateBp: "1800", retailPaise: "10000", wholesalePaise: "9000", costPaise: "7000" });
    await recordOpeningStock(session, { idempotencyKey: key(), movementDate: indiaDate(), lines: [{ productId, unit: "pc", quantity: "60" }] });
    const { id: customerId } = await createCustomer(session, { name: "Busy customer", phone: "9123456781", type: "retail", creditLimit: "100000000" });

    const sell = async (quantity: string) => {
      const input: BillInput = { customerId, lines: [{ productId, unit: "pc", quantity }] };
      const preview = await previewBill(session, input);
      return createInvoice(session, { ...input, idempotencyKey: key(), expectedTotalPaise: preview.totals.totalPaise, expectedRates: preview.expectedRates });
    };

    // Round 1: ten bills at once (some may be refused when stock runs out: that is allowed, a crash or deadlock is not).
    const first = await Promise.allSettled(Array.from({ length: 10 }, () => sell("4")));
    const made = first.flatMap((r) => (r.status === "fulfilled" ? [r.value.id as string] : []));
    expect(made.length).toBeGreaterThanOrEqual(8);

    // Round 2: more bills, cancellations of earlier ones and receipts, all together.
    const second = await Promise.allSettled([
      ...Array.from({ length: 6 }, () => sell("3")),
      ...made.slice(0, 4).map((id) => cancelInvoice(session, id, { reason: "Customer changed mind" })),
      ...Array.from({ length: 4 }, (_, i) => recordCustomerReceipt(session, { idempotencyKey: key(), customerId, amount: String(100 + i), method: "cash" })),
    ]);
    const all = [...first, ...second];
    const failures = all.flatMap((r) => (r.status === "rejected" ? [r.reason as { code?: string; cause?: { code?: string }; message?: string }] : []));
    for (const failure of failures) {
      expect(["40P01", "40001", "55P03", "57014"], `database-level failure: ${failure.message}`).not.toContain(failure.cause?.code ?? failure.code);
      expect(failure.code ?? "", String(failure.message)).toMatch(/^(INSUFFICIENT_STOCK|CREDIT_LIMIT|VALIDATION|FORBIDDEN|CONFLICT|NOT_FOUND|INVALID_STATE|[A-Z_]+)$/); // a business refusal, never an unexpected crash
    }

    // Reconciliation, as the restore check does it.
    expect((await rows<{ n: number }>(sql`select count(*)::int n from (select journal_id from journal_lines group by 1 having sum(debit_paise) <> sum(credit_paise)) x`))[0]!.n).toBe(0);
    expect((await rows<{ n: number }>(sql`select count(*)::int n from party_balances pb left join (select party_type, party_id, sum(debit_paise - credit_paise) t from ledger_entries where shop_id = ${shop.shopId} group by 1, 2) le on le.party_type = pb.party_type and le.party_id = pb.party_id where pb.shop_id = ${shop.shopId} and pb.balance_paise <> coalesce(le.t, 0)`))[0]!.n).toBe(0);
    const stock = await rows<{ level: string; moved: string }>(sql`select (select coalesce(sum(qty_base), 0) from stock_levels where shop_id = ${shop.shopId} and product_id = ${productId})::text level, (select coalesce(sum(qty_base), 0) from stock_movements where shop_id = ${shop.shopId} and product_id = ${productId})::text moved`);
    expect(stock[0]!.level).toBe(stock[0]!.moved);
    expect(Number(stock[0]!.level)).toBeGreaterThanOrEqual(0);
    // Invoice numbers have no gaps and no duplicates.
    const numbers = await rows<{ n: number }>(sql`select split_part(number, '/', 3)::int n from invoices where shop_id = ${shop.shopId} order by 1`);
    expect(numbers.map((r) => r.n)).toEqual(numbers.map((_, i) => i + 1));
  }, 120_000);
});

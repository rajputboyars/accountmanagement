import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createProduct } from "@/modules/catalog";
import { recordOpeningStock } from "@/modules/inventory";
import { getDashboard } from "@/modules/reporting";
import { cancelInvoice, createInvoice, createReturn, getReturnableInvoice, previewBill, previewReturn, type BillInput } from "@/modules/sales";
import { indiaDate } from "@/shared/financial-year";
import { createTestShop, signInAs } from "../helpers/factories";
import { setupTestDatabase } from "../helpers/test-db";

/**
 * FOUNDER DECISION (Option B, 25 Dec 2026): "Payments received" is GROSS. When a bill is cancelled or part-refunded, the
 * original payment stays in Payments received (dashboard card, money summary, cash/UPI split, collections trend) and the
 * refund is shown on its own line. Refunds are never silently netted. Ledgers, cashbook and audit are unaffected by how
 * the dashboard presents this.
 */
const db = setupTestDatabase();
const key = () => `k_${randomUUID().replace(/-/g, "")}`;
const today = indiaDate();

async function world() {
  const shop = await createTestShop(db, "Gross collections shop");
  const owner = (await signInAs(shop.users.owner)).session;
  const { id: productId } = await createProduct(owner, { name: "Gross valve", sku: "GRS-1", baseUnit: "pc", hsn: "8481", gstRateBp: "0", retailPaise: "100", wholesalePaise: "90", costPaise: "60" });
  await recordOpeningStock(owner, { idempotencyKey: key(), movementDate: today, lines: [{ productId, unit: "pc", quantity: "100" }] });
  const sell = async (quantity: string, payments: Record<string, string>) => {
    const input = { lines: [{ productId, unit: "pc", quantity }], payments } as unknown as BillInput;
    const preview = await previewBill(owner, input);
    return createInvoice(owner, { ...input, idempotencyKey: key(), expectedTotalPaise: preview.totals.totalPaise, expectedRates: preview.expectedRates });
  };
  return { shop, owner, productId, sell };
}

const rows = async (shopId: string) => (await db.owner.execute(sql`select id::text, direction, method, amount_paise::int a, invoice_id is not null as has_invoice, credit_note_id is not null as has_cn, status, reversed_by_payment_id::text rev from payments p where shop_id = ${shopId} order by created_at, id`)).rows as { id: string; direction: string; method: string; a: number; has_invoice: boolean; has_cn: boolean; status: string; rev: string | null }[];

describe("Payments received stays gross; refunds are shown separately (Option B)", () => {
  it("cash bill cancelled with a full refund", async () => {
    const w = await world();
    const bill = await w.sell("2", { cash: "200" });
    const before = await rows(w.shop.shopId);
    await cancelInvoice(w.owner, bill.id, { reason: "Customer left" });
    const d = await getDashboard(w.owner);
    expect(d.money).toMatchObject({ collectedPaise: 20000, onBillsPaise: 20000, refundsPaise: 20000 });
    expect(d.money.split.cashPaise).toBe(20000);
    expect(d.trend.points.find((p) => p.key === today)?.collectedPaise).toBe(20000);
    // The original payment keeps its amount, method and date; it is only marked reversed and linked to the refund, which is its own new row (no double counting, no deletion).
    const after = await rows(w.shop.shopId);
    expect(after[0]).toMatchObject({ id: before[0]!.id, direction: "in", method: "cash", a: 20000, status: "reversed" });
    expect(after[0]!.rev).toBe(after.find((r) => r.direction === "out")!.id);
    expect(after).toHaveLength(before.length + 1);
    expect(after.filter((r) => r.direction === "in")).toHaveLength(1);
    expect(after.filter((r) => r.direction === "out")).toHaveLength(1);
  });

  it("UPI bill cancelled with a full refund", async () => {
    const w = await world();
    const bill = await w.sell("3", { upi: "300" });
    await cancelInvoice(w.owner, bill.id, { reason: "Wrong item" });
    const d = await getDashboard(w.owner);
    expect(d.money).toMatchObject({ collectedPaise: 30000, refundsPaise: 30000 });
    expect(d.money.split.upiPaise).toBe(30000);
    expect(d.trend.points.find((p) => p.key === today)?.collectedPaise).toBe(30000);
  });

  it("two payment methods on one bill, then cancelled: both stay gross, the refund is separate", async () => {
    const w = await world();
    const bill = await w.sell("2", { cash: "100", upi: "100" });
    await cancelInvoice(w.owner, bill.id, { reason: "Duplicate bill" });
    const d = await getDashboard(w.owner);
    expect(d.money).toMatchObject({ collectedPaise: 20000, refundsPaise: 20000 });
    expect(d.money.split.cashPaise).toBe(10000);
    expect(d.money.split.upiPaise).toBe(10000);
  });

  it("partial refund through a return, an uncancelled bill, and the totals reconcile to the payment rows", async () => {
    const w = await world();
    const kept = await w.sell("1", { cash: "100" });
    const returned = await w.sell("5", { cash: "500" });
    const [lineId] = (await getReturnableInvoice(w.owner, returned.id)).lines.map((l) => l.id);
    const ret = { invoiceId: returned.id, lines: [{ invoiceLineId: lineId!, baseQty: "1", restock: true }], reason: "One extra", settlement: "cash" as const };
    await createReturn(w.owner, { ...ret, idempotencyKey: key(), expectedTotalPaise: (await previewReturn(w.owner, ret)).totalPaise });
    const d = await getDashboard(w.owner);
    expect(d.money).toMatchObject({ collectedPaise: 60000, refundsPaise: 10000 });
    expect(d.money.split.cashPaise).toBe(60000);
    expect(kept.id).toBeTruthy();
    // Gross, refunds and the payment rows agree: nothing counted twice, nothing dropped.
    const all = await rows(w.shop.shopId);
    const gross = all.filter((r) => r.direction === "in").reduce((s, r) => s + r.a, 0);
    const refunds = all.filter((r) => r.direction === "out" && r.has_cn).reduce((s, r) => s + r.a, 0);
    expect(gross).toBe(d.money.collectedPaise);
    expect(refunds).toBe(d.money.refundsPaise);
    // Net money kept = gross - refunds; the cashbook's net cash and the customer ledgers agree with it.
    expect(d.cash?.netCashPaise).toBe(gross - refunds);
    const ledger = await db.owner.execute(sql`select coalesce(sum(debit_paise - credit_paise),0)::int t from ledger_entries where shop_id = ${w.shop.shopId} and party_type = 'customer'`);
    expect((ledger.rows[0] as { t: number }).t).toBe(0); // every bill was paid in full, so no customer owes anything
  });
});

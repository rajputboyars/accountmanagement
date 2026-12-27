import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createProduct } from "@/modules/catalog";
import { recordOpeningStock } from "@/modules/inventory";
import { partyBalance } from "@/modules/ledger";
import { createCustomer } from "@/modules/parties";
import { recordCustomerReceipt } from "@/modules/payments";
import { createInvoice, createReturn, getReturnableInvoice, previewBill, previewReturn, type BillInput } from "@/modules/sales";
import { indiaDate } from "@/shared/financial-year";
import { createTestShop, signInAs } from "../helpers/factories";
import { setupTestDatabase } from "../helpers/test-db";

/**
 * Money may only go back out for money that came in. A return settled in cash, UPI or bank can never pay out more than the
 * customer paid for the bill (or holds as credit on the account); the rest has to reduce their dues.
 */
const db = setupTestDatabase();
type Session = Awaited<ReturnType<typeof signInAs>>["session"];
const key = () => `k_${randomUUID().replace(/-/g, "")}`;
const today = indiaDate();
let n = 0;

async function setup() {
  n += 1;
  const shop = await createTestShop(db, `Refund cap ${n}`);
  const session = (await signInAs(shop.users.owner)).session;
  // ₹100 a piece, no GST.
  const { id: productId } = await createProduct(session, { name: `Elbow ${n}`, sku: `EL-${n}`, baseUnit: "pc", hsn: "8481", gstRateBp: "0", retailPaise: "100", wholesalePaise: "90", costPaise: "70" });
  await recordOpeningStock(session, { idempotencyKey: key(), movementDate: today, lines: [{ productId, unit: "pc", quantity: "500" }] });
  const customer = async (extra: Record<string, unknown> = {}) => (await createCustomer(session, { name: `Customer ${++n}`, phone: String(9300000000 + n), type: "retail", creditLimit: "1000000", ...extra })).id;
  return { shop, session, productId, customer };
}
async function sell(session: Session, input: BillInput) {
  const preview = await previewBill(session, input);
  return createInvoice(session, { ...input, idempotencyKey: key(), expectedTotalPaise: preview.totals.totalPaise, expectedRates: preview.expectedRates });
}
async function giveBack(session: Session, invoiceId: string, qty: string, settlement: "ledger" | "cash" | "upi") {
  const line = (await getReturnableInvoice(session, invoiceId)).lines[0]!;
  const input = { invoiceId, lines: [{ invoiceLineId: line.id, baseQty: qty, restock: true }], reason: "Customer returned", settlement };
  return createReturn(session, { ...input, idempotencyKey: key(), expectedTotalPaise: (await previewReturn(session, input)).totalPaise });
}
const refundsOut = async (shopId: string) => Number(((await db.owner.execute(sql`select coalesce(sum(amount_paise), 0)::text n from payments where shop_id = ${shopId} and direction = 'out'`)).rows[0] as { n: string }).n);

describe("returns never pay out money that was not received", () => {
  it("a bill sold on credit cannot be 'refunded' in cash: the return must reduce the dues", async () => {
    const { shop, session, productId, customer } = await setup();
    const buyer = await customer();
    const bill = await sell(session, { customerId: buyer, lines: [{ productId, unit: "pc", quantity: "10" }] }); // ₹1,000 on credit
    await expect(giveBack(session, bill.id, "10", "cash")).rejects.toThrow(/Only ₹0 can be paid back/);
    await expect(giveBack(session, bill.id, "10", "upi")).rejects.toThrow(/reduce their dues/i);
    expect(await refundsOut(shop.shopId)).toBe(0);
    expect(await partyBalance(shop.shopId, "customer", buyer)).toBe(100000); // nothing was written
    await giveBack(session, bill.id, "10", "ledger");
    expect(await partyBalance(shop.shopId, "customer", buyer)).toBe(0);
    expect(await refundsOut(shop.shopId)).toBe(0);
  });

  it("a part-paid bill refunds in cash only up to what was paid, and the rest goes against the dues", async () => {
    const { shop, session, productId, customer } = await setup();
    const buyer = await customer();
    const bill = await sell(session, { customerId: buyer, lines: [{ productId, unit: "pc", quantity: "10" }], payments: { cash: "300" } }); // paid ₹300 of ₹1,000
    await expect(giveBack(session, bill.id, "10", "cash")).rejects.toThrow(/Only ₹300 can be paid back/);
    const first = await giveBack(session, bill.id, "3", "cash"); // exactly what was paid
    expect(first.totalPaise).toBe(30000);
    expect(await refundsOut(shop.shopId)).toBe(30000);
    expect(await partyBalance(shop.shopId, "customer", buyer)).toBe(70000); // still owes the ₹700 for the 7 pieces kept
    await expect(giveBack(session, bill.id, "7", "cash")).rejects.toThrow(/Only ₹0 can be paid back/); // the ₹300 is already back with them
    await giveBack(session, bill.id, "7", "ledger");
    expect(await partyBalance(shop.shopId, "customer", buyer)).toBe(0);
    expect(await refundsOut(shop.shopId)).toBe(30000); // never more than came in
  });

  it("a later receipt counts as money received: the credit on the account can be paid back", async () => {
    const { shop, session, productId, customer } = await setup();
    const buyer = await customer();
    const bill = await sell(session, { customerId: buyer, lines: [{ productId, unit: "pc", quantity: "10" }] });
    await recordCustomerReceipt(session, { idempotencyKey: key(), customerId: buyer, amount: "1000", method: "cash" });
    await giveBack(session, bill.id, "10", "cash");
    expect(await refundsOut(shop.shopId)).toBe(100000);
    expect(await partyBalance(shop.shopId, "customer", buyer)).toBe(0);
  });

  it("a fully paid bill can be refunded in cash even when the customer owes older dues", async () => {
    const { shop, session, productId, customer } = await setup();
    const buyer = await customer({ openingOwed: "5000", oldestBillDate: today });
    const bill = await sell(session, { customerId: buyer, lines: [{ productId, unit: "pc", quantity: "10" }], payments: { cash: "1000" } });
    await giveBack(session, bill.id, "4", "cash");
    expect(await refundsOut(shop.shopId)).toBe(40000);
    expect(await partyBalance(shop.shopId, "customer", buyer)).toBe(500000); // the old dues are untouched
    await expect(giveBack(session, bill.id, "6", "cash")).resolves.toMatchObject({ totalPaise: 60000 });
    await expect(giveBack(session, bill.id, "1", "cash")).rejects.toThrow(); // nothing left to return
  });

  it("a walk-in customer who paid in full is refunded as before, and a repeat of the same save is replayed, not paid twice", async () => {
    const { shop, session, productId } = await setup();
    const bill = await sell(session, { lines: [{ productId, unit: "pc", quantity: "5" }], payments: { cash: "500" } });
    const line = (await getReturnableInvoice(session, bill.id)).lines[0]!;
    const input = { invoiceId: bill.id, lines: [{ invoiceLineId: line.id, baseQty: "5", restock: true }], reason: "Wrong size", settlement: "cash" as const };
    const total = (await previewReturn(session, input)).totalPaise;
    const idempotencyKey = key();
    const first = await createReturn(session, { ...input, idempotencyKey, expectedTotalPaise: total });
    expect(await createReturn(session, { ...input, idempotencyKey, expectedTotalPaise: total })).toMatchObject({ id: first.id, replayed: true });
    expect(await refundsOut(shop.shopId)).toBe(50000);
  });
});

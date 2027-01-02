import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { accountBalances, activateBusinessAccounts, recordOpeningBalances, trialBalance } from "@/modules/accounting";
import { closeDay, getCashbook, recordExpense, reopenDay } from "@/modules/cashbook";
import { createProduct } from "@/modules/catalog";
import { recordOpeningStock } from "@/modules/inventory";
import { createCustomer } from "@/modules/parties";
import { recordCustomerReceipt } from "@/modules/payments";
import { createPurchaseReturn, createSupplier, getGoodsReceipt, paySupplier } from "@/modules/purchasing";
import { shops } from "@/modules/settings/schema";
import { cancelInvoice, createInvoice, previewBill, type BillInput } from "@/modules/sales";
import { indiaDate } from "@/shared/financial-year";
import { addDays } from "@/shared/report-range";
import { createTestShop, signInAs } from "../helpers/factories";
import { receiveGoods } from "../helpers/purchasing";
import { setupTestDatabase } from "../helpers/test-db";

/**
 * Final acceptance: purchase return, day close and reopen, and journal posting and reversal in one shop with Business
 * Accounts on (disposable database, synthetic data). After EVERY step the same invariants must hold: each journal
 * balances, party balances equal their ledgers, stock equals its movements, book cash equals the cashbook's expected
 * cash, audit rows grow, and nothing already written changes.
 */
const db = setupTestDatabase();
const key = () => `k_${randomUUID().replace(/-/g, "")}`;
const today = indiaDate();

async function one<T>(query: ReturnType<typeof sql>): Promise<T> {
  return (await db.owner.execute(query)).rows[0] as T;
}

async function invariants(shopId: string) {
  const unbalanced = await one<{ n: number }>(sql`select count(*)::int n from (select journal_id from journal_lines jl join journals j on j.id = jl.journal_id where j.shop_id = ${shopId} group by journal_id having sum(debit_paise) <> sum(credit_paise)) x`);
  const party = await one<{ n: number }>(sql`select count(*)::int n from party_balances pb left join (select party_type, party_id, sum(debit_paise - credit_paise) t from ledger_entries where shop_id = ${shopId} group by 1, 2) le on le.party_type = pb.party_type and le.party_id = pb.party_id where pb.shop_id = ${shopId} and pb.balance_paise <> coalesce(le.t, 0)`);
  const stock = await one<{ n: number }>(sql`select count(*)::int n from stock_levels sl left join (select product_id, godown_id, sum(qty_base) t from stock_movements where shop_id = ${shopId} group by 1, 2) sm on sm.product_id = sl.product_id and sm.godown_id = sl.godown_id where sl.shop_id = ${shopId} and sl.qty_base <> coalesce(sm.t, 0)`);
  const audit = await one<{ n: number }>(sql`select count(*)::int n from audit_log where shop_id = ${shopId}`);
  const journalIds = (await db.owner.execute(sql`select id::text, md5(row(j.*)::text) h from journals j where shop_id = ${shopId} order by id`)).rows as { id: string; h: string }[];
  return { unbalanced: unbalanced.n, party: party.n, stock: stock.n, audit: audit.n, journalIds };
}

describe("final acceptance: purchase return, day close and reopen, journal reversal", () => {
  it("keeps every invariant after each operation and never rewrites history", async () => {
    const shop = await createTestShop(db, "Final acceptance shop");
    const owner = (await signInAs(shop.users.owner)).session;
    await activateBusinessAccounts(owner, { coverageStartDate: addDays(today, -10) });
    await db.owner.update(shops).set({ openingCashPaise: 500000 }).where(eq(shops.id, shop.shopId));
    await recordOpeningBalances(owner, { inventoryPaise: 0, cashPaise: 500000, bankPaise: 0, upiPaise: 0, cardPaise: 0, chequesPaise: 0, other: [], unvaluedProductIds: [] as string[], receivables: [], payables: [] });
    const { id: productId } = await createProduct(owner, { name: "Acceptance valve", sku: "ACC-1", baseUnit: "pc", hsn: "8481", gstRateBp: "1800", retailPaise: "200", wholesalePaise: "180", costPaise: "" });
    await recordOpeningStock(owner, { idempotencyKey: key(), movementDate: addDays(today, -5), lines: [{ productId, unit: "pc", quantity: "20" }] });
    const { id: customerId } = await createCustomer(owner, { name: "Acceptance Buyer", phone: "9411000099", type: "retail", creditLimit: "100000" });
    const { id: supplierId } = await createSupplier(owner, { name: "Acceptance Vendor", phone: "", gstin: "", paymentTermsDays: "30" });
    const receipt = await receiveGoods(owner, { idempotencyKey: key(), supplierId, supplierBillNo: "ACC-GRN", supplierBillDate: today, lines: [{ productId, unit: "pc", quantity: "30", cost: "100", gstRateBp: "1800" }] });
    const detail = await getGoodsReceipt(owner, receipt.id);

    let last = await invariants(shop.shopId);
    const check = async (step: string, options: { auditGrows?: boolean } = { auditGrows: true }) => {
      const now = await invariants(shop.shopId);
      expect(now.unbalanced, `${step}: every journal balances`).toBe(0);
      expect(now.party, `${step}: party balances equal ledgers`).toBe(0);
      expect(now.stock, `${step}: stock equals movements`).toBe(0);
      expect((await trialBalance(owner, today)).balanced, `${step}: trial balance`).toBe(true);
      const cash = (await accountBalances(owner)).find((row) => row.systemKey === "cash");
      const bookCash = (cash?.debitPaise ?? 0) - (cash?.creditPaise ?? 0);
      const cashbook = await getCashbook(owner, today);
      // An open day expects exactly the books' cash; a closed day keeps what was expected and its counted cash IS the books' cash.
      if (cashbook.closing?.status === "closed") expect(cashbook.closing.countedCashPaise, `${step}: counted cash equals book cash`).toBe(bookCash);
      else expect(cashbook.expectedPaise, `${step}: cashbook equals book cash`).toBe(bookCash);
      const before = new Map(last.journalIds.map((row) => [row.id, row.h]));
      for (const row of now.journalIds) if (before.has(row.id)) expect(row.h, `${step}: journal ${row.id} unchanged`).toBe(before.get(row.id));
      for (const id of before.keys()) expect(now.journalIds.some((row) => row.id === id), `${step}: journal kept`).toBe(true);
      if (options.auditGrows) expect(now.audit, `${step}: audit rows added`).toBeGreaterThan(last.audit);
      last = now;
    };
    await check("setup", { auditGrows: false });

    const bill = async (input: BillInput) => {
      const preview = await previewBill(owner, input);
      return createInvoice(owner, { ...input, idempotencyKey: key(), expectedTotalPaise: preview.totals.totalPaise, expectedRates: preview.expectedRates });
    };
    const cashSale = await bill({ lines: [{ productId, unit: "pc", quantity: "5" }], payments: { cash: "1180" } } as unknown as BillInput);
    await check("cash sale");
    await bill({ customerId, lines: [{ productId, unit: "pc", quantity: "4" }], payments: { upi: "300" } } as unknown as BillInput);
    await check("credit sale");
    await recordCustomerReceipt(owner, { idempotencyKey: key(), customerId, amount: "200", method: "cash" });
    await check("customer receipt");
    await paySupplier(owner, { idempotencyKey: key(), supplierId, amount: "1000", method: "cash" });
    await check("supplier payment");

    const stockBefore = Number((await one<{ q: string }>(sql`select sum(qty_base)::text q from stock_levels where product_id = ${productId}`)).q);
    const owedBefore = Number((await one<{ b: string }>(sql`select balance_paise::text b from party_balances where party_id = ${supplierId}`)).b);
    const returned = await createPurchaseReturn(owner, { idempotencyKey: key(), goodsReceiptId: receipt.id, reason: "Wrong size", settlement: "credit", lines: [{ receiptLineId: detail.lines[0]!.id, quantity: "6" }] });
    await check("purchase return");
    const stockAfter = Number((await one<{ q: string }>(sql`select sum(qty_base)::text q from stock_levels where product_id = ${productId}`)).q);
    const owedAfter = Number((await one<{ b: string }>(sql`select balance_paise::text b from party_balances where party_id = ${supplierId}`)).b);
    expect(stockAfter).toBe(stockBefore - 6);
    expect(Math.abs(owedAfter)).toBeLessThan(Math.abs(owedBefore)); // the supplier is owed less (or we are owed) by the returned value
    expect(returned).toBeTruthy();

    await cancelInvoice(owner, cashSale.id, { reason: "Customer left" });
    await check("invoice cancellation (journal reversal)");
    const reversals = await one<{ n: number }>(sql`select count(*)::int n from journals where shop_id = ${shop.shopId} and reverses_journal_id is not null`);
    expect(reversals.n).toBeGreaterThan(0);

    await recordExpense(owner, { idempotencyKey: key(), businessDate: today, category: "transport", amount: "50", method: "cash" });
    await check("expense");

    const book = await getCashbook(owner, today);
    const closed = await closeDay(owner, { businessDate: today, counted: ((book.expectedPaise - 3000) / 100).toFixed(2), reasonKey: "change_short" });
    expect(closed.differencePaise).toBe(-3000);
    await check("day close with a ₹30 shortage posted");
    expect((await getCashbook(owner, today)).closing?.countedCashPaise).toBe(book.expectedPaise - 3000);

    await reopenDay(owner, today, { reason: "Recount needed" });
    await check("day reopen (shortage journal reversed, not deleted)");
    const shortage = await one<{ n: number }>(sql`select count(*)::int n from journals where shop_id = ${shop.shopId} and reverses_journal_id is not null`);
    expect(shortage.n).toBeGreaterThan(reversals.n);

    const closedAgain = await closeDay(owner, { businessDate: today, counted: ((await getCashbook(owner, today)).expectedPaise / 100).toFixed(2) });
    expect(closedAgain.differencePaise).toBe(0);
    await check("day close again, exact count");
  });
});

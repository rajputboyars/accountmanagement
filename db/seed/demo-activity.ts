/**
 * PUBLIC DEMO ACTIVITY — adds a believable trading history to the demo shop made by `db/seed/sample-shop.ts`
 * (run that first with DEMO_MODE=true DEMO_SEED=true). Every record goes through the real services, as the owner,
 * so prices, GST, stock, balances, the cashbook and the audit log are produced by the same code the product uses.
 *
 * Safety: refuses to run unless DEMO_MODE=true and DEMO_SEED=true, the shop is marked `demo: true`, and the shop has
 * no invoices yet (so a second run, or a run against any other shop, does nothing). It never deletes or updates
 * anything. Resetting the demo means restoring or recreating the DEMO database, see docs/public-demo.md.
 * Uses APP_DATABASE_URL (the restricted runtime role), never the owner connection.
 */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { v5 as uuidv5 } from "uuid";
import { recordAudit } from "@/modules/audit";
import { recordExpense } from "@/modules/cashbook";
import { recordAdjustment } from "@/modules/inventory";
import { signOut, validateSessionToken, createSession } from "@/modules/identity";
import { recordCustomerReceipt } from "@/modules/payments";
import { paySupplier, receiveGoods } from "@/modules/purchasing";
import { cancelInvoice, createInvoice, createReturn, getReturnableInvoice, previewBill, previewReturn, type BillInput } from "@/modules/sales";
import { getDb, closeDb, withTransaction } from "@/server/db";
import { indiaDate } from "@/shared/financial-year";

const NAMESPACE = "6f1c3a52-9a7e-4b8e-8f3d-2b1e5c9a0d11"; // same as sample-shop.ts
const sid = (key: string) => uuidv5(key, NAMESPACE);
const key = () => `demo_${randomUUID().replace(/-/g, "")}`;
const rupees = (paise: number) => (paise / 100).toFixed(2);
const P = (sku: string) => sid(`product:${sku}`);
const C = (name: string) => sid(`customer:${name}`);
const S = (name: string) => sid(`supplier:${name}`);

async function main() {
  if (process.env.DEMO_MODE !== "true" || process.env.DEMO_SEED !== "true") throw new Error("Refusing: DEMO_MODE=true and DEMO_SEED=true are both required.");
  if (!process.env.APP_DATABASE_URL) throw new Error("Refusing: APP_DATABASE_URL (the restricted runtime role) is not set.");

  const db = getDb();
  const shop = (await db.execute(sql`select id::text id from shops where settings ->> 'demo' = 'true' limit 1`)).rows[0] as { id: string } | undefined;
  if (!shop) throw new Error("Refusing: no shop marked demo. Run db/seed/sample-shop.ts with DEMO_MODE=true DEMO_SEED=true first.");
  const existing = (await db.execute(sql`select (select count(*) from invoices where shop_id = ${shop.id})::int inv, (select count(*) from audit_log where shop_id = ${shop.id} and action = 'demo.activity_seeded')::int seeded`)).rows[0] as { inv: number; seeded: number };
  if (existing.seeded === 0 && existing.inv > 0) throw new Error("Refusing: this shop has invoices but no demo-activity marker (a half-finished earlier run, or real use). Recreate the demo database instead; see docs/public-demo.md.");
  if (existing.seeded > 0) {
    console.log("demo activity: the demo shop already has trading history; nothing added.");
    return;
  }

  const ownerRow = (await db.execute(sql`select id::text id from users where shop_id = ${shop.id} and role = 'owner' and is_active limit 1`)).rows[0] as { id: string };
  const { token } = await withTransaction((tx) => createSession(tx, { id: ownerRow.id, role: "owner" }, { ttlSeconds: 15 * 60 }));
  const owner = await validateSessionToken(token);
  if (!owner) throw new Error("could not open the seeding session");

  try {
    const today = indiaDate();
    const bill = async (input: Record<string, unknown>, pay: "cash" | "upi" | "card" | null = null, partPaise?: number) => {
      const preview = await previewBill(owner, input as unknown as BillInput);
      const total = preview.totals.totalPaise;
      const payments = pay ? { [pay]: rupees(partPaise ?? total) } : {};
      return createInvoice(owner, { ...input, payments, idempotencyKey: key(), expectedTotalPaise: total, expectedRates: preview.expectedRates } as unknown as BillInput);
    };

    // Goods in from suppliers (what each supplier supplies is already linked by the base seed).
    await receiveGoods(owner, { idempotencyKey: key(), supplierId: S("astral"), supplierBillNo: "AD/26-27/1184", supplierBillDate: today, lines: [{ productId: P("AST-CP-1"), unit: "pc", quantity: "60", cost: "402", gstRateBp: "1800" }, { productId: P("FIN-SC-237"), unit: "pc", quantity: "48", cost: "168", gstRateBp: "1800" }] });
    await receiveGoods(owner, { idempotencyKey: key(), supplierId: S("supreme"), supplierBillNo: "SPJ-7731", supplierBillDate: today, lines: [{ productId: P("SUP-EL-1"), unit: "pc", quantity: "400", cost: "22", gstRateBp: "1800" }, { productId: P("ASH-BV-075"), unit: "pc", quantity: "20", cost: "228", gstRateBp: "1800" }] });

    // Sales: cash, UPI, credit and part-paid, walk-in and account customers.
    const cashSale = await bill({ lines: [{ productId: P("AST-CP-1"), unit: "pc", quantity: "2" }, { productId: P("SUP-EL-1"), unit: "pc", quantity: "6" }] }, "cash");
    await bill({ lines: [{ productId: P("JAQ-PC-CON"), unit: "pc", quantity: "1" }, { productId: P("TEF-12"), unit: "box", quantity: "2" }] }, "upi");
    const creditSale = await bill({ customerId: C("gupta"), lines: [{ productId: P("ULT-50"), unit: "bag", quantity: "40" }, { productId: P("AST-CP-1"), unit: "pc", quantity: "12" }] });
    await bill({ customerId: C("mehta"), lines: [{ productId: P("ASH-BV-075"), unit: "pc", quantity: "6" }, { productId: P("SUP-EL-1"), unit: "pc", quantity: "60" }] }, "cash", 200_000);
    await bill({ customerId: C("verma"), lines: [{ productId: P("HIN-WB-22"), unit: "pc", quantity: "1" }] });
    const mistake = await bill({ lines: [{ productId: P("FIN-SC-237"), unit: "pc", quantity: "3" }] }, "cash");

    // Collections and payments out.
    await recordCustomerReceipt(owner, { idempotencyKey: key(), customerId: C("gupta"), amount: "20000", method: "cash" });
    await recordCustomerReceipt(owner, { idempotencyKey: key(), customerId: C("anil"), amount: "1500", method: "upi" });
    await paySupplier(owner, { idempotencyKey: key(), supplierId: S("astral"), amount: "50000", method: "upi" });

    // Mistakes happen: one bill is cancelled, one is partly returned for a cash refund.
    await cancelInvoice(owner, mistake.id, { reason: "Wrong item billed" });
    const returnable = await getReturnableInvoice(owner, cashSale.id);
    const returnInput = { invoiceId: cashSale.id, lines: [{ invoiceLineId: returnable.lines[0]!.id, baseQty: "1", restock: true }], reason: "Customer changed size", settlement: "cash" };
    const returnPreview = await previewReturn(owner, returnInput);
    await createReturn(owner, { ...returnInput, idempotencyKey: key(), expectedTotalPaise: returnPreview.totalPaise });
    void creditSale;

    // Stock and expenses.
    await recordAdjustment(owner, { idempotencyKey: key(), productId: P("SUP-EL-1"), kind: "damage", unit: "pc", quantity: "4", reason: "Cracked in storage" });
    await recordExpense(owner, { idempotencyKey: key(), businessDate: today, category: "transport", amount: "350", method: "cash" });
    await recordExpense(owner, { idempotencyKey: key(), businessDate: today, category: "tea", amount: "120", method: "cash" });

    await withTransaction(async (tx) => {
      await recordAudit(tx, { shopId: shop.id, userId: owner.userId, role: "owner" }, { action: "demo.activity_seeded", entityType: "shop", entityId: shop.id });
    });
    console.log("demo activity: trading history added through the application services.");
  } finally {
    await signOut(token);
    await closeDb();
  }
}

main().catch((error) => {
  console.error("demo activity failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});

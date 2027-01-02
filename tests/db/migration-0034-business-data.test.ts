import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { accountBalances, activateBusinessAccounts, recordOpeningBalances, trialBalance } from "@/modules/accounting";
import { closeDay, getCashbook, recordExpense } from "@/modules/cashbook";
import { createProduct } from "@/modules/catalog";
import { recordOpeningStock } from "@/modules/inventory";
import { createCustomer } from "@/modules/parties";
import { recordCustomerReceipt } from "@/modules/payments";
import { createPurchaseReturn, createSupplier, getGoodsReceipt, paySupplier } from "@/modules/purchasing";
import { cancelInvoice, createInvoice, previewBill, type BillInput } from "@/modules/sales";
import { shops } from "@/modules/settings/schema";
import { indiaDate } from "@/shared/financial-year";
import { addDays } from "@/shared/report-range";
import { GET as health } from "@/app/api/health/route";
import { createTestShop, signInAs } from "../helpers/factories";
import { receiveGoods } from "../helpers/purchasing";
import { setupTestDatabase } from "../helpers/test-db";

vi.mock("next/server", () => ({ connection: async () => undefined })); // the health route only needs a request scope

/**
 * Migration 0034 over a database holding REPRESENTATIVE business data (disposable, synthetic): shop, owner and staff,
 * sessions, customers, suppliers, products, opening and received stock, cash and credit sales, a customer receipt, a supplier
 * payment, a purchase return, a cancelled invoice with its refund, an expense, a day close, journals and audit history.
 *
 * "The database at the previous release" is produced from a fully migrated database by removing exactly what 0034 adds:
 * its 20 indexes (0034 contains nothing else: asserted below) and its history row. Then the real migrator applies 0034.
 * It does not replace trying 0034 on a copy of a real client database.
 */
const db = setupTestDatabase();
const key = () => `k_${randomUUID().replace(/-/g, "")}`;
const today = indiaDate();
const real = "db/migrations";
const journal = JSON.parse(readFileSync(join(real, "meta/_journal.json"), "utf8")) as { entries: { idx: number; when: number; tag: string }[] };
const last = journal.entries[journal.entries.length - 1]!;
const lastSql = readFileSync(join(real, `${last.tag}.sql`), "utf8");
const indexNames = [...lastSql.matchAll(/CREATE INDEX "([^"]+)"/g)].map((m) => m[1]!);
const scratch = mkdtempSync(join(tmpdir(), "u34b-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

async function rows<T>(query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.owner.execute(query)).rows as T[];
}

/** Count and content hash of every table in the public schema, plus the structure that must not change. */
async function snapshot() {
  const tables = (await rows<{ t: string }>(sql`select tablename t from pg_tables where schemaname = 'public' order by 1`)).map((r) => r.t);
  const data: Record<string, string> = {};
  for (const t of tables) {
    const r = (await db.owner.execute(sql.raw(`select count(*)::int n, coalesce(md5(string_agg(x::text, '|' order by x::text)), '') h from "${t}" x`))).rows[0] as { n: number; h: string };
    data[t] = `${r.n}:${r.h}`;
  }
  const constraints = (await rows<{ h: string; n: number; invalid: number }>(sql`select md5(string_agg(conrelid::regclass::text || conname || pg_get_constraintdef(oid), '|' order by conrelid::regclass::text, conname)) h, count(*)::int n, count(*) filter (where not convalidated)::int invalid from pg_constraint where connamespace = 'public'::regnamespace`))[0]!;
  const totals = (await rows<Record<string, string>>(sql`select
    (select coalesce(sum(debit_paise - credit_paise), 0) from ledger_entries)::text ledger_net,
    (select coalesce(sum(debit_paise), 0) from journal_lines)::text journal_debits,
    (select coalesce(sum(credit_paise), 0) from journal_lines)::text journal_credits,
    (select coalesce(sum(qty_base), 0) from stock_movements)::text stock_qty,
    (select coalesce(sum(total_paise), 0) from invoices)::text invoice_total,
    (select coalesce(sum(amount_paise), 0) from payments)::text payments_total,
    (select count(*) from audit_log)::text audit_rows`))[0]!;
  const orphans = (await rows<{ n: number }>(sql`select count(*)::int n from party_balances pb left join (select party_type, party_id, sum(debit_paise - credit_paise) t from ledger_entries group by 1, 2) l on l.party_type = pb.party_type and l.party_id = pb.party_id where coalesce(l.t, 0) <> pb.balance_paise`))[0]!.n;
  const stockMismatch = (await rows<{ n: number }>(sql`select count(*)::int n from stock_levels sl left join (select product_id, godown_id, sum(qty_base) t from stock_movements group by 1, 2) m on m.product_id = sl.product_id and m.godown_id = sl.godown_id where coalesce(m.t, 0) <> sl.qty_base`))[0]!.n;
  const unbalanced = (await rows<{ n: number }>(sql`select count(*)::int n from (select journal_id from journal_lines group by 1 having sum(debit_paise) <> sum(credit_paise)) x`))[0]!.n;
  const idx = (await rows<{ i: string }>(sql`select indexname i from pg_indexes where schemaname = 'public' order by 1`)).map((r) => r.i);
  return { tables, data, constraints, totals, orphans, stockMismatch, unbalanced, idx };
}

describe("migration 0034 over representative business data", () => {
  it("0034 contains only the twenty CREATE INDEX statements (no data or table change)", () => {
    // Written for 0034 as the newest migration. When a later one is added, re-scope this test (select 0034 by tag and build the
    // previous-release database from the migrations before it); do not silently pass it.
    expect(last.tag.startsWith("0034_"), `the newest migration is ${last.tag}: re-scope this 0034 test before adding a migration after it`).toBe(true);
    expect(indexNames).toHaveLength(20);
    const statements = lastSql.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
    expect(statements).toHaveLength(20);
    for (const s of statements) expect(s.startsWith("CREATE INDEX ")).toBe(true);
  });

  it("preserves every row, relationship, total and constraint; the app works afterwards; an interrupted run changes nothing", async () => {
    // ---- 1. Representative business data through the real application code paths.
    const shop = await createTestShop(db, "Upgrade business shop");
    const owner = (await signInAs(shop.users.owner)).session;
    await signInAs(shop.users.cashier);
    await activateBusinessAccounts(owner, { coverageStartDate: addDays(today, -10) });
    await db.owner.update(shops).set({ openingCashPaise: 500000 }).where(eq(shops.id, shop.shopId));
    await recordOpeningBalances(owner, { inventoryPaise: 0, cashPaise: 500000, bankPaise: 0, upiPaise: 0, cardPaise: 0, chequesPaise: 0, other: [], unvaluedProductIds: [] as string[], receivables: [], payables: [] });
    const { id: productId } = await createProduct(owner, { name: "Upgrade valve", sku: "UPG-1", baseUnit: "pc", hsn: "8481", gstRateBp: "1800", retailPaise: "200", wholesalePaise: "180", costPaise: "" });
    await recordOpeningStock(owner, { idempotencyKey: key(), movementDate: addDays(today, -5), lines: [{ productId, unit: "pc", quantity: "20" }] });
    const { id: customerId } = await createCustomer(owner, { name: "Upgrade Buyer", phone: "9411000077", type: "retail", creditLimit: "100000" });
    const { id: supplierId } = await createSupplier(owner, { name: "Upgrade Vendor", phone: "", gstin: "", paymentTermsDays: "30" });
    const receipt = await receiveGoods(owner, { idempotencyKey: key(), supplierId, supplierBillNo: "UPG-GRN", supplierBillDate: today, lines: [{ productId, unit: "pc", quantity: "30", cost: "100", gstRateBp: "1800" }] });
    const detail = await getGoodsReceipt(owner, receipt.id);
    const bill = async (input: BillInput) => {
      const preview = await previewBill(owner, input);
      return createInvoice(owner, { ...input, idempotencyKey: key(), expectedTotalPaise: preview.totals.totalPaise, expectedRates: preview.expectedRates });
    };
    const cashSale = await bill({ lines: [{ productId, unit: "pc", quantity: "5" }], payments: { cash: "1180" } } as unknown as BillInput);
    await bill({ customerId, lines: [{ productId, unit: "pc", quantity: "4" }], payments: { upi: "300" } } as unknown as BillInput);
    await recordCustomerReceipt(owner, { idempotencyKey: key(), customerId, amount: "200", method: "cash" });
    await paySupplier(owner, { idempotencyKey: key(), supplierId, amount: "1000", method: "cash" });
    await createPurchaseReturn(owner, { idempotencyKey: key(), goodsReceiptId: receipt.id, reason: "Wrong size", settlement: "credit", lines: [{ receiptLineId: detail.lines[0]!.id, quantity: "6" }] });
    await cancelInvoice(owner, cashSale.id, { reason: "Customer left" });
    await recordExpense(owner, { idempotencyKey: key(), businessDate: today, category: "transport", amount: "50", method: "cash" });
    const book = await getCashbook(owner, today);
    await closeDay(owner, { businessDate: today, counted: (book.expectedPaise / 100).toFixed(2) });

    // ---- 2. Put the database back to "previous release": remove only what 0034 adds.
    for (const index of indexNames) await db.owner.execute(sql.raw(`drop index "public"."${index}"`));
    await db.owner.execute(sql`delete from drizzle.__drizzle_migrations where created_at = ${last.when}`);
    const before = await snapshot();
    for (const index of indexNames) expect(before.idx, `${index} absent before`).not.toContain(index);
    const historyBefore = (await rows<{ n: number }>(sql`select count(*)::int n from drizzle.__drizzle_migrations`))[0]!.n;
    expect(historyBefore).toBe(journal.entries.length - 1);
    // Meaningful data in the tables the task lists (otherwise "unchanged" would prove nothing).
    const count = (t: string) => Number(before.data[t]!.split(":")[0]);
    for (const t of ["shops", "users", "sessions", "customers", "suppliers", "products", "stock_movements", "invoices", "payments", "ledger_entries", "journals", "journal_lines", "audit_log", "goods_receipts"]) {
      expect(before.tables, `${t} exists`).toContain(t);
      expect(count(t), `${t} has rows`).toBeGreaterThan(0);
    }
    expect(before.unbalanced).toBe(0);
    expect(before.orphans).toBe(0);
    expect(before.stockMismatch).toBe(0);
    expect(before.constraints.invalid).toBe(0);

    // ---- 3. An interrupted migration (connection killed mid-run) leaves the database exactly as it was.
    const interrupted = join(scratch, "interrupted");
    mkdirSync(join(interrupted, "meta"), { recursive: true });
    for (const entry of journal.entries.slice(0, -1)) cpSync(join(real, `${entry.tag}.sql`), join(interrupted, `${entry.tag}.sql`));
    writeFileSync(join(interrupted, `${last.tag}.sql`), `${lastSql}\n--> statement-breakpoint\nSELECT pg_sleep(60) /* nexora-0034-interrupt-test */;`);
    writeFileSync(join(interrupted, "meta/_journal.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(real, "meta/_journal.json"), "utf8")) }));
    // A dedicated pool for the run that is killed on purpose: its client reports the lost connection, which must not surface as an unhandled error.
    const doomed = new Pool({ connectionString: db.ownerPool.options.connectionString, max: 1 });
    doomed.on("connect", (client) => client.on("error", () => undefined));
    doomed.on("error", () => undefined);
    const running = migrate(drizzle(doomed), { migrationsFolder: interrupted }).then(() => "finished" as const, () => "failed" as const);
    let killed = 0;
    for (let i = 0; i < 300 && killed === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      killed = (await rows<{ k: number }>(sql`select count(pg_terminate_backend(pid))::int k from pg_stat_activity where query like '%nexora-0034-interrupt-test%' and pid <> pg_backend_pid()`))[0]!.k;
    }
    expect(killed, "the migrating session was found and terminated while the last statement ran").toBeGreaterThan(0);
    expect(await running).toBe("failed");
    await doomed.end().catch(() => undefined);
    const afterKill = await snapshot();
    expect(afterKill.idx, "no index of 0034 survived the interrupted run").toEqual(before.idx);
    expect(afterKill.data).toEqual(before.data);
    expect((await rows<{ n: number }>(sql`select count(*)::int n from drizzle.__drizzle_migrations`))[0]!.n).toBe(historyBefore);

    // ---- 4. A failing statement after the indexes rolls the whole run back (single transaction).
    const failing = join(scratch, "failing");
    mkdirSync(join(failing, "meta"), { recursive: true });
    for (const entry of journal.entries.slice(0, -1)) cpSync(join(real, `${entry.tag}.sql`), join(failing, `${entry.tag}.sql`));
    writeFileSync(join(failing, `${last.tag}.sql`), `${lastSql}\n--> statement-breakpoint\nSELECT 1/0;`);
    cpSync(join(real, "meta/_journal.json"), join(failing, "meta/_journal.json"));
    await expect(migrate(drizzle(db.ownerPool), { migrationsFolder: failing })).rejects.toThrow();
    const afterFail = await snapshot();
    expect(afterFail.idx).toEqual(before.idx);
    expect(afterFail.data).toEqual(before.data);

    // ---- 5. The real upgrade.
    await migrate(drizzle(db.ownerPool), { migrationsFolder: real });
    const after = await snapshot();
    expect(after.tables).toEqual(before.tables);
    expect(after.data, "every table: same row count and same content hash").toEqual(before.data);
    expect(after.constraints, "constraints identical and all validated").toEqual(before.constraints);
    expect(after.totals).toEqual(before.totals);
    expect(after.orphans).toBe(0);
    expect(after.stockMismatch).toBe(0);
    expect(after.unbalanced).toBe(0);
    expect(after.idx.filter((i) => !before.idx.includes(i)).sort()).toEqual([...indexNames].sort());
    expect(before.idx.every((i) => after.idx.includes(i)), "no existing index was dropped").toBe(true);
    for (const index of indexNames) {
      const row = (await rows<{ indisvalid: boolean; indisready: boolean }>(sql`select i.indisvalid, i.indisready from pg_index i join pg_class c on c.oid = i.indexrelid where c.relname = ${index}`))[0];
      expect(row, index).toMatchObject({ indisvalid: true, indisready: true });
    }

    // ---- 6. The application runs against the migrated database (as the restricted app role).
    const answer = await (await health()).json();
    expect(answer).toMatchObject({ database: "ok", migrations: "current" });
    expect((await trialBalance(owner, today)).balanced).toBe(true);
    const cash = (await accountBalances(owner)).find((r) => r.systemKey === "cash");
    const cashbook = await getCashbook(owner, today);
    expect(cashbook.closing?.countedCashPaise).toBe((cash?.debitPaise ?? 0) - (cash?.creditPaise ?? 0));
  });
});

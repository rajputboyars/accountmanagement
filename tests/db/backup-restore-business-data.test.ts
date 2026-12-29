import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Pool, type PoolClient } from "pg";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { accountBalances, activateBusinessAccounts, recordOpeningBalances, trialBalance } from "@/modules/accounting";
import { closeDay, getCashbook, recordExpense, reopenDay } from "@/modules/cashbook";
import { createProduct } from "@/modules/catalog";
import { recordOpeningStock } from "@/modules/inventory";
import { createCustomer } from "@/modules/parties";
import { recordCustomerReceipt } from "@/modules/payments";
import { createPurchaseReturn, createSupplier, getGoodsReceipt, paySupplier } from "@/modules/purchasing";
import { cancelInvoice, createInvoice, previewBill, type BillInput } from "@/modules/sales";
import { shops } from "@/modules/settings/schema";
import { closeDb } from "@/server/db";
import { validateSessionToken } from "@/modules/identity";
import { indiaDate } from "@/shared/financial-year";
import { addDays } from "@/shared/report-range";
import { GET as health } from "@/app/api/health/route";
import { createTestShop, signInAs } from "../helpers/factories";
import { receiveGoods } from "../helpers/purchasing";
import { setupTestDatabase } from "../helpers/test-db";

vi.mock("next/server", () => ({ connection: async () => undefined })); // the health route only needs a request scope

/**
 * Backup, restore and "the application runs on the restored copy", with REPRESENTATIVE synthetic business data (shop, staff,
 * sessions, customers, suppliers, stock, cash and credit sales, receipts, supplier payment, purchase return, a cancelled
 * invoice with its refund, an expense, a day close, journals and audit history). The real scripts run in a PostgreSQL tools
 * container. It is a drill on a disposable server: it is NOT a recovery on a second physical machine.
 * Set NEXORA_DRILL_KEEP to a folder to keep the encrypted backup and its passphrase file there (used to restore it into a real
 * container stack by hand); nothing is kept otherwise.
 */
const db = setupTestDatabase();
const pg = inject("pg");
const work = mkdtempSync(join(tmpdir(), "bkb-"));
const scripts = resolve("scripts").replace(/\\/g, "/");
const dockerPath = (p: string) => p.replace(/\\/g, "/");
const passphrase = randomBytes(24).toString("base64");
const ownerUrl = (database: string) => `postgres://nexora_owner:${pg.ownerPassword}@host.docker.internal:${pg.port}/${database}`;
const hostOwnerUrl = (database: string) => `postgres://nexora_owner:${pg.ownerPassword}@${pg.host}:${pg.port}/${database}`;
const key = () => `k_${randomUUID().replace(/-/g, "")}`;
const today = indiaDate();
let image = "";

function sh(script: string, env: Record<string, string> = {}) {
  const args = ["run", "--rm", "--add-host=host.docker.internal:host-gateway", "-v", `${scripts}:/scripts:ro`, "-v", `${dockerPath(work)}:/work`];
  for (const [k, v] of Object.entries(env)) args.push("-e", `${k}=${v}`);
  args.push(image, "bash", "-c", `cp /work/pass /tmp/pp && chmod 600 /tmp/pp && export BACKUP_PASSPHRASE_FILE=/tmp/pp && ${script}; rc=$?; chmod -R a+rwX /work 2>/dev/null; exit $rc`);
  const result = spawnSync("docker", args, { encoding: "utf8", timeout: 240_000 });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

type Queryable = Pool | PoolClient;
async function digest(pool: Queryable): Promise<Record<string, string>> {
  const tables = (await pool.query("select tablename from pg_tables where schemaname = 'public' order by 1")).rows.map((r) => r.tablename as string);
  const out: Record<string, string> = {};
  for (const t of tables) out[t] = (await pool.query(`select count(*) || ':' || coalesce(md5(string_agg(x::text, '|' order by x::text)), '') as d from "${t}" x`)).rows[0].d;
  return out;
}

/** Everything a restore must bring back besides the rows: migration history, triggers (the append-only protections), indexes,
 * constraints (primary, foreign, unique, check) and the current value of every identity sequence. */
async function fingerprint(pool: Queryable) {
  const list = async (text: string) => (await pool.query(text)).rows.map((r) => Object.values(r).join("|"));
  return {
    data: await digest(pool),
    migrations: await list("select count(*) || ':' || coalesce(md5(string_agg(x::text, '|' order by x::text)), '') from drizzle.__drizzle_migrations x"),
    triggers: await list("select tgrelid::regclass::text, tgname, pg_get_triggerdef(oid) from pg_trigger where not tgisinternal order by 1, 2"),
    indexes: await list("select schemaname || '.' || indexname, indexdef from pg_indexes where schemaname in ('public', 'drizzle') order by 1"),
    constraints: await list("select conrelid::regclass::text, conname, contype, pg_get_constraintdef(oid) from pg_constraint where connamespace in ('public'::regnamespace, 'drizzle'::regnamespace) order by 1, 2"),
    sequences: await list("select schemaname || '.' || sequencename, coalesce(last_value::text, 'null') from pg_sequences where schemaname in ('public', 'drizzle') order by 1"),
  };
}
type Fingerprint = Awaited<ReturnType<typeof fingerprint>>;
const identitySequences = ["public.audit_log_id_seq", "public.stock_movements_id_seq", "public.ledger_entries_id_seq", "public.journal_lines_id_seq", "public.journals_seq_seq"];
const sequenceValues = (fp: Fingerprint) => Object.fromEntries(fp.sequences.map((row) => { const [name, value] = row.split("|"); return [name!, value === "null" ? 0 : Number(value)]; })) as Record<string, number>;

const target = `bkb_dst_${randomBytes(4).toString("hex")}`;
let sourceDigest: Record<string, string> = {};
let sourceFingerprint: Fingerprint;
let emptyDatabase = "";
let latest = "";
let ownerToken = "";
let admin: Pool;
let restored: Pool;

beforeAll(async () => {
  const version = Number((await db.ownerPool.query("show server_version_num")).rows[0].server_version_num);
  image = `postgres:${Math.floor(version / 10000)}`;
  if (spawnSync("docker", ["image", "inspect", image], { encoding: "utf8" }).status !== 0) expect(spawnSync("docker", ["pull", image], { encoding: "utf8", timeout: 540_000 }).status).toBe(0);
  writeFileSync(join(work, "pass"), passphrase);
  mkdirSync(join(work, "out"));

  const shop = await createTestShop(db, "Backup business shop");
  const signed = await signInAs(shop.users.owner);
  const owner = signed.session;
  ownerToken = signed.token;
  await signInAs(shop.users.cashier);
  await activateBusinessAccounts(owner, { coverageStartDate: addDays(today, -10) });
  await db.owner.update(shops).set({ openingCashPaise: 500000 }).where(eq(shops.id, shop.shopId));
  await recordOpeningBalances(owner, { inventoryPaise: 0, cashPaise: 500000, bankPaise: 0, upiPaise: 0, cardPaise: 0, chequesPaise: 0, other: [], unvaluedProductIds: [] as string[], receivables: [], payables: [] });
  const { id: productId } = await createProduct(owner, { name: "Drill valve", sku: "DRL-1", baseUnit: "pc", hsn: "8481", gstRateBp: "1800", retailPaise: "200", wholesalePaise: "180", costPaise: "" });
  await recordOpeningStock(owner, { idempotencyKey: key(), movementDate: addDays(today, -5), lines: [{ productId, unit: "pc", quantity: "20" }] });
  const { id: customerId } = await createCustomer(owner, { name: "Drill Buyer", phone: "9411000055", type: "retail", creditLimit: "100000" });
  const { id: supplierId } = await createSupplier(owner, { name: "Drill Vendor", phone: "", gstin: "", paymentTermsDays: "30" });
  const receipt = await receiveGoods(owner, { idempotencyKey: key(), supplierId, supplierBillNo: "DRL-GRN", supplierBillDate: today, lines: [{ productId, unit: "pc", quantity: "30", cost: "100", gstRateBp: "1800" }] });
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
  sourceDigest = await digest(db.ownerPool);
  sourceFingerprint = await fingerprint(db.ownerPool);

  admin = new Pool({ connectionString: hostOwnerUrl("postgres"), max: 1 });
  await admin.query(`CREATE DATABASE ${target}`);
  emptyDatabase = `bkb_empty_${randomBytes(4).toString("hex")}`;
  await admin.query(`CREATE DATABASE ${emptyDatabase}`);
  restored = new Pool({ connectionString: hostOwnerUrl(target), max: 2 });
}, 600_000);

afterAll(async () => {
  await restored?.end();
  await admin?.query(`DROP DATABASE IF EXISTS ${target}`).catch(() => undefined);
  if (emptyDatabase) await admin?.query(`DROP DATABASE IF EXISTS ${emptyDatabase}`).catch(() => undefined);
  await admin?.end();
  if (image) spawnSync("docker", ["run", "--rm", "-v", `${dockerPath(work)}:/work`, image, "bash", "-c", "rm -rf /work/*"], { timeout: 60_000 });
  rmSync(work, { recursive: true, force: true });
});

describe("backup and restore drill with representative business data", () => {
  it("backs up, restores into a separate database, and leaves the source untouched", async () => {
    expect(Object.entries(sourceDigest).filter(([, v]) => !v.startsWith("0:")).length, "many tables hold data").toBeGreaterThan(15);
    const run = sh(`bash /scripts/backup.sh /work/out`, { DATABASE_MIGRATION_URL: ownerUrl(db.name) });
    expect(run.code, run.out).toBe(0);
    latest = readdirSync(join(work, "out")).find((f) => f.endsWith(".dump.gpg"))!;
    expect(run.out).not.toContain(pg.ownerPassword);
    expect(sh(`bash /scripts/verify-backup.sh /work/out/${latest}`).code).toBe(0);

    if (process.env.NEXORA_DRILL_KEEP) {
      mkdirSync(process.env.NEXORA_DRILL_KEEP, { recursive: true });
      for (const f of readdirSync(join(work, "out"))) cpSync(join(work, "out", f), join(process.env.NEXORA_DRILL_KEEP, f));
      writeFileSync(join(process.env.NEXORA_DRILL_KEEP, "passphrase.txt"), passphrase);
    }

    const restore = sh(`bash /scripts/restore.sh /work/out/${latest}`, { DATABASE_MIGRATION_URL: ownerUrl(target) });
    expect(restore.code, restore.out).toBe(0);
    expect(await digest(restored), "every table of the restore equals the source").toEqual(sourceDigest);
    expect(await digest(db.ownerPool), "restoring did not alter the original database").toEqual(sourceDigest);
    // Not only the rows: the whole structure that protects them.
    const restoredFingerprint = await fingerprint(restored);
    expect(restoredFingerprint.migrations, "migration history identical").toEqual(sourceFingerprint.migrations);
    expect(restoredFingerprint.triggers, "every trigger restored").toEqual(sourceFingerprint.triggers);
    expect(restoredFingerprint.indexes, "every index restored").toEqual(sourceFingerprint.indexes);
    expect(restoredFingerprint.constraints, "every constraint restored").toEqual(sourceFingerprint.constraints);
    expect(restoredFingerprint.sequences, "every identity sequence at the same value").toEqual(sourceFingerprint.sequences);
    // Guard the guard: the source must really contain what is being compared (an empty list would make "equal" meaningless).
    const triggerNames = sourceFingerprint.triggers.map((row) => row.split("|")[1]);
    for (const name of ["ledger_entries_append_only", "ledger_entries_no_truncate", "stock_movements_append_only", "audit_log_append_only"]) expect(triggerNames, name).toContain(name);
    expect(sourceFingerprint.indexes.some((row) => row.includes("journal_lines_account_id_idx")), "0034 index present").toBe(true);
    expect(sourceFingerprint.constraints.filter((row) => row.split("|")[2] === "f").length, "foreign keys present").toBeGreaterThan(40);
    expect(sourceFingerprint.constraints.filter((row) => row.split("|")[2] === "p").length, "primary keys present").toBeGreaterThan(40);
    const values = sequenceValues(sourceFingerprint);
    for (const name of identitySequences) expect(values[name], `${name} has been used`).toBeGreaterThan(0);
    const check = sh(`psql "$U" -v ON_ERROR_STOP=1 -q -f /scripts/verify-restore.sql 2>&1`, { U: ownerUrl(target) });
    expect(check.out).toMatch(/RESTORE CHECK PASSED/);
  }, 400_000);

  it("an incomplete, altered or empty restore cannot pass the same comparison", async () => {
    const client = await restored.connect();
    const mutate = async (statement: string) => {
      await client.query("begin");
      try {
        await client.query(statement);
        return await fingerprint(client);
      } finally {
        await client.query("rollback");
      }
    };
    try {
      const missing = await mutate("delete from sessions where id = (select id from sessions limit 1)");
      expect(missing.data.sessions, "a missing row is detected").not.toBe(sourceFingerprint.data.sessions);
      const altered = await mutate("update products set name = name || ' (altered)'");
      expect(altered.data.products, "an altered row is detected").not.toBe(sourceFingerprint.data.products);
      const noTrigger = await mutate("drop trigger audit_log_append_only on audit_log");
      expect(noTrigger.triggers, "a missing append-only trigger is detected").not.toEqual(sourceFingerprint.triggers);
      const noIndex = await mutate("drop index journal_lines_account_id_idx");
      expect(noIndex.indexes, "a missing index is detected").not.toEqual(sourceFingerprint.indexes);
      const noConstraint = await mutate("alter table invoices drop constraint " + (sourceFingerprint.constraints.find((row) => row.startsWith("invoices|") && row.split("|")[2] === "p")!.split("|")[1]) + " cascade");
      expect(noConstraint.constraints, "a missing primary key is detected").not.toEqual(sourceFingerprint.constraints);
      // A sequence change is not transactional, so this probe puts the value back itself.
      const original = sequenceValues(sourceFingerprint)["public.ledger_entries_id_seq"]!;
      await client.query("select setval('ledger_entries_id_seq', 1, false)");
      try {
        expect((await fingerprint(client)).sequences, "a reset identity sequence is detected").not.toEqual(sourceFingerprint.sequences);
      } finally {
        await client.query("select setval('ledger_entries_id_seq', $1, true)", [original]);
      }
    } finally {
      client.release();
    }
    expect(await fingerprint(restored), "the probes were rolled back: the restored copy is unchanged").toEqual(sourceFingerprint);

    // An empty database (nothing restored) matches nothing and fails the reconciliation script.
    const empty = new Pool({ connectionString: hostOwnerUrl(emptyDatabase), max: 1 });
    try {
      expect(await digest(empty)).not.toEqual(sourceDigest);
    } finally {
      await empty.end();
    }
    const check = sh(`psql "$U" -v ON_ERROR_STOP=1 -q -f /scripts/verify-restore.sql 2>&1`, { U: ownerUrl(emptyDatabase) });
    expect(check.code, check.out).not.toBe(0);
    expect(check.out).not.toMatch(/RESTORE CHECK PASSED/);
  }, 120_000);

  it("the application runs on the restored copy: health, sign-in session, books and cashbook agree", async () => {
    const grants = spawnSync(process.execPath, ["scripts/apply-app-grants.mjs"], { encoding: "utf8", env: { ...process.env, DATABASE_MIGRATION_URL: hostOwnerUrl(target) } });
    expect(grants.status, grants.stdout + grants.stderr).toBe(0);
    await closeDb(); // point the application at the restored database, as the restricted app role
    process.env.APP_DATABASE_URL = `postgres://nexora_app:${pg.appPassword}@${pg.host}:${pg.port}/${target}`;
    expect(await (await health()).json()).toMatchObject({ database: "ok", migrations: "current" });
    const session = await validateSessionToken(ownerToken); // the original owner session still validates on the restored copy
    expect(session?.role).toBe("owner");
    expect((await trialBalance(session!, today)).balanced).toBe(true);
    const cash = (await accountBalances(session!)).find((r) => r.systemKey === "cash");
    const cashbook = await getCashbook(session!, today);
    expect(cashbook.closing?.status).toBe("closed");
    expect(cashbook.closing?.countedCashPaise).toBe((cash?.debitPaise ?? 0) - (cash?.creditPaise ?? 0));

    // The closed day is still closed after the restore (the day lock state came back with the data).
    await expect(recordExpense(session!, { idempotencyKey: key(), businessDate: today, category: "transport", amount: "10", method: "cash" })).rejects.toThrow(/closed/i);

    // The application role can WRITE: reopen the day (audit), then a credit sale (invoice, ledger, stock, journals, audit, numbering).
    const seqBefore = sequenceValues(await fingerprint(restored));
    const maxBefore = Number((await restored.query("select max(id)::text as m from ledger_entries")).rows[0].m);
    await reopenDay(session!, today, { reason: "Restore drill: recount" });
    const productId = (await restored.query("select id from products where sku = 'DRL-1'")).rows[0].id as string;
    const customerId = (await restored.query("select id from customers where name = 'Drill Buyer'")).rows[0].id as string;
    const input = { customerId, lines: [{ productId, unit: "pc", quantity: "2" }], payments: { cash: "100" } } as unknown as BillInput;
    const preview = await previewBill(session!, input);
    const sale = await createInvoice(session!, { ...input, idempotencyKey: key(), expectedTotalPaise: preview.totals.totalPaise, expectedRates: preview.expectedRates });
    expect(sale.id).toBeTruthy();
    const numbers = (await restored.query("select count(*)::int n, count(distinct (shop_id, number))::int d from invoices")).rows[0];
    expect(numbers.n, "invoice numbers stay unique after the restore").toBe(numbers.d);
    const seqAfter = sequenceValues(await fingerprint(restored));
    for (const name of identitySequences) expect(seqAfter[name]!, `${name} advanced and produced no duplicate`).toBeGreaterThan(seqBefore[name]!);
    expect(Number((await restored.query("select min(id)::text as m from ledger_entries where id > $1", [maxBefore])).rows[0].m), "new ledger ids continue after the restored ones").toBeGreaterThan(maxBefore);
    expect(Number((await restored.query("select count(*) - count(distinct id) as dup from stock_movements")).rows[0].dup)).toBe(0);
    const books = await trialBalance(session!, today);
    expect(books.balanced, "the books still balance after a post-restore sale").toBe(true);

    // Append-only protections still work on the restored copy: by trigger for the owner, by privilege for the application role.
    const frozen = await digest(restored);
    const app = new Pool({ connectionString: process.env.APP_DATABASE_URL, max: 1 });
    try {
      await expect(app.query("update ledger_entries set debit_paise = debit_paise + 1")).rejects.toThrow();
      await expect(app.query("delete from audit_log")).rejects.toThrow();
    } finally {
      await app.end();
    }
    await expect(restored.query("update ledger_entries set debit_paise = debit_paise + 1")).rejects.toThrow();
    await expect(restored.query("delete from stock_movements")).rejects.toThrow();
    await expect(restored.query("delete from audit_log")).rejects.toThrow();
    await expect(restored.query("truncate ledger_entries")).rejects.toThrow();
    expect(await digest(restored), "the refused attempts changed nothing").toEqual(frozen);
    await closeDb();
  }, 300_000);
});

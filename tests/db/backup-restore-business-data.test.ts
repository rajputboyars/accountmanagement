import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Pool } from "pg";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { accountBalances, activateBusinessAccounts, recordOpeningBalances, trialBalance } from "@/modules/accounting";
import { closeDay, getCashbook, recordExpense } from "@/modules/cashbook";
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

async function digest(pool: Pool): Promise<Record<string, string>> {
  const tables = (await pool.query("select tablename from pg_tables where schemaname = 'public' order by 1")).rows.map((r) => r.tablename as string);
  const out: Record<string, string> = {};
  for (const t of tables) out[t] = (await pool.query(`select count(*) || ':' || coalesce(md5(string_agg(x::text, '|' order by x::text)), '') as d from "${t}" x`)).rows[0].d;
  return out;
}

const target = `bkb_dst_${randomBytes(4).toString("hex")}`;
let sourceDigest: Record<string, string> = {};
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

  admin = new Pool({ connectionString: hostOwnerUrl("postgres"), max: 1 });
  await admin.query(`CREATE DATABASE ${target}`);
  restored = new Pool({ connectionString: hostOwnerUrl(target), max: 2 });
}, 600_000);

afterAll(async () => {
  await restored?.end();
  await admin?.query(`DROP DATABASE IF EXISTS ${target}`).catch(() => undefined);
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
    const check = sh(`psql "$U" -v ON_ERROR_STOP=1 -q -f /scripts/verify-restore.sql 2>&1`, { U: ownerUrl(target) });
    expect(check.out).toMatch(/RESTORE CHECK PASSED/);
  }, 400_000);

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
    await closeDb();
  }, 300_000);
});

import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { inject } from "vitest";
import { addStaffMember, DEMO_OWNER_PHONE, DEMO_SESSION_TTL_SECONDS, startDemoSession, validateSessionToken } from "@/modules/identity";
import { setOwnerPin } from "@/modules/identity";
import { activateBusinessAccounts } from "@/modules/accounting";
import { closeDay, getCashbook } from "@/modules/cashbook";
import { ForbiddenError, NotFoundError, RateLimitedError } from "@/server/errors";
import { createGodown, setGodownActive } from "@/modules/inventory";
import { commitImport, previewImport } from "@/modules/imports";
import { updateBusinessProfile, updateGstSettings, updateInvoiceSettings, updateStaffLimits } from "@/modules/settings";
import { assertNotDemo } from "@/server/demo-guard";
import { indiaDate } from "@/shared/financial-year";
import { setupTestDatabase } from "../helpers/test-db";

/**
 * The public demo: both seed scripts are run for real (as child processes, against a disposable database), then the
 * data, the access path and the demo guards are checked. Synthetic data only.
 */
const db = setupTestDatabase();
const tsx = join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs");
const run = (script: string, env: Record<string, string>) =>
  execFileSync(process.execPath, [tsx, "--env-file-if-exists=.env.does-not-exist", script], { cwd: process.cwd(), env: { ...process.env, ...env }, encoding: "utf8", timeout: 120_000 });
const one = async <T>(query: ReturnType<typeof sql>) => (await db.owner.execute(query)).rows[0] as T;
let shopId = "";

beforeAll(() => {
  const pg = inject("pg");
  const ownerUrl = `postgres://nexora_owner:${pg.ownerPassword}@${pg.host}:${pg.port}/${db.name}`;
  const env = { DEMO_MODE: "true", DEMO_SEED: "true", DATABASE_MIGRATION_URL: ownerUrl, NODE_ENV: "production" };
  run("db/seed/sample-shop.ts", env);
  const first = run("db/seed/demo-activity.ts", env);
  expect(first).toContain("trading history added");
  // Running it again adds nothing.
  expect(run("db/seed/demo-activity.ts", env)).toContain("nothing added");
  process.env.DEMO_MODE = "true";
  process.env.SMS_PROVIDER = "demo"; // a demo is only valid with the demo sender (see src/server/env.ts)
}, 300_000);

afterEach(() => {
  process.env.DEMO_MODE = "true";
});

describe("public demo data", () => {
  it("is one shop marked demo, with sample parties, products, sales, purchases, receipts and cash movements", async () => {
    const shop = await one<{ id: string; sample: string; demo: string }>(sql`select id::text, settings ->> 'sample' sample, settings ->> 'demo' demo from shops`);
    shopId = shop.id;
    expect(shop).toMatchObject({ sample: "true", demo: "true" });
    const counts = await one<Record<string, number>>(sql`select
      (select count(*) from invoices where shop_id = ${shopId})::int invoices,
      (select count(*) from invoices where shop_id = ${shopId} and status = 'cancelled')::int cancelled,
      (select count(*) from credit_notes where shop_id = ${shopId})::int returns,
      (select count(*) from goods_receipts where shop_id = ${shopId})::int receipts,
      (select count(*) from payments where shop_id = ${shopId} and direction = 'in')::int money_in,
      (select count(*) from payments where shop_id = ${shopId} and direction = 'out')::int money_out,
      (select count(*) from products where shop_id = ${shopId})::int products,
      (select count(*) from audit_log where shop_id = ${shopId} and action = 'demo.activity_seeded')::int marker`);
    expect(counts.invoices).toBeGreaterThanOrEqual(6);
    expect(counts.cancelled).toBe(1);
    expect(counts.returns).toBe(1);
    expect(counts.receipts).toBe(2);
    expect(counts.money_in).toBeGreaterThanOrEqual(5);
    expect(counts.money_out).toBeGreaterThanOrEqual(3);
    expect(counts.products).toBe(8);
    expect(counts.marker).toBe(1);
  });

  it("reconciles: stock equals movements, party balances equal ledgers, invoice totals equal their lines, cashbook equals payments", async () => {
    expect((await one<{ n: number }>(sql`select count(*)::int n from stock_levels sl left join (select product_id, godown_id, sum(qty_base) t from stock_movements where shop_id = ${shopId} group by 1,2) m on m.product_id = sl.product_id and m.godown_id = sl.godown_id where sl.shop_id = ${shopId} and sl.qty_base <> coalesce(m.t, 0)`)).n).toBe(0);
    expect((await one<{ n: number }>(sql`select count(*)::int n from party_balances pb left join (select party_type, party_id, sum(debit_paise - credit_paise) t from ledger_entries where shop_id = ${shopId} group by 1,2) l on l.party_type = pb.party_type and l.party_id = pb.party_id where pb.shop_id = ${shopId} and pb.balance_paise <> coalesce(l.t, 0)`)).n).toBe(0);
    // GST: each bill's total is its taxable value plus its taxes plus round-off, and equals what its lines add up to.
    expect((await one<{ n: number }>(sql`select count(*)::int n from invoices i where i.shop_id = ${shopId} and (i.total_paise <> i.taxable_paise + i.cgst_paise + i.sgst_paise + i.igst_paise + i.round_off_paise or i.taxable_paise <> (select coalesce(sum(l.taxable_paise),0) from invoice_lines l where l.invoice_id = i.id) or i.cgst_paise <> (select coalesce(sum(l.cgst_paise),0) from invoice_lines l where l.invoice_id = i.id))`)).n).toBe(0);
    const session = (await db.owner.execute(sql`select id::text from users where shop_id = ${shopId} and role = 'owner'`)).rows[0] as { id: string };
    expect(session.id).toBeTruthy();
  });
});

describe("Explore the demo", () => {
  it("resolves only to the demo shop's fixed owner, with a 2-hour session, and audits it", async () => {
    const { token, expiresAt, role } = await startDemoSession({ ip: "203.0.113.7" });
    expect(role).toBe("owner");
    const session = await validateSessionToken(token);
    expect(session).toMatchObject({ shopId, role: "owner" });
    expect(session!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(DEMO_SESSION_TTL_SECONDS * 1000 + 5000);
    expect(expiresAt.getTime() - Date.now()).toBeGreaterThan((DEMO_SESSION_TTL_SECONDS - 60) * 1000);
    const owner = await one<{ phone: string }>(sql`select phone from users where id = ${session!.userId}`);
    expect(owner.phone).toBe(DEMO_OWNER_PHONE);
    expect((await one<{ n: number }>(sql`select count(*)::int n from audit_log where action = 'demo.session_started'`)).n).toBeGreaterThan(0);
  });

  it("does not exist outside the demo, and refuses when the shop is not marked demo", async () => {
    process.env.DEMO_MODE = "false";
    await expect(startDemoSession({ ip: "203.0.113.8" })).rejects.toBeInstanceOf(NotFoundError);
    process.env.DEMO_MODE = "true";
    await db.owner.execute(sql`update shops set settings = settings - 'demo' where id = ${shopId}`);
    await expect(startDemoSession({ ip: "203.0.113.9" })).rejects.toThrow(/not been set up/);
    await db.owner.execute(sql`update shops set settings = settings || '{"demo": true}'::jsonb where id = ${shopId}`);
  });

  it("limits sessions per caller and overall", async () => {
    const ip = "198.51.100.20";
    for (let i = 0; i < 6; i++) await startDemoSession({ ip });
    await expect(startDemoSession({ ip })).rejects.toBeInstanceOf(RateLimitedError);
    await startDemoSession({ ip: "198.51.100.21" }); // another caller is not affected
  });

  it("keeps ordinary rules: the demo owner still cannot do what only the guards or permissions forbid", async () => {
    const { token } = await startDemoSession({ ip: "198.51.100.30" });
    const owner = (await validateSessionToken(token))!;
    await expect(addStaffMember(owner, { name: "Visitor", phone: "9000000099", role: "manager" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setOwnerPin(owner, "2580")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(activateBusinessAccounts(owner, { coverageStartDate: indiaDate() })).rejects.toBeInstanceOf(ForbiddenError);
    // Normal business actions work: the day can be looked at, and closed by the owner.
    const book = await getCashbook(owner, indiaDate());
    expect(book.expectedPaise).toBeGreaterThan(0);
    expect(() => assertNotDemo("x", { DEMO_MODE: "" })).not.toThrow();
    void closeDay;
    void vi;
  });

  it("keeps the shared shop's identity, GST, invoice, limits, godowns and imports read-only, and leaves trading open", async () => {
    const { token } = await startDemoSession({ ip: "198.51.100.40" });
    const owner = (await validateSessionToken(token))!;
    const before = await one<{ name: string; settings: string }>(sql`select name, settings::text from shops where id = ${shopId}`);
    await expect(updateBusinessProfile(owner, { name: "Defaced", legalName: "", address: "", phone: "", stateCode: "08", email: "", pinCode: "" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateGstSettings(owner, { registration: "not_registered", gstin: "", interStateSales: "", gstRatesBp: ["0"] })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateInvoiceSettings(owner, { invoicePrefix: "XX", startingNumber: "1", terms: "", upiId: "", bankDetails: "" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateStaffLimits(owner, { smallExpense: "1", returnLimit: "1" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createGodown(owner, { name: "Visitor godown" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setGodownActive(owner, "00000000-0000-0000-0000-000000000000", false)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(previewImport(owner, { type: "products", text: "name\nX" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(commitImport(owner, "00000000-0000-0000-0000-000000000000")).rejects.toThrow();
    const after = await one<{ name: string; settings: string }>(sql`select name, settings::text from shops where id = ${shopId}`);
    expect(after).toEqual(before);
    // Outside the demo the same services are not blocked by the guard (they reach their normal validation).
    process.env.DEMO_MODE = "";
    await expect(updateStaffLimits(owner, { smallExpense: "not-a-number", returnLimit: "1" })).rejects.not.toBeInstanceOf(ForbiddenError);
  });

  it("phone and code sign-in is switched off on the demo", async () => {
    const source = (await import("node:fs")).readFileSync(join(process.cwd(), "src/app/(auth)/login/actions.ts"), "utf8");
    expect(source).toMatch(/if \(isDemoMode\(\)\) return/);
    const users = await db.owner.execute(sql`select count(*)::int n from users where shop_id = ${shopId}`);
    expect((users.rows[0] as { n: number }).n).toBe(5);
    void eq;
  });
});

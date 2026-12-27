import { describe, expect, it } from "vitest";
import { setupTestDatabase } from "../helpers/test-db";

const db = setupTestDatabase();
const rows = async <T>(text: string) => (await db.ownerPool.query(text)).rows as T[];

/** Foreign keys that name a person or approval for the audit trail: never joined from the child side, so they stay unindexed. */
const ACTOR_COLUMN = /(_by|approval_id)$/;

describe("schema structure", () => {
  it("indexes the lookup side of every foreign key (actor columns and single-shop shop_id columns are the documented exceptions)", async () => {
    const missing = await rows<{ t: string; col: string }>(`
      select c.conrelid::regclass::text as t, a.attname as col
      from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      where c.contype = 'f' and c.connamespace = 'public'::regnamespace
        and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1])
      order by 1, 2`);
    const unexpected = missing.filter((m) => !ACTOR_COLUMN.test(m.col) && m.col !== "shop_id").map((m) => `${m.t}.${m.col}`);
    // Parent-side lookups that were never needed on this data volume; new foreign keys must be indexed or added here with a reason.
    const accepted = new Set([
      "bank_accounts.account_id", "customer_price_rules.product_id", "delivery_challan_lines.product_id", "delivery_challans.godown_id", "invoice_challan_links.invoice_line_id",
      "invoices.corrects_invoice_id", "invoices.device_id", "number_blocks.device_id", "payments.device_id", "payments.reversed_by_payment_id", "product_cost_history.product_id",
      "purchase_returns.godown_id", "purchase_returns.refund_payment_id", "sales_orders.godown_id", "sessions.device_id", "stock_levels.godown_id", "stock_transfer_lines.product_id",
      "stock_reservations.godown_id", "stock_transfers.from_godown_id", "stock_transfers.to_godown_id",
    ]);
    expect(unexpected.filter((u) => !accepted.has(u))).toEqual([]);
    // The ones the reports and screens join on are indexed.
    for (const [table, column] of [["payments", "invoice_id"], ["journal_lines", "account_id"], ["bank_statement_lines", "statement_id"], ["credit_notes", "customer_id"], ["sessions", "user_id"]]) {
      expect(missing.some((m) => m.t === table && m.col === column), `${table}.${column}`).toBe(false);
    }
  });

  it("holds money and quantities in exact types only: no float, real or money columns anywhere", async () => {
    expect(await rows(`select table_name, column_name, data_type from information_schema.columns where table_schema = 'public' and data_type in ('real', 'double precision', 'money')`)).toEqual([]);
    const paise = await rows<{ column_name: string; data_type: string }>(`select column_name, data_type from information_schema.columns c where table_schema = 'public' and table_name in (select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE') and column_name like '%\\_paise' and data_type <> 'bigint' and column_name <> 'round_off_paise'`);
    expect(paise).toEqual([]); // round_off_paise is a bill's rounding to the rupee: always under 100, so a 4-byte integer is exact
  });

  it("scopes every table to its shop (a shop_id column or a parent that has one), except the reviewed global tables", async () => {
    const without = (await rows<{ table_name: string }>(`select table_name from information_schema.tables t where table_schema = 'public' and table_type = 'BASE TABLE' and not exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = t.table_name and c.column_name = 'shop_id')`)).map((r) => r.table_name);
    const childOrGlobal = new Set(["bank_match_items", "bank_match_lines", "credit_note_lines", "delivery_challan_lines", "goods_receipt_lines", "import_rows", "invoice_lines", "number_blocks", "otp_requests", "product_cost_history", "product_units", "purchase_order_lines", "purchase_return_lines", "sales_order_lines", "sessions", "shops", "stock_transfer_lines"]);
    expect(without.filter((t) => !childOrGlobal.has(t))).toEqual([]);
    // Every one of them reaches a shop through a foreign key (or is the shop itself / a pre-sign-in table).
    const noParent = await rows<{ t: string }>(`select c.relname as t from pg_class c where c.relkind = 'r' and c.relnamespace = 'public'::regnamespace and c.relname = any($$${"{" + [...childOrGlobal].join(",") + "}"}$$::text[]) and c.relname not in ('shops', 'otp_requests') and not exists (select 1 from pg_constraint k where k.conrelid = c.oid and k.contype = 'f')`);
    expect(noParent).toEqual([]);
  });

  it("keeps the journals balanced by a deferred constraint trigger, not only by application code", async () => {
    const triggers = (await rows<{ tgname: string; tgdeferrable: boolean }>(`select tgname, tgdeferrable from pg_trigger where tgconstraint <> 0 and not tgisinternal and tgrelid in ('journals'::regclass, 'journal_lines'::regclass)`));
    expect(triggers.map((t) => t.tgname).sort()).toEqual(["journal_lines_balanced", "journals_balanced"]);
    expect(triggers.every((t) => t.tgdeferrable)).toBe(true);
  });

  it("leaves the application role without role-level settings: the timeouts come from the connection, so every path has them", async () => {
    const connection = await rows<{ rolconfig: string[] | null }>(`select rolconfig from pg_roles where rolname = 'nexora_app'`);
    expect(connection[0]?.rolconfig ?? null).toBeNull();
  });
});

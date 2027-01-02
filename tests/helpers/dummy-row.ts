import type { Pool } from "pg";
import { NOTIFICATION_KINDS } from "@/modules/identity/schema";

/** Valid values for columns whose CHECK constraints reject the generic placeholder values. */
const OVERRIDES: Record<string, Record<string, string>> = {
  ledger_entries: { debit_paise: "1", credit_paise: "0", kind: "'invoice'", party_type: "'customer'" },
  stock_movements: { qty_base: "1", kind: "'opening'" },
  journal_lines: { debit_paise: "1", credit_paise: "0" },
  purchase_returns: { settlement: "'credit'", taxable_paise: "1", gst_paise: "0", total_paise: "1" },
  party_balances: { party_type: "'customer'" },
  notification_preferences: { kind: `'${NOTIFICATION_KINDS[0]}'` },
  user_guidance: { kind: "'tip'", status: "'done'", step: "0" },
};

/**
 * Inserts one placeholder row as the schema owner with foreign-key triggers off (the test owner is a
 * superuser), so privilege and trigger tests can act on a REAL row without building a whole shop.
 * Returns the stored row.
 */
export async function insertDummyRow(ownerPool: Pool, table: string, extra: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const columns = (
    await ownerPool.query<{ column_name: string; data_type: string; udt_name: string; is_nullable: string; column_default: string | null; is_identity: string }>(
      "select column_name, data_type, udt_name, is_nullable, column_default, is_identity from information_schema.columns where table_schema = 'public' and table_name = $1",
      [table],
    )
  ).rows;
  const values = new Map<string, string>();
  for (const column of columns) {
    if (column.is_nullable === "YES" || column.column_default || column.is_identity === "YES") continue;
    const type = column.data_type;
    values.set(
      column.column_name,
      type === "uuid" ? "gen_random_uuid()"
      : /char|text/.test(type) ? "'x'"
      : /int|numeric|double|real/.test(type) ? "1"
      : type === "boolean" ? "false"
      : /timestamp/.test(type) ? "now()"
      : type === "date" ? "current_date"
      : /json/.test(type) ? "'{}'::jsonb"
      : type === "ARRAY" ? "'{}'"
      : `(select enumlabel from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = '${column.udt_name}' order by enumsortorder limit 1)::${column.udt_name}`,
    );
  }
  for (const [name, value] of Object.entries({ ...OVERRIDES[table], ...extra })) values.set(name, value);
  const names = [...values.keys()].map((name) => `"${name}"`);
  const client = await ownerPool.connect();
  try {
    await client.query("begin");
    await client.query("set local session_replication_role = replica");
    const result = names.length
      ? await client.query(`insert into "${table}" (${names.join(", ")}) values (${[...values.values()].join(", ")}) returning *`)
      : await client.query(`insert into "${table}" default values returning *`);
    await client.query("commit");
    return result.rows[0] as Record<string, unknown>;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

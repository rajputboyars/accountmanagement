// Applies db/ops/app-grants.sql as the schema OWNER and verifies the result. Run after migrations
// (`npm run db:migrate` does both). Needs DATABASE_MIGRATION_URL; never falls back to another
// connection, never prints the connection string, never creates or alters roles.
import { readFileSync } from "node:fs";
import pg from "pg";

const url = process.env.DATABASE_MIGRATION_URL ?? "";
if (!url) {
  console.error("[grants] DATABASE_MIGRATION_URL is not set. Refusing to run (no fallback to any other connection).");
  process.exit(1);
}
let host;
let user;
try {
  const parsed = new URL(url);
  host = parsed.hostname;
  user = decodeURIComponent(parsed.username);
} catch {
  console.error("[grants] DATABASE_MIGRATION_URL is not a valid URL.");
  process.exit(1);
}
if (user === "nexora_app") {
  console.error("[grants] DATABASE_MIGRATION_URL uses the application role. The grants must be applied by the schema owner.");
  process.exit(1);
}

const sql = readFileSync(new URL("../db/ops/app-grants.sql", import.meta.url), "utf8");
const client = new pg.Client({ connectionString: url, application_name: "nexora-grants" });
await client.connect();
try {
  const role = await client.query("select rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication from pg_roles where rolname = 'nexora_app'");
  if (role.rowCount === 0) {
    console.error("[grants] The nexora_app role does not exist. Create it once, out of band (LOGIN with a password, no other attributes), then re-run.");
    process.exit(1);
  }
  if (Object.values(role.rows[0]).some(Boolean)) {
    console.error("[grants] nexora_app has a privileged attribute (superuser, createrole, createdb, bypassrls or replication). Refusing.");
    process.exit(1);
  }
  const members = await client.query("select count(*)::int as n from pg_auth_members where member = (select oid from pg_roles where rolname = 'nexora_app')");
  if (members.rows[0].n > 0) {
    console.error("[grants] nexora_app is a member of another role. Refusing; the app role must have no memberships.");
    process.exit(1);
  }
  console.log(`[grants] Applying db/ops/app-grants.sql on ${host}…`);
  await client.query("begin");
  await client.query(sql);
  // Post-conditions: the properties the application's safety depends on.
  const checks = await client.query(`select
      has_table_privilege('nexora_app', 'public.ledger_entries', 'UPDATE') as ledger_update,
      has_table_privilege('nexora_app', 'public.audit_log', 'DELETE') as audit_delete,
      has_table_privilege('nexora_app', 'public.users', 'TRUNCATE') as truncate_users,
      has_table_privilege('nexora_app', 'public.users', 'TRIGGER') as trigger_users,
      has_schema_privilege('nexora_app', 'public', 'CREATE') as create_public,
      has_column_privilege('nexora_app', 'public.delivery_challan_lines', 'id', 'UPDATE') as challan_id_update,
      has_table_privilege('nexora_app', 'public.delivery_challan_lines', 'UPDATE') as challan_table_update,
      has_table_privilege('nexora_app', 'public.party_balances', 'UPDATE') as upsert_update,
      has_table_privilege('nexora_app', 'drizzle.__drizzle_migrations', 'SELECT') as health_select`);
  const c = checks.rows[0];
  const bad = [];
  if (c.ledger_update || c.audit_delete || c.truncate_users || c.trigger_users || c.create_public) bad.push("app role holds a privilege it must not have");
  if (!c.challan_id_update || c.challan_table_update) bad.push("delivery_challan_lines column grant is wrong");
  if (!c.upsert_update || !c.health_select) bad.push("a required privilege is missing");
  if (bad.length) {
    await client.query("rollback");
    console.error(`[grants] Post-condition check failed (${bad.join("; ")}). Nothing was applied.`);
    process.exit(1);
  }
  await client.query("commit");
  console.log("[grants] Grants applied and verified.");
} catch (error) {
  await client.query("rollback").catch(() => {});
  console.error(`[grants] Failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
} finally {
  await client.end();
}

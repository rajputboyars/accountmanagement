// Production go/no-go check. READ-ONLY: it runs SELECTs only, creates and changes nothing, and fails closed
// (any unexpected result, missing setting or connection error is a FAIL and exit code 1).
//
// It never prints a connection string, host, password, token or URL. Output is check names and PASS/FAIL only.
// Connection errors are reduced to their short error code.
//
// Run it from a trusted machine (not CI logs you do not control), after the cutover steps in docs/deployment.md
// section 8 and BEFORE merging the release pull request. Settings are read from the environment, so nothing
// ever appears on the command line or in shell history:
//
//   PREFLIGHT_TARGET            "production" or "rehearsal". Required. A rehearsal never accepts the Production endpoint.
//   PREFLIGHT_EXPECTED_ENDPOINT The Neon endpoint id the target must be on (for example ep-xxxx-yyyy-12345678). Required.
//   PREFLIGHT_CONFIRM           Must repeat PREFLIGHT_EXPECTED_ENDPOINT. A typed confirmation that you meant THIS database.
//   PREFLIGHT_PRODUCTION_ENDPOINT   Required for a rehearsal: the Production endpoint id, which a rehearsal must NOT match.
//   APP_DATABASE_URL            The runtime connection (pooled, nexora_app). Required.
//   DATABASE_MIGRATION_URL      The migration connection (direct, schema owner). Required.
//   PREFLIGHT_REVOKED_URL       Optional: the OLD, compromised owner connection. It must now be REJECTED (proves rotation).
//   PRODUCTION_URL              Optional: https://host of the deployed app. If set, /api/health must report ok.
//
// Exit 0 means every check passed. It is evidence for the founder's go/no-go, not a deployment.
import { readFileSync } from "node:fs";
import pg from "pg";

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`);
  return ok;
};
const fatal = (message) => {
  console.error(`FAIL  ${message}`);
  console.error("\nPreflight stopped. Nothing was changed.");
  process.exit(1);
};
const need = (name) => {
  const value = process.env[name];
  if (!value) fatal(`${name} is not set`);
  return value;
};

// ---- 1. Settings and target identity (before any connection is opened) --------------------------------------
const target = need("PREFLIGHT_TARGET");
if (!["production", "rehearsal"].includes(target)) fatal('PREFLIGHT_TARGET must be "production" or "rehearsal"');
const endpoint = need("PREFLIGHT_EXPECTED_ENDPOINT");
if (!/^ep-[a-z0-9-]+$/.test(endpoint)) fatal("PREFLIGHT_EXPECTED_ENDPOINT must look like a Neon endpoint id (ep-...)");
if (need("PREFLIGHT_CONFIRM") !== endpoint) fatal("PREFLIGHT_CONFIRM does not repeat PREFLIGHT_EXPECTED_ENDPOINT");
if (target === "rehearsal") {
  const production = need("PREFLIGHT_PRODUCTION_ENDPOINT");
  if (production === endpoint) fatal("A rehearsal must not target the Production endpoint");
}

const parse = (name) => {
  const raw = need(name);
  try {
    const url = new URL(raw);
    if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new Error("scheme");
    return {
      raw,
      host: url.hostname,
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: url.pathname.replace(/^\//, ""),
      ssl: url.searchParams.get("sslmode"),
    };
  } catch {
    return fatal(`${name} is not a valid postgres connection string`);
  }
};
const runtime = parse("APP_DATABASE_URL");
const migration = parse("DATABASE_MIGRATION_URL");

// The host must be on neon.tech: a look-alike such as ep-xxxx.evil.example.com has the same prefix and must not pass.
const onEndpoint = (host) => host.endsWith(".neon.tech") && (host.startsWith(`${endpoint}.`) || host.startsWith(`${endpoint}-pooler.`));
check("runtime connection is on the expected endpoint", onEndpoint(runtime.host));
check("migration connection is on the expected endpoint", onEndpoint(migration.host));
check("runtime connection uses the pooler", runtime.host.includes("-pooler"));
check("migration connection is direct (not the pooler)", !migration.host.includes("-pooler"));
check("both connections target the same database name", runtime.database === migration.database && runtime.database !== "");
check("both connections require TLS", ["require", "verify-full", "verify-ca"].includes(runtime.ssl ?? "") && ["require", "verify-full", "verify-ca"].includes(migration.ssl ?? ""));
check("runtime role is nexora_app", runtime.user === "nexora_app");
check("runtime and migration roles differ", runtime.user !== migration.user);
check("runtime and migration passwords differ (not interchangeable)", runtime.password !== migration.password && runtime.password !== "");
if (results.some((r) => !r.ok)) fatal("the connection settings are wrong; no database connection was attempted");

const shortError = (error) => (error && typeof error === "object" && "code" in error && error.code ? String(error.code) : "connection failed");
async function open(connection, label) {
  const client = new pg.Client({ connectionString: connection.raw, application_name: "nexora-preflight", connectionTimeoutMillis: 15000, statement_timeout: 15000 });
  try {
    await client.connect();
  } catch (error) {
    return { error: shortError(error), label };
  }
  await client.query("begin read only"); // nothing in this script can write
  return { client };
}

// ---- 2. Parse the approved grant matrix (tests/db/app-grants-inventory.ts) -----------------------------------
const inventorySource = readFileSync(new URL("../tests/db/app-grants-inventory.ts", import.meta.url), "utf8");
const inventoryBody = /GRANTS_INVENTORY: Record<string, string> = \{([\s\S]*?)\n\};/.exec(inventorySource)?.[1] ?? "";
const approved = new Map([...inventoryBody.matchAll(/^\s+(\w+): "([SIUD]+)",/gm)].map((m) => [m[1], m[2]]));
const columnUpdates = new Map(
  [...(/COLUMN_UPDATES: Record<string, string\[\]> = \{([^}]*)\}/.exec(inventorySource)?.[1] ?? "").matchAll(/(\w+): \[([^\]]*)\]/g)].map((m) => [m[1], [...m[2].matchAll(/"(\w+)"/g)].map((c) => c[1])]),
);
check("approved grant matrix could be read", approved.size >= 60);

// ---- 3. Runtime connection: identity, attributes, grants -----------------------------------------------------
const rt = await open(runtime, "runtime");
check("runtime connection works", !rt.error, rt.error);
if (rt.client) {
  const q = (text, values) => rt.client.query(text, values).then((r) => r.rows);
  const [me] = await q("select current_user as u, current_database() as db");
  check("runtime session is nexora_app", me.u === "nexora_app");
  const [attrs] = await q("select rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls from pg_roles where rolname = current_user");
  check("runtime role has no privileged attribute", Object.values(attrs).every((v) => v === false));
  const [members] = await q("select count(*)::int as n from pg_auth_members where member = (select oid from pg_roles where rolname = current_user)");
  check("runtime role has no memberships", members.n === 0);
  const [owns] = await q("select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where pg_get_userbyid(c.relowner) = current_user and n.nspname in ('public','drizzle')");
  check("runtime role owns nothing in the application schemas", owns.n === 0);

  const tables = (await q("select tablename from pg_tables where schemaname = 'public' order by 1")).map((r) => r.tablename);
  const wrong = [];
  for (const table of tables) {
    const expected = approved.get(table) ?? "";
    for (const [letter, privilege] of [["S", "SELECT"], ["I", "INSERT"], ["U", "UPDATE"], ["D", "DELETE"], ["", "TRUNCATE"], ["", "TRIGGER"], ["", "REFERENCES"]]) {
      const [row] = await q("select has_table_privilege(current_user, $1, $2) as has", [`public.${table}`, privilege]);
      if (row.has !== (letter !== "" && expected.includes(letter))) wrong.push(`${table}:${privilege}`);
    }
  }
  check(`table privileges match the approved matrix exactly (${tables.length} tables)`, wrong.length === 0, `${wrong.length} differ, first: ${wrong.slice(0, 3).join(", ")}`);
  const unlisted = [...approved.keys()].filter((t) => !tables.includes(t));
  check("every approved table exists", unlisted.length === 0, unlisted.slice(0, 3).join(", "));
  const [column] = await q("select has_column_privilege(current_user, 'public.delivery_challan_lines', 'id', 'UPDATE') as a, has_table_privilege(current_user, 'public.delivery_challan_lines', 'UPDATE') as b");
  check("column-level exception holds (delivery_challan_lines.id only)", column.a === true && column.b === false && (columnUpdates.get("delivery_challan_lines") ?? []).join() === "id");
  const [schemaCreate] = await q("select has_schema_privilege(current_user, 'public', 'CREATE') as c, has_schema_privilege(current_user, 'drizzle', 'CREATE') as d");
  check("runtime role cannot create objects", schemaCreate.c === false && schemaCreate.d === false);
  const [sequences] = await q("select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind = 'S' and n.nspname = 'public' and (has_sequence_privilege(current_user, c.oid, 'USAGE') or has_sequence_privilege(current_user, c.oid, 'UPDATE'))");
  check("runtime role has no sequence privileges", sequences.n === 0);
  const [health] = await q("select count(*)::int as n from drizzle.__drizzle_migrations");
  check("runtime role can read the migration list (health check)", health.n > 0);
  await rt.client.query("rollback");
  await rt.client.end();
}

// ---- 4. Migration connection: separate identity, owner, schema state ----------------------------------------------
const mg = await open(migration, "migration");
check("migration connection works", !mg.error, mg.error);
if (mg.client) {
  const q = (text, values) => mg.client.query(text, values).then((r) => r.rows);
  const [me] = await q("select current_user as u, current_database() as db");
  check("migration session is not the runtime role", me.u !== "nexora_app");
  const [attrs] = await q("select rolsuper, rolbypassrls from pg_roles where rolname = current_user");
  check("migration role is not a superuser (Neon owner role is acceptable)", attrs.rolsuper === false);
  const [role] = await q("select count(*)::int as n, bool_and(rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls) as bad from pg_roles where rolname = 'nexora_app'");
  check("nexora_app exists", role.n === 1);
  check("nexora_app has no privileged attribute (seen by owner)", role.bad === false);
  const [owner] = await q("select count(*)::int as n from pg_tables where schemaname = 'public' and tableowner = current_user");
  const [total] = await q("select count(*)::int as n from pg_tables where schemaname = 'public'");
  check("migration role owns every application table", owner.n === total.n && total.n > 0);
  const journal = JSON.parse(readFileSync(new URL("../db/migrations/meta/_journal.json", import.meta.url), "utf8")).entries;
  const [applied] = await q("select count(*)::int as n, max(created_at)::text as latest from drizzle.__drizzle_migrations");
  check("applied migrations equal the ones this commit ships", applied.n === journal.length && Number(applied.latest) === journal.at(-1).when);
  await mg.client.query("rollback");
  await mg.client.end();
}

// ---- 5. The old (compromised) owner credential must no longer work -----------------------------------------------
if (process.env.PREFLIGHT_REVOKED_URL) {
  const revoked = parse("PREFLIGHT_REVOKED_URL");
  check("old credential is not the new migration or runtime credential", revoked.password !== migration.password && revoked.password !== runtime.password);
  const probe = await open(revoked, "revoked");
  if (probe.client) await probe.client.end();
  check("old owner credential is REJECTED by the database (rotation done)", Boolean(probe.error));
} else {
  check("old owner credential rejection was checked (set PREFLIGHT_REVOKED_URL)", false, "not checked");
}

// ---- 6. Deployed app health (only when a URL is given) --------------------------------------------------------------
if (process.env.PRODUCTION_URL) {
  try {
    const base = new URL(process.env.PRODUCTION_URL);
    if (base.protocol !== "https:") throw new Error("https");
    const response = await fetch(new URL("/api/health", base), { signal: AbortSignal.timeout(15000), headers: { accept: "application/json" } });
    const body = await response.json().catch(() => ({}));
    check("deployed /api/health answers 200, database ok, migrations current", response.status === 200 && body.status === "ok" && body.database === "ok" && body.migrations === "current", `status ${response.status}`);
    console.log(`INFO  deployed build: ${typeof body.version === "string" ? body.version.slice(0, 12) : "unknown"}`);
  } catch {
    check("deployed /api/health could be read", false, "request failed");
  }
} else {
  console.log("INFO  PRODUCTION_URL not set: health of the deployed app was not checked");
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${failed === 0 ? "ALL CHECKS PASSED" : `${failed} CHECK(S) FAILED. Do not proceed.`} (${results.length} checks, target: ${target})`);
process.exit(failed === 0 ? 0 : 1);

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { insertDummyRow } from "../helpers/dummy-row";
import { setupTestDatabase } from "../helpers/test-db";
import { APPEND_ONLY_TABLES, COLUMN_UPDATES, GRANTS_INVENTORY, NO_ACCESS_TABLES, staleInventoryTables, UPSERT_TABLES, uncoveredTables } from "./app-grants-inventory";

/**
 * The application role in the test database is built exactly like production: migrations first, role
 * created afterwards, then db/ops/app-grants.sql, with NO default privileges and no test-only grants.
 * These tests pin that role's privileges table by table.
 */
const db = setupTestDatabase();
let app: Pool;

beforeAll(() => {
  const pg = inject("pg");
  app = new Pool({ connectionString: `postgres://nexora_app:${pg.appPassword}@${pg.host}:${pg.port}/${db.name}`, max: 2 });
});
afterAll(async () => {
  await app?.end();
});

const GRANTS_SQL = readFileSync("db/ops/app-grants.sql", "utf8");

async function failure(promise: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    return { code: (error as { code?: string }).code, message: (error as Error).message };
  }
  throw new Error("expected the statement to fail, but it succeeded");
}

/** Runs one statement in a transaction that is always rolled back. */
async function inRolledBack<T>(pool: Pool, work: (query: Pool["query"]) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    return await work(client.query.bind(client) as Pool["query"]);
  } finally {
    await client.query("rollback").catch(() => undefined);
    client.release();
  }
}

async function publicTables(): Promise<string[]> {
  const rows = await db.ownerPool.query<{ table_name: string }>("select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1");
  return rows.rows.map((row) => row.table_name);
}

describe("grants inventory covers every table", () => {
  it("lists every table in the database, and nothing that no longer exists", async () => {
    const tables = await publicTables();
    expect(uncoveredTables(tables), "tables with no decision in tests/db/app-grants-inventory.ts and db/ops/app-grants.sql").toEqual([]);
    expect(staleInventoryTables(tables), "inventory entries for tables that do not exist").toEqual([]);
  });

  it("flags a table that is not in the inventory", () => {
    expect(uncoveredTables([...Object.keys(GRANTS_INVENTORY), "brand_new_table"])).toEqual(["brand_new_table"]);
  });

  it("gives the application role exactly the inventory privileges on every table, and no other", async () => {
    const mismatches: string[] = [];
    for (const table of [...Object.keys(GRANTS_INVENTORY), ...NO_ACCESS_TABLES]) {
      const expected = GRANTS_INVENTORY[table] ?? "";
      const row = (
        await db.ownerPool.query<Record<string, boolean>>(
          `select has_table_privilege('nexora_app', $1, 'SELECT') s, has_table_privilege('nexora_app', $1, 'INSERT') i, has_table_privilege('nexora_app', $1, 'UPDATE') u,
                  has_table_privilege('nexora_app', $1, 'DELETE') d, has_table_privilege('nexora_app', $1, 'TRUNCATE') t,
                  has_table_privilege('nexora_app', $1, 'TRIGGER') g, has_table_privilege('nexora_app', $1, 'REFERENCES') r`,
          [`public.${table}`],
        )
      ).rows[0]!;
      const actual = `${row.s ? "S" : ""}${row.i ? "I" : ""}${row.u ? "U" : ""}${row.d ? "D" : ""}${row.t ? "TRUNCATE" : ""}${row.g ? "TRIGGER" : ""}${row.r ? "REFERENCES" : ""}`;
      if (actual !== expected) mismatches.push(`${table}: expected "${expected}" got "${actual}"`);
    }
    expect(mismatches).toEqual([]);
  });

  it("grants the six upsert tables SELECT, INSERT and UPDATE together", () => {
    for (const table of UPSERT_TABLES) expect(GRANTS_INVENTORY[table], table).toMatch(/^SIU/);
  });

  it("covers every operation the application source performs on a table", () => {
    const tableByConst = new Map<string, string>();
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name) && !/\.test\./.test(name)) files.push(path);
      }
    };
    walk("src");
    for (const file of files.filter((path) => path.endsWith("schema.ts"))) {
      for (const match of readFileSync(file, "utf8").matchAll(/export const (\w+) = pgTable\(\s*"(\w+)"/g)) tableByConst.set(match[1]!, match[2]!);
    }
    const missing: string[] = [];
    const need = (table: string, letter: string, file: string, how: string) => {
      const have = GRANTS_INVENTORY[table] ?? "";
      if (!have.includes(letter)) missing.push(`${file}: ${how} on ${table} needs ${letter}, inventory has "${have}"`);
    };
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const m of source.matchAll(/\.(insert|update|delete)\(\s*(\w+)\s*\)/g)) {
        const table = tableByConst.get(m[2]!);
        if (table) need(table, m[1] === "insert" ? "I" : m[1] === "update" ? "U" : "D", file, m[1]!);
      }
      for (const m of source.matchAll(/\.(?:from|innerJoin|leftJoin|rightJoin)\(\s*(\w+)\s*[,)]/g)) {
        const table = tableByConst.get(m[1]!);
        if (table) need(table, "S", file, "read");
      }
      for (const m of source.matchAll(/\b(?:insert\s+into|update|delete\s+from)\s+"?(\w+)"?\s+(?:\(|set|where)/gi)) {
        if ([...tableByConst.values()].includes(m[1]!)) need(m[1]!, /^insert/i.test(m[0]) ? "I" : /^update/i.test(m[0]) ? "U" : "D", file, "raw SQL");
      }
    }
    expect(missing).toEqual([]);
  });
});

describe("role safety", () => {
  it("is a plain login role with no attributes, memberships, ownership or default privileges", async () => {
    const role = (await db.ownerPool.query("select rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication from pg_roles where rolname = 'nexora_app'")).rows[0];
    expect(Object.values(role)).toEqual([false, false, false, false, false]);
    expect((await db.ownerPool.query("select count(*)::int as n from pg_auth_members where member = (select oid from pg_roles where rolname = 'nexora_app')")).rows[0].n).toBe(0);
    const owned = await db.ownerPool.query(
      `select (select count(*) from pg_class where relowner = r.oid) + (select count(*) from pg_proc where proowner = r.oid) + (select count(*) from pg_namespace where nspowner = r.oid) + (select count(*) from pg_database where datdba = r.oid) as n from pg_roles r where rolname = 'nexora_app'`,
    );
    expect(Number(owned.rows[0].n)).toBe(0);
    expect((await db.ownerPool.query("select count(*)::int as n from pg_default_acl")).rows[0].n).toBe(0);
  });

  it("holds no sequence, function-creation or schema-creation privilege", async () => {
    expect((await db.ownerPool.query("select count(*)::int as n from information_schema.role_usage_grants where grantee = 'nexora_app' and object_type = 'SEQUENCE'")).rows[0].n).toBe(0);
    const schema = (await db.ownerPool.query("select has_schema_privilege('nexora_app', 'public', 'USAGE') u, has_schema_privilege('nexora_app', 'public', 'CREATE') c, has_schema_privilege('nexora_app', 'drizzle', 'USAGE') du, has_schema_privilege('nexora_app', 'drizzle', 'CREATE') dc, has_database_privilege('nexora_app', current_database(), 'CREATE') dbc")).rows[0];
    expect(schema).toEqual({ u: true, c: false, du: true, dc: false, dbc: false });
  });

  it("reads, but never writes, the migration history (health check only)", async () => {
    await expect(app.query("select count(*)::int as n from drizzle.__drizzle_migrations")).resolves.toBeDefined();
    expect((await failure(app.query("insert into drizzle.__drizzle_migrations (hash, created_at) values ('x', 1)"))).code).toBe("42501");
    expect((await failure(app.query("update drizzle.__drizzle_migrations set hash = hash"))).code).toBe("42501");
    expect((await failure(app.query("delete from drizzle.__drizzle_migrations"))).code).toBe("42501");
  });

  it.each([
    ["create a table", "create table zz_probe (a int)"],
    ["alter a table", "alter table products add column zz int"],
    ["drop a table", "drop table sessions"],
    ["create an index", "create index zz_probe on sessions (id)"],
    ["create a trigger", "create trigger zz_probe before insert on sessions for each row execute function nexora_reject_mutation()"],
    ["drop an append-only trigger", "drop trigger ledger_entries_append_only on ledger_entries"],
    ["disable triggers", "alter table ledger_entries disable trigger all"],
    ["replace the append-only function", "create or replace function nexora_reject_mutation() returns trigger language plpgsql as $$ begin return new; end $$"],
    ["create a schema", "create schema zz_probe"],
    ["create an extension", "create extension if not exists hstore"],
    ["create a role", "create role zz_probe"],
    ["change its own attributes", "alter role nexora_app superuser"],
    ["assume the owner role", "set role nexora_owner"],
    ["bypass triggers with replication role", "set session_replication_role = replica"],
    ["truncate a table", "truncate users"],
    ["read a server file", "select pg_read_file('/etc/passwd')"],
    ["copy to a program", "copy (select 1) to program 'id'"],
    ["read an unused view", "select * from v_stock"],
    ["read an unused table", "select * from devices"],
  ])("cannot %s", async (_label, statement) => {
    expect((await failure(inRolledBack(app, (query) => query(statement)))).code).toBe("42501");
  });

  it("gains nothing from granting itself privileges", async () => {
    await app.query("grant all on ledger_entries to nexora_app").catch(() => undefined);
    await app.query("grant select on users to public").catch(() => undefined);
    const row = (await db.ownerPool.query("select has_table_privilege('nexora_app', 'ledger_entries', 'UPDATE') u, (select count(*)::int from information_schema.role_table_grants where grantee = 'PUBLIC' and table_schema = 'public') p")).rows[0];
    expect(row).toEqual({ u: false, p: 0 });
  });
});

describe("delivery_challan_lines locking (FOR UPDATE OF l)", () => {
  const challanLock = `select l.id, l.order_line_id, c.order_id, c.customer_id, l.product_id, l.unit, l.factor::text, l.base_qty::text as base, l.unit_cost_paise::text as cost, c.godown_id,
      coalesce((select sum(k.base_qty) from invoice_challan_links k where k.challan_line_id = l.id and k.released_at is null), 0)::text as billed
    from delivery_challan_lines l join delivery_challans c on c.id = l.challan_id
    where c.shop_id = gen_random_uuid() and c.status = 'delivered' and l.id in (gen_random_uuid())
    order by l.id for update of l`;

  it("works for the application role through the single UPDATE (id) column grant", async () => {
    expect(COLUMN_UPDATES.delivery_challan_lines).toEqual(["id"]);
    await expect(app.query(challanLock)).resolves.toBeDefined();
    expect((await db.ownerPool.query("select has_table_privilege('nexora_app', 'delivery_challan_lines', 'UPDATE') t, has_column_privilege('nexora_app', 'delivery_challan_lines', 'id', 'UPDATE') c")).rows[0]).toEqual({ t: false, c: true });
  });

  it("fails without that column grant, so the grant is what makes billing work", async () => {
    await db.ownerPool.query("revoke update (id) on delivery_challan_lines from nexora_app");
    try {
      expect((await failure(app.query(challanLock))).code).toBe("42501");
      expect((await failure(app.query(challanLock.replace("for update of l", "for share of l")))).code).toBe("42501");
    } finally {
      await db.ownerPool.query("grant update (id) on delivery_challan_lines to nexora_app");
    }
    await expect(app.query(challanLock)).resolves.toBeDefined();
  });

  it("still cannot change, delete or truncate challan lines, and the trigger rejects even a no-op id update", async () => {
    const row = await insertDummyRow(db.ownerPool, "delivery_challan_lines");
    expect((await failure(app.query("update delivery_challan_lines set base_qty = base_qty where id = $1", [row.id]))).code).toBe("42501");
    expect((await failure(app.query("delete from delivery_challan_lines where id = $1", [row.id]))).code).toBe("42501");
    expect((await failure(app.query("truncate delivery_challan_lines"))).code).toBe("42501");
    // The column grant passes the privilege check, so the append-only trigger is what stops it (restrict_violation).
    expect((await failure(app.query("update delivery_challan_lines set id = id where id = $1", [row.id]))).code).toBe("23001");
  });
});

describe("append-only tables stay protected", () => {
  it("has an enabled append-only trigger on every protected table", async () => {
    const rows = (await db.ownerPool.query<{ t: string; enabled: boolean }>("select c.relname as t, bool_and(g.tgenabled = 'O') as enabled from pg_trigger g join pg_class c on c.oid = g.tgrelid where not g.tgisinternal group by c.relname")).rows;
    const enabled = new Map(rows.map((row) => [row.t, row.enabled]));
    for (const table of APPEND_ONLY_TABLES) expect(enabled.get(table), `${table} has no enabled trigger`).toBe(true);
  });

  it.each(["ledger_entries", "stock_movements", "audit_log", "journals", "journal_lines", "sales_order_lines", "stock_transfers", "bank_statements", "purchase_returns"])(
    "%s: the application cannot update, delete or truncate a real row",
    async (table) => {
      const row = await insertDummyRow(db.ownerPool, table);
      const key = row.id !== undefined ? "id" : Object.keys(row)[0]!;
      const column = Object.keys(row).find((name) => name !== key && row[name] !== null && name !== "seq") ?? key;
      expect((await failure(app.query(`update "${table}" set "${column}" = "${column}" where "${key}" = $1`, [row[key]]))).code).toBe("42501");
      expect((await failure(app.query(`delete from "${table}" where "${key}" = $1`, [row[key]]))).code).toBe("42501");
      expect((await failure(app.query(`truncate "${table}"`))).code).toBe("42501");
      // Even the schema owner cannot rewrite history: the trigger rejects it.
      expect((await failure(db.ownerPool.query(`update "${table}" set "${column}" = "${column}" where "${key}" = $1`, [row[key]]))).code).toBe("23001");
    },
  );
});

describe("upsert tables (ON CONFLICT DO UPDATE)", () => {
  // [table, conflict target, column the upsert changes]
  const upserts: Record<(typeof UPSERT_TABLES)[number], [string, string]> = {
    party_balances: ["party_type, party_id", "balance_paise"],
    stock_levels: ["product_id, godown_id", "qty_base"],
    notification_preferences: ["user_id, kind", "in_app"],
    user_guidance: ["user_id, kind, key", "step"],
    stock_reservations: ["order_line_id", "qty_base"],
    number_series: ["shop_id, series, fy", "next_value"],
  };

  it.each(UPSERT_TABLES)("%s: the application role can insert-or-update an existing row", async (table) => {
    const [target, column] = upserts[table];
    const row = await insertDummyRow(db.ownerPool, table);
    const changed = typeof row[column] === "boolean" ? !row[column] : String(Number(row[column]) + 5);
    const payload = JSON.stringify({ ...row, [column]: changed });
    const result = await app.query(
      `insert into "${table}" select * from jsonb_populate_record(null::"${table}", $1::jsonb)
       on conflict (${target}) do update set "${column}" = excluded."${column}"
       returning "${column}"::text as value`,
      [payload],
    );
    expect(typeof changed === "boolean" ? result.rows[0]!.value === "true" : Number(result.rows[0]!.value) === Number(changed)).toBe(true);
  });

  it("stock_reservations also supports the additive upsert the code uses (reads the existing row)", async () => {
    const row = await insertDummyRow(db.ownerPool, "stock_reservations");
    const result = await app.query(
      `insert into stock_reservations select * from jsonb_populate_record(null::stock_reservations, $1::jsonb)
       on conflict (order_line_id) do update set qty_base = stock_reservations.qty_base + excluded.qty_base returning qty_base::text as value`,
      [JSON.stringify(row)],
    );
    expect(Number(result.rows[0]!.value)).toBe(Number(row.qty_base) * 2);
  });
});

describe("new tables and re-running the grants", () => {
  it("a table created by the owner is closed to the application until it is granted", async () => {
    await db.ownerPool.query("create table zz_future_table (id int primary key)");
    try {
      expect(uncoveredTables(await publicTables())).toEqual(["zz_future_table"]);
      expect((await failure(app.query("select * from zz_future_table"))).code).toBe("42501");
      expect((await failure(app.query("insert into zz_future_table values (1)"))).code).toBe("42501");
      const owner = (await db.ownerPool.query("select r.rolname from pg_class c join pg_roles r on r.oid = c.relowner where c.relname = 'zz_future_table'")).rows[0].rolname;
      expect(owner).toBe("nexora_owner");
      // Re-applying the grants must not open it either.
      await db.ownerPool.query(GRANTS_SQL);
      expect((await failure(app.query("select * from zz_future_table"))).code).toBe("42501");
    } finally {
      await db.ownerPool.query("drop table zz_future_table");
    }
  });

  it("re-running the grants file is idempotent and removes a stray grant", async () => {
    const snapshot = async () => JSON.stringify((await db.ownerPool.query("select table_name, privilege_type from information_schema.role_table_grants where grantee = 'nexora_app' order by 1, 2")).rows);
    const before = await snapshot();
    await db.ownerPool.query(GRANTS_SQL);
    expect(await snapshot()).toBe(before);
    await db.ownerPool.query("grant delete on ledger_entries to nexora_app");
    expect(await snapshot()).not.toBe(before);
    await db.ownerPool.query(GRANTS_SQL);
    expect(await snapshot()).toBe(before);
  });

  it("never grants to or revokes from any role other than nexora_app", () => {
    const statements = GRANTS_SQL.replace(/--.*$/gm, "").split(";").map((statement) => statement.trim()).filter(Boolean);
    for (const statement of statements) {
      expect(statement, statement).toMatch(/^(REVOKE|GRANT)\b/i);
      expect(statement, statement).toMatch(/\b(FROM|TO) nexora_app$/i);
      expect(statement, statement).not.toMatch(/\bpublic\s*$/i);
      expect(statement, statement).not.toMatch(/\bALTER\s+(ROLE|DEFAULT)/i);
      if (/^GRANT/i.test(statement)) expect(statement, statement).not.toMatch(/\b(TRUNCATE|TRIGGER|REFERENCES|CREATE|ALL)\b/i);
    }
  });
});

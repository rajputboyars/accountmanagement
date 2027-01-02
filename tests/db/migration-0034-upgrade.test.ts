import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

/**
 * Migration 0034 on a database that already holds data (disposable, synthetic). A client upgrade is "an existing database at
 * the previous release gets the new migration": this builds a database at 0033, puts rows in the tables whose foreign keys
 * 0034 indexes, applies 0034 through the real migrator, and checks the data is untouched, all 20 indexes exist and are valid,
 * and a second run changes nothing. It does NOT replace trying 0034 on a copy of a real client database (see
 * docs/linux-host-rehearsal-plan.md).
 */
const pg = inject("pg");
const url = (db: string) => `postgres://nexora_owner:${pg.ownerPassword}@${pg.host}:${pg.port}/${db}`;
const name = `u34_${randomBytes(5).toString("hex")}`;
const real = "db/migrations";
const journal = JSON.parse(readFileSync(join(real, "meta/_journal.json"), "utf8")) as { entries: { idx: number; when: number; tag: string }[]; [k: string]: unknown };
let admin: Pool;
let pool: Pool;
let scratch: string;

beforeAll(async () => {
  admin = new Pool({ connectionString: url("postgres"), max: 1 });
  await admin.query(`CREATE DATABASE ${name}`);
  pool = new Pool({ connectionString: url(name), max: 2 });
  scratch = mkdtempSync(join(tmpdir(), "u34-"));
});
afterAll(async () => {
  await pool?.end();
  await admin?.query(`DROP DATABASE IF EXISTS ${name}`).catch(() => undefined);
  await admin?.end();
  rmSync(scratch, { recursive: true, force: true });
});

const last = journal.entries[journal.entries.length - 1]!;
const indexNames = () =>
  [...readFileSync(join(real, `${last.tag}.sql`), "utf8").matchAll(/CREATE INDEX "([^"]+)"/g)].map((m) => m[1]!);
const state = async () =>
  (await pool.query("select (select count(*) from shops)::int shops, (select count(*) from users)::int users, (select count(*) from sessions)::int sessions, (select md5(string_agg(u::text, '|' order by u.id)) from users u) users_md5, (select count(*) from drizzle.__drizzle_migrations)::int applied")).rows[0];

describe("migration 0034 on an existing database", () => {
  it("is the last migration and creates exactly twenty indexes", () => {
    // Written for 0034 as the newest migration. When a later one is added, re-scope this test (select 0034 by tag and build the
    // previous-release database from the migrations before it); do not silently pass it.
    expect(last.tag.startsWith("0034_"), `the newest migration is ${last.tag}: re-scope this 0034 test before adding a migration after it`).toBe(true);
    expect(indexNames()).toHaveLength(20);
  });

  it("applies over existing rows: data untouched, every index present and valid, second run is a no-op", async () => {
    // 1. A database exactly as the previous release left it: every migration except the last.
    const previous = join(scratch, "previous");
    mkdirSync(join(previous, "meta"), { recursive: true });
    for (const entry of journal.entries.slice(0, -1)) cpSync(join(real, `${entry.tag}.sql`), join(previous, `${entry.tag}.sql`));
    writeFileSync(join(previous, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, -1) }));
    await migrate(drizzle(pool), { migrationsFolder: previous });
    expect(readdirSync(previous).filter((f) => f.endsWith(".sql"))).toHaveLength(journal.entries.length - 1);
    for (const index of indexNames()) expect((await pool.query("select to_regclass($1) as t", [`public.${index}`])).rows[0].t, `${index} must not exist yet`).toBeNull();

    // 2. Existing business data (synthetic).
    const shop = (await pool.query("insert into shops (id, name, state_code) values (gen_random_uuid(), 'Upgrade shop', '08') returning id")).rows[0].id as string;
    for (let i = 0; i < 25; i += 1) {
      const user = (await pool.query("insert into users (id, shop_id, name, phone, role) values (gen_random_uuid(), $1, $2, $3, 'cashier') returning id", [shop, `Staff ${i}`, `9${String(100000000 + i)}`])).rows[0].id as string;
      await pool.query("insert into sessions (id, user_id, token_hash, expires_at) values (gen_random_uuid(), $1, $2, now() + interval '1 day')", [user, randomBytes(16).toString("hex")]);
    }
    const before = await state();
    expect(before).toMatchObject({ shops: 1, users: 25, sessions: 25, applied: journal.entries.length - 1 });

    // 3. The upgrade: the real migrator with the full set.
    await migrate(drizzle(pool), { migrationsFolder: real });
    const after = await state();
    expect(after).toMatchObject({ shops: 1, users: 25, sessions: 25, users_md5: before.users_md5, applied: journal.entries.length });

    // 4. All indexes exist, are valid and ready, and the planner can use the new sessions index.
    for (const index of indexNames()) {
      const row = (await pool.query("select i.indisvalid, i.indisready from pg_index i join pg_class c on c.oid = i.indexrelid where c.relname = $1", [index])).rows[0];
      expect(row, index).toMatchObject({ indisvalid: true, indisready: true });
    }
    await pool.query("set enable_seqscan = off");
    const plan = (await pool.query("explain select 1 from sessions where user_id = (select id from users limit 1)")).rows.map((r) => r["QUERY PLAN"]).join("\n");
    expect(plan).toContain("sessions_user_id_idx");

    // 5. Running the migrator again changes nothing.
    await migrate(drizzle(pool), { migrationsFolder: real });
    expect(await state()).toEqual(after);
  });
});

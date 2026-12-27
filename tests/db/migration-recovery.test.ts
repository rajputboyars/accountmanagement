import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

/**
 * Migration safety on a disposable database: ordering, repeatability, and what a FAILED migration leaves behind.
 * (A client upgrade runs `npm run db:migrate`; a failure must never leave a half-changed schema.)
 */
const pg = inject("pg");
const url = (db: string) => `postgres://nexora_owner:${pg.ownerPassword}@${pg.host}:${pg.port}/${db}`;
const name = `m_${randomBytes(5).toString("hex")}`;
let admin: Pool;
let pool: Pool;
let scratch: string;

const real = "db/migrations";
const journal = JSON.parse(readFileSync(join(real, "meta/_journal.json"), "utf8")) as { entries: { idx: number; when: number; tag: string }[] };

beforeAll(async () => {
  admin = new Pool({ connectionString: url("postgres"), max: 1 });
  await admin.query(`CREATE DATABASE ${name}`);
  pool = new Pool({ connectionString: url(name), max: 2 });
  scratch = mkdtempSync(join(tmpdir(), "mig-"));
});
afterAll(async () => {
  await pool?.end();
  await admin?.query(`DROP DATABASE IF EXISTS ${name}`).catch(() => undefined);
  await admin?.end();
  rmSync(scratch, { recursive: true, force: true });
});

const counts = async () => ({
  applied: Number((await pool.query("select count(*) from drizzle.__drizzle_migrations")).rows[0].count),
  tables: Number((await pool.query("select count(*) from pg_tables where schemaname = 'public'")).rows[0].count),
});

describe("migration files", () => {
  it("are ordered, contiguous, named by the journal and one SQL file each, with LF line endings", () => {
    expect(journal.entries.map((e) => e.idx)).toEqual(journal.entries.map((_, i) => i));
    for (let i = 1; i < journal.entries.length; i += 1) expect(journal.entries[i]!.when).toBeGreaterThan(journal.entries[i - 1]!.when);
    const sqlFiles = readdirSync(real).filter((f) => f.endsWith(".sql")).sort();
    expect(sqlFiles).toEqual(journal.entries.map((e) => `${e.tag}.sql`));
    sqlFiles.forEach((file, i) => expect(file.startsWith(String(i).padStart(4, "0") + "_"), file).toBe(true));
    for (const file of sqlFiles) expect(readFileSync(join(real, file), "utf8"), file).not.toContain("\r");
    const snapshots = readdirSync(join(real, "meta")).filter((f) => f.endsWith("_snapshot.json")).length;
    expect(snapshots).toBe(journal.entries.length);
  });

  it("never drop or truncate a table, and never rewrite journal, ledger or audit rows (forward-only, history is safe)", () => {
    const history = ["ledger_entries", "stock_movements", "audit_log", "journals", "journal_lines"];
    for (const entry of journal.entries) {
      const text = readFileSync(join(real, `${entry.tag}.sql`), "utf8");
      expect(text, entry.tag).not.toMatch(/(^|;)\s*TRUNCATE\b/im) // a trigger that blocks TRUNCATE is fine; running one is not;
      for (const table of history) {
        // 0029 (already released; "forward-fix only" in docs/client-deployment.md section 14) back-filled the new godown_id column on stock_movements. Nothing newer may rewrite history.
        if (entry.tag === "0029_inventory_godowns" && table === "stock_movements") continue;
        expect(text, `${entry.tag} ${table}`).not.toMatch(new RegExp(`(^|;|\\n)\\s*(DROP\\s+TABLE[^;]*|DELETE\\s+FROM\\s+|UPDATE\\s+)"?${table}"?\\b`, "i"));
      }
    }
  });
});

describe("applying and failing", () => {
  it("applies everything to an empty database, and applying again changes nothing", async () => {
    await migrate(drizzle(pool), { migrationsFolder: real });
    const first = await counts();
    expect(first.applied).toBe(journal.entries.length);
    await migrate(drizzle(pool), { migrationsFolder: real });
    expect(await counts()).toEqual(first);
  });

  it("a failing migration changes nothing (not even its earlier statements) and the real set still applies afterwards", async () => {
    const before = await counts();
    // The same migrations plus one broken release: the first statement would create a table, the second fails.
    const folder = join(scratch, "failing");
    mkdirSync(join(folder, "meta"), { recursive: true });
    for (const file of readdirSync(real).filter((f) => f.endsWith(".sql"))) cpSync(join(real, file), join(folder, file));
    const last = journal.entries[journal.entries.length - 1]!;
    const bad = { idx: last.idx + 1, version: "7", when: last.when + 1000, tag: `${String(last.idx + 1).padStart(4, "0")}_broken`, breakpoints: true };
    writeFileSync(join(folder, `${bad.tag}.sql`), 'CREATE TABLE "zz_half_applied" ("id" integer);--> statement-breakpoint\nALTER TABLE "no_such_table" ADD COLUMN "x" integer;');
    const full = JSON.parse(readFileSync(join(real, "meta/_journal.json"), "utf8")) as { entries: object[] };
    writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify({ ...full, entries: [...full.entries, bad] }));

    await expect(migrate(drizzle(pool), { migrationsFolder: folder })).rejects.toThrow();
    expect(await counts()).toEqual(before);
    expect((await pool.query("select to_regclass('public.zz_half_applied') as t")).rows[0].t).toBeNull();

    // Recovery: the correct set is still current and applies as a no-op.
    await migrate(drizzle(pool), { migrationsFolder: real });
    expect(await counts()).toEqual(before);
  });

  it("an upgrade over existing data keeps the data: the last migration only adds indexes", async () => {
    const text = readFileSync(join(real, `${journal.entries[journal.entries.length - 1]!.tag}.sql`), "utf8");
    expect(text.replace(/--> statement-breakpoint/g, "").split(";").map((s) => s.trim()).filter(Boolean).every((s) => /^CREATE INDEX/.test(s))).toBe(true);
  });
});

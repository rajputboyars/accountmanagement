import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createCustomer } from "@/modules/parties";
import { createProduct } from "@/modules/catalog";
import { recordOpeningStock } from "@/modules/inventory";
import { createInvoice, previewBill, type BillInput } from "@/modules/sales";
import { indiaDate } from "@/shared/financial-year";
import { createTestShop, signInAs } from "../helpers/factories";
import { setupTestDatabase } from "../helpers/test-db";

/**
 * Backup and restore, end to end, with the REAL scripts (scripts/*.sh) running in a PostgreSQL tools container of the same
 * major version as the server under test (so this runs on 16 and on 18). A backup that was only written is not a backup:
 * these tests restore it into a clean separate database and compare it with the source.
 */
const db = setupTestDatabase();
const pg = inject("pg");
const work = mkdtempSync(join(tmpdir(), "bk-"));
const scripts = resolve("scripts").replace(/\\/g, "/");
const dockerPath = (p: string) => p.replace(/\\/g, "/");
let image = "";
const passphrase = randomBytes(24).toString("base64");
const ownerUrl = (database: string) => `postgres://nexora_owner:${pg.ownerPassword}@host.docker.internal:${pg.port}/${database}`;
const hostOwnerUrl = (database: string) => `postgres://nexora_owner:${pg.ownerPassword}@${pg.host}:${pg.port}/${database}`;
const key = () => `k_${randomUUID().replace(/-/g, "")}`;

/** Runs a shell snippet in the tools container. The passphrase file is copied to a private place inside, as the Compose service does. */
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
  out.migrations = (await pool.query("select count(*) || ':' || md5(string_agg(hash, '|' order by id)) as d from drizzle.__drizzle_migrations")).rows[0].d;
  return out;
}

let source = "";
let sourceDigest: Record<string, string> = {};
let latest = "";

beforeAll(async () => {
  const version = Number((await db.ownerPool.query("show server_version_num")).rows[0].server_version_num);
  image = `postgres:${Math.floor(version / 10000)}`;
  const have = spawnSync("docker", ["image", "inspect", image], { encoding: "utf8" });
  if (have.status !== 0) expect(spawnSync("docker", ["pull", image], { encoding: "utf8", timeout: 540_000 }).status).toBe(0);
  writeFileSync(join(work, "pass"), passphrase);
  mkdirSync(join(work, "out"));
  source = db.name;

  // A small but real shop: stock, a product, a customer and two credit bills through the services.
  const shop = await createTestShop(db, "Backup test shop");
  const session = (await signInAs(shop.users.owner)).session;
  const { id: productId } = await createProduct(session, { name: "Valve", sku: "VL-1", baseUnit: "pc", hsn: "8481", gstRateBp: "1800", retailPaise: "10000", wholesalePaise: "9000", costPaise: "7000" });
  await recordOpeningStock(session, { idempotencyKey: key(), movementDate: indiaDate(), lines: [{ productId, unit: "pc", quantity: "100" }] });
  const { id: customerId } = await createCustomer(session, { name: "Backup customer", phone: "9123456780", type: "retail", creditLimit: "1000000" });
  for (const quantity of ["3", "5"]) {
    const input: BillInput = { customerId, lines: [{ productId, unit: "pc", quantity }] };
    const preview = await previewBill(session, input);
    await createInvoice(session, { ...input, idempotencyKey: key(), expectedTotalPaise: preview.totals.totalPaise, expectedRates: preview.expectedRates });
  }
  sourceDigest = await digest(db.ownerPool);
}, 600_000);

afterAll(() => {
  // Files written by the container belong to root on Linux: remove them from inside a container as well.
  if (image) spawnSync("docker", ["run", "--rm", "-v", `${dockerPath(work)}:/work`, image, "bash", "-c", "rm -rf /work/*"], { timeout: 60_000 });
  rmSync(work, { recursive: true, force: true });
});

describe("backup", () => {
  it("writes an encrypted backup and a folder-independent checksum, and no plaintext", () => {
    const run = sh(`bash /scripts/backup.sh /work/out`, { DATABASE_MIGRATION_URL: ownerUrl(source) });
    expect(run.code, run.out).toBe(0);
    const files = readdirSync(join(work, "out"));
    latest = files.find((f) => f.endsWith(".dump.gpg"))!;
    expect(latest).toMatch(/^nexora-\d{8}T\d{6}Z\.dump\.gpg$/);
    expect(files).toContain(`${latest}.sha256`);
    expect(files.some((f) => f.endsWith(".partial") || f.endsWith(".dump") || f.endsWith(".sql"))).toBe(false);
    expect(readFileSync(join(work, "out", latest)).subarray(0, 5).toString("latin1")).not.toBe("PGDMP");
    expect(readFileSync(join(work, "out", `${latest}.sha256`), "utf8")).not.toMatch(/\//); // no folder in the checksum file
    expect(run.out).not.toContain(pg.ownerPassword);
  }, 300_000);

  it("refuses a missing, empty or group-readable passphrase file, and a failed dump leaves no file", () => {
    writeFileSync(join(work, "empty"), "");
    expect(sh(`cp /work/empty /tmp/e && chmod 600 /tmp/e && BACKUP_PASSPHRASE_FILE=/tmp/e bash /scripts/backup.sh /work/refused`, { DATABASE_MIGRATION_URL: ownerUrl(source) }).out).toMatch(/passphrase file is missing or empty/);
    expect(sh(`chmod 644 /tmp/pp && bash /scripts/backup.sh /work/refused`, { DATABASE_MIGRATION_URL: ownerUrl(source) }).out).toMatch(/must not be readable by group or others/);
    const failed = sh(`bash /scripts/backup.sh /work/failed`, { DATABASE_MIGRATION_URL: ownerUrl("no_such_database") });
    expect(failed.code).not.toBe(0);
    expect(existsSync(join(work, "failed")) ? readdirSync(join(work, "failed")) : []).toEqual([]);
  }, 300_000);
});

describe("verification after copying elsewhere", () => {
  it("verifies a copy in another folder, and detects damage, a missing checksum and a wrong passphrase", () => {
    expect(sh(`mkdir -p /work/elsewhere && cp /work/out/${latest} /work/out/${latest}.sha256 /work/elsewhere/ && bash /scripts/verify-backup.sh /work/elsewhere/${latest}`).out).toMatch(/verified: nexora-.*archive entries/);
    // Damage one byte of the copy.
    const damaged = sh(`mkdir -p /work/damaged && cp /work/out/${latest} /work/out/${latest}.sha256 /work/damaged/ && printf 'X' | dd of=/work/damaged/${latest} bs=1 seek=200 conv=notrunc 2>/dev/null && bash /scripts/verify-backup.sh /work/damaged/${latest}`);
    expect(damaged.code).not.toBe(0);
    expect(damaged.out).toMatch(/checksum does not match/);
    expect(sh(`mkdir -p /work/nosum && cp /work/out/${latest} /work/nosum/ && bash /scripts/verify-backup.sh /work/nosum/${latest}`).out).toMatch(/sha256 is missing/);
    writeFileSync(join(work, "wrong"), "not-the-passphrase");
    const wrong = sh(`cp /work/wrong /tmp/pp && chmod 600 /tmp/pp && bash /scripts/verify-backup.sh /work/out/${latest}`);
    expect(wrong.code).not.toBe(0);
    expect(wrong.out).toMatch(/wrong passphrase or damaged/);
  }, 300_000);
});

describe("restore into a clean, separate database", () => {
  const target = `bk_dst_${randomBytes(4).toString("hex")}`;
  let admin: Pool;
  let restored: Pool;
  beforeAll(async () => {
    admin = new Pool({ connectionString: hostOwnerUrl("postgres"), max: 1 });
    await admin.query(`CREATE DATABASE ${target}`);
    restored = new Pool({ connectionString: hostOwnerUrl(target), max: 2 });
  });
  afterAll(async () => {
    await restored?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${target}`).catch(() => undefined);
    await admin?.end();
  });

  it("restores every table byte-for-byte equal in content, then re-applying the grants restores least privilege", async () => {
    const run = sh(`bash /scripts/restore.sh /work/out/${latest}`, { DATABASE_MIGRATION_URL: ownerUrl(target) });
    expect(run.code, run.out).toBe(0);
    expect(await digest(restored)).toEqual(sourceDigest);
    // Roles are not in a dump (they belong to the server), and privileges are re-applied by the documented step.
    const grants = spawnSync(process.execPath, ["scripts/apply-app-grants.mjs"], { encoding: "utf8", env: { ...process.env, DATABASE_MIGRATION_URL: hostOwnerUrl(target) } });
    expect(grants.status, grants.stdout + grants.stderr).toBe(0);
    const app = new Pool({ connectionString: `postgres://nexora_app:${pg.appPassword}@${pg.host}:${pg.port}/${target}`, max: 1 });
    try {
      expect((await app.query("select count(*)::int n from invoices")).rows[0].n).toBeGreaterThan(0); // the app can read and write data...
      for (const text of ["delete from audit_log", "update journals set shop_id = shop_id", "truncate ledger_entries", "create table zz (a int)"]) {
        await expect(app.query(text), text).rejects.toMatchObject({ code: expect.stringMatching(/^(42501|23001)$/) }); // ...but cannot rewrite history or the schema
      }
    } finally {
      await app.end();
    }
  }, 300_000);

  it("the reconciliation passes on the restored database, and migrations are current (a second migrate run is a no-op)", async () => {
    const check = sh(`psql "$U" -v ON_ERROR_STOP=1 -q -f /scripts/verify-restore.sql 2>&1`, { U: ownerUrl(target) });
    expect(check.code, check.out).toBe(0);
    expect(check.out).toMatch(/RESTORE CHECK PASSED/);
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const before = (await restored.query("select count(*)::int n from drizzle.__drizzle_migrations")).rows[0].n;
    await migrate(drizzle(restored), { migrationsFolder: "db/migrations" });
    expect((await restored.query("select count(*)::int n from drizzle.__drizzle_migrations")).rows[0].n).toBe(before);
  }, 300_000);

  it("refuses to restore over a database that already has tables, and over a damaged or unchecked file", async () => {
    const again = sh(`bash /scripts/restore.sh /work/out/${latest}`, { DATABASE_MIGRATION_URL: ownerUrl(target) });
    expect(again.code).not.toBe(0);
    expect(again.out).toMatch(/not empty/);
    const empty = `bk_empty_${randomBytes(4).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${empty}`);
    try {
      const damaged = sh(`mkdir -p /work/damaged2 && cp /work/out/${latest} /work/out/${latest}.sha256 /work/damaged2/ && printf 'X' | dd of=/work/damaged2/${latest} bs=1 seek=300 conv=notrunc 2>/dev/null && bash /scripts/restore.sh /work/damaged2/${latest}`, { DATABASE_MIGRATION_URL: ownerUrl(empty) });
      expect(damaged.code).not.toBe(0);
      const probe = new Pool({ connectionString: hostOwnerUrl(empty), max: 1 });
      expect((await probe.query("select count(*)::int n from pg_tables where schemaname = 'public'")).rows[0].n).toBe(0); // nothing was restored
      await probe.end();
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${empty}`);
    }
  }, 300_000);
});

describe("restore drill", () => {
  const scratchLeft = async () => (await db.ownerPool.query("select count(*)::int n from pg_database where datname like 'nexora_drill_%'")).rows[0].n as number;

  it("restores into a scratch database, reconciles, and drops it", async () => {
    const run = sh(`bash /scripts/restore-drill.sh /work/out/${latest}`, { DATABASE_MIGRATION_URL: ownerUrl(source) });
    expect(run.code, run.out).toBe(0);
    expect(run.out).toMatch(/DRILL PASS/);
    expect(run.out).toMatch(/restore check: migrations=\d+/);
    expect(await scratchLeft()).toBe(0);
  }, 300_000);

  it("FAILS when the books in the backup do not reconcile (a cache that drifted from its ledger), and still cleans up", async () => {
    const bad = `bk_bad_${randomBytes(4).toString("hex")}`;
    const admin = new Pool({ connectionString: hostOwnerUrl("postgres"), max: 1 });
    await admin.query(`CREATE DATABASE ${bad}`);
    try {
      // Build the broken copy from the good backup (a template clone is impossible while the source is in use).
      expect(sh(`bash /scripts/restore.sh /work/out/${latest}`, { DATABASE_MIGRATION_URL: ownerUrl(bad) }).code).toBe(0);
      const pool = new Pool({ connectionString: hostOwnerUrl(bad), max: 1 });
      await pool.query("update party_balances set balance_paise = balance_paise + 1");
      await pool.end();
      expect(sh(`bash /scripts/backup.sh /work/bad`, { DATABASE_MIGRATION_URL: ownerUrl(bad) }).code).toBe(0);
      const file = readdirSync(join(work, "bad")).find((f) => f.endsWith(".dump.gpg"))!;
      const drill = sh(`bash /scripts/restore-drill.sh /work/bad/${file}`, { DATABASE_MIGRATION_URL: ownerUrl(source) });
      expect(drill.code).not.toBe(0);
      expect(drill.out).toMatch(/RESTORE CHECK FAILED: party_balance_mismatches=\d+/);
      expect(drill.out).toMatch(/DRILL FAIL: the restored books do not reconcile/);
      expect(await scratchLeft()).toBe(0);
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${bad}`);
      await admin.end();
    }
  }, 400_000);

  it("never creates or drops anything but nexora_drill_ databases and never touches the source", async () => {
    const text = readFileSync("scripts/restore-drill.sh", "utf8");
    expect(text).toMatch(/\[\[ "\$scratch" == nexora_drill_\* \]\]/);
    expect(text.match(/drop database/gi)?.length).toBe(1);
    expect((await db.ownerPool.query("select count(*)::int n from invoices")).rows[0].n).toBe(2);
  });
});

describe("off-server copy, retention and the scheduled cycle", () => {
  it("copies to another place and proves the copy; refuses a missing destination; leaves no partial file", () => {
    const ok = sh(`mkdir -p /work/remote && BACKUP_OFFSITE_DEST=/work/remote bash /scripts/backup-offsite.sh /work/out/${latest}`);
    expect(ok.code, ok.out).toBe(0);
    expect(readdirSync(join(work, "remote")).sort()).toEqual([latest, `${latest}.sha256`]);
    const missing = sh(`BACKUP_OFFSITE_DEST=/work/not-mounted bash /scripts/backup-offsite.sh /work/out/${latest}`);
    expect(missing.code).not.toBe(0);
    expect(missing.out).toMatch(/is not a folder/);
    expect(sh(`BACKUP_OFFSITE_DEST=/work/remote bash /scripts/backup-offsite.sh /work/nosum/${latest}`).out).toMatch(/pair is required/);
  }, 300_000);

  it("retention: dry run changes nothing; apply removes only old, named backups beyond the newest N; other files are never touched", () => {
    const fixture = `rm -rf /work/ret && mkdir -p /work/ret && cd /work/ret && for d in 1 2 3 40 45 50 60; do t=$(date -u -d "-$d days" +%Y%m%dT%H%M%SZ); : > nexora-$t.dump.gpg; : > nexora-$t.dump.gpg.sha256; done; echo keep > notes.txt; : > nexora-old.dump.gpg; cd /`;
    const dry = sh(`${fixture} && BACKUP_KEEP_MIN=3 bash /scripts/backup-retention.sh /work/ret && ls /work/ret | wc -l`);
    expect(dry.out).toMatch(/would remove/);
    expect(dry.out.trim().split("\n").pop()).toBe("16"); // 14 backup files + notes.txt + nexora-old: nothing deleted
    const applied = sh(`${fixture} && BACKUP_KEEP_MIN=3 bash /scripts/backup-retention.sh /work/ret --apply >/dev/null && ls /work/ret`);
    const left = applied.out.trim().split("\n");
    expect(left).toContain("notes.txt");
    expect(left).toContain("nexora-old.dump.gpg"); // not a name the script produces: never touched
    expect(left.filter((f) => f.endsWith(".dump.gpg") && f !== "nexora-old.dump.gpg")).toHaveLength(3);
    expect(left.filter((f) => f.endsWith(".sha256"))).toHaveLength(3); // checksums go with their file
    // A stopped job: everything is old, but the newest N are still kept.
    const stalled = sh(`rm -rf /work/ret2 && mkdir /work/ret2 && cd /work/ret2 && for d in 90 91 92 93 94 95; do t=$(date -u -d "-$d days" +%Y%m%dT%H%M%SZ); : > nexora-$t.dump.gpg; done; BACKUP_KEEP_MIN=4 bash /scripts/backup-retention.sh /work/ret2 --apply >/dev/null; ls /work/ret2 | wc -l`);
    expect(stalled.out.trim().split("\n").pop()).toBe("4");
    expect(sh(`BACKUP_KEEP_MIN=0 bash /scripts/backup-retention.sh /work/ret`).out).toMatch(/at least 1/);
    expect(sh(`BACKUP_RETENTION_DAYS=abc bash /scripts/backup-retention.sh /work/ret`).out).toMatch(/whole numbers/);
  }, 300_000);

  it("the scheduled cycle backs up, verifies, copies off, applies retention and records a status; a failure is recorded and exits non-zero", () => {
    const run = sh(`rm -rf /work/cycle /work/cycle-remote && mkdir /work/cycle-remote && BACKUP_OFFSITE_DEST=/work/cycle-remote RESTORE_DRILL=1 bash /scripts/backup-cycle.sh /work/cycle && cat /work/cycle/last-backup.status && ls /work/cycle-remote`, { DATABASE_MIGRATION_URL: ownerUrl(source) });
    expect(run.code, run.out).toBe(0);
    expect(run.out).toMatch(/backup cycle ok: nexora-/);
    expect(run.out).toMatch(/^ok \d{4}-\d\d-\d\dT[\d:]+Z nexora-.*\.dump\.gpg$/m);
    expect(run.out).toMatch(/nexora-.*\.dump\.gpg\.sha256/);
    const noOffsite = sh(`bash /scripts/backup-cycle.sh /work/cycle2 && cut -d' ' -f1 /work/cycle2/last-backup.status 2>/dev/null`, { DATABASE_MIGRATION_URL: ownerUrl(source) });
    expect(noOffsite.out).toMatch(/^ok-local-only$/m); // honest: a copy on the same server is not off-server
    const bad = sh(`BACKUP_OFFSITE_DEST=/work/cycle-remote bash /scripts/backup-cycle.sh /work/cycle3; echo "exit=$?"; cut -d' ' -f1 /work/cycle3/last-backup.status; ls /work/cycle3 | grep -c dump`, { DATABASE_MIGRATION_URL: ownerUrl("no_such_database") });
    expect(bad.out).toMatch(/backup cycle FAILED: backup step/);
    expect(bad.out).toMatch(/exit=1/);
    expect(bad.out).toMatch(/^failed$/m);
  }, 600_000);
});

describe("a backup larger than the pipe buffer", () => {
  // Regression: backup.sh and verify-backup.sh used to let pg_restore stop reading after the table of contents, so gpg hit a closed
  // pipe ("Broken pipe") and a perfectly good backup of any real database was reported as FAILED (36 of 36 runs on a 1 MB dump; in the
  // suite it showed up as a flake only because the small test database sits right at the buffer size and timing decided).
  it("backs up, verifies and restores a multi-megabyte database, and refuses a truncated copy even with a matching checksum", async () => {
    const big = `nx_big_${randomBytes(4).toString("hex")}`;
    await db.ownerPool.query(`create database ${big}`);
    const pool = new Pool({ connectionString: hostOwnerUrl(big), max: 1 });
    try {
      await pool.query("create table bulk as select g as id, md5(random()::text) || md5(random()::text) as note from generate_series(1, 120000) g");
      const run = sh(`mkdir -p /work/bigout && bash /scripts/backup.sh /work/bigout && bash /scripts/verify-backup.sh /work/bigout/nexora-*.dump.gpg`, { DATABASE_MIGRATION_URL: ownerUrl(big) });
      expect(run.code, run.out).toBe(0);
      expect(run.out).toMatch(/verified: nexora-.*\.dump\.gpg \(\d+ archive entries\)/);
      const size = Number(sh("stat -c %s /work/bigout/nexora-*.dump.gpg").out.trim());
      expect(size, "the dump must be bigger than a pipe buffer for this test to mean anything").toBeGreaterThan(1_000_000);
      // A truncated copy whose checksum was recomputed to match: only reading the whole stream can notice it is damaged.
      const cut = sh(`cd /work/bigout && f=$(ls nexora-*.dump.gpg | head -1) && head -c $(( $(stat -c %s $f) - 200000 )) $f > cut-$f && sha256sum cut-$f > cut-$f.sha256 && bash /scripts/verify-backup.sh /work/bigout/cut-$f`);
      expect(cut.code).not.toBe(0);
      expect(cut.out).toMatch(/verify failed/);
    } finally {
      await pool.end();
      await db.ownerPool.query(`drop database if exists ${big}`);
    }
  }, 600_000);
});

describe("scripts packaging", () => {
  it("are LF-only, executable shell, and print no secret", () => {
    for (const file of readdirSync("scripts").filter((f) => f.endsWith(".sh") || f.endsWith(".sql"))) {
      const text = readFileSync(join("scripts", file), "utf8");
      expect(text, file).not.toContain("\r");
      if (file.endsWith(".sh")) expect(text.startsWith("#!/usr/bin/env bash"), file).toBe(true);
      expect(text, file).not.toMatch(/echo[^\n]*(PASSPHRASE|PASSWORD|DATABASE_MIGRATION_URL)\b[^\n]*\$/i);
    }
  });
});

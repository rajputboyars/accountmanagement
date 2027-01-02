import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createProduct } from "@/modules/catalog";
import { recordOpeningStock } from "@/modules/inventory";
import { indiaDate } from "@/shared/financial-year";
import { createTestShop, signInAs } from "../helpers/factories";
import { setupTestDatabase } from "../helpers/test-db";

/**
 * Review finding L-5: `pg_restore` that stops partway leaves a partly restored database, and the next restore refuses because the target is
 * no longer empty. scripts/restore.sh now marks the target before it writes anything and keeps the marker until the restore finished;
 * scripts/restore-reset-partial.sh is the only way back to an empty database, behind explicit guards. These tests run the REAL scripts in a
 * PostgreSQL tools container against DISPOSABLE databases created here (never the live source database, which is only read by backup.sh).
 * An interrupted restore is produced deterministically: a `gpg` shim, placed first on PATH inside the container only, ends the decrypted stream early.
 */
const db = setupTestDatabase();
const pg = inject("pg");
const work = mkdtempSync(join(tmpdir(), "rr-"));
const scripts = resolve("scripts").replace(/\\/g, "/");
const dockerPath = (p: string) => p.replace(/\\/g, "/");
const passphrase = randomBytes(24).toString("base64");
const ownerUrl = (database: string) => `postgres://nexora_owner:${pg.ownerPassword}@host.docker.internal:${pg.port}/${database}`;
const hostOwnerUrl = (database: string) => `postgres://nexora_owner:${pg.ownerPassword}@${pg.host}:${pg.port}/${database}`;
let image = "";
let admin: Pool;
let backupA = "";
let backupB = "";
let sourceRows = 0;
const created: string[] = [];

const SHIM = [
  "mkdir -p /tmp/shim && cat > /tmp/shim/gpg <<'EOS'",
  "#!/bin/bash",
  "if [ -n \"${FAKE_CUT_BYTES:-}\" ]; then /usr/bin/gpg \"$@\" | head -c \"$FAKE_CUT_BYTES\"; exit 0; fi",
  "if [ -n \"${FAKE_KILL_AFTER:-}\" ]; then /usr/bin/gpg \"$@\" | head -c \"$FAKE_KILL_AFTER\"; kill -9 $(awk '{print $4}' /proc/$PPID/stat); exit 1; fi",
  "if [ -n \"${FAKE_BARRIER:-}\" ]; then mkdir -p \"$FAKE_BARRIER\"; touch \"$FAKE_BARRIER/$$\"; for i in $(seq 1 40); do [ \"$(ls \"$FAKE_BARRIER\" | wc -l)\" -ge 2 ] && break; sleep 0.2; done; fi",
  "if [ -n \"${FAKE_SWAP_FROM:-}\" ]; then cp \"$FAKE_SWAP_FROM\" \"$FAKE_SWAP_TO\"; fi",
  "exec /usr/bin/gpg \"$@\"",
  "EOS",
  "cat > /tmp/shim/psql <<'EOS'",
  "#!/bin/bash",
  "real=$(PATH=${PATH#/tmp/shim:} command -v psql)",
  "if [ -n \"${FAKE_RACE_SQL:-}\" ]; then for a in \"$@\"; do if [ \"$a\" = \"-1\" ]; then \"$real\" \"$DATABASE_MIGRATION_URL\" -X -q -c \"$FAKE_RACE_SQL\" >/dev/null; break; fi; done; fi",
  "if [ -n \"${FAKE_SYNC_BEFORE:-}\" ]; then for a in \"$@\"; do if [ \"$a\" = \"-1\" ]; then sql=$(cat); sql=\"${sql/\"$FAKE_SYNC_BEFORE\"/\"$FAKE_SYNC_SQL\"\"$FAKE_SYNC_BEFORE\"}\"; printf '%s\\n' \"$sql\" | \"$real\" \"$@\"; exit $?; fi; done; fi",
  "if [ -n \"${FAKE_FAIL_AT_END:-}\" ]; then for a in \"$@\"; do if [ \"$a\" = \"-1\" ]; then { cat; echo 'select 1/0;'; } | \"$real\" \"$@\"; exit $?; fi; done; fi",
  "exec \"$real\" \"$@\"",
  "EOS",
  "chmod +x /tmp/shim/gpg /tmp/shim/psql && export PATH=/tmp/shim:$PATH",
].join("\n");

/** Runs a shell snippet in the tools container, with the passphrase file copied to a private place as the Compose service does. */
function sh(script: string, env: Record<string, string> = {}) {
  const args = ["run", "--rm", "--add-host=host.docker.internal:host-gateway", "-v", `${scripts}:/scripts:ro`, "-v", `${dockerPath(work)}:/work`];
  for (const [k, v] of Object.entries(env)) args.push("-e", `${k}=${v}`);
  args.push(image, "bash", "-c", `cp /work/pass /tmp/pp && chmod 600 /tmp/pp && export BACKUP_PASSPHRASE_FILE=/tmp/pp && ${SHIM}\n${script}; rc=$?; chmod -R a+rwX /work 2>/dev/null; exit $rc`);
  const result = spawnSync("docker", args, { encoding: "utf8", timeout: 240_000 });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}
function shAsync(script: string, env: Record<string, string> = {}) {
  const args = ["run", "--rm", "--add-host=host.docker.internal:host-gateway", "-v", `${scripts}:/scripts:ro`, "-v", `${dockerPath(work)}:/work`];
  for (const [k, v] of Object.entries(env)) args.push("-e", `${k}=${v}`);
  args.push(image, "bash", "-c", `cp /work/pass /tmp/pp && chmod 600 /tmp/pp && export BACKUP_PASSPHRASE_FILE=/tmp/pp && ${SHIM}\n${script}; rc=$?; chmod -R a+rwX /work 2>/dev/null; exit $rc`);
  return new Promise<{ code: number | null; out: string }>((resolveRun) => {
    const child = spawn("docker", args);
    let out = "";
    child.stdout.on("data", (c) => { out += c; });
    child.stderr.on("data", (c) => { out += c; });
    child.on("close", (code) => resolveRun({ code, out }));
  });
}
const restore = (target: string, file: string, env: Record<string, string> = {}) => sh(`bash /scripts/restore.sh /work/out/${file}`, { DATABASE_MIGRATION_URL: ownerUrl(target), ...env });
const reset = (target: string, file: string, env: Record<string, string> = {}) =>
  sh(`bash /scripts/restore-reset-partial.sh /work/out/${file}`, { DATABASE_MIGRATION_URL: ownerUrl(target), RESTORE_RESET_CONFIRM_DATABASE: target, ...env });

async function newTarget() {
  const name = `rr_${randomBytes(5).toString("hex")}`;
  await admin.query(`CREATE DATABASE ${name}`);
  created.push(name);
  return name;
}
const targetPool = (name: string) => new Pool({ connectionString: hostOwnerUrl(name), max: 1 });
/** Tables, summed row count and the restore marker of a database, read directly. */
async function state(name: string) {
  const pool = targetPool(name);
  try {
    const tables = (await pool.query("select tablename from pg_tables where schemaname = 'public' order by 1")).rows.map((r) => r.tablename as string);
    let rows = 0;
    for (const t of tables) rows += Number((await pool.query(`select count(*) c from "${t}"`)).rows[0].c);
    const marker = (await pool.query("select substr(c, 23) m from pg_db_role_setting s, unnest(s.setconfig) c where s.setrole = 0 and s.setdatabase = (select oid from pg_database where datname = current_database()) and c like 'nexora.restore_marker=%'")).rows[0]?.m as string | undefined;
    const objects = Number((await pool.query("select count(*) c from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname not like 'pg\\_%' and n.nspname <> 'information_schema'")).rows[0].c);
    return { tables: tables.length, rows, marker, objects };
  } finally {
    await pool.end();
  }
}
const decryptedBytes = (file: string) => Number(sh(`gpg --batch --pinentry-mode loopback --passphrase-file /tmp/pp --decrypt /work/out/${file} 2>/dev/null | wc -c`).out.trim().split("\n").pop());
/** Where to end the decrypted stream so that pg_restore has created the tables and loaded part of the data (the archive's table of contents is read late). */
const cutPoint = (file: string) => decryptedBytes(file) - 4000;
async function publicSchemaOf(name: string) {
  const pool = targetPool(name);
  try { return (await pool.query("select oid::int o, pg_get_userbyid(nspowner) owner, nspacl::text acl, obj_description(oid, 'pg_namespace') comment from pg_namespace where nspname = 'public'")).rows[0]; } finally { await pool.end(); }
}
/** The server closes the backend of an ended pg_restore a moment after the container exits; the reset (rightly) refuses while any session is attached. */
async function quiet(name: string) {
  for (let i = 0; i < 50; i++) {
    if (Number((await admin.query("select count(*) c from pg_stat_activity where datname = $1", [name])).rows[0].c) === 0) return;
    await new Promise((r) => setTimeout(r, 200));
  }
}
/** A 7 s pause inside the reset's transaction. The text deliberately does not contain the word "pg_sleep" in one piece: another test file
 * (graceful-shutdown-transactions) terminates every backend on the shared server whose query text matches that word. */
const PAUSE_SQL = "do $p$ begin execute 'select pg_' || 'sleep(7)'; end $p$;";
/** Runs the reset with a 7 s pause inside its transaction (after the final checks), waits until it is really paused, runs `during`, returns the reset's result. */
async function resetDuring(target: string, during: () => Promise<void>) {
  const pending = shAsync(`bash /scripts/restore-reset-partial.sh /work/out/${backupA}`, { DATABASE_MIGRATION_URL: ownerUrl(target), RESTORE_RESET_CONFIRM_DATABASE: target, FAKE_SYNC_BEFORE: "-- sync-point: before the destructive statements", FAKE_SYNC_SQL: PAUSE_SQL });
  let paused = false;
  for (let i = 0; i < 300 && !paused; i++) {
    paused = Number((await admin.query("select count(*) c from pg_stat_activity where datname = $1 and state = 'active' and wait_event = 'PgSleep'", [target])).rows[0].c) > 0;
    if (!paused) await new Promise((r) => setTimeout(r, 100));
  }
  expect(paused, "the reset reached its pause point").toBe(true);
  await during();
  return pending;
}
/** A restore that stops partway, deterministically; returns the target. */
async function interrupted(file = backupA) {
  const target = await newTarget();
  const run = restore(target, file, { FAKE_CUT_BYTES: String(cutPoint(file)) });
  expect(run.code, run.out).not.toBe(0);
  await quiet(target);
  return { target, run };
}

beforeAll(async () => {
  const version = Number((await db.ownerPool.query("show server_version_num")).rows[0].server_version_num);
  image = `postgres:${Math.floor(version / 10000)}`;
  if (spawnSync("docker", ["image", "inspect", image], { encoding: "utf8" }).status !== 0) expect(spawnSync("docker", ["pull", image], { encoding: "utf8", timeout: 540_000 }).status).toBe(0);
  writeFileSync(join(work, "pass"), passphrase);
  mkdirSync(join(work, "out"));
  admin = new Pool({ connectionString: hostOwnerUrl("postgres"), max: 1 });
  const shop = await createTestShop(db, "Restore recovery shop");
  const session = (await signInAs(shop.users.owner)).session;
  const { id: productId } = await createProduct(session, { name: "Valve", sku: "VL-9", baseUnit: "pc", hsn: "8481", gstRateBp: "1800", retailPaise: "10000", wholesalePaise: "9000", costPaise: "7000" });
  await recordOpeningStock(session, { idempotencyKey: `k_${randomBytes(8).toString("hex")}`, movementDate: indiaDate(), lines: [{ productId, unit: "pc", quantity: "10" }] });
  const files = (): string[] => readdirSync(join(work, "out")).filter((f) => f.endsWith(".dump.gpg"));
  expect(sh(`bash /scripts/backup.sh /work/out`, { DATABASE_MIGRATION_URL: ownerUrl(db.name) }).code).toBe(0);
  backupA = files()[0]!;
  await new Promise((r) => setTimeout(r, 1100)); // the file name carries the second
  expect(sh(`bash /scripts/backup.sh /work/out`, { DATABASE_MIGRATION_URL: ownerUrl(db.name) }).code).toBe(0);
  backupB = files().find((f) => f !== backupA)!;
  sourceRows = (await state(db.name)).rows;
}, 600_000);

afterAll(async () => {
  for (const name of created) await admin?.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => undefined);
  await admin?.end();
  if (image) spawnSync("docker", ["run", "--rm", "-v", `${dockerPath(work)}:/work`, image, "bash", "-c", "rm -rf /work/*"], { timeout: 60_000 });
  rmSync(work, { recursive: true, force: true });
});

describe("successful restore", () => {
  it("restores everything, leaves no marker, and the source backup is unchanged", async () => {
    const before = readFileSync(join(work, "out", backupA));
    const target = await newTarget();
    const run = restore(target, backupA);
    expect(run.code, run.out).toBe(0);
    const after = await state(target);
    expect(after.marker).toBeUndefined();
    expect(after.rows).toBe(sourceRows);
    expect(after.tables).toBeGreaterThan(20);
    expect(readFileSync(join(work, "out", backupA)).equals(before)).toBe(true);
  }, 300_000);

  it("a restore that fails before writing anything (wrong passphrase) leaves the target empty, unmarked and reusable", async () => {
    const target = await newTarget();
    const failed = sh(`printf 'not-the-passphrase' > /tmp/pp && bash /scripts/restore.sh /work/out/${backupA}`, { DATABASE_MIGRATION_URL: ownerUrl(target) });
    expect(failed.code).not.toBe(0);
    expect(failed.out).toMatch(/nothing was written, the target is still empty/);
    expect(await state(target)).toMatchObject({ tables: 0, objects: 0, marker: undefined });
    expect(restore(target, backupA).code).toBe(0);
  }, 300_000);
});

describe("a restore interrupted partway", () => {
  it("reproduces the finding: tables and some rows remain, the target is marked, nothing is dropped, and the message says what to do", async () => {
    const { target, run } = await interrupted();
    expect(run.out).toMatch(/restore STOPPED PARTWAY/);
    expect(run.out).toMatch(/restore-reset-partial\.sh/);
    expect(run.out).toMatch(/Nothing was dropped/);
    const left = await state(target);
    expect(left.tables).toBeGreaterThan(20); // the tables exist...
    expect(left.rows).toBeLessThan(sourceRows); // ...but the data is incomplete
    expect(left.marker).toMatch(/^in-progress db=\d+ sha256=[0-9a-f]{64} at=\d{8}T\d{6}Z$/);
  }, 300_000);

  it("a retry is refused, says why, and changes nothing", async () => {
    const { target } = await interrupted();
    const before = await state(target);
    const retry = restore(target, backupA);
    expect(retry.code).not.toBe(0);
    expect(retry.out).toMatch(/not empty/);
    expect(retry.out).toMatch(/marker of a restore that stopped partway/);
    expect(await state(target)).toEqual(before);
  }, 300_000);

  it("a restore whose script is killed (SIGKILL, no clean-up possible) is marked too, and recovers the same way", async () => {
    const target = await newTarget();
    const run = restore(target, backupA, { FAKE_KILL_AFTER: String(cutPoint(backupA)) });
    expect(run.code).not.toBe(0);
    await new Promise((r) => setTimeout(r, 3000)); // let the orphaned pg_restore end
    await quiet(target);
    const left = await state(target);
    expect(left.marker).toMatch(/^in-progress db=\d+ sha256=/);
    expect(left.rows).toBeLessThan(sourceRows);
    expect(reset(target, backupA).code).toBe(0);
    expect(restore(target, backupA).code).toBe(0);
    expect((await state(target)).rows).toBe(sourceRows);
  }, 300_000);
});

describe("recovery: the guarded reset", () => {
  it("empties the marked target, then the SAME restore succeeds and matches the source; the backup is unchanged", async () => {
    const before = readFileSync(join(work, "out", backupA));
    const { target } = await interrupted();
    const run = reset(target, backupA);
    expect(run.code, run.out).toBe(0);
    expect(run.out).toMatch(/is empty again/);
    expect(await state(target)).toMatchObject({ tables: 0, objects: 0, marker: undefined });
    expect(restore(target, backupA).code).toBe(0);
    const done = await state(target);
    expect(done.rows).toBe(sourceRows);
    expect(done.marker).toBeUndefined();
    expect(readFileSync(join(work, "out", backupA)).equals(before)).toBe(true);
  }, 300_000);

  it("a repeated recovery attempt is harmless: the second reset finds nothing to do, and a reset after a finished restore refuses", async () => {
    const { target } = await interrupted();
    const first = reset(target, backupA);
    expect(first.code, first.out).toBe(0);
    const again = reset(target, backupA);
    expect(again.code, again.out).toBe(0);
    expect(again.out).toMatch(/nothing to do/);
    const rerun = restore(target, backupA);
    expect(rerun.code, rerun.out).toBe(0);
    const finished = await state(target);
    const late = reset(target, backupA);
    expect(late.code).not.toBe(0);
    expect(late.out).toMatch(/no restore marker/);
    expect(await state(target)).toEqual(finished); // a completed restore is never wiped
  }, 600_000);

  it("refuses an existing non-empty database that is not a failed restore, including the live source, and touches nothing", async () => {
    const liveBefore = await state(db.name);
    const live = reset(db.name, backupA);
    expect(live.code).not.toBe(0);
    expect(live.out).toMatch(/no restore marker/);
    expect(await state(db.name)).toEqual(liveBefore);
    const done = await newTarget();
    expect(restore(done, backupA).code).toBe(0);
    const doneBefore = await state(done);
    expect(restore(done, backupA).out).toMatch(/not empty/); // the restore itself never writes over data
    expect(await state(done)).toEqual(doneBefore);
  }, 600_000);

  it("refuses the wrong target: missing or different confirmation name, the postgres database, a different backup, a connected session, the app's own database", async () => {
    const { target } = await interrupted();
    const before = await state(target);
    const wrongName = reset(target, backupA, { RESTORE_RESET_CONFIRM_DATABASE: "some_other_database" });
    expect(wrongName.out).toMatch(/does not match the database/);
    expect(sh(`env -u RESTORE_RESET_CONFIRM_DATABASE bash /scripts/restore-reset-partial.sh /work/out/${backupA}`, { DATABASE_MIGRATION_URL: ownerUrl(target) }).out).toMatch(/RESTORE_RESET_CONFIRM_DATABASE/);
    expect(reset("postgres", backupA, { RESTORE_RESET_CONFIRM_DATABASE: "postgres" }).out).toMatch(/never a restore target/);
    const otherBackup = reset(target, backupB);
    expect(otherBackup.code).not.toBe(0);
    expect(otherBackup.out).toMatch(/does not belong to this database and this backup/);
    expect(reset(target, backupA, { APP_DATABASE_URL: `postgres://nexora_app:x@h:5432/${target}?sslmode=disable` }).out).toMatch(/in use by the application/);
    const session = targetPool(target);
    await session.query("select 1"); // a connected session
    try {
      expect(reset(target, backupA).out).toMatch(/other connection/);
    } finally {
      await session.end();
    }
    const damaged = sh(`mkdir -p /work/dmg && cp /work/out/${backupA} /work/out/${backupA}.sha256 /work/dmg/ && printf 'X' | dd of=/work/dmg/${backupA} bs=1 seek=300 conv=notrunc 2>/dev/null && bash /scripts/restore-reset-partial.sh /work/dmg/${backupA}`, { DATABASE_MIGRATION_URL: ownerUrl(target), RESTORE_RESET_CONFIRM_DATABASE: target });
    expect(damaged.out).toMatch(/checksum does not match/);
    expect(sh(`bash /scripts/restore-reset-partial.sh /work/out/missing.dump.gpg`, { DATABASE_MIGRATION_URL: ownerUrl(target), RESTORE_RESET_CONFIRM_DATABASE: target }).out).toMatch(/must both exist/);
    expect(await state(target)).toEqual(before); // every refusal left the partial database exactly as it was
  }, 600_000);

  it("a failure at the very END of the reset (after every drop and the public schema rebuild) rolls the whole transaction back: nothing is dropped, the marker and public schema are as before", async () => {
    const { target } = await interrupted();
    const before = await state(target);
    const publicBefore = await publicSchemaOf(target);
    const failed = reset(target, backupA, { FAKE_FAIL_AT_END: "1" });
    expect(failed.code).not.toBe(0);
    expect(failed.out).toMatch(/division by zero/);
    expect(failed.out).toMatch(/reset FAILED and rolled back: nothing was changed/);
    expect(await state(target)).toEqual(before);
    expect(await publicSchemaOf(target)).toEqual(publicBefore);
    const ok = reset(target, backupA); // the cause is gone: the same reset now completes
    expect(ok.code, ok.out).toBe(0);
    expect(await state(target)).toMatchObject({ tables: 0, marker: undefined });
  }, 600_000);

  it("never prints the passphrase, the database password or any row content", async () => {
    const { target, run } = await interrupted();
    const out = run.out + reset(target, backupA).out + restore(target, backupA).out;
    expect(out).not.toContain(passphrase);
    expect(out).not.toContain(pg.ownerPassword);
    expect(out).not.toMatch(/Valve|VL-9/);
  }, 600_000);
});

// Adversarial review of the reset (L-5 follow-up): the marker, the checksum, the typed name and "nobody connected" show that a restore stopped
// here, NOT that every object in the database came from it. These tests pin what the reset must refuse to delete.
describe("adversarial review: the reset deletes only what the interrupted restore could have created", () => {
  const exists = async (name: string, sql: string) => {
    const pool = targetPool(name);
    try { return Number((await pool.query(sql)).rows[0].n) > 0; } finally { await pool.end(); }
  };
  const run = async (name: string, ...statements: string[]) => {
    const pool = targetPool(name);
    try { for (const statement of statements) await pool.query(statement); } finally { await pool.end(); }
  };
  const oidOf = async (name: string) => Number((await admin.query("select oid from pg_database where datname = $1", [name])).rows[0].oid);
  const publicSchema = async (name: string) => {
    const pool = targetPool(name);
    try { return (await pool.query("select pg_get_userbyid(nspowner) owner, nspacl::text acl, obj_description(oid, 'pg_namespace') comment from pg_namespace where nspname = 'public'")).rows[0]; } finally { await pool.end(); }
  };

  it("objects and data an operator adds AFTER the failure (table, rows, schema, function) are not deleted: the reset refuses and names them", async () => {
    const { target } = await interrupted();
    await run(target, "create table public.ops_notes (id int, note text)", "insert into public.ops_notes values (1, 'keep me')", "create schema ops_extra", "create table ops_extra.kept (id int)", "create function public.ops_fn() returns int language sql as 'select 1'");
    const before = await state(target);
    const refused = reset(target, backupA);
    expect(refused.code, refused.out).not.toBe(0);
    expect(refused.out).toMatch(/NOT part of this backup/);
    expect(refused.out).toMatch(/public\.ops_notes/);
    expect(refused.out).toMatch(/ops_extra/);
    expect(refused.out).not.toMatch(/keep me/); // names only, never row content
    expect(await state(target)).toEqual(before);
    expect(await exists(target, "select count(*) n from public.ops_notes where note = 'keep me'")).toBe(true);
    expect(await exists(target, "select count(*) n from pg_namespace where nspname = 'ops_extra'")).toBe(true);
    expect(await exists(target, "select count(*) n from pg_proc where proname = 'ops_fn'")).toBe(true);
  }, 600_000);

  it("an object created by another session between the guards and the destructive statements is caught inside the same transaction", async () => {
    const { target } = await interrupted();
    const before = await state(target);
    const raced = reset(target, backupA, { FAKE_RACE_SQL: "create table public.raced_in (id int); insert into public.raced_in values (7)" });
    expect(raced.code, raced.out).not.toBe(0);
    expect(await exists(target, "select count(*) n from public.raced_in where id = 7")).toBe(true);
    expect(await state(target)).toMatchObject({ tables: before.tables + 1, marker: before.marker });
  }, 600_000);

  it("a finished restore that still carries a marker (a stale or forged one) is never reset: it looks complete", async () => {
    const target = await newTarget();
    expect(restore(target, backupA).code).toBe(0);
    const sha = readFileSync(join(work, "out", `${backupA}.sha256`), "utf8").split(/\s+/)[0];
    await admin.query(`alter database ${target} set nexora.restore_marker to 'in-progress db=${await oidOf(target)} sha256=${sha} at=20260101T000000Z'`);
    const finished = await state(target);
    const refused = reset(target, backupA);
    expect(refused.code, refused.out).not.toBe(0);
    expect(refused.out).toMatch(/looks like a finished restore/);
    expect(await state(target)).toMatchObject({ tables: finished.tables, rows: finished.rows });
  }, 600_000);

  it("the marker is bound to its own database: a marker naming another database id, or the old form without one, is refused", async () => {
    const { target } = await interrupted();
    const sha = readFileSync(join(work, "out", `${backupA}.sha256`), "utf8").split(/\s+/)[0];
    for (const forged of [`in-progress db=${(await oidOf(target)) + 1} sha256=${sha} at=20260101T000000Z`, `in-progress sha256=${sha} at=20260101T000000Z`]) {
      await admin.query(`alter database ${target} set nexora.restore_marker to '${forged}'`);
      const refused = reset(target, backupA);
      expect(refused.code, refused.out).not.toBe(0);
      expect(refused.out).toMatch(/marker/);
    }
    expect((await state(target)).tables).toBeGreaterThan(20);
  }, 600_000);

  it("the public schema keeps the owner, privileges and comment the operator gave it (reset must not hand back default ones)", async () => {
    const target = await newTarget();
    await run(target, "comment on schema public is 'operator comment'", "grant create on schema public to nexora_app");
    const configured = await publicSchema(target);
    expect(configured.acl).toMatch(/nexora_app=C/);
    const cut = cutPoint(backupA);
    expect(restore(target, backupA, { FAKE_CUT_BYTES: String(cut) }).code).not.toBe(0);
    await quiet(target);
    const run1 = reset(target, backupA);
    expect(run1.code, run1.out).toBe(0);
    expect(await publicSchema(target)).toEqual(configured);
    expect((await state(target)).tables).toBe(0);
  }, 600_000);

  it("default privileges the operator scoped to the public schema survive the reset (the public schema itself is never dropped or rebuilt)", async () => {
    const target = await newTarget();
    await run(target, "alter default privileges in schema public grant select on tables to nexora_app");
    expect(restore(target, backupA, { FAKE_CUT_BYTES: String(cutPoint(backupA)) }).code).not.toBe(0);
    await quiet(target);
    const publicBefore = await publicSchemaOf(target);
    const done = reset(target, backupA);
    expect(done.code, done.out).toBe(0);
    expect(await exists(target, "select count(*) n from pg_default_acl")).toBe(true);
    expect(await publicSchemaOf(target)).toEqual(publicBefore); // same schema object (oid), owner, privileges and comment
    expect((await state(target)).tables).toBe(0);
  }, 600_000);

  it("a marker on a database that holds nothing only clears the marker and does not rebuild the public schema", async () => {
    const target = await newTarget();
    await run(target, "comment on schema public is 'untouched'");
    const sha = readFileSync(join(work, "out", `${backupA}.sha256`), "utf8").split(/\s+/)[0];
    await admin.query(`alter database ${target} set nexora.restore_marker to 'in-progress db=${await oidOf(target)} sha256=${sha} at=20260101T000000Z'`);
    const oidBefore = (await admin.query("select 1")).rowCount;
    expect(oidBefore).toBe(1);
    const nspOid = async () => { const pool = targetPool(target); try { return (await pool.query("select oid::int o from pg_namespace where nspname = 'public'")).rows[0].o as number; } finally { await pool.end(); } };
    const before = await nspOid();
    const cleared = reset(target, backupA);
    expect(cleared.code, cleared.out).toBe(0);
    expect(await nspOid()).toBe(before); // the same schema object, not dropped and recreated
    expect((await publicSchema(target)).comment).toBe("untouched");
    expect((await state(target)).marker).toBeUndefined();
  }, 600_000);

  it("restore.sh also refuses a target that has objects outside public's tables (another schema, a function), so it never writes over them", async () => {
    const target = await newTarget();
    await run(target, "create schema ops_extra", "create table ops_extra.kept (id int)", "insert into ops_extra.kept values (1)");
    const refused = restore(target, backupA);
    expect(refused.code, refused.out).not.toBe(0);
    expect(refused.out).toMatch(/not empty/);
    expect(await exists(target, "select count(*) n from ops_extra.kept")).toBe(true);
    expect((await state(target)).marker).toBeUndefined();
    const other = await newTarget();
    await run(other, "create function public.leftover() returns int language sql as 'select 1'");
    expect(restore(other, backupA).out).toMatch(/not empty/);
  }, 600_000);

  it("the backup file that was verified is the one that was restored: a file swapped during the restore is detected, the target stays marked", async () => {
    const original = readFileSync(join(work, "out", backupA));
    const target = await newTarget();
    try {
      const swapped = restore(target, backupA, { FAKE_SWAP_FROM: `/work/out/${backupB}`, FAKE_SWAP_TO: `/work/out/${backupA}` });
      expect(swapped.code, swapped.out).not.toBe(0);
      expect(swapped.out).toMatch(/changed while it was being restored/);
      expect((await state(target)).marker).toMatch(/^in-progress /); // never reported as a finished restore
    } finally {
      writeFileSync(join(work, "out", backupA), original);
    }
  }, 600_000);

  it("the reset needs the passphrase and re-checks the backup bytes against the marker right before it runs", async () => {
    const { target } = await interrupted();
    const before = await state(target);
    const wrong = sh(`printf 'not-the-passphrase' > /tmp/pp && bash /scripts/restore-reset-partial.sh /work/out/${backupA}`, { DATABASE_MIGRATION_URL: ownerUrl(target), RESTORE_RESET_CONFIRM_DATABASE: target });
    expect(wrong.code).not.toBe(0);
    expect(wrong.out).toMatch(/cannot be read with this passphrase/);
    expect(await state(target)).toEqual(before);
    const original = readFileSync(join(work, "out", backupA));
    try {
      const swapped = reset(target, backupA, { FAKE_SWAP_FROM: `/work/out/${backupB}`, FAKE_SWAP_TO: `/work/out/${backupA}` });
      expect(swapped.code, swapped.out).not.toBe(0);
      expect(await state(target)).toEqual(before);
    } finally {
      writeFileSync(join(work, "out", backupA), original);
    }
  }, 600_000);
});

// Concurrency hardening (L-5): two restores at once, and an object created by another session while the reset is running.
describe("concurrency: two restore attempts on one target", () => {
  it("two restore.sh processes started together cannot both write: exactly one restores, the other is refused before touching anything, and the marker is not left misleading", async () => {
    const target = await newTarget();
    rmSync(join(work, "barrier"), { recursive: true, force: true });
    const env = { DATABASE_MIGRATION_URL: ownerUrl(target), FAKE_BARRIER: "/work/barrier" };
    const [a, b] = await Promise.all([shAsync(`bash /scripts/restore.sh /work/out/${backupA}`, env), shAsync(`bash /scripts/restore.sh /work/out/${backupA}`, env)]);
    const outcomes = [a, b];
    const winners = outcomes.filter((r) => r.code === 0);
    const losers = outcomes.filter((r) => r.code !== 0);
    expect(winners, JSON.stringify(outcomes.map((o) => [o.code, o.out]))).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]!.out).toMatch(/another restore or reset is running|other connection/);
    expect(losers[0]!.out).not.toMatch(/STOPPED PARTWAY/); // it never started writing, so it must not claim a partial restore
    const after = await state(target);
    expect(after.rows).toBe(sourceRows);
    expect(after.marker).toBeUndefined(); // the winner cleared its own marker; the loser never set one
    expect(winners[0]!.out).not.toMatch(/could not be removed/);
  }, 300_000);

  it("a restore started while another one is still running (a lock held by the first) is refused without writing, and the first still finishes", async () => {
    const target = await newTarget();
    rmSync(join(work, "barrier"), { recursive: true, force: true });
    const first = shAsync(`bash /scripts/restore.sh /work/out/${backupA}`, { DATABASE_MIGRATION_URL: ownerUrl(target), FAKE_BARRIER: "/work/barrier" });
    for (let i = 0; i < 100; i++) { // wait until the first one has passed its guards and is parked before pg_restore
      if (existsSync(join(work, "barrier")) && readdirSync(join(work, "barrier")).length > 0) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const second = restore(target, backupA);
    expect(second.code, second.out).not.toBe(0);
    expect(second.out).toMatch(/another restore or reset is running|other connection|not empty|marker/);
    expect((await first).code).toBe(0);
    expect((await state(target)).rows).toBe(sourceRows);
  }, 300_000);
});

describe("concurrency: interruption, retry and mixed operations", () => {
  it("when the winning restore is interrupted, the loser has written nothing, the marker is the winner's, and reset then restore recovers", async () => {
    const target = await newTarget();
    rmSync(join(work, "barrier"), { recursive: true, force: true });
    const env = { DATABASE_MIGRATION_URL: ownerUrl(target), FAKE_BARRIER: "/work/barrier", FAKE_CUT_BYTES: String(cutPoint(backupA)) };
    const results = await Promise.all([shAsync(`bash /scripts/restore.sh /work/out/${backupA}`, env), shAsync(`bash /scripts/restore.sh /work/out/${backupA}`, env)]);
    const refused = results.filter((r) => /another restore or reset is running/.test(r.out));
    const partial = results.filter((r) => /STOPPED PARTWAY/.test(r.out));
    expect(refused, JSON.stringify(results)).toHaveLength(1);
    expect(partial).toHaveLength(1);
    expect(refused[0]!.out).not.toMatch(/STOPPED PARTWAY|pg_restore: error/); // the loser never started a restore
    await quiet(target);
    const left = await state(target);
    expect(left.marker).toMatch(/^in-progress db=\d+ sha256=/);
    expect(left.rows).toBeLessThan(sourceRows);
    expect(reset(target, backupA).code).toBe(0);
    expect(restore(target, backupA).code).toBe(0);
    expect((await state(target)).rows).toBe(sourceRows);
  }, 600_000);

  it("a reset started while another reset is inside its transaction is refused; the first one completes", async () => {
    const { target } = await interrupted();
    let second: { code: number | null; out: string } | undefined;
    const first = await resetDuring(target, async () => { second = reset(target, backupA); });
    expect(second!.code, second!.out).not.toBe(0);
    expect(second!.out).toMatch(/another restore or reset is running/);
    expect(first.code, first.out).toBe(0);
    expect(await state(target)).toMatchObject({ tables: 0, marker: undefined });
  }, 600_000);

  it("a restore started on a marked target while a reset runs is refused (it cannot write into a database that is being emptied)", async () => {
    const { target } = await interrupted();
    let second: { code: number | null; out: string } | undefined;
    const first = await resetDuring(target, async () => { second = restore(target, backupA); });
    expect(second!.code).not.toBe(0);
    expect(second!.out).toMatch(/another restore or reset is running/);
    expect(first.code, first.out).toBe(0);
  }, 600_000);
});

describe("concurrency: another session creates an object while the reset runs", () => {
  /** Starts the reset with a 7 s pause injected at `before`, waits until its transaction is really sleeping, runs `during`, then returns the reset's result. */
  async function resetWhileSleeping(target: string, before: string, during: () => Promise<void>, injected = PAUSE_SQL) {
    const pending = shAsync(`bash /scripts/restore-reset-partial.sh /work/out/${backupA}`, { DATABASE_MIGRATION_URL: ownerUrl(target), RESTORE_RESET_CONFIRM_DATABASE: target, FAKE_SYNC_BEFORE: before, FAKE_SYNC_SQL: injected });
    let sleeping = false;
    let ended: { code: number | null; out: string } | undefined;
    void pending.then((r) => { ended = r; });
    for (let i = 0; i < 300 && !sleeping && !ended; i++) {
      // wait_event, not the query text: pg_stat_activity truncates long statements (a DO block) before the injected sleep
      sleeping = Number((await admin.query("select count(*) c from pg_stat_activity where datname = $1 and state = 'active' and wait_event = 'PgSleep'", [target])).rows[0].c) > 0;
      if (!sleeping) await new Promise((r) => setTimeout(r, 100));
    }
    expect(sleeping, `the reset transaction reached the synchronisation point (it ended first with: ${JSON.stringify(ended)})`).toBe(true);
    await during();
    return pending;
  }
  const syncPoint = (process.env.RR_SYNC_BEFORE ?? "-- sync-point: before the destructive statements");
  const syncSql = (process.env.RR_SYNC_SQL ?? PAUSE_SQL);
  const make = async (target: string, ...statements: string[]) => { const pool = targetPool(target); try { for (const st of statements) await pool.query(st); } finally { await pool.end(); } };
  const count = async (target: string, sql: string) => { const pool = targetPool(target); try { return Number((await pool.query(sql)).rows[0].n); } finally { await pool.end(); } };

  it("a table with a row created AFTER the reset's last scope check and BEFORE its destructive statements is never deleted", async () => {
    const { target } = await interrupted();
    const before = await state(target);
    const result = await resetWhileSleeping(target, syncPoint, () => make(target, "create table public.raced_table (id int)", "insert into public.raced_table values (42)"), syncSql);
    expect(await count(target, "select count(*) n from public.raced_table where id = 42"), result.out).toBe(1);
    // the reset may refuse (rolled back, database as it was plus the new table) or finish without touching it; it must never claim a clean result while deleting it
    if (result.code !== 0) expect(await state(target)).toMatchObject({ tables: before.tables + 1, marker: before.marker });
  }, 300_000);

  it("a schema (with a table) created in the same window survives too", async () => {
    const { target } = await interrupted();
    const result = await resetWhileSleeping(target, syncPoint, () => make(target, "create schema raced_schema", "create table raced_schema.kept (id int)", "insert into raced_schema.kept values (1)"), syncSql);
    expect(await count(target, "select count(*) n from raced_schema.kept"), result.out).toBe(1);
  }, 300_000);

  it("a view that someone builds on a restored table in that window is never silently dropped with it", async () => {
    const { target } = await interrupted();
    const result = await resetWhileSleeping(target, syncPoint, () => make(target, "create view public.raced_view as select id from public.shops"), syncSql);
    expect(await count(target, "select count(*) n from pg_views where viewname = 'raced_view'"), result.out).toBe(1);
  }, 300_000);
});

describe("the scripts themselves: no automatic destructive fallback", () => {
  const read = (name: string) => readFileSync(join("scripts", name), "utf8");
  it("restore.sh never drops, truncates or deletes anything", () => {
    expect(read("restore.sh")).not.toMatch(/\b(drop|truncate|delete\s+from|dropdb)\b/i);
  });
  it("no script or workflow calls the reset script: it is only ever named in messages and comments", () => {
    const files = [...readdirSync("scripts").filter((f) => /\.(sh|mjs)$/.test(f) && f !== "restore-reset-partial.sh").map((f) => join("scripts", f)), ".github/workflows/verify.yml"];
    for (const file of files) {
      for (const line of readFileSync(file, "utf8").split("\n").filter((l) => l.includes("restore-reset-partial"))) expect(line.trim(), `${file}: ${line}`).toMatch(/^(#|echo\b)|echo /);
    }
  });
});

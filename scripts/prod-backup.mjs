#!/usr/bin/env node
/**
 * Encrypted, restore-verified backup of the Nexora Production database (Windows).
 *
 *   node %USERPROFILE%\NexoraTools\prod-backup.mjs
 *
 * What it does, in order:
 *   1. Verifies the PostgreSQL tools against a pinned digest and removes anything an earlier,
 *      interrupted run left behind.
 *   2. Asks for the Production DIRECT connection string and a backup passphrase (hidden).
 *   3. Exports ONE read-only snapshot on Production. The fingerprint, the schema dump and
 *      `pg_dump` all read that same snapshot, so concurrent activity cannot mix into the backup.
 *   4. Streams `pg_dump -Fc` into GPG (AES-256). No plaintext dump file is written.
 *   5. Decrypts into a throwaway PostgreSQL 18 on 127.0.0.1, inside an EFS-encrypted folder, and
 *      compares rows, sequences, the full schema, owners and grants; then checks balances, stock,
 *      journals and the append-only triggers.
 *   6. Only if everything passes: flushes the file, gives it its final name in
 *      %USERPROFILE%\NexoraBackups and writes the checksum, manifest and recovery notes beside it.
 *   7. Stops the throwaway server and deletes its data. A separate watchdog process does the same
 *      if this one is killed; the next run sweeps up after a power cut.
 *
 * It never writes to Production and never puts the connection string, password or passphrase in
 * a command line, a file, or its output.
 *
 * Local rehearsal (never touches Production; source must be on 127.0.0.1, trust auth):
 *   node scripts/prod-backup.mjs --rehearse <port>
 * The passphrase is read from NEXORA_REHEARSAL_PASSPHRASE and files go to NEXORA_REHEARSAL_DIR.
 * NEXORA_REHEARSAL_PLAINTEXT_WORK=1 skips EFS (dummy data only).
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { rootCertificates } from "node:tls";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const EXPECTED_ENDPOINT = "ep-holy-paper-aou6g8vt";
const EXPECTED_DATABASE = "neondb";
const EXPECTED_ROLE = "neondb_owner";
// The whole host name, not a prefix: libpq would treat a comma-separated value as fallback servers.
const HOST_PATTERN = new RegExp(`^${EXPECTED_ENDPOINT}\\.(c-\\d+\\.)?ap-southeast-1\\.aws\\.neon\\.tech$`);

// Fixed locations. No environment variable can redirect them.
const HOME = os.homedir();
const PG_ROOT = path.join(HOME, "NexoraTools", "postgresql-18.7", "pgsql");
// SHA-256 over every file in bin, lib and share, taken from EDB's postgresql-18.7-1 x64 zip.
const PG_TREE_DIGEST = "190c402091e9029704d583765f9edd05e3aa43cadb3582ed9cf4234beef3d224";
const GPG_BIN = "C:\\Program Files\\Git\\usr\\bin"; // writable by administrators only
const SYSTEM32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const tool = (name) => path.join(PG_ROOT, "bin", `${name}.exe`);
const GPG = path.join(GPG_BIN, "gpg.exe");
const GPGCONF = path.join(GPG_BIN, "gpgconf.exe");
const WORK_BASE = path.join(HOME, ".nexora-backup-work");
const SCRIPT = fileURLToPath(import.meta.url);
const TIMEOUT_MS = 10 * 60 * 1000;

const rehearseAt = process.argv.indexOf("--rehearse");
const REHEARSAL = rehearseAt !== -1;

class Stop extends Error {}
const stop = (message) => {
  throw new Stop(message);
};
const step = (message) => console.log(`\n> ${message}`);
const ok = (message) => console.log(`  OK  ${message}`);

const secrets = [];
const redact = (text) => secrets.reduce((t, s) => t.split(s).join("[redacted]"), String(text));

// Children get a minimal environment: no inherited PG* variables, app secrets or PATH.
const baseEnv = {
  SystemRoot: process.env.SystemRoot,
  windir: process.env.SystemRoot,
  ComSpec: path.join(SYSTEM32, "cmd.exe"),
  PATH: [path.join(PG_ROOT, "bin"), GPG_BIN, SYSTEM32].join(";"),
  USERPROFILE: HOME,
  TEMP: os.tmpdir(),
  TMP: os.tmpdir(),
};

function run(file, args, env) {
  const result = spawnSync(file, args, { env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true, timeout: TIMEOUT_MS });
  if (result.error) stop(`Could not run ${path.basename(file)}: ${result.error.code}`);
  return { code: result.status, out: (result.stdout ?? "").replace(/\r/g, ""), err: redact(result.stderr ?? "") };
}

// ---------------------------------------------------------------- input

function promptHidden(label) {
  if (!process.stdin.isTTY) stop("Run this in an interactive terminal, so the input can be hidden.");
  return new Promise((resolve, reject) => {
    process.stdout.write(label);
    const input = process.stdin;
    let value = "";
    const finish = (error) => {
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      process.stdout.write("\n");
      if (error) reject(new Stop(error));
      else resolve(value);
    };
    const onData = (chunk) => {
      const text = chunk.replace(/\x1b\[20[01]~/g, ""); // bracketed-paste markers
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === "\u0003") return finish("Cancelled.");
        if (ch === "\r" || ch === "\n") {
          return finish(text.slice(i + 1).trim() ? "More than one line was pasted. Run it again." : undefined);
        }
        if (ch === "\b" || ch === "\u007f") value = value.slice(0, -1);
        // Anything else would be stored invisibly (an arrow key would add "[D").
        else if (ch < " ") return finish("A control or arrow key was pressed. Run it again and only type, paste or Backspace.");
        else value += ch;
      }
    };
    input.setEncoding("utf8");
    input.setRawMode(true);
    input.resume();
    input.on("data", onData);
  });
}

function parseProductionUrl(raw) {
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    stop("That is not a valid connection string.");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) stop("The connection string must start with postgresql://");
  const host = url.hostname.toLowerCase();
  if (host.split(".")[0] === `${EXPECTED_ENDPOINT}-pooler`) stop("That is the POOLED endpoint. Turn off 'Connection pooling' in Neon and copy the direct string.");
  if (!HOST_PATTERN.test(host)) stop(`Wrong host. Expected ${EXPECTED_ENDPOINT}.<region>.aws.neon.tech (Production, branch main).`);
  if (url.port && url.port !== "5432") stop("Unexpected port. Expected 5432.");
  if (url.pathname !== `/${EXPECTED_DATABASE}`) stop(`Wrong database. Expected ${EXPECTED_DATABASE}.`);
  if (url.username !== EXPECTED_ROLE) stop(`Wrong role. Expected ${EXPECTED_ROLE}.`);
  // libpq lets query parameters override the host, so only the two Neon adds are accepted.
  // The key is not echoed: a badly pasted string could put part of the password there.
  for (const key of url.searchParams.keys()) {
    if (!["sslmode", "channel_binding"].includes(key)) stop("The connection string has an unexpected option.");
  }
  if (url.hash) stop("The connection string has an unexpected fragment.");
  const password = decodeURIComponent(url.password);
  if (!password) stop("The connection string has no password.");
  secrets.push(raw.trim(), password);
  if (url.password !== password) secrets.push(url.password);
  return { host, password };
}

function checkPassphrase(passphrase, connection) {
  if (passphrase.length < 16) stop("The passphrase is shorter than 16 characters.");
  if (!/^[\x20-\x7e]+$/.test(passphrase)) stop("Use only plain English letters, digits, symbols and spaces, so it types the same on any computer.");
  if (passphrase !== passphrase.trim()) stop("The passphrase starts or ends with a space.");
  const lower = passphrase.toLowerCase();
  const looksLikeConnection = /postgres(ql)?:\/\/|neon\.tech/.test(lower);
  const fromConnection =
    connection && (passphrase.includes(connection.password) || connection.raw.includes(passphrase) || passphrase.includes(connection.raw));
  if (looksLikeConnection || fromConnection) {
    stop("The passphrase contains the connection string or database password (still on your clipboard?). Choose a separate one.");
  }
}

// ---------------------------------------------------------------- tools and leftovers

function toolsDigest(root) {
  const entries = [];
  for (const dir of ["bin", "lib", "share"]) {
    for (const e of fs.readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })) {
      if (e.isFile()) entries.push(path.relative(root, path.join(e.parentPath, e.name)).replace(/\\/g, "/"));
    }
  }
  const hash = createHash("sha256");
  for (const rel of entries.sort()) {
    hash.update(`${rel}\t${createHash("sha256").update(fs.readFileSync(path.join(root, rel))).digest("hex")}\n`);
  }
  return hash.digest("hex");
}

function writableByOthers(target) {
  const listing = run(path.join(SYSTEM32, "icacls.exe"), [target], baseEnv).out;
  return listing
    .split("\n")
    .some((line) => /(Everyone|BUILTIN\\Users|Authenticated Users):/.test(line) && !/\(DENY\)/.test(line) && /\((?:[A-Z]+,)*(F|M|W|WD|AD)(?:,[A-Z]+)*\)/.test(line));
}

function ownerOnly(dir) {
  const sid = /S-1-[\d-]+/.exec(run(path.join(SYSTEM32, "whoami.exe"), ["/user"], baseEnv).out)?.[0];
  if (!sid) stop("Could not read your Windows account id.");
  const set = run(path.join(SYSTEM32, "icacls.exe"), [dir, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F"], baseEnv);
  if (set.code !== 0) stop(`Could not restrict the permissions of ${dir}.`);
  if (writableByOthers(dir) || /(Everyone|BUILTIN\\Users|Authenticated Users):/.test(run(path.join(SYSTEM32, "icacls.exe"), [dir], baseEnv).out)) {
    stop(`${dir} is still accessible to other users.`);
  }
}

const isRunning = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function stopServer(work) {
  const data = path.join(work, "data");
  if (fs.existsSync(path.join(data, "postmaster.pid"))) {
    spawnSync(tool("pg_ctl"), ["-D", data, "-m", "immediate", "-w", "stop"], { env: baseEnv, stdio: "ignore", windowsHide: true, timeout: 60000 });
  }
}

function remove(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
    return true;
  } catch {
    console.error(`  !!  Could not delete ${target}. Delete it by hand.`);
    return false;
  }
}

function stopGpgAgent(gpgHome) {
  spawnSync(GPGCONF, ["--kill", "gpg-agent"], { env: gpgEnvFor(gpgHome), stdio: "ignore", windowsHide: true, timeout: 30000 });
}

// GPG here is the MSYS build shipped with Git: it needs a /c/... path, and a short one for its agent socket.
function gpgEnvFor(home) {
  return { ...baseEnv, GNUPGHOME: home.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, "/") };
}

/** Removes what a killed run left behind. Refuses while another run is alive. */
function sweepLeftovers(destination) {
  const lock = path.join(WORK_BASE, "lock");
  if (fs.existsSync(lock) && isRunning(Number(fs.readFileSync(lock, "utf8")))) stop("Another backup run is in progress.");
  let swept = 0;
  for (const name of fs.readdirSync(WORK_BASE)) {
    if (!name.startsWith("run-")) continue;
    const work = path.join(WORK_BASE, name);
    stopServer(work);
    if (!remove(work)) stop("A previous run's temporary database could not be removed.");
    swept++;
  }
  for (const name of fs.readdirSync(HOME)) {
    if (!/^\.nxgpg-[0-9a-f]{8}$/.test(name)) continue;
    stopGpgAgent(path.join(HOME, name));
    remove(path.join(HOME, name));
  }
  if (fs.existsSync(destination)) {
    for (const name of fs.readdirSync(destination)) {
      if (/^nexora-.*\.dump\.gpg\.partial$/.test(name)) remove(path.join(destination, name));
    }
  }
  if (swept) ok(`Removed ${swept} temporary database(s) left by an interrupted run`);
  fs.writeFileSync(lock, String(process.pid));
}

/** Runs detached: if the main process dies without cleaning up, stop the server and delete its data. */
async function watchdog([pid, work, gpgHome, partial]) {
  if (path.dirname(work) !== WORK_BASE) return;
  while (fs.existsSync(work) && isRunning(Number(pid))) await new Promise((r) => setTimeout(r, 1000));
  if (!fs.existsSync(work)) return;
  // A server that is still starting may not have written its pid file yet, so try more than once.
  for (let attempt = 0; attempt < 5 && fs.existsSync(work); attempt++) {
    await new Promise((r) => setTimeout(r, 2000));
    stopServer(work);
    try {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch {
      // next attempt, and the next run sweeps it up
    }
  }
  stopGpgAgent(gpgHome);
  for (const target of [gpgHome, partial]) fs.rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  // Its own lock only: a stale one could block a later run if Windows reused the process id.
  const lock = path.join(WORK_BASE, "lock");
  if (fs.existsSync(lock) && fs.readFileSync(lock, "utf8") === pid) fs.rmSync(lock, { force: true });
}

async function prepareWorkBase() {
  fs.mkdirSync(WORK_BASE, { recursive: true });
  ownerOnly(WORK_BASE);
  if (REHEARSAL && process.env.NEXORA_REHEARSAL_PLAINTEXT_WORK === "1") {
    console.log("  --  Rehearsal: temporary database is NOT encrypted (dummy data only)");
    return;
  }
  const cipher = path.join(SYSTEM32, "cipher.exe");
  const probe = path.join(WORK_BASE, "efs-probe");
  const encrypted = () => {
    fs.writeFileSync(probe, "probe");
    const listing = run(cipher, ["/c", probe], baseEnv).out;
    fs.rmSync(probe);
    return /(^|\n)E\s+efs-probe/.test(listing);
  };
  if (!encrypted()) {
    console.log("\nThe restore test writes a temporary copy of the database to disk, so that folder must be encrypted.");
    console.log("Windows will use EFS. If your account has no EFS certificate yet, Windows creates one now.");
    console.log("It protects only this temporary folder; your backup file does not depend on it.");
    if ((await promptHidden("Type YES to encrypt the temporary folder: ")) !== "YES") stop("Not confirmed.");
    run(cipher, ["/e", WORK_BASE], baseEnv);
    if (!encrypted()) stop("Windows could not encrypt the temporary folder (EFS may be disabled by policy). Nothing was written.");
  }
  ok("Temporary database folder is EFS-encrypted");
}

// ---------------------------------------------------------------- database

function psql(env, args, what) {
  const r = run(tool("psql"), ["-X", "-q", "-v", "ON_ERROR_STOP=1", "--no-password", ...args], env);
  if (r.code !== 0) stop(`${what} failed:\n${r.err.trim()}`);
  return r.out;
}

/** Opens a read-only transaction, exports its snapshot and keeps it open until release(). */
async function holdSnapshot(env) {
  const child = spawn(tool("psql"), ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "--no-password"], { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  child.stdin.on("error", () => {});
  child.stdin.write("SET idle_in_transaction_session_timeout = 0;\nBEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSELECT 'snapshot=' || pg_export_snapshot();\n");
  const deadline = Date.now() + 60000;
  let match;
  while (!(match = /snapshot=([0-9A-F-]+)/.exec(out))) {
    if (child.exitCode !== null || Date.now() > deadline) {
      child.kill();
      stop(`Could not open a snapshot on the source:\n${redact(err).trim()}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    id: match[1],
    alive: () => child.exitCode === null,
    async release() {
      if (child.exitCode !== null) return;
      child.stdin.end("COMMIT;\n");
      const timer = setTimeout(() => child.kill(), 10000);
      await once(child, "close");
      clearTimeout(timer);
    },
  };
}

// Session settings are pinned so the same row prints identically on Neon and locally.
const fingerprintSql = (snapshot) => String.raw`
\pset tuples_only on
\pset format unaligned
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
${snapshot ? `SET TRANSACTION SNAPSHOT '${snapshot}';` : ""}
SET LOCAL search_path = pg_catalog;
SET LOCAL TimeZone = 'UTC';
SET LOCAL DateStyle = 'ISO, MDY';
SET LOCAL IntervalStyle = 'postgres';
SET LOCAL extra_float_digits = 1;
SET LOCAL bytea_output = 'hex';
SELECT format($f$SELECT %L, count(*), md5(coalesce(string_agg(t::text, chr(10) ORDER BY t::text COLLATE "C"), '')) FROM %I.%I t$f$, 'data ' || n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r','m') AND n.nspname IN ('public','drizzle','neon_auth') ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C" \gexec
SELECT 'relation', n.nspname, c.relname, c.relkind, pg_get_userbyid(c.relowner), coalesce(c.relacl::text, '-') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public','drizzle','neon_auth') ORDER BY n.nspname::text COLLATE "C", c.relname::text COLLATE "C";
SELECT 'extension', extname, extversion FROM pg_extension ORDER BY extname::text COLLATE "C";
SELECT 'schema', nspname, pg_get_userbyid(nspowner), coalesce(nspacl::text, '-') FROM pg_namespace WHERE nspname IN ('public','drizzle','neon_auth') ORDER BY nspname::text COLLATE "C";
SELECT 'default_acl', pg_get_userbyid(defaclrole), defaclobjtype, defaclacl::text FROM pg_default_acl ORDER BY pg_get_userbyid(defaclrole)::text COLLATE "C", defaclobjtype::text COLLATE "C";
SELECT 'large_objects', count(*) FROM pg_largeobject_metadata;
ROLLBACK;
`;

// Sequences are not transactional, so they are read separately, with is_called.
const SEQUENCE_SQL = String.raw`
\pset tuples_only on
\pset format unaligned
SELECT format('SELECT %L, last_value, is_called FROM %I.%I', n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind = 'S' AND n.nspname IN ('public','drizzle','neon_auth') ORDER BY 1 \gexec
`;

function readSequences(env, sqlFile) {
  const map = new Map();
  for (const line of psql(env, ["-f", sqlFile], "Reading sequences").trim().split("\n").filter(Boolean)) {
    const [name, last, called] = line.split("|");
    map.set(name, { last: BigInt(last), called: called === "t" });
  }
  return map;
}

/** The dumped value must be what the source held before the dump, after it, or in between. */
function checkSequences(before, after, restored) {
  const position = (s) => s.last * 2n + (s.called ? 1n : 0n);
  if (before.size !== restored.size || after.size !== restored.size) stop("The set of sequences does not match.");
  for (const [name, value] of restored) {
    const a = before.get(name);
    const b = after.get(name);
    if (!a || !b) stop(`Sequence ${name} is missing from the source.`);
    const [low, high] = position(a) <= position(b) ? [position(a), position(b)] : [position(b), position(a)];
    if (position(value) < low || position(value) > high) stop(`Sequence ${name} was not restored to the source's value.`);
  }
}

/** Full schema as SQL, including views, defaults, function definitions, owners and grants. */
function schemaDump(env, snapshot) {
  const args = ["--schema-only", "--no-password", ...(snapshot ? [`--snapshot=${snapshot}`] : [])];
  const r = run(tool("pg_dump"), args, env);
  if (r.code !== 0) stop(`Reading the schema failed:\n${r.err.trim()}`);
  // Only the header comments and the per-run random \restrict key differ between identical databases.
  return r.out
    .split("\n")
    .filter((l) => !/^(--|\\restrict |\\unrestrict )/.test(l) && l.trim() !== "")
    .join("\n");
}

function firstDifference(a, b) {
  const left = a.split("\n");
  const right = b.split("\n");
  const i = left.findIndex((line, n) => line !== right[n]);
  const at = i === -1 ? left.length : i;
  return `    source:   ${(left[at] ?? "(nothing)").slice(0, 160)}\n    restored: ${(right[at] ?? "(nothing)").slice(0, 160)}`;
}

// Names of what differs, without hashes or row content.
function differences(a, b) {
  const left = new Set(a.split("\n"));
  const right = new Set(b.split("\n"));
  const names = new Set();
  for (const line of [...left].filter((l) => !right.has(l)).concat([...right].filter((l) => !left.has(l)))) {
    const f = line.split("|");
    names.add(f[0].startsWith("data ") ? f[0] : f.slice(0, 3).join(" "));
  }
  return [...names].slice(0, 25).map((n) => `    - ${n}`).join("\n");
}

const gpgArgs = ["--batch", "--quiet", "--no-symkey-cache", "--pinentry-mode", "loopback", "--passphrase-fd", "0"];

/**
 * Waits for a two-process pipeline. The first one to fail (or a timeout) kills the other, so a
 * broken pipe can never leave the run hanging. Both must exit 0.
 */
async function awaitPipeline(parts, timeoutMs = TIMEOUT_MS) {
  let failure;
  const killAll = () => parts.forEach(({ child }) => child.exitCode === null && child.kill());
  const timer = setTimeout(() => {
    failure ??= "Timed out.";
    killAll();
  }, timeoutMs);
  await Promise.all(
    parts.map(
      ({ name, child }) =>
        new Promise((resolve) => {
          let stderr = "";
          child.stderr.on("data", (d) => (stderr += d));
          const failed = (why) => {
            failure ??= `${name} failed (${why}):\n${redact(stderr).trim()}`;
            killAll();
          };
          child.on("error", (error) => {
            failed(error.code);
            resolve();
          });
          child.on("close", (code, signal) => {
            if (code !== 0) failed(`exit ${code ?? signal}`);
            resolve();
          });
        }),
    ),
  );
  clearTimeout(timer);
  if (failure) stop(failure);
}

async function dumpEncrypted(pgEnv, gpgEnv, passphrase, snapshot, outFile) {
  const out = fs.openSync(outFile, "wx");
  try {
    const gpg = spawn(GPG, [...gpgArgs, "--symmetric", "--cipher-algo", "AES256", "--output", "-"], { env: gpgEnv, stdio: ["pipe", out, "pipe"], windowsHide: true });
    gpg.stdin.on("error", () => {});
    // gpg reads the first line of stdin as the passphrase and encrypts the rest.
    gpg.stdin.write(`${passphrase}\n`);
    const dump = spawn(tool("pg_dump"), ["--format=custom", "--no-password", `--snapshot=${snapshot}`], { env: pgEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    dump.stdout.pipe(gpg.stdin);
    // Both must succeed: gpg exits 0 even when pg_dump failed and sent it nothing.
    await awaitPipeline([
      { name: "pg_dump", child: dump },
      { name: "GPG encryption", child: gpg },
    ]);
  } finally {
    fs.closeSync(out);
  }
}

async function restoreEncrypted(file, pgEnv, gpgEnv, passphrase) {
  const gpg = spawn(GPG, [...gpgArgs, "--decrypt"], { env: gpgEnv, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  gpg.stdin.on("error", () => {});
  gpg.stdin.write(`${passphrase}\n`);
  fs.createReadStream(file).pipe(gpg.stdin);
  const restore = spawn(tool("pg_restore"), ["--exit-on-error", "--no-password", "--dbname", EXPECTED_DATABASE], { env: pgEnv, stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
  restore.stdin.on("error", () => {});
  gpg.stdout.pipe(restore.stdin);
  await awaitPipeline([
    { name: "pg_restore", child: restore },
    { name: "GPG decryption", child: gpg },
  ]);
}

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const ROLE_SQL = [
  "CREATE ROLE neon_superuser NOLOGIN",
  "CREATE ROLE neon_auth NOLOGIN",
  "CREATE ROLE neon_service NOLOGIN",
  "CREATE ROLE neon_extension_manager NOLOGIN",
  "CREATE ROLE token_roles NOLOGIN",
  "CREATE ROLE neondb_owner NOLOGIN CREATEDB CREATEROLE BYPASSRLS",
  "GRANT neon_superuser, neon_auth TO neondb_owner",
  `CREATE DATABASE ${EXPECTED_DATABASE} OWNER neondb_owner`,
];

async function startThrowawayServer(work, env) {
  const dataDir = path.join(work, "data");
  const password = randomBytes(24).toString("hex");
  secrets.push(password);
  const pwFile = path.join(work, "pw");
  fs.writeFileSync(pwFile, password);
  const init = run(tool("initdb"), ["-D", dataDir, "-U", "cloud_admin", "-A", "scram-sha-256", `--pwfile=${pwFile}`, "-E", "UTF8", "--locale-provider=builtin", "--builtin-locale=C.UTF-8"], env);
  fs.rmSync(pwFile);
  if (init.code !== 0) stop(`initdb failed:\n${init.err.trim()}`);
  const port = await freePort();
  // stdio is ignored: on Windows the server would otherwise inherit our pipes and never release them.
  // No log file: Windows does not apply EFS to the one pg_ctl creates, and server errors can quote rows.
  const options = `-p ${port} -h 127.0.0.1 -c logging_collector=off -c log_min_messages=panic -c log_min_error_statement=panic`;
  const started = spawnSync(tool("pg_ctl"), ["-D", dataDir, "-o", options, "-w", "start"], { env, stdio: "ignore", windowsHide: true, timeout: 120000 });
  if (started.status !== 0) stop("The throwaway PostgreSQL server did not start.");
  const local = { ...env, PGHOST: "127.0.0.1", PGPORT: String(port), PGUSER: "cloud_admin", PGPASSWORD: password, PGDATABASE: "postgres", PGREQUIREAUTH: "scram-sha-256", PGSSLMODE: "disable", PGGSSENCMODE: "disable" };
  psql(local, ROLE_SQL.flatMap((sql) => ["-c", sql]), "Preparing the throwaway server");
  return { ...local, PGDATABASE: EXPECTED_DATABASE };
}

function checkRestoredData(env) {
  const scalar = (sql) => psql(env, ["-At", "-c", sql], "Checking the restored copy").trim();
  const party = scalar(`select count(*) from party_balances b
    full join (select party_type, party_id, sum(debit_paise - credit_paise) s from ledger_entries group by 1, 2) l using (party_type, party_id)
    where coalesce(b.balance_paise, 0) <> coalesce(l.s, 0)`);
  if (party !== "0") stop(`${party} party balance(s) do not equal the sum of ledger_entries.`);
  ok("Party balances match the ledger");
  const stock = scalar(`select count(*) from (select product_id, godown_id, sum(qty_base) s from stock_levels group by 1, 2) c
    full join (select product_id, godown_id, sum(qty_base) s from stock_movements group by 1, 2) m using (product_id, godown_id)
    where coalesce(c.s, 0) <> coalesce(m.s, 0)`);
  if (stock !== "0") stop(`${stock} product/godown stock level(s) do not equal the sum of stock_movements.`);
  ok("Stock levels match the movements in every godown");
  const journals = scalar("select count(*) from (select journal_id from journal_lines group by 1 having sum(debit_paise) <> sum(credit_paise)) x");
  if (journals !== "0") stop(`${journals} journal(s) do not balance.`);
  ok("Every journal balances");

  for (const table of ["ledger_entries", "stock_movements", "audit_log"]) {
    if (scalar(`select exists (select 1 from ${table})`) !== "t") {
      console.log(`  --  ${table} is empty, so its triggers could not be exercised`);
      continue;
    }
    for (const sql of [`update ${table} set shop_id = shop_id`, `delete from ${table}`]) {
      const r = run(tool("psql"), ["-X", "-q", "--no-password", "-c", "begin", "-c", sql, "-c", "rollback"], env);
      if (!/append-only/.test(r.err)) stop(`The append-only trigger on ${table} did not refuse: ${sql}`);
    }
  }
  ok("Append-only triggers refuse updates and deletes");
}

// ---------------------------------------------------------------- output

const sha256 = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function writeDurably(file, content) {
  const fd = fs.openSync(file, "w");
  try {
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

const recoveryText = (name, hash) => `NEXORA BACKUP RECOVERY

File:    ${name}
SHA-256: ${hash}

You need: this file, the backup passphrase (from your password manager), and a Windows computer with
  - PostgreSQL 18 (https://www.enterprisedb.com/download-postgresql-binaries). The database uses the
    extensions plpgsql, pg_trgm and pgcrypto, which are included in that download.
  - GPG (https://www.gpg4win.org).
Restore into a LOCAL, empty PostgreSQL only. Never restore straight over Production.

The restored copy is real shop data. Before you start, turn off Windows clipboard history. Error
messages can quote customer data, so do not paste or screenshot them without removing it.

IF ANY STEP FAILS, or you stop early, or the window closes or the power goes: DO STEP 6.

Use ONE Command Prompt (cmd.exe) window, not PowerShell. Run every command in the folder that holds
this file, after adding your PostgreSQL "bin" folder to PATH, for example:
     set "PATH=C:\\pgsql\\bin;%PATH%"

1. Check the file. The hash must equal the SHA-256 above.
     certutil -hashfile ${name} SHA256

2. Make a private, encrypted folder and start an empty local server in it. If the folder already
   exists, do step 6 first. If cipher fails (Windows Home has no EFS), stop unless the drive is
   protected by device encryption.
     mkdir "%USERPROFILE%\\nexora-restore"
     icacls "%USERPROFILE%\\nexora-restore" /inheritance:r /grant:r "%USERDOMAIN%\\%USERNAME%:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"
     cipher /e "%USERPROFILE%\\nexora-restore"
     powershell -NoProfile -Command "[guid]::NewGuid().ToString('N')" > "%USERPROFILE%\\nexora-restore\\pw"
     set /p PGPASSWORD=<"%USERPROFILE%\\nexora-restore\\pw"
     initdb -D "%USERPROFILE%\\nexora-restore\\data" -U cloud_admin -E UTF8 --locale-provider=builtin --builtin-locale=C.UTF-8 -A scram-sha-256 --pwfile="%USERPROFILE%\\nexora-restore\\pw"
     del "%USERPROFILE%\\nexora-restore\\pw"
     pg_ctl -D "%USERPROFILE%\\nexora-restore\\data" -o "-p 55432 -h 127.0.0.1 -c logging_collector=off -c log_min_messages=panic -c log_min_error_statement=panic" -w start

3. Create the roles and the empty database.
${ROLE_SQL.map((sql) => `     psql -h 127.0.0.1 -p 55432 -U cloud_admin -d postgres -c "${sql}"`).join("\n")}

4. Decrypt into the private folder. GPG asks for the passphrase. This file is PLAINTEXT.
     gpg --no-symkey-cache -o "%USERPROFILE%\\nexora-restore\\nexora.dump" -d ${name}
     gpgconf --kill gpg-agent

5. Restore. It must finish with no errors. Then check the data you need.
     pg_restore --exit-on-error -h 127.0.0.1 -p 55432 -U cloud_admin -d ${EXPECTED_DATABASE} "%USERPROFILE%\\nexora-restore\\nexora.dump"
     del "%USERPROFILE%\\nexora-restore\\nexora.dump"
     psql -h 127.0.0.1 -p 55432 -U cloud_admin -d ${EXPECTED_DATABASE} -c "select count(*) from drizzle.__drizzle_migrations"

6. Clean up. ALWAYS do this, also after a failure. A command for something that was never created
   reports an error; carry on with the next one.
     pg_ctl -D "%USERPROFILE%\\nexora-restore\\data" -m immediate -w stop
     gpgconf --kill gpg-agent
     rmdir /s /q "%USERPROFILE%\\nexora-restore"
     set PGPASSWORD=

Restoring into Neon needs its own plan: role passwords are not in the backup, and the two
"ALTER DEFAULT PRIVILEGES FOR ROLE cloud_admin" entries cannot be applied there.
`;

// ---------------------------------------------------------------- main

async function main() {
  if (process.platform !== "win32") stop("This script is written for Windows.");
  for (const file of [tool("pg_dump"), tool("pg_restore"), tool("psql"), tool("initdb"), tool("pg_ctl"), GPG, GPGCONF]) {
    if (!fs.existsSync(file)) stop(`Missing: ${file}`);
  }
  if (!REHEARSAL && (writableByOthers(SCRIPT) || writableByOthers(path.dirname(SCRIPT)))) {
    stop("Other users on this computer can modify this script. Run your copy in %USERPROFILE%\\NexoraTools.");
  }
  if (writableByOthers(path.join(PG_ROOT, "bin")) || toolsDigest(PG_ROOT) !== PG_TREE_DIGEST) {
    stop("The PostgreSQL tools do not match the pinned official build. Do not use them.");
  }

  const destination = REHEARSAL ? process.env.NEXORA_REHEARSAL_DIR : path.join(HOME, "NexoraBackups");
  if (!destination) stop("Set NEXORA_REHEARSAL_DIR.");
  fs.mkdirSync(destination, { recursive: true });
  if (/onedrive|dropbox|google drive/i.test(fs.realpathSync.native(destination))) stop("The backup folder is inside a synced folder.");
  ownerOnly(destination);

  await prepareWorkBase();
  sweepLeftovers(destination);
  ok("Tools verified, folders restricted");

  let sourceEnv, passphrase;
  if (REHEARSAL) {
    const port = process.argv[rehearseAt + 1];
    if (!/^\d+$/.test(port ?? "")) stop("Usage: --rehearse <local port>");
    sourceEnv = { ...baseEnv, PGHOST: "127.0.0.1", PGPORT: port, PGUSER: EXPECTED_ROLE, PGDATABASE: EXPECTED_DATABASE, PGSSLMODE: "disable" };
    passphrase = process.env.NEXORA_REHEARSAL_PASSPHRASE;
    if (!passphrase) stop("Set NEXORA_REHEARSAL_PASSPHRASE.");
    checkPassphrase(passphrase);
    console.log(`REHEARSAL against 127.0.0.1:${port}. Production is not contacted.`);
  } else {
    console.log("\nNexora Production backup. Read-only on Production.\n");
    const raw = (await promptHidden("Paste the Production DIRECT connection string (hidden): ")).trim();
    const { host, password } = parseProductionUrl(raw);
    ok(`Endpoint ${EXPECTED_ENDPOINT}, database ${EXPECTED_DATABASE}, role ${EXPECTED_ROLE}`);
    console.log("\nChoose a NEW backup passphrase of 16+ characters and save it in your password manager FIRST.");
    console.log("Without it the backup cannot be opened by anyone, including you.");
    passphrase = await promptHidden("Backup passphrase (hidden): ");
    checkPassphrase(passphrase, { raw, password });
    if ((await promptHidden("Type it again (hidden): ")) !== passphrase) stop("The two passphrases do not match.");
    sourceEnv = {
      ...baseEnv,
      PGHOST: host, PGPORT: "5432", PGUSER: EXPECTED_ROLE, PGPASSWORD: password, PGDATABASE: EXPECTED_DATABASE,
      PGSSLMODE: "verify-full", PGCHANNELBINDING: "require", PGGSSENCMODE: "disable", PGREQUIREAUTH: "scram-sha-256",
      PGCONNECT_TIMEOUT: "30",
    };
  }
  secrets.push(passphrase);
  sourceEnv.PGOPTIONS = "-c default_transaction_read_only=on";
  sourceEnv.PGAPPNAME = "nexora-backup";

  const id = randomBytes(4).toString("hex");
  const work = path.join(WORK_BASE, `run-${id}`);
  const gpgHome = path.join(HOME, `.nxgpg-${id}`);
  const stamp = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  const name = `nexora-${REHEARSAL ? "REHEARSAL" : "prod"}-${stamp}-${id}.dump.gpg`;
  const finalFile = path.join(destination, name);
  const partial = `${finalFile}.partial`;
  fs.mkdirSync(work);
  fs.mkdirSync(gpgHome);
  const gpgEnv = gpgEnvFor(gpgHome);
  const env = { ...baseEnv, TEMP: work, TMP: work };
  sourceEnv.TEMP = sourceEnv.TMP = work;
  let verified = false;
  let holder;

  // Started before anything sensitive exists, detached so it survives this process being killed.
  spawn(process.execPath, [SCRIPT, "--watchdog", String(process.pid), work, gpgHome, partial], { detached: true, stdio: "ignore", windowsHide: true, env: baseEnv }).unref();

  const cleanup = () => {
    stopServer(work);
    stopGpgAgent(gpgHome);
    for (const target of [work, gpgHome, path.join(WORK_BASE, "lock"), ...(verified ? [] : [partial])]) remove(target);
  };
  const onSignal = () => {
    cleanup();
    process.exit(130);
  };
  const signals = ["SIGINT", "SIGHUP", "SIGBREAK", "SIGTERM"];
  signals.forEach((s) => process.on(s, onSignal));

  try {
    if (!REHEARSAL) {
      const ca = path.join(work, "roots.pem");
      fs.writeFileSync(ca, rootCertificates.join("\n"));
      sourceEnv.PGSSLROOTCERT = ca;
    }
    const sequenceSql = path.join(work, "sequences.sql");
    fs.writeFileSync(sequenceSql, SEQUENCE_SQL);
    const fingerprint = (targetEnv, snapshot, what) => {
      const file = path.join(work, "fingerprint.sql");
      fs.writeFileSync(file, fingerprintSql(snapshot));
      const out = psql(targetEnv, ["-f", file], what).trim();
      if (!out.includes("data drizzle.__drizzle_migrations|")) stop(`${what}: the result does not look like a Nexora database.`);
      return out;
    };

    step("1/4 Reading the source from one read-only snapshot");
    holder = await holdSnapshot(sourceEnv);
    const sequencesBefore = readSequences(sourceEnv, sequenceSql);
    const source = fingerprint(sourceEnv, holder.id, "Reading the source");
    const sourceSchema = schemaDump(sourceEnv, holder.id);
    ok(`${source.split("\n").filter((l) => l.startsWith("data ")).length} tables fingerprinted`);

    step("2/4 Dumping and encrypting from the same snapshot");
    await dumpEncrypted(sourceEnv, gpgEnv, passphrase, holder.id, partial);
    if (!holder.alive()) stop("The snapshot session ended early.");
    await holder.release();
    const sequencesAfter = readSequences(sourceEnv, sequenceSql);
    ok(`Encrypted, ${Math.ceil(fs.statSync(partial).size / 1024)} KB, no plaintext file written`);

    step("3/4 Restoring the encrypted file into a throwaway local PostgreSQL 18");
    const localEnv = await startThrowawayServer(work, env);
    await restoreEncrypted(partial, localEnv, gpgEnv, passphrase);
    ok("Decrypted and restored without errors");

    step("4/4 Verifying the restored copy");
    const restored = fingerprint(localEnv, null, "Reading the restored copy");
    if (restored !== source) stop(`The restored copy does not match the source:\n${differences(source, restored)}`);
    const restoredSchema = schemaDump(localEnv);
    if (restoredSchema !== sourceSchema) stop(`The restored schema does not match the source:\n${firstDifference(sourceSchema, restoredSchema)}`);
    checkSequences(sequencesBefore, sequencesAfter, readSequences(localEnv, sequenceSql));
    ok("Matches the source: rows, sequences, full schema, owners and grants");
    checkRestoredData(localEnv);

    const flush = fs.openSync(partial, "r+");
    fs.fsyncSync(flush);
    fs.closeSync(flush);
    const hash = sha256(partial);
    const counts = Object.fromEntries(source.split("\n").filter((l) => l.startsWith("data ")).map((l) => [l.split("|")[0].slice(5), Number(l.split("|")[1])]));
    writeDurably(`${finalFile}.sha256`, `${hash}  ${name}\n`);
    writeDurably(
      `${finalFile}.manifest.json`,
      `${JSON.stringify({ file: name, sha256: hash, bytes: fs.statSync(partial).size, createdAt: new Date().toISOString(), source: REHEARSAL ? "rehearsal" : EXPECTED_ENDPOINT, database: EXPECTED_DATABASE, pgDump: run(tool("pg_dump"), ["--version"], baseEnv).out.trim(), migrations: counts["drizzle.__drizzle_migrations"], scriptSha256: sha256(SCRIPT), rowCounts: counts }, null, 2)}\n`,
    );
    writeDurably(path.join(destination, `${name}.RECOVERY.txt`), recoveryText(name, hash));
    fs.renameSync(partial, finalFile);
    if (sha256(finalFile) !== hash) {
      remove(finalFile);
      stop("The saved file does not read back with the same SHA-256.");
    }
    verified = true;
    console.log(`\nVERIFIED BACKUP\n  File:   ${finalFile}\n  SHA256: ${hash}`);
    console.log("\nNext: copy all four files (.gpg, .sha256, .manifest.json, .RECOVERY.txt) to a USB drive,");
    console.log("then check that Get-FileHash on the copied .gpg shows the same SHA256.");
    if (!REHEARSAL) console.log("Then clear your clipboard: it may still hold the connection string.");
  } finally {
    step("Cleaning up");
    await holder?.release().catch(() => {});
    cleanup();
    if (!verified) for (const suffix of [".sha256", ".manifest.json", ".RECOVERY.txt"]) fs.rmSync(`${finalFile}${suffix}`, { force: true });
    signals.forEach((s) => process.off(s, onSignal));
    ok("Throwaway server stopped and temporary files removed");
  }
}

if (process.argv[2] === "--watchdog") {
  watchdog(process.argv.slice(3)).catch(() => {});
} else {
  main().catch((error) => {
    console.error(`\nSTOPPED: ${redact(error instanceof Stop ? error.message : error?.stack ?? error)}`);
    console.error("No verified backup was produced.");
    process.exitCode = 1;
  });
}

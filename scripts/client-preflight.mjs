// Checks a client's production env file BEFORE install. Prints variable NAMES and reasons only, never values.
// Usage: node scripts/client-preflight.mjs deploy/.env [--require-local-files]
//   --require-local-files: the check runs ON THE SERVER (scripts/deploy.sh passes it), so files the configuration points to must exist here.
import { lstatSync, readFileSync, statSync } from "node:fs";
import { parseEnvText } from "./lib/env-file.mjs"; // the same reader deploy.sh uses; its contract is documented there
const args = process.argv.slice(2);
const requireLocal = args.includes("--require-local-files");
const file = args.find((arg) => !arg.startsWith("--"));
if (!file) { console.error("usage: node scripts/client-preflight.mjs <env file> [--require-local-files]"); process.exit(2); }
// The env file must be a readable REGULAR file: a folder, a named pipe (reading it would block forever), a device or a dangling link is refused with a message, not a stack trace.
const unusable = (message) => { console.error("PREFLIGHT FAILED:\n - " + message); process.exit(1); };
let envText = "";
try {
  if (!statSync(file).isFile()) unusable("the env file is not a regular file (a folder, pipe or device cannot be an env file)");
  envText = readFileSync(file, "utf8");
} catch (error) {
  unusable(`the env file cannot be read (${error?.code ?? "error"})${error?.code === "EACCES" ? ": the user running this needs read access to it (chmod 600, owned by that user)" : ""}`);
}
const parsed = parseEnvText(envText);
const env = parsed.values;
const problems = parsed.problems.map((problem) => `${file}: ${problem}`); // line numbers and rules only, never the line
const need = (name, min = 1) => { if (!env[name] || env[name].length < min) problems.push(`${name} is missing or too short (min ${min})`); else if (/CHANGE_ME|changeme|example|placeholder/i.test(env[name])) problems.push(`${name} still holds a placeholder`); };
need("POSTGRES_PASSWORD", 16); need("NEXORA_APP_PASSWORD", 16); need("OTP_PEPPER", 32); need("CRON_SECRET", 32);
// Both passwords are placed unencoded inside database URLs by the Compose file, so a character such as / @ : ? # % would break them
// (`openssl rand -base64 32` produces a "/" in about half of its outputs). Only URL-safe characters are accepted.
for (const name of ["POSTGRES_PASSWORD", "NEXORA_APP_PASSWORD"]) if (env[name] && !/^[A-Za-z0-9_.~-]+$/.test(env[name])) problems.push(`${name} may use only letters, digits and _ . ~ - (it is placed inside a database URL). Generate it with: npm run secret   or   openssl rand -hex 32`);
if (env.POSTGRES_PASSWORD && env.POSTGRES_PASSWORD === env.NEXORA_APP_PASSWORD) problems.push("POSTGRES_PASSWORD and NEXORA_APP_PASSWORD must differ (separate owner and runtime roles)");
if (env.SMS_PROVIDER !== "msg91") problems.push("SMS_PROVIDER must be msg91 for a client install (demo and console are for demos and development only)");
else { need("MSG91_AUTH_KEY", 16); need("MSG91_TEMPLATE_ID"); }
// Every secret must be distinct and not trivially repetitive.
const secrets = ["POSTGRES_PASSWORD", "NEXORA_APP_PASSWORD", "OTP_PEPPER", "SETUP_TOKEN", "MSG91_AUTH_KEY", "CRON_SECRET", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"].filter((name) => env[name]);
if (new Set(secrets.map((name) => env[name])).size !== secrets.length) problems.push("every secret must be different (no value may be reused between settings or from any other system, including any older database password)");
for (const name of secrets) if (new Set(env[name]).size < 6) problems.push(name + " looks too repetitive to be random (generate it with openssl rand -hex 32)");
// Production domain and backup passphrase file.
if (!env.NEXORA_DOMAIN || /^localhost$|example|^127\.|^0\.0\.0\.0$/i.test(env.NEXORA_DOMAIN)) problems.push("NEXORA_DOMAIN must be the client's real domain (localhost and example names are for rehearsals only)");
if (!env.BACKUP_PASSPHRASE_HOST_FILE) problems.push("BACKUP_PASSPHRASE_HOST_FILE must name the file holding the backup passphrase (chmod 600; keep an offline copy)");
// The env file and the backup passphrase file hold secrets: no access for group or others (chmod 600). POSIX modes only; Windows
// has none, so the check is skipped there. A passphrase file that is not on this machine is reported as a note, not a failure.
// Group or others with ANY access (read, write or execute) is refused; a file its own owner cannot read is refused too. Ownership is not checked.
const modeProblem = (path, holds) => {
  if (process.platform === "win32") return null;
  const mode = statSync(path).mode & 0o777;
  if (mode & 0o077) return `has mode ${mode.toString(8)} but holds ${holds}: run chmod 600 on it (no access for group or others)`;
  if (!(mode & 0o400)) return `has mode ${mode.toString(8)}, so its owner cannot read it: run chmod 600 on it`;
  return null;
};
const envProblem = modeProblem(file, "secrets");
if (envProblem) problems.push(`${file} ${envProblem}`);
// The passphrase file is only ever inspected (type, size, mode): its contents are never read, so they cannot appear in any message.
if (env.BACKUP_PASSPHRASE_HOST_FILE) {
  const path = env.BACKUP_PASSPHRASE_HOST_FILE;
  let link;
  let unreadable = null;
  // A folder this user may not enter (for example /root when the preflight is run by another user) makes lstat throw: that is a finding, not a crash.
  try { link = lstatSync(path, { throwIfNoEntry: false }); } catch (e) { link = null; unreadable = e && e.code ? String(e.code) : "unknown"; }
  let target = null;
  if (link) { try { target = statSync(path); } catch { /* a symbolic link whose target is gone */ } }
  if (unreadable) {
    if (requireLocal) problems.push(`BACKUP_PASSPHRASE_HOST_FILE cannot be inspected by this user (${unreadable}): run the preflight as the user that owns the file and its folder`);
    else console.log(`note: the backup passphrase file could not be inspected on this machine (${unreadable}), so it was not checked (run the preflight on the server as the operating user)`);
  } else if (!link) {
    if (requireLocal) problems.push("BACKUP_PASSPHRASE_HOST_FILE names a file that does not exist on this server: create it (chmod 600) and keep an offline copy of the passphrase. Without it no backup can be taken and an upgrade cannot start");
    else console.log("note: the backup passphrase file was not found on this machine, so it was not checked (run the preflight on the server)");
  } else if (!target) problems.push("BACKUP_PASSPHRASE_HOST_FILE is a symbolic link whose target does not exist");
  else if (!target.isFile()) problems.push("BACKUP_PASSPHRASE_HOST_FILE is not a regular file (a folder, device or socket cannot hold the passphrase; a missing file mounted by Docker becomes an empty folder)");
  else if (target.size === 0) problems.push("BACKUP_PASSPHRASE_HOST_FILE is empty: it must hold the backup passphrase");
  else { const passProblem = modeProblem(path, "the backup passphrase"); if (passProblem) problems.push(`BACKUP_PASSPHRASE_HOST_FILE ${passProblem}`); }
}
if (env.APP_ENV && env.APP_ENV !== "production") problems.push("APP_ENV must be production (or unset: the Compose file fixes it) on a client install");
const wa = env.WHATSAPP_PROVIDER || "";
if (wa && wa !== "none" && wa !== "meta") problems.push('WHATSAPP_PROVIDER must be empty, "none" or "meta"');
if (wa === "meta") { need("WHATSAPP_ACCESS_TOKEN", 16); need("WHATSAPP_PHONE_NUMBER_ID"); need("WHATSAPP_APP_SECRET", 16); need("WHATSAPP_VERIFY_TOKEN", 16); }
for (const name of ["DEMO_MODE", "DEMO_SEED", "SEED_ALLOW"]) if (env[name]) problems.push(`${name} must not be set on a client install (demo or synthetic data switch)`);
for (const name of ["DATABASE_URL", "DATABASE_URL_UNPOOLED", "DATABASE_MIGRATION_URL"]) if (env[name]) problems.push(`${name} must not be in the runtime environment file (the owner connection is supplied only to the migrate step)`);
if (env.SETUP_TOKEN) console.log("note: SETUP_TOKEN is set; remove it after the first shop is created");
if (problems.length) { console.error("PREFLIGHT FAILED:\n" + problems.map((p) => " - " + p).join("\n")); process.exit(1); }
console.log("PREFLIGHT OK (names and rules only checked; values never printed)");

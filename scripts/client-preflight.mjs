// Checks a client's production env file BEFORE install. Prints variable NAMES and reasons only, never values.
// Usage: node scripts/client-preflight.mjs deploy/.env
import { existsSync, readFileSync, statSync } from "node:fs";
const file = process.argv[2];
if (!file) { console.error("usage: node scripts/client-preflight.mjs <env file>"); process.exit(2); }
const env = {};
for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
  const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
  if (m && !line.trim().startsWith("#")) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
}
const problems = [];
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
const looseMode = (path) => { if (process.platform === "win32") return null; const mode = statSync(path).mode & 0o777; return mode & 0o077 ? mode.toString(8) : null; };
const envMode = looseMode(file);
if (envMode) problems.push(`${file} has mode ${envMode} but holds secrets: run chmod 600 on it (no access for group or others)`);
if (env.BACKUP_PASSPHRASE_HOST_FILE) {
  if (!existsSync(env.BACKUP_PASSPHRASE_HOST_FILE)) console.log("note: the backup passphrase file was not found on this machine, so its mode was not checked (run the preflight on the server)");
  else { const passMode = looseMode(env.BACKUP_PASSPHRASE_HOST_FILE); if (passMode) problems.push(`BACKUP_PASSPHRASE_HOST_FILE has mode ${passMode} but holds the backup passphrase: run chmod 600 on it (no access for group or others)`); }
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

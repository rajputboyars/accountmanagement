// Checks a client's production env file BEFORE install. Prints variable NAMES and reasons only, never values.
// Usage: node scripts/client-preflight.mjs deploy/.env
import { readFileSync } from "node:fs";
const file = process.argv[2];
if (!file) { console.error("usage: node scripts/client-preflight.mjs <env file>"); process.exit(2); }
const env = {};
for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
  const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
  if (m && !line.trim().startsWith("#")) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
}
const problems = [];
const need = (name, min = 1) => { if (!env[name] || env[name].length < min) problems.push(`${name} is missing or too short (min ${min})`); else if (/CHANGE_ME|changeme|example|placeholder/i.test(env[name])) problems.push(`${name} still holds a placeholder`); };
need("POSTGRES_PASSWORD", 16); need("NEXORA_APP_PASSWORD", 16); need("OTP_PEPPER", 32);
if (env.POSTGRES_PASSWORD && env.POSTGRES_PASSWORD === env.NEXORA_APP_PASSWORD) problems.push("POSTGRES_PASSWORD and NEXORA_APP_PASSWORD must differ (separate owner and runtime roles)");
if (env.SMS_PROVIDER !== "msg91") problems.push("SMS_PROVIDER must be msg91 for a client install (demo and console are for demos and development only)");
else { need("MSG91_AUTH_KEY", 16); need("MSG91_TEMPLATE_ID"); }
// Every secret must be distinct and not trivially repetitive.
const secrets = ["POSTGRES_PASSWORD", "NEXORA_APP_PASSWORD", "OTP_PEPPER", "SETUP_TOKEN", "MSG91_AUTH_KEY"].filter((name) => env[name]);
if (new Set(secrets.map((name) => env[name])).size !== secrets.length) problems.push("every secret must be different (no value may be reused between settings or from any other system, including any older database password)");
for (const name of secrets) if (new Set(env[name]).size < 6) problems.push(name + " looks too repetitive to be random (generate it with openssl rand -base64 32)");
// Production domain and backup passphrase file.
if (!env.NEXORA_DOMAIN || /^localhost$|example|^127\.|^0\.0\.0\.0$/i.test(env.NEXORA_DOMAIN)) problems.push("NEXORA_DOMAIN must be the client's real domain (localhost and example names are for rehearsals only)");
if (!env.BACKUP_PASSPHRASE_HOST_FILE) problems.push("BACKUP_PASSPHRASE_HOST_FILE must name the file holding the backup passphrase (chmod 600; keep an offline copy)");
for (const name of ["DEMO_MODE", "DEMO_SEED", "SEED_ALLOW"]) if (env[name]) problems.push(`${name} must not be set on a client install (demo or synthetic data switch)`);
for (const name of ["DATABASE_URL", "DATABASE_URL_UNPOOLED", "DATABASE_MIGRATION_URL"]) if (env[name]) problems.push(`${name} must not be in the runtime environment file (the owner connection is supplied only to the migrate step)`);
if (env.SETUP_TOKEN) console.log("note: SETUP_TOKEN is set; remove it after the first shop is created");
if (problems.length) { console.error("PREFLIGHT FAILED:\n" + problems.map((p) => " - " + p).join("\n")); process.exit(1); }
console.log("PREFLIGHT OK (names and rules only checked; values never printed)");

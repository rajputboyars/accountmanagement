import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// Synthetic, throwaway values only. The preflight prints names and rules, never values.
const dir = mkdtempSync(join(tmpdir(), "preflight-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const good: Record<string, string> = {
  POSTGRES_PASSWORD: "aB3dE5gH7jK9mN2pQ4sT6vX8zC1fG3hJ",
  NEXORA_APP_PASSWORD: "Zy9xW7vU5tS3rQ1pO8nM6lK4jI2hG0fE",
  OTP_PEPPER: "Qw1Er2Ty3Ui4Op5As6Df7Gh8Jk9Lz0Xc1Vb2Nm3Qq",
  SMS_PROVIDER: "msg91",
  MSG91_AUTH_KEY: "kL9mN8bV7cX6zA5sD4fG3hJ2qW1eR0tY",
  MSG91_TEMPLATE_ID: "tplsynthetic",
  CRON_SECRET: "Mn8Bv7Cx6Zl5Kj4Hg3Fd2Sa1Pq0Wo9Ei8Ru7Ty6",
  NEXORA_DOMAIN: "shop.realclient.in",
  BACKUP_PASSPHRASE_HOST_FILE: "/root/.nexora-backup-pass",
};
function run(overrides: Record<string, string | null>, fileMode = 0o600) {
  const env = { ...good };
  for (const [key, value] of Object.entries(overrides)) { if (value === null) delete env[key]; else env[key] = value; }
  const file = join(dir, `${Math.random().toString(36).slice(2)}.env`);
  writeFileSync(file, Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n"));
  chmodSync(file, fileMode); // the preflight requires chmod 600 on Linux; chmod is a no-op for group/other bits on Windows
  const result = spawnSync(process.execPath, ["scripts/client-preflight.mjs", file], { encoding: "utf8" });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

describe("client preflight", () => {
  it("accepts a complete, distinct configuration and prints no value", () => {
    const result = run({});
    expect(result.code).toBe(0);
    for (const value of Object.values(good)) expect(result.out).not.toContain(value);
  });
  it.each([
    ["the shipped example file", () => spawnSync(process.execPath, ["scripts/client-preflight.mjs", "deploy/env.client.example"], { encoding: "utf8" }).status],
    ["demo mode", () => run({ DEMO_MODE: "true" }).code],
    ["a seed switch", () => run({ SEED_ALLOW: "true" }).code],
    ["the console SMS provider", () => run({ SMS_PROVIDER: "console" }).code],
    ["a missing MSG91 key", () => run({ MSG91_AUTH_KEY: null }).code],
    ["the same value for owner and app passwords", () => run({ NEXORA_APP_PASSWORD: good.POSTGRES_PASSWORD! }).code],
    ["a secret reused as the OTP pepper", () => run({ OTP_PEPPER: good.POSTGRES_PASSWORD! }).code],
    ["a repetitive secret", () => run({ OTP_PEPPER: "a".repeat(40) }).code],
    ["a localhost or example domain", () => run({ NEXORA_DOMAIN: "localhost" }).code],
    ["a missing CRON_SECRET", () => run({ CRON_SECRET: null }).code],
    ["a CRON_SECRET reused from the OTP pepper", () => run({ CRON_SECRET: good.OTP_PEPPER! }).code],
    ["WhatsApp meta without its credentials", () => run({ WHATSAPP_PROVIDER: "meta" }).code],
    ["an unknown WhatsApp provider", () => run({ WHATSAPP_PROVIDER: "twilio" }).code],
    ["no backup passphrase file", () => run({ BACKUP_PASSPHRASE_HOST_FILE: null }).code],
    ["a database password with a character that breaks a URL (base64 slash)", () => run({ POSTGRES_PASSWORD: "Ab3dEf6hIj9lMn2pQr5tUv8xYz/0123456789" }).code],
    ["an app database password with @", () => run({ NEXORA_APP_PASSWORD: "Ab3dEf6hIj9lMn2pQr5tUv8xYz@0123456789" }).code],
    ["the owner connection in the runtime file", () => run({ DATABASE_MIGRATION_URL: "postgresql://x" }).code],
  ])("refuses %s", (_name, exec) => {
    expect(exec()).toBe(1);
  });
  it("the shipped example holds placeholders only", () => {
    const text = readFileSync("deploy/env.client.example", "utf8");
    expect(text).toMatch(/CHANGE_ME/);
    expect(text).not.toMatch(/postgres(ql)?:\/\/[^\s]+:[^\s@]{6,}@/);
  });
});

// POSIX file modes only: Windows has none, where the preflight skips the check (so these run on Linux CI and Linux hosts).
describe.skipIf(process.platform === "win32")("client preflight: secret file modes", () => {
  const passphrase = (mode: number) => { const path = join(dir, `${Math.random().toString(36).slice(2)}.pass`); writeFileSync(path, "synthetic-passphrase-for-test"); chmodSync(path, mode); return path; };
  it("accepts an env file and a passphrase file that only the owner can access", () => {
    expect(run({ BACKUP_PASSPHRASE_HOST_FILE: passphrase(0o600) }).code).toBe(0);
    expect(run({ BACKUP_PASSPHRASE_HOST_FILE: passphrase(0o400) }, 0o400).code).toBe(0);
  });
  it.each([0o644, 0o640, 0o604, 0o666, 0o755].map((mode) => [mode.toString(8), mode] as const))("refuses an env file with mode %s and says how to fix it, without printing a value", (_label, mode) => {
    const result = run({}, mode);
    expect(result.code).toBe(1);
    expect(result.out).toMatch(new RegExp(`has mode ${mode.toString(8)} .*chmod 600`));
    for (const value of Object.values(good)) expect(result.out).not.toContain(value);
  });
  it.each([0o644, 0o640, 0o604, 0o666].map((mode) => [mode.toString(8), mode] as const))("refuses a backup passphrase file with mode %s", (_label, mode) => {
    const result = run({ BACKUP_PASSPHRASE_HOST_FILE: passphrase(mode) });
    expect(result.code).toBe(1);
    expect(result.out).toMatch(new RegExp(`BACKUP_PASSPHRASE_HOST_FILE has mode ${mode.toString(8)} .*chmod 600`));
  });
  it("does not fail when the passphrase file is not on this machine, and says so", () => {
    const result = run({ BACKUP_PASSPHRASE_HOST_FILE: join(dir, "absent-passphrase") });
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/passphrase file was not found on this machine/);
  });
});

describe("client preflight: environment class", () => {
  it("refuses a non-production APP_ENV and a weak CRON_SECRET, accepts APP_ENV=production", () => {
    expect(run({ APP_ENV: "demo" }).out).toMatch(/APP_ENV must be production/);
    expect(run({ APP_ENV: "staging" }).code).toBe(1);
    expect(run({ CRON_SECRET: "short" }).out).toMatch(/CRON_SECRET/);
    expect(run({ APP_ENV: "production" }).code).toBe(0);
  });
});

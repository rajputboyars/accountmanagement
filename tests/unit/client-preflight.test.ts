import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  NEXORA_DOMAIN: "shop.realclient.in",
  BACKUP_PASSPHRASE_HOST_FILE: "/root/.nexora-backup-pass",
};
function run(overrides: Record<string, string | null>) {
  const env = { ...good };
  for (const [key, value] of Object.entries(overrides)) { if (value === null) delete env[key]; else env[key] = value; }
  const file = join(dir, `${Math.random().toString(36).slice(2)}.env`);
  writeFileSync(file, Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n"));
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
    ["no backup passphrase file", () => run({ BACKUP_PASSPHRASE_HOST_FILE: null }).code],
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

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
function run(overrides: Record<string, string | null>, fileMode = 0o600, extraArgs: string[] = []) {
  const env = { ...good };
  for (const [key, value] of Object.entries(overrides)) { if (value === null) delete env[key]; else env[key] = value; }
  const file = join(dir, `${Math.random().toString(36).slice(2)}.env`);
  writeFileSync(file, Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n"));
  chmodSync(file, fileMode); // the preflight requires chmod 600 on Linux; chmod is a no-op for group/other bits on Windows
  const result = spawnSync(process.execPath, ["scripts/client-preflight.mjs", file, ...extraArgs], { encoding: "utf8" });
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

// Review finding L-1: the backup passphrase file must be a real, non-empty file BEFORE an install or upgrade starts. Only type, size and
// mode are inspected; the contents are never read, so they cannot be printed.
describe("client preflight: backup passphrase file (L-1)", () => {
  const SECRET = "synthetic-passphrase-for-test";
  const required = ["--require-local-files"];
  const file = (name: string, mode = 0o600, content = SECRET) => { const path = join(dir, name); writeFileSync(path, content); chmodSync(path, mode); return path; };
  const noLeak = (out: string) => { expect(out).not.toContain(SECRET); };

  it("on the server (--require-local-files) a missing file is refused, and nothing in the message is a secret", () => {
    const result = run({ BACKUP_PASSPHRASE_HOST_FILE: join(dir, "typo-passphrase") }, 0o600, required);
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/BACKUP_PASSPHRASE_HOST_FILE names a file that does not exist on this server/);
    for (const value of Object.values(good)) expect(result.out).not.toContain(value);
  });
  it("off the server (no flag) a missing file is still only a note, as before", () => {
    const result = run({ BACKUP_PASSPHRASE_HOST_FILE: join(dir, "typo-passphrase") });
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/not found on this machine/);
  });
  it.each([["with the flag", required], ["without the flag", []]])("a folder is refused %s", (_label, args) => {
    const folder = join(dir, `folder-${Math.random().toString(36).slice(2)}`);
    mkdirSync(folder);
    const result = run({ BACKUP_PASSPHRASE_HOST_FILE: folder }, 0o600, args);
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/not a regular file/);
  });
  it.each([["with the flag", required], ["without the flag", []]])("an empty file is refused %s", (_label, args) => {
    const result = run({ BACKUP_PASSPHRASE_HOST_FILE: file(`empty-${Math.random().toString(36).slice(2)}`, 0o600, "") }, 0o600, args);
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/is empty/);
  });
  it("a valid, non-empty, owner-only file is accepted with the flag, and its contents are never printed", () => {
    const result = run({ BACKUP_PASSPHRASE_HOST_FILE: file("ok.pass") }, 0o600, required);
    expect(result.code, result.out).toBe(0);
    noLeak(result.out);
  });
  it("the permission check is unchanged: a group-readable file is still refused with the flag", () => {
    if (process.platform === "win32") return; // no POSIX modes on Windows
    const result = run({ BACKUP_PASSPHRASE_HOST_FILE: file("loose.pass", 0o644) }, 0o600, required);
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/BACKUP_PASSPHRASE_HOST_FILE has mode 644/);
    noLeak(result.out);
  });
  it("a passphrase path inside a folder this user cannot enter is a finding, not a crash (CI runner regression)", () => {
    if (process.platform === "win32" || (process.getuid && process.getuid() === 0)) return; // root can enter any folder; no modes on Windows
    const closed = join(dir, `closed-${Math.random().toString(36).slice(2)}`);
    mkdirSync(closed);
    writeFileSync(join(closed, "pass"), "x");
    chmodSync(closed, 0o000);
    try {
      const without = run({ BACKUP_PASSPHRASE_HOST_FILE: join(closed, "pass") });
      expect(without.code, without.out).toBe(0);
      expect(without.out).toMatch(/could not be inspected/);
      const withFlag = run({ BACKUP_PASSPHRASE_HOST_FILE: join(closed, "pass") }, 0o600, required);
      expect(withFlag.code).toBe(1);
      expect(withFlag.out).toMatch(/cannot be inspected by this user \(EACCES\)/);
      expect(withFlag.out).not.toMatch(/node:fs|at lstatSync/);
    } finally {
      chmodSync(closed, 0o700);
    }
  });
  describe.skipIf(process.platform === "win32")("symbolic links", () => {
    it.each([["with the flag", required], ["without the flag", []]])("a dangling link is refused %s", (_label, args) => {
      const link = join(dir, `dangling-${Math.random().toString(36).slice(2)}`);
      symlinkSync(join(dir, "no-such-target"), link);
      const result = run({ BACKUP_PASSPHRASE_HOST_FILE: link }, 0o600, args);
      expect(result.code).toBe(1);
      expect(result.out).toMatch(/symbolic link whose target does not exist/);
    });
    it("a link to a valid owner-only file is accepted; a link to a group-readable file is refused", () => {
      const link = join(dir, `link-${Math.random().toString(36).slice(2)}`);
      symlinkSync(file("target-ok.pass"), link);
      expect(run({ BACKUP_PASSPHRASE_HOST_FILE: link }, 0o600, required).code).toBe(0);
      const loose = join(dir, `link-loose-${Math.random().toString(36).slice(2)}`);
      symlinkSync(file("target-loose.pass", 0o644), loose);
      const result = run({ BACKUP_PASSPHRASE_HOST_FILE: loose }, 0o600, required);
      expect(result.code).toBe(1);
      expect(result.out).toMatch(/has mode 644/);
    });
    it("a link to a folder is refused", () => {
      const folder = join(dir, `target-folder-${Math.random().toString(36).slice(2)}`);
      mkdirSync(folder);
      const link = join(dir, `link-folder-${Math.random().toString(36).slice(2)}`);
      symlinkSync(folder, link);
      expect(run({ BACKUP_PASSPHRASE_HOST_FILE: link }, 0o600, required).out).toMatch(/not a regular file/);
    });
  });
  it("deploy.sh runs the preflight with --require-local-files", () => {
    expect(readFileSync("scripts/deploy.sh", "utf8")).toMatch(/preflight\(\) \{ node scripts\/client-preflight\.mjs "\$envfile" --require-local-files/);
  });
});

// Review finding L-2: the preflight reads the env file with the same parser as deploy.sh (scripts/lib/env-file.mjs), so a line that
// Docker Compose would read differently is refused here, by line number and rule, never by content.
describe("client preflight: env file contract (L-2)", () => {
  const SECRET = "Sup3r-Secret-Value-DoNotPrint-123";
  const withLine = (line: string) => {
    const file = join(dir, `${Math.random().toString(36).slice(2)}.env`);
    writeFileSync(file, `${Object.entries(good).map(([k, v]) => `${k}=${v}`).join("\n")}\n${line}\n`);
    chmodSync(file, 0o600);
    const result = spawnSync(process.execPath, ["scripts/client-preflight.mjs", file], { encoding: "utf8" });
    return { code: result.status, out: `${result.stdout}${result.stderr}` };
  };
  it.each([
    ["spaces around =", `CRON_SECRET2 = ${SECRET}`, /has a space before the =/],
    ["an indented line", `  EXTRA=${SECRET}`, /starts with a space/],
    ["export", `export EXTRA=${SECRET}`, /starts with `export`/],
    ["an inline comment", `EXTRA=${SECRET} # note`, /contains " #"/],
    ["an unterminated quote", `EXTRA="${SECRET}`, /quote is not closed/],
    ["$ in an unquoted value", `EXTRA=${SECRET}$X`, /contains \$/],
    ["a line that is not an assignment", SECRET, /is not a comment, a blank line or NAME=value/],
  ])("refuses %s, names the line and the rule, and prints no value", (_label, line, rule) => {
    const result = withLine(line);
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/PREFLIGHT FAILED/);
    expect(result.out).toMatch(/line 10/); // the bad line follows the nine good ones
    expect(result.out).toMatch(rule);
    expect(result.out).not.toContain(SECRET);
    for (const value of Object.values(good)) expect(result.out).not.toContain(value);
  });
  it("accepts quoted values, empty values, comments and an = inside a value, with the same meaning deploy.sh gives them", () => {
    const file = join(dir, "ok-forms.env");
    const quoted = { ...good, MSG91_TEMPLATE_ID: '"tplsynthetic"', CRON_SECRET: `'${good.CRON_SECRET}'` };
    writeFileSync(file, `# a comment\n${Object.entries(quoted).map(([k, v]) => `${k}=${v}`).join("\n")}\nWHATSAPP_PROVIDER=\nEXTRA=a=b==\n`);
    chmodSync(file, 0o600);
    expect(spawnSync(process.execPath, ["scripts/client-preflight.mjs", file], { encoding: "utf8" }).status).toBe(0);
  });
  it("a quoted value is validated unquoted (a quoted placeholder is still a placeholder; a quoted short secret is still short)", () => {
    expect(run({ CRON_SECRET: '"short"' }).out).toMatch(/CRON_SECRET is missing or too short/);
    expect(run({ OTP_PEPPER: '"CHANGE_ME_at_least_32_characters_random_xx"' }).out).toMatch(/OTP_PEPPER still holds a placeholder/);
  });
});

import { spawnSync } from "node:child_process";
import { chmodSync, chownSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/**
 * Review finding L-3: negative and boundary cases for the permission checks on the two files that hold secrets: the env file
 * (scripts/client-preflight.mjs) and the backup passphrase file (client-preflight.mjs and scripts/backup.sh). The rules under test:
 *   - group or others with ANY access (read, write or execute bit) is refused; a file its own owner cannot read is refused;
 *   - links are judged by the file they point to; a folder, pipe, device or dangling link is refused, never read;
 *   - no message contains a secret; ownership is not checked (documented limit).
 * POSIX file modes do not exist on Windows, so only the mode, link, pipe and ownership cases are skipped there (describe.skipIf);
 * the folder, missing-file and empty-file cases run everywhere. Synthetic values only.
 */
const posix = process.platform !== "win32";
const root = mkdtempSync(join(tmpdir(), "secperm-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const unique = (name: string) => join(root, `${name}-${n++}`);

const SECRET = "synthetic-passphrase-for-test";
const good: Record<string, string> = {
  POSTGRES_PASSWORD: "aB3dE5gH7jK9mN2pQ4sT6vX8zC1fG3hJ", NEXORA_APP_PASSWORD: "Zy9xW7vU5tS3rQ1pO8nM6lK4jI2hG0fE",
  OTP_PEPPER: "Qw1Er2Ty3Ui4Op5As6Df7Gh8Jk9Lz0Xc1Vb2Nm3Qq", SMS_PROVIDER: "msg91", MSG91_AUTH_KEY: "kL9mN8bV7cX6zA5sD4fG3hJ2qW1eR0tY",
  MSG91_TEMPLATE_ID: "tplsynthetic", CRON_SECRET: "Mn8Bv7Cx6Zl5Kj4Hg3Fd2Sa1Pq0Wo9Ei8Ru7Ty6", NEXORA_DOMAIN: "shop.realclient.in",
};

const passphraseFile = (mode = 0o600, content = SECRET) => { const path = unique("pass"); writeFileSync(path, content); chmodSync(path, mode); return path; };
const envFile = (passphrasePath: string, mode = 0o600) => {
  const path = unique("env");
  writeFileSync(path, Object.entries({ ...good, BACKUP_PASSPHRASE_HOST_FILE: passphrasePath }).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
  chmodSync(path, mode);
  return path;
};
function preflight(envPath: string, flag = true) {
  const result = spawnSync(process.execPath, ["scripts/client-preflight.mjs", envPath, ...(flag ? ["--require-local-files"] : [])], { encoding: "utf8", timeout: 20_000 });
  return { code: result.status, out: `${result.stdout}${result.stderr}`, timedOut: result.error !== undefined };
}
function backup(passphrase: string, env: Record<string, string> = {}) {
  const result = spawnSync("bash", ["scripts/backup.sh", unique("out")], { encoding: "utf8", timeout: 30_000, env: { ...process.env, DATABASE_MIGRATION_URL: "postgres://nobody:nothing@127.0.0.1:1/none", BACKUP_PASSPHRASE_FILE: passphrase, ...env } });
  return { code: result.status, out: `${result.stdout}${result.stderr}`, refused: /backup refused/.test(`${result.stdout}${result.stderr}`) };
}
const noSecrets = (out: string) => { expect(out).not.toContain(SECRET); for (const value of Object.values(good)) expect(out).not.toContain(value); };
const octal = (mode: number) => mode.toString(8).padStart(3, "0");
const mkfifo = (path: string) => spawnSync("mkfifo", [path]).status === 0;

// Every mode where group or others have any access bit: read, write or execute, alone or combined.
const unsafeModes = [0o640, 0o644, 0o620, 0o660, 0o666, 0o602, 0o604, 0o606, 0o610, 0o601, 0o750, 0o777, 0o070, 0o007, 0o440];
const safeModes = [0o600, 0o400, 0o700];
const named = (modes: number[]) => modes.map((mode) => [octal(mode), mode] as const);

describe.skipIf(!posix)("permission modes: the env file (preflight)", () => {
  it.each(named(safeModes))("mode %s is accepted", (_label, mode) => {
    const result = preflight(envFile(passphraseFile(), mode));
    expect(result.code, result.out).toBe(0);
    noSecrets(result.out);
  });
  it.each(named(unsafeModes))("mode %s (group or others have access) is refused, with the fix, and no value is printed", (_label, mode) => {
    const result = preflight(envFile(passphraseFile(), mode));
    expect(result.code).toBe(1);
    // A mode without the owner's read bit (070, 007) is refused too; for a non-root user the read itself fails first (EACCES).
    expect(result.out).toMatch(new RegExp(`has mode ${mode.toString(8)} but holds secrets: run chmod 600${mode & 0o400 ? "" : "|cannot be read \\(EACCES\\)"}`));
    noSecrets(result.out);
  });
  it.each(named([0o000, 0o200, 0o300]))("mode %s (the owner cannot read it) is refused, never read or printed", (_label, mode) => {
    const result = preflight(envFile(passphraseFile(), mode));
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/owner cannot read it|cannot be read \(EACCES\)/); // as root the file is readable, so the mode rule speaks; otherwise the read fails
    noSecrets(result.out);
  });
  it("a link is judged by its target: a link to an owner-only file is accepted, a link to a loose one is refused", () => {
    const link = (target: string) => { const path = unique("envlink"); symlinkSync(target, path); return path; };
    const passphrase = passphraseFile();
    const okTarget = envFile(passphrase);
    expect(preflight(link(okTarget)).code).toBe(0);
    const loose = envFile(passphrase, 0o644);
    const result = preflight(link(loose));
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/has mode 644/);
    noSecrets(result.out);
  });
});

describe("the env file must be a readable regular file", () => {
  it("a folder and a missing path are refused with a message, not a stack trace", () => {
    const folder = unique("envdir");
    mkdirSync(folder);
    const asFolder = preflight(folder);
    expect(asFolder.code).toBe(1);
    expect(asFolder.out).toMatch(/not a regular file/);
    expect(asFolder.out).not.toMatch(/node:internal|at .*\(.*:\d+:\d+\)/);
    const missing = preflight(join(root, "no-such.env"));
    expect(missing.code).toBe(1);
    expect(missing.out).toMatch(/cannot be read \(ENOENT\)/);
    expect(missing.out).not.toMatch(/node:internal|at .*\(.*:\d+:\d+\)/);
  });
  describe.skipIf(!posix)("links and pipes", () => {
    it("a dangling link and a link to a folder are refused with a message", () => {
      const dangling = unique("envdangling");
      symlinkSync(join(root, "gone"), dangling);
      expect(preflight(dangling).out).toMatch(/cannot be read \(ENOENT\)/);
      const folder = unique("envfolder");
      mkdirSync(folder);
      const link = unique("envlinkdir");
      symlinkSync(folder, link);
      expect(preflight(link).out).toMatch(/not a regular file/);
    });
    it("a named pipe is refused at once instead of blocking forever", () => {
      const pipe = unique("envpipe");
      if (!mkfifo(pipe)) return; // no mkfifo on this machine
      const result = preflight(pipe);
      expect(result.timedOut, "the preflight returned (a read of a pipe would block)").toBe(false);
      expect(result.code).toBe(1);
      expect(result.out).toMatch(/not a regular file/);
    });
  });
});

describe.skipIf(!posix)("permission modes: the backup passphrase file (preflight)", () => {
  it.each(named(safeModes))("mode %s is accepted", (_label, mode) => {
    const result = preflight(envFile(passphraseFile(mode)));
    expect(result.code, result.out).toBe(0);
    noSecrets(result.out);
  });
  it.each(named(unsafeModes))("mode %s is refused, and the passphrase is never printed", (_label, mode) => {
    const result = preflight(envFile(passphraseFile(mode)));
    expect(result.code).toBe(1);
    expect(result.out).toMatch(new RegExp(`BACKUP_PASSPHRASE_HOST_FILE has mode ${mode.toString(8)} but holds the backup passphrase: run chmod 600`));
    noSecrets(result.out);
  });
  it.each(named([0o000, 0o200, 0o100]))("mode %s (the owner cannot read it) is refused", (_label, mode) => {
    const result = preflight(envFile(passphraseFile(mode)));
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/BACKUP_PASSPHRASE_HOST_FILE has mode \d+, so its owner cannot read it/);
    noSecrets(result.out);
  });
  it("links: to an owner-only file accepted; to a loose file, to a folder and dangling refused; through a link the mode of the target decides", () => {
    const link = (target: string) => { const path = unique("passlink"); symlinkSync(target, path); return path; };
    expect(preflight(envFile(link(passphraseFile()))).code).toBe(0);
    const loose = preflight(envFile(link(passphraseFile(0o620))));
    expect(loose.code).toBe(1);
    expect(loose.out).toMatch(/has mode 620/);
    noSecrets(loose.out);
    const folder = unique("passfolder");
    mkdirSync(folder);
    expect(preflight(envFile(link(folder))).out).toMatch(/not a regular file/);
    expect(preflight(envFile(link(join(root, "gone")))).out).toMatch(/symbolic link whose target does not exist/);
  });
  it("a named pipe and a device are refused as not regular files and are never read", () => {
    const pipe = unique("passpipe");
    if (mkfifo(pipe)) {
      const result = preflight(envFile(pipe));
      expect(result.timedOut).toBe(false);
      expect(result.out).toMatch(/not a regular file/);
    }
    expect(preflight(envFile("/dev/null")).out).toMatch(/not a regular file/);
  });
});

describe.skipIf(!posix)("permission modes: the backup passphrase file (backup.sh)", () => {
  it.each(named(safeModes))("mode %s passes the checks (the run then fails later, at the database)", (_label, mode) => {
    const result = backup(passphraseFile(mode));
    expect(result.refused, result.out).toBe(false);
    expect(result.out).not.toContain(SECRET);
  });
  it.each(named(unsafeModes))("mode %s is refused before anything is created", (_label, mode) => {
    const result = backup(passphraseFile(mode));
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/must not be readable by group or others/);
    expect(result.out).not.toContain(SECRET);
  });
  it.each(named([0o000, 0o200, 0o100]))("mode %s (the owner cannot read it) is refused with its own message", (_label, mode) => {
    const result = backup(passphraseFile(mode));
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/cannot be read by its owner/);
    expect(result.out).not.toContain(SECRET);
  });
  it("a link is judged by its target, as in the preflight: owner-only target passes, loose target and folder are refused", () => {
    const link = (target: string) => { const path = unique("bklink"); symlinkSync(target, path); return path; };
    expect(backup(link(passphraseFile())).refused).toBe(false); // used to be refused: the mode of the link itself (777) was read
    const loose = backup(link(passphraseFile(0o644)));
    expect(loose.code).toBe(1);
    expect(loose.out).toMatch(/must not be readable by group or others/);
    const folder = unique("bkfolder");
    mkdirSync(folder);
    expect(backup(link(folder)).out).toMatch(/missing or empty/);
    expect(backup(link(join(root, "gone"))).out).toMatch(/missing or empty/);
  });
  it("a pipe and a device are refused", () => {
    const pipe = unique("bkpipe");
    if (mkfifo(pipe)) expect(backup(pipe).out).toMatch(/missing or empty/);
    expect(backup("/dev/null").out).toMatch(/missing or empty/);
  });
  it("if the mode cannot be read at all the backup is refused (it never assumes the file is safe)", () => {
    const shim = unique("shim");
    mkdirSync(shim);
    writeFileSync(join(shim, "stat"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(shim, "stat"), 0o755);
    const result = backup(passphraseFile(0o644), { PATH: `${shim}:${process.env.PATH}` });
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/mode of the passphrase file cannot be read/);
    expect(backup(passphraseFile(0o600), { PATH: `${shim}:${process.env.PATH}` }).out).toMatch(/mode of the passphrase file cannot be read/);
  });
});

// Ownership is NOT checked by design: only the mode decides. This pins that behaviour (needs root to create a file owned by someone else).
describe.skipIf(!posix || process.getuid?.() !== 0)("ownership (run as root)", () => {
  const owned = (path: string) => { chownSync(path, 12345, 12345); return path; };
  it("a file owned by another user is judged by its mode alone: 0600 passes, 0644 is refused", () => {
    expect(preflight(envFile(owned(passphraseFile(0o600)))).code).toBe(0);
    const loose = preflight(envFile(owned(passphraseFile(0o644))));
    expect(loose.code).toBe(1);
    expect(loose.out).toMatch(/has mode 644/);
    const otherEnv = preflight(owned(envFile(passphraseFile(), 0o644)));
    expect(otherEnv.code).toBe(1);
    noSecrets(otherEnv.out);
    expect(backup(owned(passphraseFile(0o600))).refused).toBe(false);
  });
});

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/**
 * Review finding L-1, backup side: scripts/backup.sh must refuse an unusable passphrase file BEFORE it creates the output folder or
 * calls pg_dump, and must never print the passphrase. These cases fail at the very first checks, so no database, Docker or gpg is
 * needed. (The "valid file" case only proves the checks let it through: it then fails at pg_dump, which is not installed here.)
 */
const SECRET = "synthetic-backup-passphrase-for-test";
const root = mkdtempSync(join(tmpdir(), "bkpass-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

function backup(passphrase: string) {
  const out = join(root, `out${n++}`);
  const result = spawnSync("bash", ["scripts/backup.sh", out], { encoding: "utf8", env: { ...process.env, DATABASE_MIGRATION_URL: "postgres://nobody:nothing@127.0.0.1:1/none", BACKUP_PASSPHRASE_FILE: passphrase } });
  return { code: result.status, text: `${result.stdout}${result.stderr}`, out };
}
const file = (name: string, content = SECRET, mode = 0o600) => { const path = join(root, name); writeFileSync(path, content); chmodSync(path, mode); return path; };

describe("backup.sh passphrase file validation (L-1)", () => {
  it("refuses a missing file, an empty file and a folder, creates nothing, and prints no secret", () => {
    const folder = join(root, "a-folder");
    mkdirSync(folder);
    for (const path of [join(root, "does-not-exist"), file("empty.pass", ""), folder]) {
      const result = backup(path);
      expect(result.code, path).toBe(1);
      expect(result.text).toMatch(/passphrase file is missing or empty/);
      expect(result.text).not.toContain(SECRET);
      expect(existsSync(result.out), "no output folder was created").toBe(false);
    }
  });
  it.skipIf(process.platform === "win32")("refuses a dangling link, and a group-readable file as before", () => {
    const link = join(root, "dangling");
    symlinkSync(join(root, "gone"), link);
    const dangling = backup(link);
    expect(dangling.code).toBe(1);
    expect(dangling.text).toMatch(/passphrase file is missing or empty/);
    const loose = backup(file("loose.pass", SECRET, 0o644));
    expect(loose.code).toBe(1);
    expect(loose.text).toMatch(/must not be readable by group or others/);
    expect(loose.text).not.toContain(SECRET);
    expect(existsSync(loose.out)).toBe(false);
  });
  it.skipIf(process.platform === "win32")("lets a valid, non-empty, owner-only file through the checks (it then fails at pg_dump, not at the passphrase)", () => { // Windows reports no POSIX modes, so the existing permission check would refuse it there
    const result = backup(file("good.pass"));
    expect(result.text).not.toMatch(/passphrase file is missing|must not be readable/);
    expect(result.text).not.toContain(SECRET);
  });
});

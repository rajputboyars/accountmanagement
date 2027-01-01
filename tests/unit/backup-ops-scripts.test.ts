import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * The host-side pieces of the backup path: scripts/backup-offsite-sync.sh (what makes `ok-local-only` become `ok`) and the alert in
 * scripts/ops-check.sh when backups exist only on the server. Run with the real scripts and real files (a local folder stands in for
 * the off-server destination; the ssh form is not exercised).
 */
const posix = (p: string) => p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, "/$1");
const stamp = "20261226T020000Z";
const fileName = `nexora-${stamp}.dump.gpg`;

function backupFolder(status: string) {
  const dir = mkdtempSync(join(tmpdir(), "bk-sync-"));
  const body = Buffer.from("not a real dump, only bytes for the checksum");
  writeFileSync(join(dir, fileName), body);
  writeFileSync(join(dir, `${fileName}.sha256`), `${createHash("sha256").update(body).digest("hex")}  ${fileName}\n`);
  writeFileSync(join(dir, "last-backup.status"), status);
  return dir;
}
const bash = (args: string[], env: Record<string, string>) => {
  const r = spawnSync("bash", args, { encoding: "utf8", env: { ...process.env, ...env }, timeout: 60_000 });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};

describe("scripts/backup-offsite-sync.sh", () => {
  it("copies the newest pair off the server, verifies it, and only then marks the run ok", () => {
    const dir = backupFolder(`ok-local-only 2026-12-26T02:31:00Z ${fileName}\n`);
    const dest = mkdtempSync(join(tmpdir(), "bk-dest-"));
    const run = bash(["scripts/backup-offsite-sync.sh", posix(dir)], { BACKUP_OFFSITE_DEST: posix(dest) });
    expect(run.code, run.out).toBe(0);
    expect(existsSync(join(dest, fileName))).toBe(true);
    expect(existsSync(join(dest, `${fileName}.sha256`))).toBe(true);
    expect(readFileSync(join(dir, "last-backup.status"), "utf8")).toMatch(new RegExp(`^ok \\S+ ${fileName}\\n$`));
  });

  it("records a failure and stays non-zero when the destination is not available (an unmounted disk)", () => {
    const dir = backupFolder(`ok-local-only 2026-12-26T02:31:00Z ${fileName}\n`);
    const run = bash(["scripts/backup-offsite-sync.sh", posix(dir)], { BACKUP_OFFSITE_DEST: posix(join(dir, "not-mounted")) });
    expect(run.code).toBe(1);
    expect(readFileSync(join(dir, "last-backup.status"), "utf8")).toMatch(/^failed /);
  });

  it("retries after an earlier off-server failure once the destination works, and never reports success for a failed ssh copy", () => {
    const dir = backupFolder(`ok-local-only 2026-12-26T02:31:00Z ${fileName}\n`);
    const dest = mkdtempSync(join(tmpdir(), "bk-dest-"));
    const ssh = spawnSync("ssh", ["-V"], { encoding: "utf8" });
    if (!ssh.error) {
      // A real ssh client against an address nothing listens on: the copy cannot happen, so the status must not become ok.
      const failed = bash(["scripts/backup-offsite-sync.sh", posix(dir)], { BACKUP_OFFSITE_DEST: "nobody@127.0.0.1:/srv/nexora-backups" });
      expect(failed.code).toBe(1);
      expect(readFileSync(join(dir, "last-backup.status"), "utf8")).toMatch(/^failed \S+ offsite_/);
    } else writeFileSync(join(dir, "last-backup.status"), `failed 2026-12-26T02:40:00Z offsite_copy_step\n`);
    const retried = bash(["scripts/backup-offsite-sync.sh", posix(dir)], { BACKUP_OFFSITE_DEST: posix(dest) });
    expect(retried.code, retried.out).toBe(0);
    expect(readFileSync(join(dir, "last-backup.status"), "utf8")).toMatch(/^ok /);
  });

  it("does nothing when the backup itself failed, and refuses to run without a destination", () => {
    const dir = backupFolder("failed 2026-12-26T02:31:00Z backup_step\n");
    const dest = mkdtempSync(join(tmpdir(), "bk-dest-"));
    expect(bash(["scripts/backup-offsite-sync.sh", posix(dir)], { BACKUP_OFFSITE_DEST: posix(dest) }).code).toBe(1);
    expect(existsSync(join(dest, fileName))).toBe(false);
    mkdirSync(join(dir, "x"), { recursive: true });
    expect(bash(["scripts/backup-offsite-sync.sh", posix(dir)], { BACKUP_OFFSITE_DEST: "" }).code).not.toBe(0);
  });
});

describe("scripts/ops-check.sh and backups that exist only on the server", () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

  async function healthyApp() {
    server = createServer((_req, res) => res.end('{"status":"ok","migrations":"current"}'));
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  const recent = () => new Date(Date.now() - 3600_000).toISOString().replace(/\.\d+Z$/, "Z");
  // Asynchronous: the in-process health server must keep answering while the script runs (spawnSync would block it).
  const check = (url: string, dir: string, extra: Record<string, string> = {}) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      let out = "";
      const child = spawn("bash", ["scripts/ops-check.sh"], { env: { ...process.env, ...env(url, dir), ...extra } });
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      child.on("close", (code) => resolve({ code, out }));
    });
  const env = (url: string, dir: string): Record<string, string> => ({ NEXORA_URL: url, BACKUP_DIR: posix(dir), CRON_SECRET: "", OPS_ENV_FILE: "/nonexistent", DISK_MIN_FREE_PERCENT: "0", ALERT_STATE_FILE: posix(join(dir, "alert")) });

  it("alerts on ok-local-only, and is quiet for ok, or when the client accepts the risk", async () => {
    const url = await healthyApp();
    const local = backupFolder(`ok-local-only ${recent()} ${fileName}\n`);
    const alert = await check(url, local);
    expect(alert.code).toBe(1);
    expect(alert.out).toMatch(/only on this server/);
    const accepted = await check(url, local, { BACKUP_ALLOW_LOCAL_ONLY: "1" }); expect(accepted.code, accepted.out).toBe(0);
    expect((await check(url, backupFolder(`ok ${recent()} ${fileName}\n`))).code).toBe(0);
  });

  it("sends CRON_SECRET to curl on stdin, not on its command line", async () => {
    const seen: string[] = [];
    server = createServer((req, res) => { if (req.url === "/api/ops/status") { seen.push(String(req.headers.authorization)); res.end('{"status":"ok"}'); } else res.end('{"status":"ok","migrations":"current"}'); });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const done = await check(url, backupFolder(`ok ${recent()} ${fileName}\n`), { CRON_SECRET: "s3cret-value-for-test-only-0123456789" });
    expect(done.code, done.out).toBe(0);
    expect(seen).toEqual(["Bearer s3cret-value-for-test-only-0123456789"]);
    expect(readFileSync("scripts/ops-check.sh", "utf8")).not.toMatch(/-H "Authorization: Bearer \$CRON_SECRET"/);
  });

  it.skipIf(process.platform === "win32")("refuses an ops env file that other users can read, and reads a 600 one", async () => {
    const url = await healthyApp();
    const dir = backupFolder(`ok ${recent()} ${fileName}\n`);
    const opsFile = join(dir, "env.ops");
    writeFileSync(opsFile, "DISK_MIN_FREE_PERCENT=0\n");
    chmodSync(opsFile, 0o644);
    const open = await check(url, dir, { OPS_ENV_FILE: posix(opsFile) });
    expect(open.code).toBe(2);
    expect(open.out).toMatch(/readable by other users.*chmod 600/);
    chmodSync(opsFile, 0o600);
    expect((await check(url, dir, { OPS_ENV_FILE: posix(opsFile) })).code).toBe(0);
  });

  it.skipIf(process.platform === "win32")("never writes the alert-repeat state through a symlink", async () => {
    const url = await healthyApp();
    const dir = backupFolder(`failed 2026-12-26T02:31:00Z backup_step\n`);
    const victim = join(dir, "victim");
    writeFileSync(victim, "keep\n");
    symlinkSync(victim, join(dir, "alert"));
    const hook = createServer((_q, r) => r.end("ok"));
    await new Promise<void>((resolve) => hook.listen(0, "127.0.0.1", resolve));
    const res = await check(url, dir, { ALERT_WEBHOOK_URL: `http://127.0.0.1:${(hook.address() as AddressInfo).port}/`, ALERT_MIN_INTERVAL_MIN: "0" });
    hook.close();
    expect(res.code).toBe(1);
    expect(readFileSync(victim, "utf8")).toBe("keep\n");
  });
});

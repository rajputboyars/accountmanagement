import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * scripts/host-preflight.sh is run on the real server before an install. These tests check it behaves honestly wherever it
 * runs: every check reports, the exit code agrees with the FAIL lines, it never writes anything, and a non-Linux machine
 * is reported as not being a Linux host. They do not (and cannot) show that any particular server is ready.
 */
const run = (args: string[] = []) => spawnSync("bash", ["scripts/host-preflight.sh", ...args], { encoding: "utf8", timeout: 60_000 });
const CHECKS = ["os-linux", "docker-engine", "docker-compose-v2", "node-22", "tool-curl", "tool-gpg", "tool-ssh", "cpu", "memory", "disk-free", "port-80", "port-443", "clock-synchronised", "systemd"];

describe("scripts/host-preflight.sh", () => {
  it("reports every check once, and its exit code agrees with its FAIL lines", () => {
    const result = run();
    const lines = result.stdout.split("\n").filter((line) => /^(PASS|WARN|FAIL) /.test(line));
    for (const check of CHECKS) expect(lines.filter((line) => line.split(/\s+/)[1] === check), check).toHaveLength(1);
    const failed = lines.filter((line) => line.startsWith("FAIL")).length;
    expect(result.status).toBe(failed === 0 ? 0 : 1);
    expect(result.stdout).toContain(failed === 0 ? "HOST PREFLIGHT OK" : "HOST PREFLIGHT FAILED");
  });

  it("does not claim a non-Linux machine is a Linux host", () => {
    const osLine = run().stdout.split("\n").find((line) => line.includes(" os-linux "))!;
    if (process.platform === "linux") expect(osLine).toMatch(/^PASS/);
    else expect(osLine).toMatch(/^FAIL.*not a Linux host rehearsal/);
  });

  it("checks that a named domain resolves, and only then", () => {
    expect(run().stdout).not.toContain("dns-resolves");
    // A name that cannot exist: FAIL where the resolver tool exists, an honest WARN where it does not. Never PASS.
    expect(run(["nexora-host-preflight-test.invalid"]).stdout).toMatch(/(FAIL|WARN)\s+dns-resolves/);
  });

  it("is read-only: no write, install or service-control command appears in it", () => {
    const text = readFileSync("scripts/host-preflight.sh", "utf8");
    const code = text.split("\n").filter((line) => !line.trim().startsWith("#")).join("\n").replace(/"[^"\n]*"|'[^'\n]*'/g, "\"\"");
    expect(code).not.toMatch(/(^|[;&|(]\s*|\n\s*)(rm|mv|cp|tee|chmod|chown|mkdir|apt|apt-get|yum|dnf|systemctl|docker\s+(run|pull|build|rm|stop))\s/);
    expect(code.replace(/2>\/dev\/null|>\/dev\/null|2>&1|\d<>""/g, "")).not.toMatch(/>\s*[^\s&]/);
  });
});

import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

/**
 * Review finding M-3: `upgrade --force` with the same release tag used to overwrite the only image a rollback can return to,
 * and a rollback could then "succeed" onto the same build. These tests run the REAL scripts/deploy.sh against a fake `docker`
 * (a small shell program that models tags, image ids and the running container's image id), so no Docker, network or secret
 * is involved. Synthetic data only.
 */
const fakeDocker = `#!/usr/bin/env bash
S="$FAKE_STATE"; echo "$*" >> "$S/calls"; f() { echo "$S/img/\${1//[:\\/]/_}"; }
case "$1" in
  image) [ -f "$(f "$3")" ] || exit 1; [ "\${4:-}" = "--format" ] && echo "sha256:$(cat "$(f "$3")")"; exit 0;;
  tag) if [ -f "$(f "$2")" ]; then cp "$(f "$2")" "$(f "$3")"; else printf '%s' "$2" > "$(f "$3")"; fi; exit 0;;
  inspect) [ -f "$S/running_id" ] && echo "sha256:$(cat "$S/running_id")"; exit 0;;
  compose) shift
    while :; do case "$1" in -p|-f|--env-file|--profile) shift 2;; *) break;; esac; done
    sub="$1"; shift
    case "$sub" in
      build) printf '%s' "$FAKE_BUILD_ID" > "$(f "nexora:$NEXORA_VERSION")"; touch "$S/built"; exit 0;;
      ps) [ -f "$S/running_ref" ] || exit 0
          if [ "$1" = "-q" ]; then echo fake-container; else cat "$S/running_ref"; fi; exit 0;;
      up) last=""; for a in "$@"; do last="$a"; done
          if [ "$last" = "app" ]; then [ -f "$(f "nexora:$NEXORA_VERSION")" ] || exit 1
            printf 'nexora:%s' "$NEXORA_VERSION" > "$S/running_ref"; cp "$(f "nexora:$NEXORA_VERSION")" "$S/running_id"; fi; exit 0;;
      run) exit 0;;
    esac; exit 0;;
esac
exit 0
`;

const root = mkdtempSync(join(tmpdir(), "u-rollback-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

function setup(options: { version: string; runningTag?: string; runningId?: string }) {
  const dir = join(root, `t${n++}`);
  for (const sub of ["scripts", "deploy", "bin", "state/img"]) mkdirSync(join(dir, sub), { recursive: true });
  copyFileSync("scripts/deploy.sh", join(dir, "scripts/deploy.sh"));
  writeFileSync(join(dir, "deploy/docker-compose.client.yml"), "services: {}\n");
  writeFileSync(join(dir, "deploy/.env"), `NEXORA_VERSION=${options.version}\nCRON_SECRET=synthetic-secret-for-test\n`);
  writeFileSync(join(dir, "bin/docker"), fakeDocker);
  // Preflight and smoke are covered by their own tests; the preflight runs for real only when a test asks for it (FAKE_REAL_NODE).
  writeFileSync(join(dir, "bin/node"), `#!/usr/bin/env bash\ncase "$1" in *env-get.mjs) exec "$FAKE_REAL_NODE" "$@";; *client-preflight.mjs) [ -n "\${FAKE_PREFLIGHT:-}" ] && exec "$FAKE_REAL_NODE" "$@";; esac\nexit 0\n`);
  mkdirSync(join(dir, "scripts/lib"), { recursive: true });
  for (const file of ["client-preflight.mjs", "lib/env-file.mjs", "lib/env-get.mjs"]) copyFileSync(join("scripts", file), join(dir, "scripts", file));
  writeFileSync(join(dir, "bin/curl"), `#!/usr/bin/env bash\necho '{"status":"ok","database":"ok","migrations":"current","config":"ok"}'\n`);
  for (const tool of ["docker", "node", "curl"]) chmodSync(join(dir, "bin", tool), 0o755);
  if (options.runningTag) {
    writeFileSync(join(dir, "state/img", `nexora_${options.runningTag}`), options.runningId!);
    writeFileSync(join(dir, "state/running_ref"), `nexora:${options.runningTag}`);
    writeFileSync(join(dir, "state/running_id"), options.runningId!);
  }
  return dir;
}

function deploy(dir: string, args: string[], env: Record<string, string> = {}) {
  const result = spawnSync("bash", ["-c", 'export PATH="$PWD/bin:$PATH"; export FAKE_STATE="$PWD/state"; exec bash scripts/deploy.sh "$@"', "_", ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, FAKE_REAL_NODE: process.execPath, ...env }, timeout: 60_000 });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}
const image = (dir: string, tag: string) => (existsSync(join(dir, "state/img", `nexora_${tag}`)) ? readFileSync(join(dir, "state/img", `nexora_${tag}`), "utf8") : null);
const running = (dir: string) => readFileSync(join(dir, "state/running_id"), "utf8");
const previous = (dir: string) => readFileSync(join(dir, "deploy/.previous-version"), "utf8").trim();

const OLD = "aaaaaaaaaaaa1111111111111111";
const NEW = "bbbbbbbbbbbb2222222222222222";

describe("deploy.sh keeps an immutable rollback image (M-3)", () => {
  beforeEach(() => undefined);

  it("a different-tag upgrade keeps the old release under an immutable tag, and a rollback returns to exactly that image", () => {
    const dir = setup({ version: "1.1", runningTag: "1.0", runningId: OLD });
    const up = deploy(dir, ["upgrade"], { FAKE_BUILD_ID: NEW });
    expect(up.code, up.out).toBe(0);
    expect(previous(dir)).toBe("1.0-imgaaaaaaaaaaaa");
    expect(image(dir, "1.0-imgaaaaaaaaaaaa")).toBe(OLD);
    expect(image(dir, "1.0")).toBe(OLD); // the old tag is untouched by a different-tag upgrade
    expect(running(dir)).toBe(NEW);

    const back = deploy(dir, ["rollback"]);
    expect(back.code, back.out).toBe(0);
    expect(running(dir)).toBe(OLD);
    expect(back.out).toMatch(/Application is running 1\.0-imgaaaaaaaaaaaa/);
  });

  it("upgrade without --force refuses the same tag, and changes nothing", () => {
    const dir = setup({ version: "1.0", runningTag: "1.0", runningId: OLD });
    const result = deploy(dir, ["upgrade"], { FAKE_BUILD_ID: NEW });
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/already 1\.0/);
    expect(existsSync(join(dir, "state/built"))).toBe(false);
    expect(image(dir, "1.0")).toBe(OLD);
  });

  it("upgrade --force with the SAME tag overwrites the tag but keeps the old image, and rollback restores the OLD build, not the new one", () => {
    const dir = setup({ version: "1.0", runningTag: "1.0", runningId: OLD });
    const up = deploy(dir, ["upgrade", "--force"], { FAKE_BUILD_ID: NEW });
    expect(up.code, up.out).toBe(0);
    expect(image(dir, "1.0")).toBe(NEW); // the release tag now points at the rebuild (this is what used to destroy the old image)
    expect(image(dir, previous(dir))).toBe(OLD); // ...but the old build survives under its own tag
    expect(previous(dir)).not.toBe("1.0");
    expect(running(dir)).toBe(NEW);

    const back = deploy(dir, ["rollback"]);
    expect(back.code, back.out).toBe(0);
    expect(running(dir), "rolled back to the OLD build").toBe(OLD);
  });

  it("a rollback onto an identical build refuses instead of reporting success (forced rebuild that produced the same image)", () => {
    const dir = setup({ version: "1.0", runningTag: "1.0", runningId: OLD });
    expect(deploy(dir, ["upgrade", "--force"], { FAKE_BUILD_ID: OLD }).code).toBe(0); // cached rebuild: same image id
    const back = deploy(dir, ["rollback"]);
    expect(back.code).toBe(1);
    expect(back.out).toMatch(/identical to the one already running/);
    expect(back.out).not.toMatch(/Application is running/);
    expect(running(dir)).toBe(OLD);
  });

  it("a second rollback refuses (already on the previous release) and never reports success", () => {
    const dir = setup({ version: "1.1", runningTag: "1.0", runningId: OLD });
    expect(deploy(dir, ["upgrade"], { FAKE_BUILD_ID: NEW }).code).toBe(0);
    expect(deploy(dir, ["rollback"]).code).toBe(0);
    const again = deploy(dir, ["rollback"]);
    expect(again.code).toBe(1);
    expect(again.out).toMatch(/identical to the one already running/);
  });

  it("a later upgrade after a rollback does not stack suffixes on the retained tag", () => {
    const dir = setup({ version: "1.1", runningTag: "1.0", runningId: OLD });
    expect(deploy(dir, ["upgrade"], { FAKE_BUILD_ID: NEW }).code).toBe(0);
    expect(deploy(dir, ["rollback"]).code).toBe(0); // running nexora:1.0-imgaaaaaaaaaaaa
    writeFileSync(join(dir, "deploy/.env"), "NEXORA_VERSION=1.2\nCRON_SECRET=synthetic-secret-for-test\n");
    expect(deploy(dir, ["upgrade"], { FAKE_BUILD_ID: "cccccccccccc3333333333" }).code).toBe(0);
    expect(previous(dir)).toBe("1.0-imgaaaaaaaaaaaa");
  });

  it("rollback still refuses when the recorded image no longer exists, and upgrade stops before building when the running image cannot be preserved", () => {
    const dir = setup({ version: "1.1", runningTag: "1.0", runningId: OLD });
    writeFileSync(join(dir, "deploy/.previous-version"), "0.9\n");
    const missing = deploy(dir, ["rollback"]);
    expect(missing.code).toBe(1);
    expect(missing.out).toMatch(/no longer exists/);

    const bare = setup({ version: "1.1" });
    writeFileSync(join(bare, "state/running_ref"), "nexora:1.0"); // a "running" release whose image is not present and has no container id
    const stopped = deploy(bare, ["upgrade"], { FAKE_BUILD_ID: NEW });
    expect(stopped.code).toBe(1);
    expect(stopped.out).toMatch(/could not be preserved for rollback/);
    expect(existsSync(join(bare, "state/built"))).toBe(false);
  });
});

// Review finding L-1: an unusable backup passphrase file must stop install and upgrade BEFORE anything is touched (no container, image,
// backup or state change), using the real preflight and the real deploy.sh.
describe("deploy.sh stops before touching anything when the passphrase file is unusable (L-1)", () => {
  const SECRET = "synthetic-passphrase-for-test";
  const good: Record<string, string> = {
    POSTGRES_PASSWORD: "aB3dE5gH7jK9mN2pQ4sT6vX8zC1fG3hJ", NEXORA_APP_PASSWORD: "Zy9xW7vU5tS3rQ1pO8nM6lK4jI2hG0fE",
    OTP_PEPPER: "Qw1Er2Ty3Ui4Op5As6Df7Gh8Jk9Lz0Xc1Vb2Nm3Qq", SMS_PROVIDER: "msg91", MSG91_AUTH_KEY: "kL9mN8bV7cX6zA5sD4fG3hJ2qW1eR0tY",
    MSG91_TEMPLATE_ID: "tplsynthetic", CRON_SECRET: "Mn8Bv7Cx6Zl5Kj4Hg3Fd2Sa1Pq0Wo9Ei8Ru7Ty6", NEXORA_DOMAIN: "shop.realclient.in", NEXORA_VERSION: "1.1",
  };
  function prepare(passphrasePath: (dir: string) => string) {
    const dir = setup({ version: "1.1", runningTag: "1.0", runningId: OLD });
    const path = passphrasePath(dir);
    const env = { ...good, BACKUP_PASSPHRASE_HOST_FILE: path };
    writeFileSync(join(dir, "deploy/.env"), Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n"));
    chmodSync(join(dir, "deploy/.env"), 0o600);
    return dir;
  }
  const realPreflight = { FAKE_BUILD_ID: NEW, FAKE_PREFLIGHT: "1" };
  const untouched = (dir: string) => {
    expect(existsSync(join(dir, "state/calls")), "docker was never called").toBe(false);
    expect(existsSync(join(dir, "state/built"))).toBe(false);
    expect(existsSync(join(dir, "deploy/.previous-version"))).toBe(false);
    expect(running(dir), "the running release is unchanged").toBe(OLD);
  };

  it.each([
    ["a missing file", (dir: string) => join(dir, "typo-passphrase"), /does not exist on this server/],
    ["a folder", (dir: string) => { mkdirSync(join(dir, "pass-folder")); return join(dir, "pass-folder"); }, /not a regular file/],
    ["an empty file", (dir: string) => { writeFileSync(join(dir, "empty.pass"), ""); return join(dir, "empty.pass"); }, /is empty/],
  ])("upgrade with %s fails before the backup, the build or any container change", (_label, make, message) => {
    const dir = prepare(make);
    const result = deploy(dir, ["upgrade"], realPreflight);
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/preflight refused/);
    expect(result.out).toMatch(message);
    expect(result.out).not.toContain(SECRET);
    untouched(dir);
  });

  it("install with a missing passphrase file also stops before touching anything", () => {
    const dir = prepare((d) => join(d, "typo-passphrase"));
    const result = deploy(dir, ["install"], realPreflight);
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/does not exist on this server/);
    expect(existsSync(join(dir, "state/calls"))).toBe(false);
  });

  it("upgrade with a valid passphrase file proceeds (and the file's contents are never printed)", () => {
    const dir = prepare((d) => { writeFileSync(join(d, "ok.pass"), SECRET); chmodSync(join(d, "ok.pass"), 0o600); return join(d, "ok.pass"); });
    const result = deploy(dir, ["upgrade"], realPreflight);
    expect(result.code, result.out).toBe(0);
    expect(result.out).not.toContain(SECRET);
    expect(existsSync(join(dir, "state/built"))).toBe(true);
  });
});

// Review finding L-2: deploy.sh reads the env file with the same parser as the preflight, and stops on a line Docker Compose would read
// differently BEFORE anything is touched. Previously `NEXORA_VERSION = 1.1` made deploy.sh use the tag "local" while Compose used 1.1.
describe("deploy.sh and the env file contract (L-2)", () => {
  const SECRET = "Sup3r-Secret-Value-DoNotPrint-123";
  const envWith = (dir: string, lines: string[]) => writeFileSync(join(dir, "deploy/.env"), `${lines.join("\n")}\n`);
  it.each([
    ["spaces around = in NEXORA_VERSION", [`NEXORA_VERSION = 1.1`, `CRON_SECRET=${SECRET}`], /line 1 has a space before the =/],
    ["an inline comment on the version", [`NEXORA_VERSION=1.1 # new release`, `CRON_SECRET=${SECRET}`], /line 1 \(NEXORA_VERSION\): the value contains " #"/],
    ["export on the secret", [`NEXORA_VERSION=1.1`, `export CRON_SECRET=${SECRET}`], /line 2 starts with `export`/],
    ["an unterminated quote", [`NEXORA_VERSION="1.1`, `CRON_SECRET=${SECRET}`], /quote is not closed/],
  ])("%s: upgrade stops (exit 2) before any docker call, naming the line and printing no value", (_label, lines, message) => {
    const dir = setup({ version: "1.1", runningTag: "1.0", runningId: OLD });
    envWith(dir, lines);
    const result = deploy(dir, ["upgrade"], { FAKE_BUILD_ID: NEW });
    expect(result.code).toBe(2);
    expect(result.out).toMatch(message);
    expect(result.out).not.toContain(SECRET);
    expect(existsSync(join(dir, "state/calls")), "docker was never called").toBe(false);
    expect(running(dir)).toBe(OLD);
  });
  it("status and rollback are held to the same contract", () => {
    const dir = setup({ version: "1.1", runningTag: "1.0", runningId: OLD });
    envWith(dir, ["COMPOSE_PROJECT_NAME = client2"]);
    for (const command of ["status", "rollback"]) {
      const result = deploy(dir, [command]);
      expect(result.code, command).toBe(2);
      expect(result.out).toMatch(/has a space before the =/);
    }
    expect(existsSync(join(dir, "state/calls"))).toBe(false);
  });
  it("a quoted version and secret mean what Compose understands: the quoted tag is the one built and started", () => {
    const dir = setup({ version: "1.1", runningTag: "1.0", runningId: OLD });
    envWith(dir, [`NEXORA_VERSION="1.1"`, `CRON_SECRET='${SECRET}'`, "# a comment", "NEXORA_APP_PORT=3100"]);
    const result = deploy(dir, ["upgrade"], { FAKE_BUILD_ID: NEW });
    expect(result.code, result.out).toBe(0);
    expect(image(dir, "1.1")).toBe(NEW);
    expect(running(dir)).toBe(NEW);
    expect(result.out).not.toContain(SECRET);
  });
  it("a missing variable falls back to its default (version local) exactly as before", () => {
    const dir = setup({ version: "1.1" });
    envWith(dir, ["CRON_SECRET=x"]);
    writeFileSync(join(dir, "state/running_ref"), "nexora:1.0");
    const result = deploy(dir, ["status"]);
    expect(result.code, result.out).toBe(0);
    expect(result.out).toMatch(/configured version: local/);
  });
});

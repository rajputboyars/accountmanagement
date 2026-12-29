import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

const text = (path: string) => readFileSync(path, "utf8");

describe("deployment configuration is complete and safe", () => {
  const compose = text("deploy/docker-compose.client.yml");
  const dockerfile = text("Dockerfile");
  const envExample = text("deploy/env.client.example");

  it("the app service passes every setting the app reads, and fixes APP_ENV to production", () => {
    for (const name of ["APP_ENV: production", "CRON_SECRET", "WHATSAPP_PROVIDER", "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN", "OTP_PEPPER", "SMS_PROVIDER", "SETUP_TOKEN"]) expect(compose, name).toContain(name);
    expect(compose).not.toMatch(/DEMO_MODE|DEMO_SEED|SEED_ALLOW/);
    const app = compose.slice(compose.indexOf("  app:"), compose.indexOf("  proxy:"));
    expect(app).not.toMatch(/nexora_owner|DATABASE_MIGRATION_URL/); // the runtime container never holds the owner connection
  });

  it("shuts down gracefully: a real init as PID 1, our bounded drain entry point, a grace period longer than the drain bound, and rotated logs", () => {
    expect(compose).toMatch(/init: true/);
    expect(compose).toMatch(/stop_grace_period: 30s/);
    expect(compose.match(/max-size/g)?.length).toBeGreaterThanOrEqual(2);
    expect(dockerfile).toMatch(/CMD \["node", "scripts\/serve\.mjs"\]/); // our bounded drain, not `npm start` (npm does not forward SIGTERM) nor `next start` (unbounded, exit 143)
    expect(compose).toMatch(/SHUTDOWN_TIMEOUT_MS/);
    expect(dockerfile).toMatch(/HEALTHCHECK[^\n]*\/api\/health/);
    expect(dockerfile).toMatch(/^USER node/m);
  });

  it("every compose variable the env template must supply is present as a placeholder, with no real value", () => {
    for (const name of ["POSTGRES_PASSWORD", "NEXORA_APP_PASSWORD", "OTP_PEPPER", "CRON_SECRET", "SETUP_TOKEN", "MSG91_AUTH_KEY", "NEXORA_DOMAIN"]) expect(envExample, name).toMatch(new RegExp(`^${name}=`, "m"));
    expect(envExample).not.toMatch(/^(POSTGRES_PASSWORD|NEXORA_APP_PASSWORD|OTP_PEPPER|CRON_SECRET|SETUP_TOKEN)=(?!CHANGE_ME)\S/m);
    for (const file of ["deploy/env.client.example", "deploy/env.staging.example", "deploy/env.demo.example", ".env.example"]) expect(text(file), file).not.toMatch(/postgres(ql)?:\/\/[^\s:]+:(?!CHANGE_ME|REPLACE_WITH|replace-with|password|\*)[^\s@]{6,}@/);
  });

  it("the deploy script stops on failure, never starts the app before a successful migration, and takes a backup before an upgrade", () => {
    const script = text("scripts/deploy.sh");
    expect(script).toMatch(/set -euo pipefail/);
    expect(script.indexOf("preflight\n    dc build")).toBeGreaterThan(-1);
    const upgrade = script.slice(script.indexOf("  upgrade)"), script.indexOf("  rollback)"));
    expect(upgrade.indexOf("backup")).toBeLessThan(upgrade.indexOf("dc build app"));
    expect(upgrade.indexOf("dc build app")).toBeLessThan(upgrade.indexOf("migrate\n"));
    expect(upgrade.indexOf("migrate\n")).toBeLessThan(upgrade.indexOf("dc up -d app"));
    expect(upgrade).toMatch(/smoke closed \|\| die/);
    expect(text(".gitignore")).toMatch(/deploy\/\.deploy-state/);
  });

  it("shell scripts have LF endings and valid syntax", () => {
    for (const file of ["scripts/deploy.sh", "scripts/ops-check.sh"]) {
      expect(text(file), file).not.toContain("\r");
      expect(spawnSync("bash", ["-n", file], { encoding: "utf8" }).status, file).toBe(0);
    }
  });
});

describe("the image never contains per-client secrets", () => {
  // A bare ".env" in .dockerignore matches only the context root, but the Compose build context is the repository root and
  // the Dockerfile copies all of it: deploy/.env (every production secret) and deploy/backup-passphrase must be excluded at any depth.
  const lines = readFileSync(".dockerignore", "utf8").split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  it.each(["**/.env", "**/.env.*", "**/backup-passphrase", "**/.env.ops", "**/.deploy-state"])("excludes %s at any depth", (pattern) => {
    expect(lines).toContain(pattern);
  });
  it("the running image has production dependencies only; migration tooling is in a separate one-shot image", () => {
    const dockerfile = text("Dockerfile");
    const compose = text("deploy/docker-compose.client.yml");
    const runtime = dockerfile.slice(dockerfile.indexOf("AS runtime"));
    expect(runtime).toMatch(/npm ci --omit=dev/);
    expect(runtime).not.toMatch(/--include=dev|drizzle-kit|db:migrate/);
    expect(runtime).toMatch(/^USER node$/m);
    expect(dockerfile.trimEnd().split(/\r?\n/).filter((l) => l.startsWith("FROM ")).pop()).toMatch(/AS runtime$/); // the default build target is the runtime image
    const app = compose.slice(compose.indexOf("  app:"), compose.indexOf("  proxy:"));
    expect(app).toMatch(/target: runtime/);
    const migrate = compose.slice(compose.indexOf("  migrate:"));
    expect(migrate).toMatch(/target: migrate/);
    expect(migrate).toMatch(/image: nexora-migrate:/);
  });
  it("still allows the example env file", () => expect(lines).toContain("!**/.env.example"));
  it("is used by a build whose context is the whole repository", () => {
    expect(text("deploy/docker-compose.client.yml")).toMatch(/context: \.\./);
    expect(text("Dockerfile")).toMatch(/COPY --chown=node:node \. \./);
  });
});

describe("smoke test script", () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

  const serve = async (health: Record<string, string>, opts: { setupOpen?: boolean; opsOpen?: boolean; loginHtml?: string } = {}) => {
    const secure = { "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'self'", "content-security-policy-report-only": "default-src 'self'; script-src 'self' 'nonce-abc123'", "cross-origin-opener-policy": "same-origin" };
    server = createServer((req, res) => {
      const url = req.url ?? "";
      if (url === "/api/health") { res.writeHead(health.status === "ok" ? 200 : 503, { "content-type": "application/json" }); return void res.end(JSON.stringify(health)); }
      if (url === "/login") { res.writeHead(200, secure); return void res.end(opts.loginHtml ?? '<script src="/_next/static/a.js"></script><script nonce="abc123">ok()</script>'); }
      if (url === "/setup") { res.writeHead(200, secure); return void res.end(opts.setupOpen ? "<form>setup</form>" : "NEXT_REDIRECT;replace;/login;307;"); }
      if (url === "/api/ops/status") { res.writeHead(opts.opsOpen ? 200 : 403); return void res.end(opts.opsOpen ? "{}" : "Forbidden"); }
      if (url === "/api/jobs/whatsapp" || url === "/api/webhooks/whatsapp") { res.writeHead(403); return void res.end(); }
      if (url === "/api/webhooks/payments") { res.writeHead(404); return void res.end(); }
      res.writeHead(307, { location: "/login" }); res.end();
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  };
  const run = (url: string, env: Record<string, string> = {}) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn(process.execPath, ["scripts/smoke-test.mjs", url], { env: { ...process.env, CRON_SECRET: "", ...env } });
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (out += chunk));
      child.on("close", (code) => resolve({ code, out }));
    });
  const good = { status: "ok", database: "ok", migrations: "current", config: "ok", version: "1.2.3" };

  it("passes a healthy, closed installation and prints no secret", async () => {
    const result = await run(await serve(good), { EXPECT_VERSION: "1.2.3" });
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/SMOKE TEST PASSED/);
  });

  it("fails on each real problem: unhealthy database, pending migrations, wrong version, setup left open", async () => {
    expect((await run(await serve({ ...good, status: "degraded", database: "down" }))).code).toBe(1);
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    expect((await run(await serve({ ...good, status: "degraded", migrations: "pending" }))).out).toMatch(/migrations=pending/);
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    expect((await run(await serve(good), { EXPECT_VERSION: "9.9.9" })).out).toMatch(/running version 1\.2\.3, expected 9\.9\.9/);
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    const open = await run(await serve(good, { setupOpen: true }));
    expect(open.code).toBe(1);
    expect(open.out).toMatch(/setup is still open/i);
  });

  it("fails when the sign-in page carries a script the strict policy would block", async () => {
    const injected = await run(await serve(good, { loginHtml: '<script>alert(1)</script><script nonce="abc123">ok()</script>' }));
    expect(injected.code).toBe(1);
    expect(injected.out).toMatch(/strict script policy: inline script with neither the request's nonce nor an allowed hash/);
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    const foreign = await run(await serve(good, { loginHtml: '<script src="https://cdn.other.example/x.js"></script>' }));
    expect(foreign.code).toBe(1);
    expect(foreign.out).toMatch(/another origin: https:\/\/cdn\.other\.example/);
  });

  it("fails when the scheduler or monitor routes are open without the secret, and when nothing answers", async () => {
    const result = await run(await serve(good, { opsOpen: true }));
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/jobs 403, ops 200/);
    expect((await run("http://127.0.0.1:1")).code).toBe(1);
  });

  it("refuses to run without an http(s) address", async () => {
    expect((await run("not-a-url")).code).toBe(2);
  });
});

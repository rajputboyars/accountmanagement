import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { NEXT_TIMING_SCRIPT_HASH } from "@/server/csp";

/**
 * Review finding M-1: the strict (report-only) CSP is checked against the real pages in CI, so a changed or missing script hash
 * fails before a client installation. This tests the live checker (scripts/csp-live-check.mjs) against a small local server and
 * pins the CI wiring. The real build-and-serve run is scripts/ci-csp-smoke.sh (it runs in .github/workflows/verify.yml).
 */
const timing = "requestAnimationFrame(function(){$RT=performance.now()});";
const hashOf = (body: string) => `sha256-${createHash("sha256").update(body).digest("base64")}`;
const nonce = "n0nce123";
const strict = (hash = NEXT_TIMING_SCRIPT_HASH) => `default-src 'self'; script-src 'self' 'nonce-${nonce}' '${hash}'; style-src 'self' 'unsafe-inline'`;
const page = (extra = "") => `<html><head><script src="/theme-init.js"></script><script nonce="${nonce}">self.__next_f=[]</script><script>${timing}</script>${extra}</head><body></body></html>`;

let server: Server | undefined;
afterEach(() => { server?.close(); server = undefined; });

async function serve(handler: (path: string) => { status?: number; headers?: Record<string, string>; body: string }) {
  server = createServer((request, response) => {
    const result = handler(request.url ?? "/");
    response.writeHead(result.status ?? 200, { "content-type": "text/html", ...result.headers });
    response.end(result.body);
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}
function live(base: string, paths = "/login,/setup") {
  return new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(process.execPath, ["scripts/csp-live-check.mjs", base, paths], { encoding: "utf8" } as never);
    let out = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { out += chunk; });
    child.on("close", (code) => resolve({ code, out }));
  });
}

describe("scripts/csp-live-check.mjs", () => {
  it("the allowed hash is the hash of the framework's timing script", () => {
    expect(hashOf(timing)).toBe(NEXT_TIMING_SCRIPT_HASH);
  });

  it("passes when every page fits the policy it was served with", async () => {
    const base = await serve(() => ({ headers: { "content-security-policy-report-only": strict() }, body: page() }));
    const result = await live(base);
    expect(result.code, result.out).toBe(0);
    expect(result.out).toMatch(/ok\s+\/login/);
    expect(result.out).toMatch(/ok\s+\/setup/);
  });

  it("FAILS when the framework's inline script no longer matches the allowed hash (a changed hash)", async () => {
    const changed = page().replace(timing, "requestAnimationFrame(function(){$RT=performance.now(); extra()});");
    const base = await serve(() => ({ headers: { "content-security-policy-report-only": strict() }, body: changed }));
    const result = await live(base, "/login");
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/inline script with neither the request's nonce nor an allowed hash/);
  });

  it("FAILS when the policy no longer carries the hash (a missing hash)", async () => {
    const base = await serve(() => ({ headers: { "content-security-policy-report-only": strict("sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=") }, body: page() }));
    const result = await live(base, "/login");
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/inline script with neither/);
  });

  it("FAILS on a missing report-only header, a redirect, an unsafe policy, and an enforced nonce policy (D1)", async () => {
    const missing = await serve(() => ({ body: page() }));
    expect((await live(missing, "/login")).out).toMatch(/no Content-Security-Policy-Report-Only header/);
    server?.close();
    const redirected = await serve(() => ({ status: 302, headers: { location: "/x" }, body: "" }));
    expect((await live(redirected, "/login")).code).toBe(1);
    server?.close();
    const unsafe = await serve(() => ({ headers: { "content-security-policy-report-only": `script-src 'self' 'unsafe-inline' 'nonce-${nonce}'` }, body: page() }));
    expect((await live(unsafe, "/login")).out).toMatch(/unsafe-inline/);
    server?.close();
    const enforced = await serve(() => ({ headers: { "content-security-policy-report-only": strict(), "content-security-policy": `script-src 'self' 'nonce-${nonce}'` }, body: page() }));
    const result = await live(enforced, "/login");
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/must stay report-only/);
  });

  it("FAILS when the page has nothing it could check (the self-test cannot flag anything)", async () => {
    const base = await serve(() => ({ headers: { "content-security-policy-report-only": strict() }, body: "<html><body>no scripts</body></html>" }));
    const result = await live(base, "/login");
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/self-test/);
  });
});

// Review finding L-4: the live checker uses the accurate HTML reading, so the bypasses found in review fail the check end to end.
describe("scripts/csp-live-check.mjs: markup the old regular expressions missed (L-4)", () => {
  const cases: [string, string, RegExp][] = [
    ["a data-nonce attribute posing as the nonce", `<script data-nonce="${nonce}">evil()</script>`, /inline script with neither/],
    ["a data-src attribute hiding an inline script", '<script data-src="/a.js">evil()</script>', /inline script with neither/],
    ["an unquoted foreign script", "<script src=https://cdn.evil.example/x.js></script>", /another origin: https:\/\/cdn\.evil\.example/],
    ["an inline event handler", '<button onclick="evil()">x</button>', /inline event handler <button onclick/],
    ["a javascript: URL", '<a href="javascript:evil()">x</a>', /javascript: URL in <a href/],
  ];
  it.each(cases)("FAILS on %s", async (_label, extra, message) => {
    const base = await serve(() => ({ headers: { "content-security-policy-report-only": strict() }, body: page(extra) }));
    const result = await live(base, "/login");
    expect(result.code, result.out).toBe(1);
    expect(result.out).toMatch(message);
  });
  it("still passes the legitimate shapes, and counts only executable scripts in its report", async () => {
    const legit = page('<!-- <script>commented()</script> --><script type="application/json">{"a":1}</script><script src=/_next/static/a.js async></script><a href="/login" data-nonce="x">l</a>');
    const base = await serve(() => ({ headers: { "content-security-policy-report-only": strict() }, body: legit }));
    const result = await live(base, "/login");
    expect(result.code, result.out).toBe(0);
    expect(result.out).toMatch(/ok\s+\/login: 4 scripts/); // theme-init, nonced inline, hashed timing, unquoted chunk
  });
  it("checks every path it is given, not just the defaults", async () => {
    const base = await serve((path) => ({ headers: { "content-security-policy-report-only": strict() }, body: path === "/bad" ? page('<img src=x onerror="evil()">') : page() }));
    const result = await live(base, "/login,/setup,/bad");
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/ok\s+\/login/);
    expect(result.out).toMatch(/ok\s+\/setup/);
    expect(result.out).toMatch(/FAIL \/bad: inline event handler/);
  });
});

describe("the CI gate is wired in and safe", () => {
  const workflow = readFileSync(".github/workflows/verify.yml", "utf8");
  const script = readFileSync("scripts/ci-csp-smoke.sh", "utf8");
  it("verify.yml runs the build-and-serve CSP check inside the required job, after the tests", () => {
    expect(workflow).toMatch(/run: bash scripts\/ci-csp-smoke\.sh/);
    expect(workflow.indexOf("ci-csp-smoke.sh")).toBeGreaterThan(workflow.indexOf("npm test"));
    expect(workflow.indexOf("ci-csp-smoke.sh")).toBeLessThan(workflow.indexOf("npm audit"));
  });
  it("the script uses synthetic, generated settings only, and always cleans up", () => {
    expect(script).toMatch(/openssl rand/);
    expect(script).toMatch(/trap cleanup EXIT/);
    expect(script).toMatch(/docker rm -f/);
    expect(script).toMatch(/csp-live-check\.mjs/);
    expect(script).toMatch(/smoke-test\.mjs/);
    expect(script).toMatch(/refused: \$f exists/); // never loads a developer's real .env files
    expect(script).not.toMatch(/MSG91_AUTH_KEY=["']?[A-Za-z0-9]{16,}["']?\s/); // no literal credential
    expect(script).not.toMatch(/curl[^\n]*(api\.msg91|sendotp)/i); // no SMS endpoint is ever contacted
    expect(script).not.toContain("\r");
  });
});

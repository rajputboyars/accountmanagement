// Post-deployment smoke test. Safe to run against any installation: read-only requests plus rejected (unauthenticated) probes.
// Usage:  node scripts/smoke-test.mjs https://nexora.client-domain.in
// Optional environment (never printed): CRON_SECRET (also checks the detailed /api/ops/status), EXPECT_VERSION (the release
// tag the install must report), SETUP_EXPECT=closed|open (default closed), SMOKE_INSECURE=1 (accept the local test certificate).
// Exit 0 = every check passed; 1 = a check failed (each failure prints what to look at); 2 = bad usage.
import { strictScriptProblems } from "./csp-html-check.mjs";
const base = (process.argv[2] ?? "").replace(/\/+$/, "");
if (!/^https?:\/\//.test(base)) { console.error("usage: node scripts/smoke-test.mjs <https://domain>"); process.exit(2); }
if (process.env.SMOKE_INSECURE === "1") process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const results = [];
const check = async (name, work) => {
  try { const note = await work(); results.push({ name, ok: true, note }); }
  catch (error) { results.push({ name, ok: false, note: error instanceof Error ? error.message : String(error) }); }
};
const fail = (message) => { throw new Error(message); };
const get = (path, init = {}) => fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(10_000), ...init });

await check("health: database ok, migrations current, config ok", async () => {
  const response = await get("/api/health");
  const body = await response.json().catch(() => ({}));
  if (response.status !== 200 || body.status !== "ok") fail(`HTTP ${response.status} database=${body.database} migrations=${body.migrations} config=${body.config}`);
  if (body.database !== "ok" || body.migrations !== "current" || body.config !== "ok") fail(`database=${body.database} migrations=${body.migrations} config=${body.config}`);
  if (process.env.EXPECT_VERSION && body.version !== process.env.EXPECT_VERSION.slice(0, 12)) fail(`running version ${body.version}, expected ${process.env.EXPECT_VERSION.slice(0, 12)}`);
  return `version ${body.version}`;
});

await check("sign-in page loads", async () => {
  const response = await get("/login");
  if (response.status !== 200) fail(`HTTP ${response.status}`);
});

await check("security headers present, and the sign-in page's scripts fit the strict policy", async () => {
  const response = await get("/login");
  const headers = response.headers;
  const missing = ["x-content-type-options", "x-frame-options", "referrer-policy", "content-security-policy", "content-security-policy-report-only", "cross-origin-opener-policy"].filter((name) => !headers.get(name));
  if (base.startsWith("https://") && !headers.get("strict-transport-security")) missing.push("strict-transport-security");
  if (missing.length) fail(`missing: ${missing.join(", ")}`);
  // Every inline script must carry this request's nonce or an allowed hash, and no script may come from another origin. A Next.js
  // upgrade that changes its inline timing script fails here (re-measure the hash: docs/csp-investigation.md section 7), not at a client.
  const problems = strictScriptProblems(await response.text(), headers.get("content-security-policy-report-only"), base);
  if (problems.length) fail(`strict script policy: ${problems.join(" | ")}`);
});

await check("HTTPS only: plain http is not served directly", async () => {
  if (!base.startsWith("https://")) return "skipped (target is http)";
  const url = new URL(base); url.protocol = "http:"; url.port = "";
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (response && response.status < 300) fail(`http answered ${response.status} instead of redirecting to https`);
  return response ? `redirects (${response.status})` : "port 80 closed";
});

await check("signed-out visitors cannot reach the app", async () => {
  const response = await get("/");
  if (response.status === 200) fail("the home page served content without signing in");
  return `HTTP ${response.status}`;
});

await check(`first-administrator setup is ${process.env.SETUP_EXPECT === "open" ? "open (fresh install)" : "closed"}`, async () => {
  // The page streams, so its HTTP status is 200 either way: a finished install redirects to /login (NEXT_REDIRECT) and shows no form.
  const response = await get("/setup");
  const text = await response.text();
  const closed = response.status >= 300 || /NEXT_REDIRECT;replace;\/login/.test(text);
  if (process.env.SETUP_EXPECT === "open") { if (closed) fail("setup is already closed: a shop exists on this installation"); }
  else if (!closed) fail("/setup is still open: create the owner, remove SETUP_TOKEN, restart, and re-check");
  return closed ? "closed" : "open";
});

await check("scheduler and monitor routes are closed without the secret", async () => {
  const jobs = await get("/api/jobs/whatsapp", { method: "POST" });
  const ops = await get("/api/ops/status");
  if (jobs.status !== 403 || ops.status !== 403) fail(`jobs ${jobs.status}, ops ${ops.status} (expected 403 and 403)`);
});

await check("WhatsApp webhook refuses an unsigned call", async () => {
  const response = await get("/api/webhooks/whatsapp", { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
  if (response.status < 400) fail(`HTTP ${response.status}`);
  return `HTTP ${response.status}`;
});

await check("no payment-gateway webhook route exists (O2 only)", async () => {
  const response = await get("/api/webhooks/payments", { method: "POST", body: "{}" });
  if (response.status < 400) fail(`HTTP ${response.status}`);
});

if (process.env.CRON_SECRET) {
  await check("operations status: no attention items", async () => {
    const response = await get("/api/ops/status", { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } });
    const body = await response.json().catch(() => ({}));
    if (response.status !== 200) fail(`HTTP ${response.status}: is CRON_SECRET the same value the server has?`);
    if (body.integrations?.demo) fail("this installation reports demo mode");
    if (body.status !== "ok") fail(`needs attention: ${(body.problems ?? []).join(" | ")}`);
    return `database ${body.databaseMs} ms, reminders queued ${body.queue?.queued}`;
  });
}

let failed = 0;
for (const r of results) { console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.note ? `  (${r.note})` : ""}`); if (!r.ok) failed += 1; }
console.log(failed === 0 ? `\nSMOKE TEST PASSED (${results.length} checks) for ${new URL(base).host}` : `\nSMOKE TEST FAILED: ${failed} of ${results.length} checks. Do not hand over; see docs/operations-runbook.md.`);
process.exitCode = failed === 0 ? 0 : 1; // not process.exit(): lets pending sockets close cleanly (avoids a libuv abort on Windows)

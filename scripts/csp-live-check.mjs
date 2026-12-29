// Checks the REAL pages of a running build against the strict (report-only) Content-Security-Policy each page was served with.
// Used by scripts/ci-csp-smoke.sh (the CI gate) and by hand: node scripts/csp-live-check.mjs http://127.0.0.1:3000 [/login,/setup]
// Exit 0 = every page fits its policy; 1 = a page would be blocked by the strict policy (or the check found nothing to check); 2 = bad usage.
// It also proves the check can fail: the same page is re-checked against a policy with a wrong hash and a wrong nonce, and must be flagged.
import { strictScriptProblems } from "./csp-html-check.mjs";

const base = (process.argv[2] ?? "").replace(/\/+$/, "");
if (!/^https?:\/\//.test(base)) { console.error("usage: node scripts/csp-live-check.mjs <base url> [comma separated paths]"); process.exit(2); }
const paths = (process.argv[3] ?? "/login,/setup").split(",").map((path) => path.trim()).filter(Boolean);

let failed = false;
const fail = (path, message) => { failed = true; console.error(`FAIL ${path}: ${message}`); };

for (const path of paths) {
  const response = await fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
  const policy = response.headers.get("content-security-policy-report-only");
  const html = await response.text();
  if (response.status !== 200) { fail(path, `HTTP ${response.status} (expected the page itself)`); continue; }
  if (!policy) { fail(path, "no Content-Security-Policy-Report-Only header"); continue; }
  if (response.headers.get("content-security-policy")?.includes("'nonce-")) { fail(path, "the strict nonce policy must stay report-only (D1), but the enforced header carries a nonce"); continue; }
  const problems = strictScriptProblems(html, policy, base);
  for (const problem of problems) fail(path, problem);

  // The check must be able to fail on this very page, otherwise "no problems" proves nothing.
  const wrongNonce = strictScriptProblems(html, policy.replace(/'nonce-[^']*'/, "'nonce-not-the-real-one'"), base);
  if (wrongNonce.length === 0) fail(path, "self-test: a policy with the wrong nonce did not flag anything, so the page has no nonced scripts to check");
  const hashAllowed = /'sha256-[^']*'/.test(policy);
  const wrongHash = strictScriptProblems(html, policy.replace(/'sha256-[^']*'/g, "'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='"), base);
  console.log(`${problems.length ? "FAIL" : "ok  "} ${path}: ${html.match(/<script\b/gi)?.length ?? 0} scripts; hash allowance ${hashAllowed ? (wrongHash.length > 0 ? "in use" : "unused") : "absent"}`);
}
process.exitCode = failed ? 1 : 0; // not process.exit(): it can crash Node on Windows while fetch sockets are still closing

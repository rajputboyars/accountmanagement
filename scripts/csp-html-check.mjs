// Checks one HTML page against the strict script policy sent with it (docs/csp-investigation.md, section 7, step 3).
// Used by scripts/smoke-test.mjs and tests/unit/csp-html-check.test.ts. No network, no secrets: it only reads the page and its policy.
import { createHash } from "node:crypto";

/**
 * Returns a list of problems (empty = the page would not be blocked by the policy's `script-src`):
 *  - an inline script that has neither the request's nonce nor a hash listed in the policy;
 *  - a script `src` on another origin;
 *  - a policy that allows 'unsafe-inline', or uses 'strict-dynamic' (which makes the browser ignore 'self' for the static chunks).
 * Data blocks such as `<script type="application/json">` are not executed and are skipped.
 */
export function strictScriptProblems(html, policy, origin) {
  const tokens = (/(?:^|;)\s*script-src\s+([^;]*)/.exec(policy ?? "")?.[1] ?? "").split(/\s+/).filter(Boolean);
  if (!tokens.length) return ["the policy has no script-src"];
  const nonces = tokens.filter((t) => t.startsWith("'nonce-")).map((t) => t.slice(7, -1));
  const hashes = tokens.filter((t) => t.startsWith("'sha256-")).map((t) => t.slice(1, -1));
  const problems = [];
  if (tokens.includes("'unsafe-inline'")) problems.push("script-src allows 'unsafe-inline'");
  if (tokens.includes("'strict-dynamic'")) problems.push("script-src uses 'strict-dynamic', which ignores 'self' for the static chunk scripts");
  const pattern = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = pattern.exec(html))) {
    const [, attributes, body] = match;
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attributes)?.[1]?.toLowerCase();
    if (type && /json|importmap|speculationrules/.test(type)) continue;
    const src = /\bsrc\s*=\s*["']([^"']*)["']/i.exec(attributes)?.[1];
    if (src !== undefined) {
      let sourceOrigin = "";
      try { sourceOrigin = new URL(src, origin).origin; } catch { /* reported below */ }
      if (sourceOrigin !== new URL(origin).origin) problems.push(`script loaded from another origin: ${sourceOrigin || "unparseable src"}`);
      continue;
    }
    const nonce = /\bnonce\s*=\s*["']([^"']*)["']/i.exec(attributes)?.[1];
    if (nonce && nonces.includes(nonce)) continue;
    const hash = `sha256-${createHash("sha256").update(body).digest("base64")}`;
    if (!hashes.includes(hash)) problems.push(`inline script with neither the request's nonce nor an allowed hash (${hash}, starts: ${JSON.stringify(body.slice(0, 40))})`);
  }
  return problems;
}

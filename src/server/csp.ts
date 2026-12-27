/**
 * Content Security Policy. Two parts:
 *
 * 1. ENFORCED (next.config.ts): an origin allowlist for every resource type (see `enforcedCsp`).
 * 2. REPORT-ONLY (proxy.ts, per request, with a fresh nonce): the full policy, including `script-src` with the nonce.
 *    Violations are reported to /api/csp-report and logged, nothing is blocked. It is NOT enforced yet: this app renders
 *    a static shell (cacheComponents), and a nonce cannot be added to scripts that were generated before the request.
 *    docs/deployment.md, "Content Security Policy", lists what to check before turning enforcement on.
 */
export const CSP_REPORT_PATH = "/api/csp-report";

/**
 * ENFORCED on every response (next.config.ts): an origin allowlist. Scripts, styles, images, fonts, connections, workers and the
 * manifest may load only from this site (images also from blob: and data:); no plugins, no <base> hijack, forms only to this site,
 * never framed. This stops loading code from, or sending data to, any other origin.
 *
 * It is NOT a strict "no inline script" policy: `script-src` keeps 'unsafe-inline' because Next.js 16 with cacheComponents
 * pre-renders a static shell whose inline bootstrap scripts cannot carry a per-request nonce (the Next.js CSP guide: partial
 * prerendering is incompatible with nonce-based CSP). So injected inline script would still run; the strict nonce policy below stays
 * report-only until the framework can support it. 'unsafe-eval' is added only for `next dev`.
 */
export function enforcedCsp(isDev = false): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    `report-uri ${CSP_REPORT_PATH}`,
  ].join("; ");
}

export function newNonce(): string {
  return btoa(crypto.randomUUID());
}

/** The full policy for one request. `style-src` keeps 'unsafe-inline' because React/Tailwind emit style attributes. */
export function reportOnlyCsp(nonce: string, isDev: boolean): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    `report-uri ${CSP_REPORT_PATH}`,
  ].join("; ");
}

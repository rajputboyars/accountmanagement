/**
 * Content Security Policy. Two parts:
 *
 * 1. ENFORCED (next.config.ts): the directives that cannot break a page, whatever scripts it loads: no plugins, no
 *    <base> hijack, forms only to this site, never framed.
 * 2. REPORT-ONLY (proxy.ts, per request, with a fresh nonce): the full policy, including `script-src` with the nonce.
 *    Violations are reported to /api/csp-report and logged, nothing is blocked. It is NOT enforced yet: this app renders
 *    a static shell (cacheComponents), and a nonce cannot be added to scripts that were generated before the request.
 *    docs/deployment.md, "Content Security Policy", lists what to check before turning enforcement on.
 */
export const CSP_REPORT_PATH = "/api/csp-report";

/** Always enforced. Safe on every page. */
export const ENFORCED_CSP = ["object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"].join("; ");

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

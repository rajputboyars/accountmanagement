import { enforcedCsp } from "./csp";

/**
 * Response headers sent on every route (next.config.ts). Kept in one place so a test can pin them.
 * The stricter nonce-based Content-Security-Policy is report-only and set per request in src/proxy.ts (see csp.ts).
 */
export function securityHeaders(production: boolean): { key: string; value: string }[] {
  return [
    { key: "X-Frame-Options", value: "DENY" },
    // The enforced Content Security Policy: an origin allowlist (src/server/csp.ts says exactly what it does and does not stop).
    { key: "Content-Security-Policy", value: enforcedCsp(!production) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
    // Isolate the app's browsing context and keep other sites from embedding its responses (Spectre-class leaks, window.opener).
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
    { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
    // Browsers remember to use HTTPS only; sent in production so local http://localhost keeps working.
    ...(production ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }] : []),
  ];
}

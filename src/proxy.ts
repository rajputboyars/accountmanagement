import { NextResponse, type NextRequest } from "next/server";
import { newNonce, reportOnlyCsp } from "@/server/csp";

/**
 * Two jobs on every page request.
 *
 * 1. Optimistic sign-in check: a request without a session cookie is sent to /login before rendering. It does NOT
 *    validate the session. Every private page and action still validates the token on the server (ProtectedPage /
 *    requireSession), which is the real security boundary.
 * 2. Content Security Policy, REPORT-ONLY: a fresh nonce per request and the full policy as
 *    `Content-Security-Policy-Report-Only` (violations are reported, never blocked). See src/server/csp.ts.
 */

/** Reachable without a session: sign-in, setup, the health check, provider webhooks and scheduled jobs (they verify
 * their own signature/secret), the CSP report endpoint and the theme script. */
const PUBLIC_PATHS = ["/login", "/setup", "/api/health", "/api/session", "/api/webhooks", "/api/jobs", "/api/ops", "/api/csp-report", "/theme-init.js"];
const isPublic = (pathname: string) => PUBLIC_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const base = process.env.SESSION_COOKIE_NAME || "nx_session";
  const cookieName = process.env.NODE_ENV === "production" ? `__Host-${base}` : base;
  if (!isPublic(pathname) && !request.cookies.has(cookieName)) {
    // A form submission (server action) without a session gets a clear "session ended" answer, not a redirect page it
    // cannot read, which the browser would report as a network failure.
    if (request.headers.has("next-action")) {
      return NextResponse.json({ code: "AUTH_EXPIRED", error: "Your session has ended. Please sign in again." }, { status: 401, headers: { "cache-control": "no-store", "x-nexora-auth": "expired" } });
    }
    return NextResponse.redirect(new URL("/login", request.url));
  }
  if (pathname.startsWith("/api/")) return NextResponse.next();

  const nonce = newNonce();
  const policy = reportOnlyCsp(nonce, process.env.NODE_ENV === "development");
  // Next.js reads the nonce from the request's CSP header and applies it to the scripts it renders.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy-Report-Only", policy);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy-Report-Only", policy);
  return response;
}

export const config = {
  // Everything except Next.js internals and static files.
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|ico|webp)$).*)"],
};

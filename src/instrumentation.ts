import type { Instrumentation } from "next";

/**
 * Server error logging: one JSON line per unhandled request error, picked up by the host's log drain
 * (Vercel → Log Drains, or any stdout collector). Messages can contain customer data (phone numbers,
 * SQL parameters), so production logs carry only the error name, Postgres code, digest (shown to the
 * user on the error page), the route and a request id, never the message, query string, headers or body.
 *
 * - `digest` matches the reference the person saw on the error page; `requestId` (the host's request id)
 *   matches the platform's own request log. Either finds the line.
 * - One error is logged once, even if the framework reports it from more than one place.
 * - Logging can never break a request: anything that goes wrong in here is swallowed.
 */
const reported = new WeakSet<object>();

/**
 * Fail closed at server start: a production process with an invalid environment (missing secret, demo or console
 * sign-in in a live installation, owner database role, weak token) refuses to boot and prints the variable names and
 * reasons, never values. Skipped while `next build` runs (the build has no runtime secrets) and outside production.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NODE_ENV !== "production" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { assertStartupEnv } = await import("@/server/env");
  assertStartupEnv();
}

const header = (headers: Record<string, string | string[] | undefined> | undefined, name: string): string | null => {
  const value = headers?.[name];
  return typeof value === "string" ? value.slice(0, 120) : null;
};

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  try {
    if (typeof error === "object" && error !== null) {
      if (reported.has(error)) return;
      reported.add(error);
    }
    const err = error as { name?: string; digest?: string; code?: string; cause?: { code?: string }; message?: string };
    const entry = {
      level: "error",
      event: "request_error",
      at: new Date().toISOString(),
      digest: err.digest ?? null,
      requestId: header(request.headers, "x-vercel-id") ?? header(request.headers, "x-request-id"),
      build: (process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.APP_VERSION ?? "dev").slice(0, 12),
      name: err.name ?? typeof error,
      pgCode: err.code ?? err.cause?.code ?? null,
      method: request.method,
      path: request.path.split("?")[0]?.slice(0, 200),
      route: context.routePath,
      routeType: context.routeType,
      ...(process.env.NODE_ENV === "production" ? {} : { message: err.message ?? String(error) }),
    };
    console.error(JSON.stringify(entry));
  } catch {
    // Never let the logger itself fail a request.
  }
};

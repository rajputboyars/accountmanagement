import { afterEach, describe, expect, it, vi } from "vitest";
import { onRequestError } from "@/instrumentation";

// Security regression: production error logs must never carry the error message (it can hold phone numbers,
// SQL parameters or connection details), nor the query string or any header other than the request id.
const request = { path: "/billing/new?phone=9000000001&token=abc", method: "POST", headers: { "x-request-id": "req-1", cookie: "__Host-nx_session=SECRET", authorization: "Bearer SECRET" } };
const context = { routerKind: "App Router", routePath: "/billing/new", routeType: "action", renderSource: undefined, revalidateReason: undefined } as never;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("request error logging", () => {
  it("in production logs name, code, digest and route only: no message, query, cookie or authorization", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const error = Object.assign(new Error("duplicate key value violates unique constraint (phone)=(9000000001) postgresql://nexora_app:SECRET@db/nexora"), { code: "23505", digest: "d123" });
    await onRequestError(error, request as never, context);
    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0]?.[0]);
    const entry = JSON.parse(line) as Record<string, unknown>;
    expect(entry).toMatchObject({ event: "request_error", digest: "d123", pgCode: "23505", name: "Error", path: "/billing/new", requestId: "req-1" });
    expect(entry).not.toHaveProperty("message");
    for (const secret of ["9000000001", "SECRET", "postgresql://", "token=abc", "cookie"]) expect(line).not.toContain(secret);
  });

  it("logs one error once even when the framework reports it twice, and never throws", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const error = new Error("x");
    await onRequestError(error, request as never, context);
    await onRequestError(error, request as never, context);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockImplementation(() => { throw new Error("log sink down"); });
    await expect(onRequestError(new Error("y"), request as never, context)).resolves.toBeUndefined();
  });
});

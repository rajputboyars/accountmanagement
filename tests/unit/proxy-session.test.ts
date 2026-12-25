import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { proxy } from "@/proxy";

const request = (path: string, headers: Record<string, string> = {}) => new NextRequest(`https://demo.example${path}`, { method: headers["next-action"] ? "POST" : "GET", headers });

describe("proxy without a session cookie", () => {
  it("answers a form submission (server action) with a clear 401 session-ended response", async () => {
    const response = proxy(request("/billing", { "next-action": "abc123" }));
    expect(response.status).toBe(401);
    expect(response.headers.get("x-nexora-auth")).toBe("expired");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ code: "AUTH_EXPIRED" });
  });

  it("still redirects a page request to sign-in", () => {
    const response = proxy(request("/billing"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://demo.example/login");
  });

  it("lets the session probe and the sign-in page through", () => {
    expect(proxy(request("/api/session")).status).toBe(200);
    expect(proxy(request("/login", { "next-action": "abc" })).status).toBe(200);
  });
});

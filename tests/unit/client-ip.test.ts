import { describe, expect, it } from "vitest";
import { clientIpFrom, clientIpFromRequest, trustedProxyHops } from "@/server/client-ip";

describe("clientIpFromRequest", () => {
  const headers = (values: Record<string, string>) => ({ get: (name: string) => values[name.toLowerCase()] ?? null });
  it("prefers the edge header named by CLIENT_IP_HEADER over a forged X-Forwarded-For", () => {
    const h = headers({ "x-nf-client-connection-ip": "198.51.100.4", "x-forwarded-for": "6.6.6.6" });
    expect(clientIpFromRequest(h, { CLIENT_IP_HEADER: "x-nf-client-connection-ip" })).toBe("198.51.100.4");
  });
  it("falls back to X-Forwarded-For when the edge header is not configured or missing", () => {
    const h = headers({ "x-forwarded-for": "1.1.1.1, 203.0.113.9" });
    expect(clientIpFromRequest(h, {})).toBe("203.0.113.9");
    expect(clientIpFromRequest(h, { CLIENT_IP_HEADER: "x-nf-client-connection-ip" })).toBe("203.0.113.9");
  });
  it("ignores an unsafe header name", () => {
    const h = headers({ "x-forwarded-for": "203.0.113.9" });
    expect(clientIpFromRequest(h, { CLIENT_IP_HEADER: "bad header!" })).toBe("203.0.113.9");
  });
});

describe("clientIpFrom", () => {
  it("uses the single address a lone proxy set (Vercel-style)", () => {
    expect(clientIpFrom("203.0.113.9", null)).toBe("203.0.113.9");
  });
  it("ignores addresses a client forged on the left when the proxy appends", () => {
    expect(clientIpFrom("1.1.1.1, 2.2.2.2, 203.0.113.9", null)).toBe("203.0.113.9");
  });
  it("counts trusted hops from the right (CDN plus reverse proxy)", () => {
    expect(clientIpFrom("1.1.1.1, 203.0.113.9, 10.0.0.2", null, 2)).toBe("203.0.113.9");
  });
  it("with fewer entries than trusted hops, falls back to the rightmost entry, never a forged leftmost one", () => {
    expect(clientIpFrom("203.0.113.9", null, 3)).toBe("203.0.113.9");
    expect(clientIpFrom("6.6.6.6, 203.0.113.9", null, 3)).toBe("203.0.113.9");
  });
  it("ignores blank entries and bad hop counts", () => {
    expect(clientIpFrom("1.1.1.1, , 203.0.113.9", null, 0)).toBe("203.0.113.9");
    expect(clientIpFrom("1.1.1.1, 203.0.113.9", null, Number.NaN)).toBe("203.0.113.9");
    expect(clientIpFrom("1.1.1.1, 203.0.113.9", null, -2)).toBe("203.0.113.9");
  });
  it("values above the supported maximum of 5 hops are ignored (back to 1)", () => {
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: "6" })).toBe(1);
  });
  it("falls back to x-real-ip, then to undefined", () => {
    expect(clientIpFrom(null, " 198.51.100.7 ")).toBe("198.51.100.7");
    expect(clientIpFrom("", null)).toBeUndefined();
  });
  it("reads TRUSTED_PROXY_HOPS safely", () => {
    expect(trustedProxyHops({})).toBe(1);
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: "2" })).toBe(2);
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: "0" })).toBe(1);
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: "abc" })).toBe(1);
  });
});

import { describe, expect, it } from "vitest";
import { clientIpFrom, trustedProxyHops } from "@/server/client-ip";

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

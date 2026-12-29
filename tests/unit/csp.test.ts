import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { POST as reportCsp } from "@/app/api/csp-report/route";
import { THEME_STORAGE_KEY } from "@/lib/theme";
import { enforcedCsp, NEXT_TIMING_SCRIPT_HASH, newNonce, reportOnlyCsp } from "@/server/csp";

describe("content security policy", () => {
  it("enforces an origin allowlist for every resource type: nothing loads from, or connects to, another origin", () => {
    const policy = enforcedCsp(false);
    for (const directive of ["default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'", "img-src 'self' blob: data:", "font-src 'self'", "connect-src 'self'", "manifest-src 'self'", "worker-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'", "report-uri /api/csp-report"]) expect(policy).toContain(directive);
    expect(policy).not.toMatch(/\*|https?:|unsafe-eval|nonce-|strict-dynamic/); // no host wildcard or third-party origin; eval only in dev
    expect(enforcedCsp(true)).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval'");
  });

  it("is sent on every response from next.config.ts, and the strict nonce policy is still report-only, never enforced", async () => {
    const { securityHeaders } = await import("@/server/security-headers");
    const production = securityHeaders(true);
    expect(production.find((h) => h.key === "Content-Security-Policy")?.value).toBe(enforcedCsp(false));
    expect(securityHeaders(false).find((h) => h.key === "Content-Security-Policy")?.value).toContain("'unsafe-eval'");
    expect(readFileSync("src/proxy.ts", "utf8")).toMatch(/Content-Security-Policy-Report-Only/);
    expect(readFileSync("src/proxy.ts", "utf8")).not.toMatch(/set\("Content-Security-Policy"/);
  });

  it("builds the strict report-only policy: this site, the request's nonce and one hashed inline script; no strict-dynamic, wildcard, unsafe-inline or unsafe-eval in production", () => {
    const nonce = newNonce();
    const policy = reportOnlyCsp(nonce, false);
    expect(policy).toContain(`script-src 'self' 'nonce-${nonce}' '${NEXT_TIMING_SCRIPT_HASH}'; style-src`);
    expect(policy).not.toMatch(/\*|unsafe-eval|strict-dynamic|script-src[^;]*unsafe-inline/);
    for (const directive of ["default-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'", "report-uri /api/csp-report"]) expect(policy).toContain(directive);
    expect(reportOnlyCsp(nonce, true)).toContain("'unsafe-eval'");
  });

  it("uses a new nonce for every request", () => {
    expect(new Set(Array.from({ length: 50 }, () => newNonce())).size).toBe(50);
  });

  it("keeps the theme script a file whose storage key matches the app's, with no inline script in the layout", () => {
    expect(readFileSync("public/theme-init.js", "utf8")).toContain(`"${THEME_STORAGE_KEY}"`);
    const layout = readFileSync("src/app/layout.tsx", "utf8");
    expect(layout).toContain('<script src="/theme-init.js" />'); // a plain file script, not the next/script loader (its nonce caused a dev hydration warning)
    expect(layout).not.toMatch(/next\/script|<Script\b/);
    expect(layout).not.toContain("dangerouslySetInnerHTML");
  });

  it("serves the report endpoint and the theme script without a session", () => {
    const proxy = readFileSync("src/proxy.ts", "utf8");
    expect(proxy).toContain('"/api/csp-report"');
    expect(proxy).toContain('"/theme-init.js"');
  });

  it("logs a violation report without personal data, once per distinct violation, and always answers 204", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((line) => void lines.push(String(line)));
    const report = (body: string) => reportCsp(new Request("http://localhost/api/csp-report", { method: "POST", body }));
    const violation = JSON.stringify({ "csp-report": { "document-uri": "https://shop.example/customers?phone=9876543210&token=abc", "blocked-uri": "https://cdn.evil.example/x.js?secret=1", "effective-directive": "script-src-elem", disposition: "report", "script-sample": "SECRET-SAMPLE" } });
    try {
      for (let i = 0; i < 3; i++) expect((await report(violation)).status).toBe(204);
      expect((await report("not json")).status).toBe(204);
      expect((await report("x".repeat(20_000))).status).toBe(204);
    } finally {
      spy.mockRestore();
    }
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]!);
    expect(entry).toMatchObject({ event: "csp_violation", directive: "script-src-elem", blocked: "https://cdn.evil.example", page: "/customers" });
    expect(lines[0]).not.toMatch(/9876543210|token|secret|SECRET/i);
  });
});

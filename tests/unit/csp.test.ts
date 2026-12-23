import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { POST as reportCsp } from "@/app/api/csp-report/route";
import { THEME_STORAGE_KEY } from "@/lib/theme";
import { ENFORCED_CSP, newNonce, reportOnlyCsp } from "@/server/csp";

describe("content security policy", () => {
  it("enforces only the directives that cannot break a page", () => {
    expect(ENFORCED_CSP).toBe("object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
    expect(ENFORCED_CSP).not.toMatch(/script-src|default-src|style-src/);
  });

  it("builds the report-only policy with the request's nonce, no wildcard and no unsafe-eval in production", () => {
    const nonce = newNonce();
    const policy = reportOnlyCsp(nonce, false);
    expect(policy).toContain(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`);
    expect(policy).not.toMatch(/\*|unsafe-eval|script-src[^;]*unsafe-inline/);
    for (const directive of ["default-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'", "report-uri /api/csp-report"]) expect(policy).toContain(directive);
    expect(reportOnlyCsp(nonce, true)).toContain("'unsafe-eval'");
  });

  it("uses a new nonce for every request", () => {
    expect(new Set(Array.from({ length: 50 }, () => newNonce())).size).toBe(50);
  });

  it("keeps the theme script a file whose storage key matches the app's, with no inline script in the layout", () => {
    expect(readFileSync("public/theme-init.js", "utf8")).toContain(`"${THEME_STORAGE_KEY}"`);
    const layout = readFileSync("src/app/layout.tsx", "utf8");
    expect(layout).toContain('src="/theme-init.js"');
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

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { strictScriptProblems } from "../../scripts/csp-html-check.mjs";
import { NEXT_TIMING_SCRIPT_HASH, newNonce, reportOnlyCsp } from "@/server/csp";

const origin = "https://shop.example";
const timing = "requestAnimationFrame(function(){$RT=performance.now()});";
const hashOf = (body: string) => `sha256-${createHash("sha256").update(body).digest("base64")}`;

describe("strict script policy check on a rendered page", () => {
  const nonce = newNonce();
  const policy = reportOnlyCsp(nonce, false);

  it("pins the hash of Next.js's static-shell timing script (re-measure from a production build after a Next.js upgrade)", () => {
    expect(hashOf(timing)).toBe(NEXT_TIMING_SCRIPT_HASH);
  });

  it("passes a page whose scripts are same-origin files, nonced inline scripts and the one hashed inline script", () => {
    const html = [
      '<script src="/theme-init.js"></script>',
      '<script src="/_next/static/chunks/a.js" async=""></script>',
      `<script>${timing}</script>`,
      `<script nonce="${nonce}">self.__next_f.push([1,"x"])</script>`,
      '<script type="application/json">{"a":1}</script>',
    ].join("");
    expect(strictScriptProblems(html, policy, origin)).toEqual([]);
  });

  it("reports an injected inline script, a script with another request's nonce and a changed timing script", () => {
    expect(strictScriptProblems("<script>alert(1)</script>", policy, origin)).toHaveLength(1);
    expect(strictScriptProblems(`<script nonce="${newNonce()}">x()</script>`, policy, origin)).toHaveLength(1);
    expect(strictScriptProblems(`<script>${timing.replace("$RT", "$RU")}</script>`, policy, origin)).toHaveLength(1);
  });

  it("reports a script from another origin, including a protocol-relative one", () => {
    expect(strictScriptProblems('<script src="https://cdn.evil.example/x.js"></script>', policy, origin)[0]).toMatch(/another origin: https:\/\/cdn\.evil\.example/);
    expect(strictScriptProblems('<script src="//cdn.evil.example/x.js"></script>', policy, origin)).toHaveLength(1);
  });

  it("reports a policy that would make the check meaningless", () => {
    expect(strictScriptProblems("", "default-src 'self'", origin)).toEqual(["the policy has no script-src"]);
    expect(strictScriptProblems("", "script-src 'self' 'unsafe-inline'", origin)[0]).toMatch(/unsafe-inline/);
    expect(strictScriptProblems("", "script-src 'self' 'nonce-a' 'strict-dynamic'", origin)[0]).toMatch(/strict-dynamic/);
  });
});

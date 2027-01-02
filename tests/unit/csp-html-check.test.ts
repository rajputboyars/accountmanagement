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

// Review finding L-4: the checker reads attributes with a real HTML tokenizer instead of regular expressions on the whole page.
describe("strict script policy check: attribute and markup accuracy (L-4)", () => {
  const nonce = "n0nce123";
  const policy = `script-src 'self' 'nonce-${nonce}' '${NEXT_TIMING_SCRIPT_HASH}'`;
  const problems = (html: string) => strictScriptProblems(html, policy, origin);

  describe("data-* attributes are not the real attribute (these were bypasses)", () => {
    it("data-nonce does not count as a nonce", () => {
      expect(problems(`<script data-nonce="${nonce}">evil()</script>`)).toHaveLength(1);
      expect(problems(`<script data-nonce="${nonce}" nonce="wrong">evil()</script>`)).toHaveLength(1);
      expect(problems(`<script data-nonce="x" nonce="${nonce}">ok()</script>`)).toEqual([]);
    });
    it("data-src does not turn an inline script into an external one", () => {
      expect(problems('<script data-src="/a.js">evil()</script>')).toHaveLength(1);
      expect(problems('<script data-src="/a.js" src="https://cdn.evil.example/x.js"></script>')[0]).toMatch(/another origin: https:\/\/cdn\.evil\.example/);
      expect(problems('<script x-src="/a.js" src="/real.js"></script>')).toEqual([]);
    });
  });

  describe("quoted and unquoted values, spacing and case", () => {
    it.each([
      ["double quotes", '<script src="/a.js"></script>'], ["single quotes", "<script src='/a.js'></script>"], ["unquoted (was a false positive)", "<script src=/a.js></script>"],
      ["spaces around =", '<script src = "/a.js"></script>'], ["newlines and tabs", '<script\n\tsrc\n=\n"/a.js"\n></script>'], ["upper case names", '<SCRIPT SRC="/a.js"></SCRIPT>'],
      ["a self-closing slash", '<script src="/a.js"/></script>'], ["an unquoted value followed by another attribute", "<script src=/a.js async></script>"],
    ])("a same-origin script is accepted: %s", (_label, html) => expect(problems(html)).toEqual([]));
    it.each([
      ["unquoted", "<script src=https://cdn.evil.example/x.js></script>"], ["single quotes", "<script src='//cdn.evil.example/x.js'></script>"],
      ["upper case", '<SCRIPT SRC="https://cdn.evil.example/x.js"></SCRIPT>'], ["spaced", '<script src  =  "https://cdn.evil.example/x.js"></script>'],
      ["a > inside an earlier quoted attribute", '<script data-x="a>b" src="https://cdn.evil.example/x.js"></script>'], ["an entity-encoded origin", '<script src="https&#58;//cdn.evil.example/x.js"></script>'],
      ["a data: URL", '<script src="data:text/javascript,evil()"></script>'], ["a leading space in the value", '<script src=" https://cdn.evil.example/x.js"></script>'],
    ])("a foreign script is reported: %s", (_label, html) => expect(problems(html)).toHaveLength(1));
    it("the nonce is compared case-sensitively and entity-decoded; the first duplicate attribute wins, as in a browser", () => {
      expect(problems(`<script NONCE="${nonce}">ok()</script>`)).toEqual([]); // the NAME is case-insensitive
      expect(problems(`<script nonce="${nonce.toUpperCase()}">x()</script>`)).toHaveLength(1); // the VALUE is not
      expect(problems(`<script nonce=${nonce}>ok()</script>`)).toEqual([]);
      expect(problems(`<script nonce="wrong" nonce="${nonce}">x()</script>`)).toHaveLength(1);
      expect(problems(`<script nonce="n0nce&#49;23">ok()</script>`)).toEqual([]); // the entity decodes to the real nonce, as in a browser
      expect(problems(`<script nonce="n0nce&#50;23">x()</script>`)).toHaveLength(1);
    });
  });

  describe("what is and is not a script", () => {
    it("a script inside a comment, a textarea, a title or a noscript is not executed and not reported", () => {
      expect(problems("<!-- <script>evil()</script> -->")).toEqual([]);
      expect(problems("<textarea><script>evil()</script></textarea><title><script>x</script></title>")).toEqual([]);
      expect(problems("<noscript><script>evil()</script></noscript>")).toEqual([]);
    });
    it("a custom element that merely starts with the word script is not a script", () => {
      expect(problems("<script-loader>x</script-loader><scripts>y</scripts>")).toEqual([]);
    });
    it("data blocks are skipped, but a type that mentions a script language is still treated as code (fail closed)", () => {
      expect(problems('<script type="application/ld+json">{"a":1}</script><script type="text/plain">x</script><script type="importmap">{}</script>')).toEqual([]);
      expect(problems('<script type="module">evil()</script>')).toHaveLength(1);
      expect(problems('<script type="text/javascript">evil()</script>')).toHaveLength(1);
      expect(problems('<script type="text/javascript;json">evil()</script>')).toHaveLength(1);
      expect(problems('<script type="TEXT/JAVASCRIPT">evil()</script>')).toHaveLength(1);
    });
    it("end tags are matched like a browser: upper case, and not inside a string that merely looks like one", () => {
      expect(problems(`<script nonce="${nonce}">var a = "<\\/script>";</SCRIPT><script>evil()</script>`)).toHaveLength(1);
    });
    it("an unterminated script is read to the end of the page", () => {
      expect(problems("<script>evil()")).toHaveLength(1);
    });
  });

  describe("inline event handlers and javascript: URLs (were not inspected)", () => {
    it.each([
      ['<button onclick="evil()">x</button>', /onclick/], ["<img src=/a.png onerror=evil()>", /onerror/], ['<body ONLOAD="evil()">', /onload/],
      ["<div\nonmouseover\n=\n'x()'>", /onmouseover/], ['<svg onload="evil()"></svg>', /onload/],
    ])("%s is reported", (html, rule) => {
      const found = problems(html);
      expect(found).toHaveLength(1);
      expect(found[0]).toMatch(rule);
      expect(found[0]).not.toMatch(/evil/); // the handler's code is not copied into the message
    });
    it.each([
      '<a href="javascript:evil()">x</a>', "<a href=javascript:evil()>x</a>", '<a href="JavaScript:evil()">x</a>', '<a href="  javascript:evil()">x</a>',
      '<a href="java\tscript:evil()">x</a>', '<a href="java&#115;cript:evil()">x</a>', '<a href="javascript&colon;evil()">x</a>', '<form action="javascript:evil()"></form>',
      '<button formaction="javascript:evil()">x</button>', '<iframe src="javascript:evil()"></iframe>', '<svg><a xlink:href="javascript:evil()"></a></svg>', '<object data="javascript:evil()"></object>',
    ])("%s is reported", (html) => {
      const found = problems(html);
      expect(found).toHaveLength(1);
      expect(found[0]).toMatch(/javascript: URL/);
    });
    it("harmless lookalikes are accepted: data-* names, text mentioning javascript:, other schemes, a handler name in text", () => {
      expect(problems('<a href="/docs/javascript:basics" data-onclick="x()" data-href="javascript:no">a</a>')).toEqual([]);
      expect(problems('<p>use onclick="x" or href="javascript:y" in text</p><a href="https://shop.example/x">a</a><a href="mailto:a@b.c">m</a>')).toEqual([]);
      expect(problems('<div title="javascript:not-a-url" aria-label="onclick">x</div>')).toEqual([]);
    });
  });

  describe("<base href>", () => {
    it("a base on another origin is reported, because relative script URLs would load from there", () => {
      const found = problems('<base href="https://cdn.evil.example/"><script src="a.js"></script>');
      expect(found.some((p) => /base href.*another origin/.test(p))).toBe(true);
      expect(found.some((p) => /script loaded from another origin/.test(p))).toBe(true);
    });
    it("a same-origin base is fine", () => {
      expect(problems('<base href="/app/"><script src="a.js"></script>')).toEqual([]);
    });
  });

  describe("legitimate Next.js-shaped markup still passes", () => {
    const next = `<!DOCTYPE html><html lang="en" class="__variable_x"><head><meta charSet="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/>
      <link rel="preload" as="script" href="/_next/static/chunks/main.js"/><link rel="stylesheet" href="/_next/static/css/a.css" data-precedence="next"/>
      <script src="/theme-init.js"></script><title>Sign in &gt; Nexora</title><style>.a{color:red}</style></head>
      <body class="antialiased"><!--$--><div hidden id="S:0"><template id="P:1"></template></div>
      <a href="/login" style="color:#14243A" data-nonce="decoy">Login</a><form action="/setup" method="post"><input name="x" value="a>b" required=""/><button type="submit" disabled="">Go</button></form>
      <noscript><img src="/pixel.png" alt=""/></noscript><!--/$-->
      <script src="/_next/static/chunks/a.js" async="" nonce="${nonce}"></script><script src="/_next/static/chunks/b.js" async=""></script>
      <script>${timing}</script>
      <script nonce="${nonce}">self.__next_f=self.__next_f||[];self.__next_f.push([0]);if(a<b&&c>d){x="</div>"}</script>
      <script nonce="${nonce}">self.__next_f.push([1,"1:\\"$Sreact.fragment\\"\\n"])</script>
      <script type="application/json" id="__data">{"props":{"a":"<b>"}}</script></body></html>`;
    it("raises no problem for the same shapes the real pages use (quoted attributes, hidden template markup, comments, a hashed timing script, JSON data, >, < and quotes inside script text)", () => {
      expect(problems(next)).toEqual([]);
    });
    it("and the same page still fails when one injected inline script or handler is added", () => {
      expect(problems(next.replace("</body>", "<script>evil()</script></body>"))).toHaveLength(1);
      expect(problems(next.replace('class="antialiased"', 'class="antialiased" onload="evil()"'))).toHaveLength(1);
      expect(problems(next.replace('<a href="/login"', '<a href="javascript:evil()"'))).toHaveLength(1);
    });
  });
});

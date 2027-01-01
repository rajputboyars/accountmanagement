// Checks one HTML page against the strict script policy sent with it (docs/csp-investigation.md, section 7, step 3).
// Used by scripts/smoke-test.mjs, scripts/csp-live-check.mjs and tests/unit/csp-html-check.test.ts. No network, no secrets: it only reads the page and its policy.
import { createHash } from "node:crypto";

// ---- A small HTML tokenizer (follows the HTML tokenization rules for tags, attributes, comments and raw text; no dependency) ----
// Regular expressions on the whole page cannot do this safely: `data-nonce` and `data-src` look like `nonce` and `src`, a `>` inside a quoted
// attribute ends the tag early, unquoted values and any case or spacing are legal, and a `<script>` inside a comment is not a script.

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", colon: ":", tab: "\t", newline: "\n", nbsp: "\u00a0", lpar: "(", rpar: ")" };
/** Decodes the character references an attribute value can carry (the semicolon is optional for the numeric ones, as in browsers). */
function decode(value) {
  return value.replace(/&(?:#x([0-9a-f]+)|#([0-9]+)|([a-z]+));?/gi, (whole, hex, dec, name) => {
    if (hex || dec) { const code = hex ? parseInt(hex, 16) : parseInt(dec, 10); return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd"; }
    return NAMED[name.toLowerCase()] ?? whole;
  });
}
const SPACE = /[\t\n\f\r ]/;
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "noscript", "xmp", "iframe", "noembed", "noframes"]);

/** Returns the start tags of the page in order: { name, attrs: Map(lowercase name -> decoded value, first one wins), body } (body = raw text of script, style and similar). */
export function startTags(html) {
  const tags = [];
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt === -1) break;
    i = lt + 1;
    if (html.startsWith("!--", i)) { // comment: ends at -->, or at the end of the page
      const end = html.indexOf("-->", i + 3);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (html[i] === "!" || html[i] === "?") { // doctype, CDATA, processing instruction: skip to >
      const end = html.indexOf(">", i);
      i = end === -1 ? n : end + 1;
      continue;
    }
    if (html[i] === "/") { // end tag: skip to >
      const end = html.indexOf(">", i);
      i = end === -1 ? n : end + 1;
      continue;
    }
    if (!/[a-z]/i.test(html[i] ?? "")) continue; // a lone "<" is text
    let j = i;
    while (j < n && !SPACE.test(html[j]) && html[j] !== "/" && html[j] !== ">") j++;
    const name = html.slice(i, j).toLowerCase();
    const attrs = new Map();
    // attributes
    for (;;) {
      while (j < n && (SPACE.test(html[j]) || html[j] === "/")) j++;
      if (j >= n) break;
      if (html[j] === ">") { j++; break; }
      let k = j;
      if (html[k] === "=") k++; // a name may start with "=" (spec quirk)
      while (k < n && !SPACE.test(html[k]) && html[k] !== "/" && html[k] !== ">" && html[k] !== "=") k++;
      const attrName = html.slice(j, k).toLowerCase();
      j = k;
      while (j < n && SPACE.test(html[j])) j++;
      let value = "";
      if (html[j] === "=") {
        j++;
        while (j < n && SPACE.test(html[j])) j++;
        if (html[j] === '"' || html[j] === "'") {
          const quote = html[j];
          const end = html.indexOf(quote, j + 1);
          value = html.slice(j + 1, end === -1 ? n : end);
          j = end === -1 ? n : end + 1;
        } else {
          let v = j;
          while (v < n && !SPACE.test(html[v]) && html[v] !== ">") v++;
          value = html.slice(j, v);
          j = v;
        }
      }
      if (attrName && !attrs.has(attrName)) attrs.set(attrName, decode(value));
    }
    i = j;
    let body = "";
    if (RAW_TEXT.has(name)) { // the content is text up to the matching end tag (case-insensitive), not markup
      const end = new RegExp(`</${name}(?=[\\t\\n\\f\\r />]|$)`, "i").exec(html.slice(i));
      body = end ? html.slice(i, i + end.index) : html.slice(i);
      i += body.length;
    }
    tags.push({ name, attrs, body });
  }
  return tags;
}

// A script whose type is a JavaScript MIME type (or "module", or no type) runs; any other type is a data block that the browser never executes.
const JS_TYPES = new Set(["application/ecmascript", "application/javascript", "application/x-ecmascript", "application/x-javascript", "text/ecmascript", "text/javascript", "text/javascript1.0", "text/javascript1.1", "text/javascript1.2", "text/javascript1.3", "text/javascript1.4", "text/javascript1.5", "text/jscript", "text/livescript", "text/x-ecmascript", "text/x-javascript"]);
function runs(tag) {
  if (!tag.attrs.has("type") && !tag.attrs.has("language")) return true;
  const type = (tag.attrs.get("type") ?? "").trim().toLowerCase();
  // Fail closed: a type that merely MENTIONS a script language (a parameter after the type, an odd spelling) is treated as executable.
  return type === "" || type === "module" || JS_TYPES.has(type) || /javascript|ecmascript|jscript|livescript/.test(type);
}
// Attributes that load or navigate to a URL; "javascript:" there runs script when used (script-src without 'unsafe-inline' blocks it).
const URL_ATTRIBUTES = ["href", "src", "action", "formaction", "data", "poster", "xlink:href", "background", "ping", "codebase"];
const isJavascriptUrl = (value) => /^javascript:/i.test(value.replace(/[\u0000-\u0020\u007f]+/g, "").replace(/^\ufeff/, "")); // browsers drop leading control/space and any tab or newline inside the scheme

/**
 * Returns a list of problems (empty = the page would not be blocked by the policy's `script-src`):
 *  - an inline script that has neither the request's nonce nor a hash listed in the policy (only the real `nonce` attribute counts, not `data-nonce`);
 *  - a script `src` on another origin (the real `src` attribute, quoted or not; a `<base href>` changes where relative URLs point);
 *  - an inline event-handler attribute (`onclick=` and any other `on*`) or a `javascript:` URL: the strict policy has no 'unsafe-hashes', so these would be blocked;
 *  - a policy that allows 'unsafe-inline', or uses 'strict-dynamic' (which makes the browser ignore 'self' for the static chunks).
 * Data blocks such as `<script type="application/json">` are not executed and are skipped. Problem texts never include attribute values beyond the
 * handler name, the host of a foreign script and the first characters of an inline script body (already public page content).
 */
export function strictScriptProblems(html, policy, origin) {
  const tokens = (/(?:^|;)\s*script-src\s+([^;]*)/.exec(policy ?? "")?.[1] ?? "").split(/\s+/).filter(Boolean);
  if (!tokens.length) return ["the policy has no script-src"];
  const nonces = tokens.filter((t) => t.startsWith("'nonce-")).map((t) => t.slice(7, -1));
  const hashes = tokens.filter((t) => t.startsWith("'sha256-")).map((t) => t.slice(1, -1));
  const problems = [];
  if (tokens.includes("'unsafe-inline'")) problems.push("script-src allows 'unsafe-inline'");
  if (tokens.includes("'strict-dynamic'")) problems.push("script-src uses 'strict-dynamic', which ignores 'self' for the static chunk scripts");
  const pageOrigin = new URL(origin).origin;
  const tags = startTags(html);
  let base = origin;
  const baseHref = tags.find((tag) => tag.name === "base" && tag.attrs.has("href"))?.attrs.get("href");
  if (baseHref !== undefined) { try { base = new URL(baseHref.trim(), origin).href; } catch { problems.push("<base href> is not a valid URL"); } }
  if (base !== origin && new URL(base).origin !== pageOrigin) problems.push(`<base href> points to another origin: ${new URL(base).origin} (relative script URLs would load from there)`);

  for (const tag of tags) {
    for (const [name, value] of tag.attrs) {
      if (/^on[a-z]/.test(name)) problems.push(`inline event handler <${tag.name} ${name}=...> (blocked by the strict policy)`);
      else if (URL_ATTRIBUTES.includes(name) && isJavascriptUrl(value)) problems.push(`javascript: URL in <${tag.name} ${name}=...> (blocked by the strict policy)`);
    }
    if (tag.name !== "script" || !runs(tag)) continue;
    const src = tag.attrs.get("src");
    if (src !== undefined) {
      let sourceOrigin = "";
      try { sourceOrigin = new URL(src.trim(), base).origin; } catch { /* reported below */ }
      if (sourceOrigin !== pageOrigin) problems.push(`script loaded from another origin: ${sourceOrigin || "unparseable src"}`);
      continue;
    }
    const nonce = tag.attrs.get("nonce");
    if (nonce && nonces.includes(nonce)) continue;
    const hash = `sha256-${createHash("sha256").update(tag.body).digest("base64")}`;
    if (!hashes.includes(hash)) problems.push(`inline script with neither the request's nonce nor an allowed hash (${hash}, starts: ${JSON.stringify(tag.body.slice(0, 40))})`);
  }
  return problems;
}

/** How many executable `<script>` elements the page has (used by the live check's report; comments and data blocks do not count). */
export function scriptCount(html) {
  return startTags(html).filter((tag) => tag.name === "script" && runs(tag)).length;
}

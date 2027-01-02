# CSP limitations and the theme-script hydration warning: investigation (2026-12-28)

**Founder decision D1 stands:** the current enforced CSP is accepted temporarily for the first-client readiness phase; the strict nonce CSP stays **report-only**; independent security testing (D5) stays mandatory; strict enforcement is a follow-up before broad rollout; D1 does not authorise a production deployment. **Nothing was changed in the product.** No policy was weakened and nothing was switched to enforced. Everything below was measured on a local, synthetic setup (throwaway PostgreSQL, a production build in demo mode, Chrome in the built-in browser) at commit `ac465bc`. The experiments used a temporary one-line edit (reverted, working tree identical to `HEAD`) and a throwaway header-rewriting proxy in the scratch folder; none of it is in the repository.

## 1. The hydration warning: exact source

- **Message (dev console):** "A tree hydrated but some attributes of the server rendered HTML didn't match the client properties", with the diff `+ nonce={undefined}` / `- nonce=""` on the script inside `<Script src="/theme-init.js" strategy="beforeInteractive">`.
- **Source:** `src/app/layout.tsx`, the `next/script` `<Script ... strategy="beforeInteractive" />` in the root layout's `<head>`.
- **Mechanism:** `src/proxy.ts` puts a per-request nonce in the request's `Content-Security-Policy-Report-Only` header. In **dynamic** (dev) rendering Next reads it and writes `nonce="…"` onto the inline loader script that `<Script beforeInteractive>` renders. The browser hides a nonce's value from the DOM after parsing (`nonce=""`), and the client-side render of the same element has no nonce prop (`undefined`), so React reports a mismatch on that one attribute.
- **Only in development.** The production build printed **0 console errors** on the same pages. There the loader sits in the prerendered static shell, which is built before any request, so it carries no nonce and nothing can differ.
- **Harmless to behaviour:** pages hydrate, forms work. It is a warning about one attribute.
- **Did it exist before the owner PIN changes? Yes.** `src/app/layout.tsx`, `src/proxy.ts`, `src/server/csp.ts`, `public/theme-init.js` and `next.config.ts` are unchanged from before commit `e0e19b0` through `ac465bc` (empty `git diff`). The code path predates the PIN work (last touched 2026-12-27 by `1b9839f` and `3748b88`). I did not build an older commit; this rests on the files being identical, and the warning appears on `/login` and `/setup`, which share that layout.
- **A/B proof:** with the original layout, `/login` in dev shows the warning; with `<script src="/theme-init.js" />` in its place, the same page in dev shows **no errors**; reverting brought the warning back.

## 2. Inventory: inline scripts, styles, external resources, third parties

Production build, `/login` and `/setup` (static shell + streamed parts):
- **Scripts:** 22 on `/login` (23 on `/setup`). 14 have **no nonce**: 12 same-origin `/_next/static/chunks/*.js` and 2 inline (Next's `requestAnimationFrame(function(){$RT=performance.now()})` timing script and the `<Script beforeInteractive>` loader `(self.__next_s=…).push(["/theme-init.js",{}])`). 8 carry the request's nonce (the streamed, dynamic part).
- **Inline `<style>` tags / `style=` attributes in the HTML shell:** none found on these pages. The strict policy still keeps `style-src 'unsafe-inline'` because React and Tailwind-driven UI set style attributes at runtime.
- **External resources:** none. Fonts are self-hosted by `next/font`; `connect-src`, `img-src` (plus `blob:`/`data:`), `font-src` are same-origin. **Third-party dependencies at runtime:** no external script, CDN or analytics origin was contacted; browsing signed-in pages produced no violation in any directive except `script-src`.
- **Other:** no `dangerouslySetInnerHTML` in `src/` (existing test `tests/security/injection-and-xss.test.ts`); the theme script is a file.

## 3. Current enforced policy vs the report-only strict policy

| | Enforced (every response, `next.config.ts`) | Strict, report-only (`src/proxy.ts`, per request) |
|---|---|---|
| `script-src` | `'self' 'unsafe-inline'` (+ `'unsafe-eval'` in dev) | `'self' 'nonce-…' 'strict-dynamic'` |
| Injected inline script, `onerror=`, `javascript:` | **Runs** (measured: test script set a flag to 1, `<img onerror>` set it to 2) | Would be blocked if enforced |
| Everything else | `default-src 'self'`, `style-src 'self' 'unsafe-inline'`, `img-src 'self' blob: data:`, `font-src/connect-src/manifest-src/worker-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`, `report-uri` | same, without `worker-src` |

## 4. Every violation the strict policy produces (measured)

Production build, demo mode, browsing of login, billing, inventory, customers, cashbook, reports and settings (full page loads) and the dashboard (reached after sign-in), with the report endpoint's server log and the browser console:
- **Only two kinds, on every page, both `script-src-elem`:** (a) the same-origin chunk scripts in the static shell (12 per page; with `'strict-dynamic'` the `'self'` allowance is ignored, so they are blocked) and (b) the 2 un-nonced inline scripts above. `theme-init.js` itself is the same class (loaded by the un-nonced loader).
- **No other directive was violated** (no style, image, font, connect, form or frame violation).
- Error-level server log lines: 0.
- Why: every route is partially prerendered (`cacheComponents`), so the shell is built before the request; this is the documented incompatibility in the Next.js CSP guide (`node_modules/next/dist/docs/app/guides/content-security-policy.md`: PPR and nonces; SRI is the static-friendly alternative).

## 5. What happens if the existing strict policy were enforced as written (test A)

A throwaway proxy re-sent the report-only policy as the enforced header. `/login` stayed on "Loading" and the console showed 15 blocked scripts; the app did not hydrate. **Do not enforce it as is.** (Local experiment only; no code was changed.)

## 6. Candidate policy and what it achieved (test B)

Same proxy, enforcing: `script-src 'self' 'nonce-<request nonce>' 'sha256-<rAF script>' 'sha256-<__next_s loader>'`, **no `'unsafe-inline'`, no `'strict-dynamic'`, no `'unsafe-eval'`**, rest unchanged. Results on the production demo build, enforced:
- **Worked, 0 CSP errors:** sign-in page, "Explore the demo" (server action), dashboard, theme toggle (and dark theme restored on a fresh load via `theme-init.js`), client-side navigation to Billing, Reports and Cashbook (7 forms on cashbook), sign-out (server action) and sign-in again.
- **Injection blocked:** inserted inline `<script>`, `<img onerror>`, a `javascript:` link and a script from another origin were all refused (4 violations recorded, flag stayed 0), versus executing under today's enforced policy.
- **No unsafe fallback was added:** the candidate has fewer permissions than today's enforced policy for scripts, and nothing was loosened to make it pass. The only allowances beyond `'self'` and the request nonce are two exact script hashes, which allow only those two exact script bodies.
- **Not covered:** creating a bill, taking a payment or recording an expense through the UI, first-run `/setup` submission, print/PDF views, CSV downloads, the offline queue and WhatsApp share links. The earlier 2026-12-26 verification (docs/deployment.md section 11) also left the last four unexercised. These must be exercised on a release candidate before enforcement.

## 7. Smallest safe implementation (proposal only; needs review and explicit approval)

1. **Remove the warning (smallest change, no policy change):** in `src/app/layout.tsx` replace `<Script src="/theme-init.js" strategy="beforeInteractive" />` with a plain `<script src="/theme-init.js" />` and drop the `next/script` import. It stays an external file (no inline script); the existing unit test asserts the file reference and no `dangerouslySetInnerHTML`. It also removes one of the two inline scripts (the `__next_s` loader) from the static shell. Recheck on a build that dark mode applies before first paint (dark restored on reload was verified only with the current layout).
2. **Make the strict policy enforceable (report-only first):** change `reportOnlyCsp` in `src/server/csp.ts` to drop `'strict-dynamic'` and use `'self' 'nonce-…'` plus the one remaining hash (the `requestAnimationFrame` script, `sha256-7mu4H06fwDCjmnxxr/xNHyuQC6pLTHr4M2E4jXw5WZs=` as built today; the loader script removed by step 1 hashes to `sha256-BvIikeWq6SZZwx7rrAGoZB30/k75BF0dmDD0dcx8zyE=` and is then not needed). Ship that as `Report-Only` for one release cycle and require **zero** `csp_violation` lines from the rehearsal and the first client's install (the log line already exists).
3. **Add a guard in CI/smoke:** extend `scripts/smoke-test.mjs` (or a build test) to fetch `/login` from a production build and fail if any inline script is neither nonced nor on the hash allow-list, or any script `src` is cross-origin. A Next.js upgrade that changes the inline timing script will fail this check, not a client.
4. **Enforce (after review and explicit approval only):** in `src/proxy.ts` send the same policy as `Content-Security-Policy` and remove the script part of the static policy in `next.config.ts` (when several CSP headers are present all must pass, so the stricter one wins, but removing the duplicate avoids confusion). Keep `report-uri`. Roll back by switching the header name back to `Report-Only` (one line).
5. **Remaining weakness after this:** `style-src 'unsafe-inline'` stays (React style attributes); with `connect-src`, `img-src` and `form-action` limited to this site the data-exfiltration value of injected CSS is low. Without `'strict-dynamic'` any script file served from this origin is allowed, so the app must never serve user-supplied files from its own origin (true today: no upload is stored or served). Document both in the risk register and give them to the independent tester.

## 8. Status

| Item | Status |
|---|---|
| Source of warning identified and reproduced; A/B confirmed | PASS (dev only) |
| Existed before owner PIN changes | PASS (files unchanged; no older build run) |
| Violation list for strict policy | PASS (2 classes: un-nonced chunks, 2 inline scripts) |
| Strict policy enforced as written | FAIL (app does not start); not to be enforced |
| Candidate policy on production demo build | PASS for the flows listed; **NOT sufficient for approval** (billing, payment, expense, setup submit, print, downloads, offline not exercised) |
| Any change committed or enforced | None |
| Strict CSP enforcement | OPEN; needs reviewed implementation, a clean report-only period and explicit founder approval |

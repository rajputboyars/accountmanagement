# Independent security test: scope, threat model and tracker

**Status of founder decision D5: OPEN.** This is the package to hand an independent tester. Nothing here is an independent penetration test. Every "internal" statement below comes from reading the code, the existing behavioural tests and CI; it is the author's own review and carries no assurance value for a client or insurer. D5 closes only when an independent tester completes the work and delivers a written report (section 6), and the founder records the decision. This document does **not** authorise a Production deployment (D4 stays open).

Method note: facts below were read from the repository at branch `release/client-readiness-2026-12-25`. Items not read or not exercised are marked **Tester to confirm**. No credentials, historical or current, appear here; the tester is given a fresh synthetic environment (section 3).

## 1. Security architecture overview (internal view)

| Area | What the code does | Where |
|---|---|---|
| Sign-in | Phone number plus SMS one-time code (own OTP, peppered). No passwords. The client install refuses test SMS senders. | `src/modules/identity/otp.ts`, `otp-provider.ts` |
| Sessions | Opaque random token in an `httpOnly`, `SameSite=Lax` cookie, `Secure` when `NODE_ENV=production`. Owner session lasts 30 days, other roles 12 hours (documented R11). Owner can end other sessions; deactivating staff ends theirs. | `src/server/auth.ts`, `sessions.ts`, `session-admin.ts` |
| Owner PIN | 4 to 6 digits, weak PINs refused, Argon2id hash, 5 wrong tries lock for 15 minutes (advisory lock per owner). Mandatory at first-run setup for new installs (D2). Needed for irreversible owner actions once set. Replacing an existing PIN needs the current PIN unless the sign-in is under 10 minutes old (recovery path, R3). Non-owners cannot set or reset it. | `src/modules/identity/pin.ts`, `bootstrap.ts`, `src/modules/settings/setup.ts` |
| Authorisation | Roles and permissions checked on the server in services (`requirePermission`, owner-only checks); every query filters by the session's `shop_id`. Hiding a button is never the control. | `src/modules/identity/authorization.ts`, ~38 files use the checks; 21 `"use server"` files |
| Data access | Drizzle ORM; raw SQL uses the `sql` template, which parameterises interpolated values. The only `sql.raw` in `src` builds CHECK constraints from fixed schema literals. Two database roles: owner (migrations and backups only, never given to the app container) and a restricted app role. | `src/server/db.ts`, `schema-helpers.ts`, `db/docker/init`, `scripts/apply-app-grants.mjs` |
| Integrity | Journals and `audit_log` are append-only by design; server recomputes all money; day lock for money writes. | `src/server/day-lock.ts`, module services |
| HTTP hardening | Enforced CSP is an origin allow-list that still allows `'unsafe-inline'` scripts and styles (R1, accepted temporarily by D1). Strict nonce CSP is report-only (`src/proxy.ts`) and reports to `/api/csp-report`. Also `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, COOP/CORP same-origin, HSTS in production. No `dangerouslySetInnerHTML` found in `src`. | `src/server/security-headers.ts`, `csp.ts`, `src/proxy.ts` |
| API routes | `/api/health`, `/api/session`, `/api/guidance/saved`, `/api/csp-report` (unauthenticated, 8 KB bounded), `/api/jobs/whatsapp` and `/api/ops/status` (shared secret, constant-time compare), `/api/webhooks/whatsapp` (HMAC signature is the authentication, body bounded). CSV exports are GET routes behind the session and permission checks, cells made formula-safe. | `src/app/api/**`, `src/app/(app)/**/csv`, `export` |
| Uploads | Only CSV/TXT imports, 900 KB cap checked on client and server, name must end in `.csv`/`.txt`, content read as text and previewed; no other upload path found. | `src/app/(app)/settings/setup/actions.ts`, `src/modules/imports` |
| Rate limiting | Per-caller (trusted client address) and global limits on sign-in and first-run setup, stored as database rows (`otp_requests`); counters never pruned (R12). Behind a CDN the client-address setting must be right (`TRUSTED_PROXY_HOPS`, `CLIENT_IP_HEADER`). | `otp.ts`, `setup-limit.ts`, `src/server/client-ip.ts` |
| Audit | Append-only audit rows in the same transaction as the change; keys named like otp, token, pin, password, secret, hash, pepper, cookie are replaced by `[redacted]`. | `src/modules/audit/service.ts` |
| Containers and host | Runtime image has production dependencies only, runs as `node`, PID 1 is `init`; the migration image is separate and the app never receives `DATABASE_MIGRATION_URL`; app port bound to `127.0.0.1`, Caddy terminates HTTPS; base image is a moving tag (R8). Real Linux host not yet rehearsed (see `docs/linux-host-rehearsal-plan.md`). | `Dockerfile`, `deploy/docker-compose.client.yml`, `deploy/Caddyfile` |
| Backups | `pg_dump` piped to `gpg` AES-256 (symmetric), passphrase file must be mode 600, checksum beside it, off-server copy configured per client. | `scripts/backup*.sh`, `docs/backup-recovery.md` |
| Dependencies | `npm audit --omit=dev`: 0 vulnerabilities (run 2026-12-28 on this branch). Full `npm audit` still lists moderate advisories in development tooling only (R7), not shipped in the runtime image. | `package.json` |

## 2. Threat model

Assets: the shop's financial records and stock (integrity first), customer and supplier personal data, owner authority (PIN, 30-day session), backup files and their passphrase, the SMS provider account, the server.

| # | Threat actor | Goal | Entry points | Existing controls (internal) | Residual / what to test |
|---|---|---|---|---|---|
| T1 | Anonymous internet user | Take over an account | Sign-in, OTP, setup page | OTP peppered, per-caller and global limits, setup token, setup closes once done | Enumeration, limit bypass by header spoofing, OTP guessing, setup race on a new install |
| T2 | Anonymous user | Run first-run setup on a fresh install and become owner | `/setup` | `SETUP_TOKEN`, PIN required, rate limit, advisory lock | Token handling, window of exposure before setup, token left set after setup |
| T3 | Staff user (cashier, inventory, manager) | Exceed role: cancel bills, see profit, change prices, export data | Server actions, CSV routes, direct POST of action IDs | Server-side permission checks, owner-only checks | Horizontal and vertical privilege escalation on every action and route |
| T4 | User of one shop | Read another shop's data | Any ID in URL or form | `shop_id` on every query | IDOR on all object types (single-shop V1, but dedicated DB per client means test the shop filter anyway) |
| T5 | Stolen or shared owner device | Perform irreversible actions | Long owner session | PIN step-up (if set), session list and revoke | PIN brute force and lockout, lockout bypass, recovery path abuse (R3), existing installs without a PIN (R2) |
| T6 | Malicious or compromised staff | Hide fraud | Edit or delete audit and journals | Append-only design, reversals only, app role privileges | Attempt UPDATE/DELETE on journals and audit as the app role; day-lock bypass |
| T7 | Attacker with an XSS foothold | Run script as the user | Any rendered field (names, notes, imports) | Output escaping, no `dangerouslySetInnerHTML`, origin allow-list CSP | `'unsafe-inline'` means injected inline script would run (R1); stored XSS via customer, product, note, import fields and CSV; CSP report endpoint |
| T8 | External site | Make a signed-in user perform actions (CSRF) | Server actions, state-changing routes | `SameSite=Lax` cookie, framework origin check for server actions | **Tester to confirm** cross-site POST to every action and route; GET routes that change state |
| T9 | Attacker with a file | Exploit import | CSV/TXT upload | Size cap, extension check, text parse, formula-safe export | Oversized or malformed CSV, parser DoS, CSV injection round trip, stored content rendering |
| T10 | Attacker reaching the host | Read secrets, escape container | Exposed ports, env, image | Non-root, split images, loopback binding, secrets not in image | Port exposure, `docker inspect` env leakage, image layers, health/ops endpoints without secret |
| T11 | Attacker with a backup copy | Read business data | Backup folder or off-server copy | AES-256 gpg, mode-600 passphrase, checksum | Passphrase strength and custody, plaintext leftovers (`.partial`, temp files), restore refuses tampered file |
| T12 | Abuser of the public demo | Reach real data or send SMS | Demo deployment | Demo mode guard, synthetic data, no real SMS, client installs refuse demo | Demo write policy bypass (R4), demo to production isolation |
| T13 | Supply chain | Malicious dependency or base image | npm, base image | Lockfile, production-only runtime deps, audit | Moving base image tag (R8), install scripts, CI permissions |
| T14 | Webhook / scheduler caller | Forge delivery status or trigger jobs | `/api/webhooks/whatsapp`, `/api/jobs/whatsapp`, `/api/ops/status` | HMAC signature, `CRON_SECRET` constant-time compare, bounded body | Missing/empty secret behaviour, replay, timing |

## 3. Test environment to give the tester

Provide a **fresh disposable** installation built from the exact commit under test, with synthetic data only, its own database, its own freshly generated secrets, a rehearsal SMS sender (or a test OTP path the tester controls), and a throwaway domain. Never a client database, never Production or Staging, never a historical secret. Provide two or three accounts per role (owner, manager, cashier, inventory) created on that installation, and a copy of the source for a white-box pass if the tester wants one. Agree the testing window and a contact in writing; tell the tester the host is theirs to attack but nothing else is in scope.

**In scope:** the application, its API routes and server actions, the database roles and grants, the container images, the Compose deployment, the Caddy proxy, the backup scripts, the systemd units, and the Linux host built for the test.
**Out of scope:** the SMS provider's own systems, the registrar and DNS provider, GitHub, other clients, any production or staging environment, denial of service at network scale, social engineering of the founder or client.

## 4. Test cases for the independent tester

Each case: perform it, record request/response or command output, and mark Pass / Fail / Not tested with a reason.

**Authentication and sessions**
1. Request OTPs for many numbers and for one number repeatedly; confirm per-caller and global limits, and that responses do not reveal whether a number is registered.
2. Guess OTPs for a known number; confirm attempt limiting and expiry; confirm a used OTP cannot be reused.
3. Spoof `X-Forwarded-For` and similar headers behind the bundled proxy and without it; confirm limits key on the trusted address (`TRUSTED_PROXY_HOPS`, `CLIENT_IP_HEADER`).
4. Inspect the cookie: `HttpOnly`, `Secure`, `SameSite`, path, lifetime; attempt fixation, reuse after sign-out, reuse after staff deactivation, reuse after "end other sign-ins".
5. Confirm a staff session cannot be extended beyond 12 hours and an owner session beyond 30 days.

**Owner PIN**
6. Run first-run setup: confirm it is refused without a PIN, with weak PINs (1234, 1111, 12, letters), and with mismatched confirmation, and that a refused attempt creates no shop, user, audit or series rows.
7. Brute-force the PIN on an irreversible action: confirm lockout after 5 failures for 15 minutes, that parallel requests cannot exceed the limit (race), and that lockout survives sign-out and re-sign-in.
8. As owner with a session under 10 minutes old, replace the PIN without the old one; with an older session confirm the old PIN is required. Assess whether this recovery path is acceptable (R3).
9. As a non-owner (and with a forged request), attempt to set, reset or bypass the owner PIN.
10. On an existing install with no PIN, confirm the owner is not locked out and see what the product prompts (R2).
11. Confirm the PIN, its hash, and OTPs never appear in URLs, logs, audit rows, responses, client state or error messages.

**Authorisation**
12. For every role, enumerate every server action and route and replay each with a lower-privileged session; record any success. Include cancel/refund/day-close (owner-only), profit and cost visibility, price override, exports, settings, staff management.
13. Replace object IDs (invoice, payment, customer, supplier, product, report parameters, export type) to test cross-record and cross-shop access.
14. Call actions with a valid session but tampered client-computed values (price, tax, total, balance): confirm the server recomputes and refuses.

**Server actions, APIs, injection**
15. Fuzz all form fields and JSON bodies for SQL injection (including search, filters, report parameters, CSV import columns); review the `sql` template uses for non-parameterised interpolation.
16. Call `/api/health`, `/api/ops/status`, `/api/jobs/whatsapp` with no secret, an empty secret, a wrong secret, a near-miss secret; confirm closed and no information disclosure beyond the health summary.
17. Webhook: send forged, replayed and unsigned payloads, oversized bodies, malformed JSON.
18. `/api/csp-report`: oversized, malformed and high-rate input; confirm bounded memory and no log injection.

**XSS, CSRF, CSP**
19. Inject script, HTML and attribute payloads into every free-text field (customer, supplier, product, notes, import CSV cells, staff names) and view them on every screen, print views and CSV downloads.
20. Demonstrate whether an injected inline script executes given `'unsafe-inline'` (expected yes, R1); report exploitability and any bypass of the origin allow-list.
21. Cross-site request forgery: submit every state-changing server action and route from another origin with and without the cookie; check GET routes for side effects.
22. Review the report-only strict CSP reports for violations and judge readiness for enforcement.

**Uploads and downloads**
23. Upload oversized, empty, wrong-extension, binary, very wide, very long-line, quote-bomb and encoding-trick CSV files; check parser resource use and error handling; confirm nothing is stored on disk or served back raw.
24. Export CSVs containing `=`, `+`, `-`, `@`, tab and CR leading cells and open them in a spreadsheet; confirm formula-safe output.
25. Confirm downloads require a session and permission, and set safe content type and disposition.

**Secrets and configuration**
26. Search the built image, `docker inspect`, process environment, `/proc`, logs, page source, source maps and error pages for secrets and `NEXT_PUBLIC_*` leakage; confirm the app container has no `DATABASE_MIGRATION_URL`.
27. Confirm unauthenticated error pages and the health endpoint reveal no stack traces, versions beyond what is documented, or internal hostnames.

**Rate limiting and abuse**
28. Exercise limits on sign-in, setup, PIN, exports and imports; look for unbounded work (large reports, huge date ranges, pagination abuse).

**Audit and data leakage**
29. As the app database role, attempt UPDATE and DELETE on journals, ledger entries, stock movements and audit rows; confirm they fail.
30. Review audit and application logs for personal data, tokens, PINs and hashes; confirm the redaction covers new fields.

**Backup security**
31. Confirm the backup is not plaintext (`head -c 5` is not `PGDMP`), the passphrase file permission check works, a wrong passphrase and a corrupted file are refused, and no plaintext temp files remain after success or failure.
32. Review the off-server copy path and its credentials for least privilege; confirm a failed copy is reported.

**Docker and Linux host**
33. Port scan the host: only 80/443 (and SSH as intended) reachable; the app port is loopback only; the database is not published.
34. In the app container confirm non-root user, no shell tooling beyond need, read-only paths where applicable, no `drizzle-kit`/`typescript`; review capabilities and mounts.
35. Review host hardening: SSH configuration, firewall, automatic security updates, file permissions on `deploy/.env`, `.env.ops` and the passphrase file, systemd unit sandboxing, Docker socket exposure.
36. Verify TLS configuration (protocols, ciphers, HSTS), certificate renewal, and that HTTP redirects to HTTPS.

**Dependencies and supply chain**
37. Run an independent SBOM and vulnerability scan of the runtime image and the lockfile; review the moving base image tag (R8) and CI workflow permissions.

## 5. Known limitations and unresolved findings (internal, unverified by a third party)

No Critical or High finding is known from the internal review. That statement is not assurance; it only means none was found by the author.

| ID | Item | Severity (internal) | Status |
|---|---|---|---|
| S-01 | Enforced CSP allows `'unsafe-inline'` scripts; an injected inline script would run (R1, D1) | Medium | Accepted temporarily for the first-client readiness phase; strict nonce CSP is report-only; enforcement is a follow-up |
| S-02 | Setup operator knows the initial owner PIN and nothing forces the owner to change it | Medium | Open; founder decision needed |
| S-03 | Existing installations may have an owner without a PIN (R2) | Medium | Reduced (new installs mandatory); existing installs optional by design |
| S-04 | A fresh owner sign-in under 10 minutes old can replace the PIN without the old one (R3) | Low | Accepted by design, confirm in D3 |
| S-05 | Owner sessions last 30 days (R11) | Low | Accepted by design, confirm in D3 |
| S-06 | Public-demo protection is a deny-list of owner actions (R4) | Low | Reduced by a fail-closed inventory test; demo is synthetic only |
| S-07 | Base image uses a moving tag (R8) | Low | Open; pin at release (D10) |
| S-08 | Rate-limit counters never pruned; limits are per database (R10, R12) | Low | Accepted at one-shop scale |
| S-09 | Unauthenticated `/api/csp-report` accepts bounded reports; dedupe cache is in process memory | Low | Not tested for abuse; tester to confirm |
| S-10 | CSRF protection relies on `SameSite=Lax` plus the framework's origin check for server actions; not independently tested | Unknown | Tester to confirm |
| S-11 | Real Linux host, systemd, ssh off-server backup, HTTPS certificate path never exercised | Unknown | Open; see `docs/linux-host-rehearsal-plan.md` |
| S-12 | Development-tool dependency advisories (moderate, not shipped) (R7) | Low | Accepted |
| S-13 | Point-in-time recovery and replication absent (R5); passphrase custody is operational (R6) | Operational | Documented limits |
| S-14 | Local test timeouts under full-suite load on Windows Docker Desktop (2 seen); CI has not shown them | Not a vulnerability | Environmental, not a security finding |

## 6. Remediation tracker (fill from the independent report; no item is closed by the author alone)

| Severity | Target | Rule |
|---|---|---|
| Critical | Fix and retest before any client data | Blocks onboarding and D4 |
| High | Fix and retest before first client go-live | Blocks D4 |
| Medium | Fix, or founder accepts in writing with a date | Recorded in the decision register |
| Low / Informational | Backlog with owner and date | Reviewed each release |

| Finding ID | Source (internal S-xx or tester ref) | Severity (tester's, not ours) | Description | Owner | Fix reference (commit) | Retest by | Status |
|---|---|---|---|---|---|---|---|
| S-01 | internal | | Strict CSP enforcement | | | | Open |
| S-02 | internal | | Initial PIN knowledge, forced change | | | | Open |
| (tester findings) | | | | | | | |

Severity is the tester's call. Internal ratings above are provisional and are replaced by the tester's.

## 7. Evidence the independent tester must provide

1. **Identity and independence:** tester or firm name, individuals, qualifications, a written statement of independence from the developers, and the date range.
2. **Scope confirmation:** the exact commit hash, image digests, environment description, and what was in and out of scope, signed by both sides.
3. **Method:** standards followed (for example OWASP ASVS or WSTG), tools and versions, manual versus automated split, and any test that could not be done and why.
4. **Per test case:** the result of each case in section 4 (Pass / Fail / Not tested), with request/response captures, commands, screenshots or logs.
5. **Findings:** for each, severity with the scoring method (for example CVSS vector), description, steps to reproduce, impact, evidence, and a recommended fix.
6. **Retest:** after fixes, a retest report that names the fixed commit and states each finding Closed, Open or Risk-accepted.
7. **Coverage statement:** areas covered, areas not covered, and any residual risk the tester wants the founder to know.
8. **Data handling:** confirmation that test data was synthetic, that no production or client data was touched, and that test artefacts and credentials were destroyed or returned.
9. **The signed final report** (PDF) plus a summary suitable for the client.

D5 stays OPEN until items 1 to 9 are delivered and the founder records the decision. A report that does not meet this list is not accepted as closing D5.

## 8. Internal verification executed on 2026-12-28 (commit `ac465bc`; this is not an independent test)
| Check | Result |
|---|---|
| `tests/security`, `tests/identity`, `tests/settings`, `tests/notifications` (access surface, demo policy, hardening, health config, injection and XSS, ops status, real server actions with no cookie / malformed token / cashier, owner PIN, sessions, isolation, setup PIN) | 27 files, 218 tests pass (PostgreSQL 16) |
| `npm audit --omit=dev` | 0 vulnerabilities (development-tool advisories remain, not shipped) |
| Runtime container | non-root `node`, no build or migration tooling, no owner database URL, `APP_ENV=production`; smoke test confirms security headers, signed-out redirect, closed scheduler routes, WhatsApp webhook refusing an unsigned call (403) and no payment-gateway route |
| Secrets in logs and responses | six generated secrets searched in application, database and install logs and in four HTTP responses: none present |
| CSP | unchanged since the D1 acceptance: no CSP, proxy or layout source differs from the commit analysed in `docs/csp-investigation.md`; strict policy stays report-only; the hydration warning is a development-only `next/script` nonce mismatch (not a security defect) and the smallest fix is documented there but **not applied**, because it changes the page's script handling and needs a reviewed implementation and approval |

### Tests that need a human independent tester (cannot be satisfied by automation)
Exploit-chain and logic-abuse testing of billing, refunds and day close across roles; session fixation and theft scenarios against the real HTTPS deployment; bypass attempts of rate limits from many addresses and through the real proxy; browser-based XSS and CSRF with real user agents on the strict-CSP candidate; review of the host, SSH, firewall and backup custody; social-engineering paths for the owner PIN reset. The tester must follow section 4 and deliver the evidence in section 7; D5 stays OPEN until then.

### Severity and remediation format (use for every finding)
`ID | Severity (Critical / High / Medium / Low / Info, with the scoring method named) | Area | Description and impact | Evidence (request, response, commit, steps to reproduce) | Recommended fix | Owner | Status (Open / Fix in progress / Fixed in <commit> / Accepted by founder <date, decision ref>) | Retest result and date`. A finding is closed only by the independent tester's retest or an explicit written founder acceptance (decision D3); the author of a fix never closes it.

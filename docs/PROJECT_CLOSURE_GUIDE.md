# Nexora project closure guide (read this first)

Created 2026-12-29 from existing project documents and recorded evidence. **This is a knowledge-consolidation file, not a new audit.** No source code was read to write it, nothing was re-audited, and it approves nothing: not a merge, not client onboarding, not a deployment, not any founder decision.

Authority order when documents disagree: `docs/implementation-handoff.md` (final decisions) > `docs/founder-decision-register.md` (decisions) > `docs/FINAL_CLIENT_READINESS_REPORT.md` (readiness state, 2026-12-28) > the other readiness documents > older documents (`docs/launch-readiness.md` is from 2026-10-28 and describes the superseded Vercel pilot; treat it as history).

Evidence labels used throughout:
- **CI** = GitHub Actions, Ubuntu, on a named commit.
- **TREE-1228** = local run on the uncommitted tree, recorded in the readiness report (2026-12-28).
- **TREE-1229** = local run on the uncommitted tree on 2026-12-29 (the Docker engine had been restarted; results below).
- **MOCK/CONTAINER** = mock server or Docker Desktop on Windows. This is not a real Linux host and not a real provider.
- **MISSING** = no evidence exists.

---

## 1. Project overview

**What it is.** Nexora Business OS: billing, pricing, stock, dues, purchases, cashbook and daily closing for **one** Indian plumbing/building-materials shop (V1). "Money and stock correctness beat speed" (`CLAUDE.md`). Product vision (memory): simple, automatic, progressive disclosure, no copying of ERP features.

**Main workflows** (`docs/spec-digest.md`, `docs/implementation-handoff.md` section 7): catalog and smart pricing; customers, suppliers and ledgers; stock journal and adjustments; sales invoices, payments, credit notes, cancellation and correction with owner approval; purchasing with weighted-average cost; cashbook, reports and day closing; CSV imports; offline-capable sync; optional WhatsApp dues reminders; SMS sign-in codes.

**Stack (locked, `CLAUDE.md`).** Next.js 16 App Router, React 19, TypeScript strict, Tailwind 4, shadcn/ui, PostgreSQL, Drizzle (never Prisma), Zod, own phone-OTP sessions, Vitest with Testcontainers. Tests run on PostgreSQL 16 (default) and 18 (`PG_IMAGE`); `tests/setup/global-setup.ts` says production runs PostgreSQL 18.

**Architecture rules** (`CLAUDE.md`): modules in `src/modules/<name>/` own their tables; `src/shared/**` is pure; services run permission check, Zod parse, transaction with idempotency, audit row in the same transaction; day lock for every money write; integer paise and base-unit quantities; every query filters by the session's `shop_id`; ledgers, stock movements and `audit_log` are append-only.

**Deployment model.** One dedicated installation per client: own Linux server, Docker Compose project, database, env file, backup volumes, passphrase and domain (`docs/client-deployment.md`, `docs/first-client-installation-runbook.md`). Two images: `runtime` (non-root, production dependencies only) and a one-shot `migrate` image. Caddy gives HTTPS. `scripts/deploy.sh install|upgrade|rollback|status` runs preflight, migrations, grants and a 10-check smoke test. Sign-in codes come from the **client's own** MSG91 account. A Vercel and Neon path exists only for the public demo and staging preview (`docs/PRODUCTION_READINESS_GATE.md`); it is not the client deployment model.

**Intended first-client setup.** Client's own server (D11 OPEN, no paid infrastructure approved) with domain, then `host-preflight.sh`, `deploy.sh install`, HTTPS, `/setup` with `SETUP_TOKEN` (the owner chooses a mandatory approval PIN, D2), remove `SETUP_TOKEN`, then backups, monitoring and handover (`docs/client-handover.md`).

---

## 2. Implementation inventory

**What "VERIFIED" means here:** passes automated tests on synthetic data (CI and/or local). It never means an accountant review, a real provider, a real host or real client data. Where those are missing the entry says LIMITED. Test-directory names come from `tests/`; the mapping of each module to individual test files was not re-checked for this guide.

Status key: **V** IMPLEMENTED AND VERIFIED · **L** IMPLEMENTED — VERIFICATION LIMITED · **P** PARTIALLY IMPLEMENTED · **N** NOT IMPLEMENTED · **U** UNKNOWN — EVIDENCE REQUIRED.

| ID | Module / feature | Implemented | Status | References and evidence | Further work needed? |
|---|---|---|---|---|---|
| I-01 | Settings, identity (SMS-OTP sign-in, sessions, roles, permissions, owner PIN) | Yes | **V** | `src/modules/identity`, `settings`; `tests/identity`, `tests/settings`; security group 218 tests pass (CI `ac465bc`, TREE-1228). Real SMS is I-18, not covered here | No |
| I-02 | Audit log (append-only) | Yes | **V** | `src/modules/audit`; `tests/audit` | No |
| I-03 | Catalog and pricing engine | Yes | **V** | `src/modules/catalog`, `pricing`, `src/shared/pricing-engine.ts`; `tests/catalog`, `tests/pricing` | No |
| I-04 | Parties, ledger, payments (receipts, advances) | Yes | **V** | `src/modules/parties`, `ledger`, `payments`; `tests/accounts` (named in `docs/launch-readiness.md`) | No |
| I-05 | Inventory (stock journal, adjustments) | Yes | **V** | `src/modules/inventory`; `tests/inventory` | No |
| I-06 | Purchasing (weighted-average cost, supplier payments) | Yes | **V** | `src/modules/purchasing`; `tests/purchasing` | No |
| I-07 | CSV imports | Yes | **V** | `src/modules/imports`; `tests/imports` | No |
| I-08 | Reporting | Yes | **V** | `src/modules/reporting`; `tests/reports` | No |
| I-09 | Sync (offline, number blocks) | Yes | **V** | `src/modules/sync`; `tests/sync` | No |
| I-10 | Sales: invoices, credit notes, owner-only same-day cancellation, correction, refund caps (D7) | Yes | **L** | `src/modules/sales`; `tests/sales` incl. `returns-refund-cap.test.ts`; tests pass, but **no accountant has reviewed it** (D7 OPEN, `docs/accountant-signoff.md`) | Accountant sign-off only (EP-05) |
| I-11 | Cashbook and day close (owner-only, D6/D12) | Yes | **L** | `src/modules/cashbook`; `tests/cashbook`; owner-only rule is approved. Whether any real database still grants managers `day.close` (migration 0033 history) is **unknown** | Owner check (EP-04); accountant (EP-05) |
| I-12 | Banking | Yes | **L** | `src/modules/banking`; `tests/banking` | Accountant (EP-05) |
| I-13 | Accounting / "Business Accounts" | Yes | **L** | `src/modules/accounting`; `tests/accounting`. **Switched off** until the accountant approves (D12) | Accountant (EP-05) |
| I-14 | Mandatory owner approval PIN at first-run setup (D2) | Yes | **V** | `tests/identity/owner-pin-activation.test.ts`, `tests/settings/setup*.test.ts`, `tests/identity/pin*.test.ts`; commits `ed0526a`, `ac465bc`; CI green on `ac465bc`. Existing installs untouched by design | No |
| I-15 | Public-demo mutation policy (fail-closed inventory test) | Yes | **V** | `tests/security/demo-policy.test.ts`, `tests/security/server-actions-runtime.test.ts`; commit `227adcc` | No |
| I-16 | Enforced CSP (origin allow-list, still allows inline scripts) | Yes | **L** | Accepted temporarily under D1; `docs/csp-investigation.md`; `tests/unit/csp.test.ts`. Still the **enforced** policy after the 2026-12-29 batch | Only via RI-01 (enforcement step) |
| I-17 | Strict nonce CSP | Report-only only | **P** | Report-only. As of 2026-12-29 (uncommitted) the policy no longer uses `'strict-dynamic'`, allows the one static-shell inline script by hash, and a real build's `/login` passes the static check; **not enforced** and not browser-verified under enforcement; `docs/csp-investigation.md`, section 4 of this guide | **RI-01** (decision and enforcement step) |
| I-18 | SMS sign-in via MSG91 | Yes (needs the client's account) | **L** | `tests/unit/msg91-safety.test.ts`, `tests/identity/otp.test.ts` with a mock `fetch`; **no real delivery ever** | Client account and one real delivery (EP-07) |
| I-19 | SMS delivery reports | No | **N** | `docs/integration-readiness.md` section 1; deliberate gap, only user reports and `otp_` log lines | Only if the founder wants it (L-8, not a task now) |
| I-20 | WhatsApp dues reminders and signed webhook (optional) | Yes, off by default | **L** | Code read and reminder tests with mocks; never sent or received live | Only if the client chooses it (EP-13) |
| I-21 | Payment-gateway routes and payment-provider webhooks (O2) | No, by approved rule | **N** | D12 "payment-provider webhooks deferred"; readiness report workstream 8 confirms no gateway route on the installed stack | No. Out of scope |
| I-22 | O1: internal events, notifications, audit | Yes | **V** | Report workstream 8; `tests/notifications` in the 218-test security group | No |
| I-23 | Deployment automation (`deploy.sh`, preflight, smoke test, runtime/migrate image split) | Yes | **L** | Real run on Docker Desktop (MOCK/CONTAINER): install exit 0 with 10-check smoke test, failed upgrade then rollback; CI covers script tests only. **No real Linux host** | Host rehearsal (EP-02); RI-02 |
| I-24 | Backup, restore and DR scripts (encrypted, retention, off-server sync) | Yes | **L** | `tests/db/backup-restore.test.ts`, `tests/db/backup-restore-business-data.test.ts`, `tests/unit/backup-ops-scripts.test.ts`; restore proven on one machine; ssh copy to a real destination **not proven** | EP-02, EP-03 |
| I-25 | systemd backup service and timer | Yes | **L** | Static `systemd-analyze verify` only (systemd 257 in a Debian container); never run as a service | EP-02 |
| I-26 | Schema and migrations 0000 to 0034 (35 files) | Yes | **V** | CI and local on PG16 and PG18; `tests/db/migration-recovery.test.ts`, `migration-0034-upgrade.test.ts`, `migration-0034-business-data.test.ts`. Real client databases are **not** covered | Real-data checks are EP-04 and EP-09 |
| I-27 | Monitoring: `/api/health`, `/api/ops/status`, `ops-check.sh` | Yes | **L** | 8 mock-receiver scenarios (`docs/monitoring-readiness.md` section 1); low-disk alert **not run** (Windows `df`) | EP-08 |
| I-28 | Alerts for memory, restart loops, auth anomalies, error rate | No | **N** | `docs/monitoring-readiness.md` section 2 (gaps M-1 to M-4) | Recorded limitation, not a task (section 4.2) |
| I-29 | External error tracker | No | **N** | No tracker in `package.json`; a new dependency needs approval | No, unless approved |
| I-30 | Automatic rollback after a failed upgrade | No | **N** | Defect register L-2; manual `deploy.sh rollback` works | Recorded limitation, not a task |
| I-31 | Supplier returns / debit notes, and IGST | Unclear | **U** | `docs/spec-digest.md` line 53 lists "return to supplier/debit notes, IGST" under *Not in V1*; `docs/accountant-signoff.md` section 3 says a supplier return "posts a debit note"; `docs/launch-readiness.md` mentions CGST/SGST vs IGST. The documents conflict. Resolve by reading `src/modules/purchasing` and `src/shared/gst.ts` only if the accountant review needs it | Evidence only |
| I-32 | GST filing, e-invoicing, e-way bill | No (V1 by design) | **N** | `docs/launch-readiness.md` "Known limitations" (2026-10-28; `docs/spec-digest.md` not re-read for this) | No |
| I-33 | Public demo and staging preview (Vercel plus Neon) | Yes | **L** | `docs/PRODUCTION_READINESS_GATE.md` entries of 2026-12-24 and 2026-12-25; not re-read in detail for this guide | No, unless touched |

---

## 3. Closed work — DO NOT REOPEN

**Instruction to every future agent:** do not reopen or re-audit anything in this section unless you have (a) a concrete failing test or reproduced defect, (b) a changed dependency or base image, (c) a code change in the files named, or (d) evidence listed under "invalidated by" has changed. "I want to be sure" is not a reason.

| ID | Completed work | Files / docs | Evidence | Invalidated by |
|---|---|---|---|---|
| C-01 | Migration-transaction wording corrected (all pending migrations of one run share one transaction); accountant sheet folder name corrected | `scripts/deploy.sh`, `docs/deployment.md`, `docs/client-deployment.md`; report F-1, F-2, F-4 | Verified against `drizzle-orm` 0.45.4 and `drizzle-kit` 0.31.11 sources (report workstream 1). The `deploy.sh`/docs edits are **uncommitted** (TREE) | A drizzle-orm or drizzle-kit upgrade |
| C-02 | `ops-check.sh` keeps a 503 body instead of "no answer" | `scripts/ops-check.sh`; report F-3 | `tests/unit/backup-ops-scripts.test.ts` pass (TREE-1229); live stack run (TREE-1228, MOCK/CONTAINER). **Uncommitted** | A change to `ops-check.sh` or `/api/health` |
| C-03 | Executable bit on the `scripts/*.sh` files (ten at that commit; all 11 now tracked as `100755`, checked 2026-12-29) and a test that read a root-owned file | `scripts/*.sh`; commit `5538150` | CI success on `5538150` (run 52098665147) after failure on `03e5bb0` (run 52097136711); later CI runs green | Re-adding a script without `100755`; a git filemode change |
| C-04 | Runtime/migrate image split (production dependencies only in runtime) | Dockerfile; commit `227adcc` | CI success (run 52108762176); install rehearsal on Docker Desktop (TREE-1228): non-root `node`, no build tooling, no owner database URL | A Dockerfile or dependency-layout change |
| C-05 | Demo mutation policy and runtime server-action guard | `tests/security/demo-policy.test.ts`, `tests/security/server-actions-runtime.test.ts`; `227adcc` | CI green; part of the 218-test security group | A new session-taking writer (the test fails by design until it is classified) |
| C-06 | Mandatory owner PIN at new-installation setup (D2) | `docs/founder-decision-register.md` "D2 scope"; commits `ed0526a`, `ac465bc` | CI success on `ac465bc` (run 52257386945); `tests/identity/owner-pin-activation.test.ts` | A change to `/setup` or `src/modules/identity/pin.ts` |
| C-07 | Founder decisions D1 and D2 recorded (2026-12-27) | `docs/founder-decision-register.md` | Dated founder answers in the register | Only a new dated founder decision |
| C-08 | Migration 0034 (20 `CREATE INDEX`) keeps business data intact on synthetic data, including an interrupted run and a failing statement; PG16 and PG18 | `tests/db/migration-0034-business-data.test.ts` (**untracked**) | Focused run pass on PG16 and PG18 and in both full suites (TREE-1229); the test was tightened after the TREE-1228 full runs, and TREE-1229 closed that gap | A new migration, an edit to 0034, a Drizzle upgrade. **A real client copy is still open (EP-09)** |
| C-09 | Backup of a representative business database, restore into a separate database, reconciliation, app runs on the restore (one machine) | `tests/db/backup-restore-business-data.test.ts` (committed in `e82956e`; strengthened 2026-12-30, uncommitted: structure parity, post-restore writes as the app role, append-only checks, negative cases) | Same runs as C-08, plus PG16 and PG18 on 2026-12-30 | Changes to `backup.sh`, `restore.sh`, grants or the schema. Second machine and off-server copy stay open (EP-03) |
| C-10 | Container-level rehearsal: install, failed upgrade then rollback, database and app restart recovery, graceful stop, secrets-in-logs check | `docs/first-client-installation-runbook.md` section 3; `tests/db/graceful-shutdown-transactions.test.ts` | TREE-1228, MOCK/CONTAINER on commit `ac465bc` | A change to `deploy.sh`, compose files, images or shutdown code. Does **not** replace the host rehearsal (EP-02) |
| C-11 | Full regression on both PostgreSQL versions | whole test suite | CI green on `ac465bc` (run 52257386945); TREE-1228 and TREE-1229: 150 files, 1,248 tests passed on PG16 and on PG18, 0 failed, 0 skipped | Any later change to `src`, `db`, `tests`, dependencies |
| C-12 | Internal security evidence: 27 files, 218 tests; `npm audit --omit=dev` 0 vulnerabilities; no secrets in logs or responses | `docs/security-test-scope.md` section 8 | TREE-1228; audit re-run TREE-1229 (0 vulnerabilities) | Dependency or lockfile change. Not an independent test (EP-06) |
| C-13 | Financial test groups: 24 files, 195 tests (gross collections and separate refunds, cancellation, refund caps) | `docs/accountant-signoff.md` evidence table | TREE-1228. Includes full-suite coverage in TREE-1229 | Changes under `src/modules/sales`, `cashbook`, `accounts`, `accounting`. Not an accountant approval |
| C-14 | Integration review (O2 boundary confirmed, WhatsApp callbacks idempotent by construction, MSG91 mock tests) | `docs/integration-readiness.md` | Code read and mock tests at `ac465bc` (MOCK) | Integration code change |
| C-15 | Prepared deliverables: accountant sign-off sheet, 0033 owner request and queries, security-test scope, Linux rehearsal plan, installation runbook, monitoring readiness, founder briefs, CSP investigation | `docs/accountant-signoff.md`, `migration-0033-*.md`, `security-test-scope.md`, `linux-host-rehearsal-plan.md`, `first-client-installation-runbook.md`, `monitoring-readiness.md`, `founder-decision-briefs.md`, `csp-investigation.md` | Exist (**untracked**). Queries A0 to A9 ran read-only on synthetic data only | The *documents* are done. Their sign-offs and results are **not** (EP-04 to EP-06, EP-08) |
| C-16 | GitHub `master` ruleset (PR required, required check, no force push, 0 required approvals by design) | Ruleset id 30298211 (`docs/PRODUCTION_READINESS_GATE.md`, 2026-12-27) | Recorded 2026-12-27 | A GitHub settings change. Required approvals stays 0 until a second reviewer exists (D9) |

---

## 4. Remaining implementation work

No Critical or High code defect is open (readiness report milestone 1; `docs/security-test-scope.md` section 5). Only two items below are genuine code or configuration work. **Status after the 2026-12-29 implementation batch: RI-02 is implemented (awaiting CI for its POSIX tests); RI-01 is partly implemented and its last step, enforcement, waits for a founder decision and unmet prerequisites.** Nothing in this section makes the project deployment-ready; the external prerequisites in section 5 are unchanged.

### 4.1 Genuine items

**RI-01. Enforce the strict nonce CSP** (report L-1, S-01, D1 follow-up)
- **STATUS 2026-12-29: PARTIAL — report-only, NOT enforced; enforcement deferred under D1 (see the scope line below).** Implemented in `docs/csp-investigation.md` section 7 steps 1 to 3; step 4 (enforce) deliberately not done.
  - **Implemented (uncommitted):** (1) `src/app/layout.tsx` loads the theme file with a plain `<script src="/theme-init.js" />` instead of `next/script` (one `eslint-disable-next-line @next/next/no-sync-scripts` with its reason: it must block so dark mode applies before first paint). This removes the dev-only hydration warning and the `__next_s` inline loader. (2) `src/server/csp.ts`: the report-only policy now has `script-src 'self' 'nonce-…' 'sha256-7mu4…'` with **no** `'strict-dynamic'`, no `'unsafe-inline'`; the hash is the exported `NEXT_TIMING_SCRIPT_HASH`. (3) New `scripts/csp-html-check.mjs`, called from the existing "security headers" check of `scripts/smoke-test.mjs` (still 10 checks): every inline script must carry the request's nonce or an allowed hash and no script may come from another origin; the report-only header is now required.
  - **Verified:** from a real `next build` served with `next start` (demo mode, synthetic env, no database; my own process, stopped afterwards), `/login` had 22 scripts: no plain-script loader any more, 6 nonced inline scripts, the single un-nonced inline script hashed exactly to `NEXT_TIMING_SCRIPT_HASH`, all other scripts same-origin files, and `strictScriptProblems` returned `[]`. This is a **static HTML check of `/login` only**: no browser was run, so "the page hydrates and dark mode applies under enforcement" was NOT re-verified in this batch.
  - **Scope confirmed by the user, 2026-12-29 (in chat; the register text itself is unchanged):** under D1 the strict nonce policy **stays report-only** and independent security testing (D5) stays required. **Enforcement is deferred**; RI-01 stays PARTIAL. The CSP HTML checker was confirmed to work with the report-only configuration (section 7.2c). Enforcement is not on the current to-do list; the notes below describe what would be needed whenever it is revisited.
  - **NOT done (deferred by D1):** flip enforcement. Prerequisites in `docs/csp-investigation.md` that are not met: (a) the register records no dated approval to enforce (D1 approved only the current CSP; this must be written in the register); (b) a clean report-only period (zero `csp_violation` log lines) on the rehearsal and the first client's install; (c) UI flows the investigation lists as unexercised must be run on a release candidate under the enforced header: create a bill, take a payment, record an expense, `/setup` submission, print/PDF, CSV downloads, the offline queue, WhatsApp share links. The enforcing change is then small: send the same policy as `Content-Security-Policy` from `src/proxy.ts`, remove the script part from `enforcedCsp` (`next.config.ts` via `src/server/security-headers.ts`), keep `report-uri`; rollback is switching the header name back. `tests/unit/csp.test.ts` and `tests/unit/csp-html-check.test.ts` and the smoke check's header name must be updated in the same change.
- **Original issue (kept):** the enforced CSP allows `'unsafe-inline'` scripts. The strict policy cannot be enforced as written, because partial prerendering emits scripts without a nonce.
- **Impact:** an XSS flaw would not be stopped by CSP; protection rests on output escaping and the origin allow-list. D1 accepted this **for the first-client readiness phase only** and required enforcement "before broad rollout".
- **Files/modules:** CSP/proxy/layout code described in `docs/csp-investigation.md` (read it first; the exact files are not repeated here).
- **Minimum implementation:** the smallest reviewed change in `docs/csp-investigation.md` (dynamic rendering for pages that need a nonce, or an equivalent), after reviewing report-only violation data.
- **Minimum targeted test:** the existing CSP and security-header tests, plus a test that every script on the affected pages carries the nonce under the strict policy. The current CSP test file names were not looked up; find them with `grep -ril csp tests/security`.
- **Dependencies:** founder approval for the change (the report says there is no approval and no reviewed implementation); D3 decides whether it must happen before the first client.
- **Done when:** the strict policy is enforced, no CSP violation appears in a browser smoke check of sign-in, billing and reports, the security group passes, and `docs/csp-investigation.md`, the register (R1) and `docs/security-test-scope.md` S-01 are updated.

**RI-02. Preflight does not check the mode of the env and passphrase files** (report L-4)
- **STATUS 2026-12-29: IMPLEMENTED and VERIFIED on Linux: locally (Node 22 container) and by GitHub CI run 52476591916 on commit `e82956e` (success; the 31 tests of `client-preflight.test.ts` passed, none skipped).** See section 7.2c for the exact exit codes and test results. The earlier "Verified" bullet below describes the first, Windows-only run and is superseded by 7.2c.
  - **Files changed:** `scripts/client-preflight.mjs` (new check: on non-Windows, the env file and `BACKUP_PASSPHRASE_HOST_FILE` must have no group/other access, else a problem naming `chmod 600`; a passphrase file that does not exist on this machine gives a note, not a failure, so existing behaviour is kept) and `tests/unit/client-preflight.test.ts` (the helper now `chmod`s its env file to 600; new POSIX-only block: 600 and 400 pass, env modes 644/640/604/666/755 fail, passphrase modes 644/640/604/666 fail, absent passphrase file passes with a note, no value printed).
  - **Verified:** `tests/unit/client-preflight.test.ts` passes on this Windows machine, but the 11 new POSIX-only tests are **skipped here** (`describe.skipIf(win32)`), so they have not yet run. Their behaviour was checked separately in a Linux container (`node:22-slim`, files created inside it): 600 and 400 pass; env 644 and 640 fail with the `chmod 600` message; passphrase 644 fails; a missing passphrase file prints the note and passes. The exit code of that manual run was not captured (the printed code was a shell artefact); exit 1 on failure is the script's existing path. **The new tests will first run on Linux CI.**
- **Original issue (kept):** `client-preflight.mjs` does not check that `deploy/.env` and the passphrase file are `chmod 600`.
- **Impact:** a client could run with world-readable secrets; the docs only say to `chmod 600`.
- **Files:** `scripts/client-preflight.mjs`; its tests are in `tests/unit/client-preflight.test.ts` (this guide first said `deploy-config.test.ts`, which was wrong).
- **Minimum implementation:** on Linux, fail preflight when either file is group- or world-readable. Skip on Windows, where modes do not exist.
- **Minimum targeted test:** a 644 env file fails, a 600 file passes.
- **Dependencies:** none.
- **Done when:** the POSIX tests have run and passed on Linux CI (not yet), and `npx vitest run tests/unit/client-preflight.test.ts` stays green.

### 4.2 Recorded limitations that are NOT tasks

They stay recorded. Do not implement them unless the founder says so in writing or the D3 decision rejects the risk.

| ID | Item | Where recorded | Why it is not a task |
|---|---|---|---|
| L-2 | A failed `upgrade` leaves the unhealthy container running until `rollback` | readiness report section 5 | Mitigated by an upgrade outside trading hours; no approval for auto-rollback |
| L-3 | Runtime `/app` writable by `node` | same | Low; hardening option |
| L-6 | No alerts for memory, restart loops, auth anomalies, error rate | `docs/monitoring-readiness.md` | "Further alerts later"; only the external checker gates production (EP-08) |
| L-7 | Disk alert not proven on Linux | same | Proven by the host rehearsal (EP-02), not by code |
| L-8 | Shared 300-per-hour sign-in cap can be exhausted; no SMS delivery report; provider hosts fixed in code | `docs/integration-readiness.md` | Accepted or changed under D3 |
| L-9 | Plain `CREATE INDEX` briefly blocks writes on large tables | report | Fine for a small shop; schedule the upgrade |
| L-1 | Strict CSP | see RI-01 | Already RI-01 |

---

## 5. Production deployment prerequisites (external; never code tasks)

None of these may be marked complete from mocks, tests or documents. Status as recorded in the readiness report (2026-12-28) and unchanged since.

| ID | Prerequisite | Status | Needs |
|---|---|---|---|
| EP-01 | Human review of PR 5 (draft, base `master`, mergeable, not merged; 33 commits and 224 files against `origin/master` as of the report) | **OPEN** | A human reviewer; D9 stays 0 required approvals |
| EP-02 | Real Linux host rehearsal on the client's staging server: `host-preflight.sh`, clean install, public HTTPS certificate, systemd timer and `ExecStartPost` run, reboot persistence, upgrade between two tagged releases, rollback, graceful stop, low-disk alert (`docs/linux-host-rehearsal-plan.md`, all 11 result rows OPEN) | **BLOCKED** (D11, no server) | A server; two tagged releases |
| EP-03 | Backup custody: off-server destination verified over real ssh, passphrase held offline in two places, restore drill on a second machine in front of the client | **OPEN / BLOCKED** | Client infrastructure |
| EP-04 | Database owner's read-only 0033 check on Production and Staging; D8 per-shop decision afterwards (`docs/migration-0033-owner-request.md`, "PREPARED, NOT SENT, NOT RUN") | **BLOCKED** | The database owner, under their own access |
| EP-05 | Accountant review and signature of `docs/accountant-signoff.md`; D7 decision; Business Accounts stays off unless approved | **OPEN** | An external accountant |
| EP-06 | Independent security test per `docs/security-test-scope.md` (37 cases), findings closed or accepted in writing, or an explicit written waiver tied to D3 | **OPEN** (D5, no paid service engaged) | Founder funding decision; a qualified tester |
| EP-07 | Client MSG91 account, DLT entity, sender and approved template; one real sign-in delivery to the owner's own number | **BLOCKED** | The client |
| EP-08 | Alert receiver (`ALERT_WEBHOOK_URL`) and an external uptime checker, each triggered once on purpose; a named person who reads alerts | **BLOCKED** | The client; no paid service approved |
| EP-09 | Migration 0034 on a copy of the client's real database with the same snapshot comparison (only if existing data is migrated) | **BLOCKED** | A client database copy |
| EP-10 | Dedicated database and installation, fresh secrets, first-run setup with the owner's PIN, `SETUP_TOKEN` removed | **NOT STARTED** | The client's install day |
| EP-11 | Client acceptance and handover signed (`docs/client-handover.md`); **D4 written for the exact release tag** | **NOT STARTED** | Founder and client |
| EP-12 | Base-image pinning at release (`node:22-slim@sha256:...`) and D10 decision | **OPEN** (D10) | Founder decision; registry lookup on release day |
| EP-13 | WhatsApp: Meta Business account, template, webhook, one real delivery | **OPTIONAL** | Only if the client chooses it |
| EP-14 | **Added 2026-12-29, not in the original 13:** business and legal confirmations B1 to B10 from `docs/implementation-handoff.md` section 2.4 (e-invoicing threshold, inter-state sales, advances, shop GSTIN and state code, GST-exclusive prices, 8-year record retention, SMS sender and DLT, DPDP consent and privacy notice, thresholds, invoice prefix) | **UNKNOWN — EVIDENCE REQUIRED** | The owner, the CA and "Legal" as named per row there. No record that any was confirmed was found in the documents read |

### 5.1 Final blocker classification (2026-12-29)
Basis: the readiness report's three milestones (section 1) and its 11-item final deployment gate (section 9). Nothing here approves anything. **No EP item is ALREADY SATISFIED WITH EVIDENCE and none is POST-LAUNCH.** Partial evidence exists for some (stated per row) and does not close them. "Today" means: could it be finished today by the people available, using only what exists.

| ID | Classification | Why required (source) | Evidence available now | Who performs it | Realistic today? | What blocks it |
|---|---|---|---|---|---|---|
| EP-01 | MUST COMPLETE BEFORE FIRST PRODUCTION DEPLOYMENT (gate item 1) | The merge decision belongs to a human; the production job of `release.yml` is held until the gate is true | PR 5 draft, mergeable; CI green on `ac465bc` only | A human reviewer other than the author (D9: 0 approvals required, an author cannot approve their own PR) | No | The working tree (15 modified, 13 untracked files) is uncommitted and has no CI run; commit and push need your approval; a reviewer must exist |
| EP-02 | MUST COMPLETE BEFORE CLIENT ONBOARDING (milestone 2; gate item 3) | Real host behaviour (systemd, reboot, public certificate, host permissions, two-release upgrade) is unproven | Docker Desktop rehearsal (10-check smoke, failed upgrade, rollback, restart, graceful stop) and a Linux CI run; all 11 host rows OPEN | Operator on the client's staging server | No | No server (D11: none approved); no domain; no two tagged releases |
| EP-03 | MUST COMPLETE BEFORE CLIENT ONBOARDING; also CLIENT-SPECIFIC (milestone 2; gate item 4) | Recovery after host loss needs a copy off the server and a passphrase custodian | Same-machine encrypted backup and restore, tests pass; ssh destination only proven to fail loudly | Client (destination, passphrase custody) with the operator | No | No destination, no second machine, no named holder |
| EP-04 | MUST COMPLETE BEFORE CLIENT ONBOARDING (milestone 2; gate item 2) | An early 0033 may have left managers able to close the day in an existing database; the owner-only rule must hold | Request and queries prepared (`docs/migration-0033-owner-request.md`); run on synthetic data only | The database owner, under their own access | **The request can be sent today** (a founder action); the result cannot | Not sent; the owner's access and answer. Open question for the founder: the document says the risk is in databases that ran the early 0033, so whether this gate applies to a first client with a brand-new dedicated database is for the founder to confirm; it stays a gate until then |
| EP-05 | MUST COMPLETE BEFORE CLIENT ONBOARDING (milestone 2; gate item 6) | Refund caps (D7), gross-versus-refund reporting, cancellation and GST treatment need a professional's acceptance | Review sheet prepared; 195 financial tests pass; no review | External accountant (the founder's or the client's) | No | No accountant engaged; D7 open. No tax or accounting opinion exists or may be assumed |
| EP-06 | MUST COMPLETE BEFORE FIRST PRODUCTION DEPLOYMENT (milestone 3; gate item 7) | D1 made independent testing mandatory; the CSP and internal review are not an independent test | 218 internal security tests, 0 production vulnerabilities, a prepared 37-case scope | Founder decides (fund a test, or sign a waiver); a qualified tester performs it | The founder's decision can be taken today; the test cannot | No tester, no funding approval. **Conflict to resolve:** the gate allows "an explicit written waiver", but D1 says the test "remains mandatory"; a waiver would need a new dated founder decision that supersedes that wording |
| EP-07 | MUST COMPLETE BEFORE CLIENT ONBOARDING (account and DLT) and BEFORE PRODUCTION (one real delivery); CLIENT-SPECIFIC | Real staff cannot sign in without a real SMS | Mock tests only; no real delivery ever | The client (registration is in the business's name) and the owner testing their own number | No | No client yet; DLT registration lead time; paid per SMS |
| EP-08 | MUST COMPLETE BEFORE CLIENT ONBOARDING (milestone 2; gate item 9); CLIENT-SPECIFIC | A dead host alerts nobody without an outside checker | `ops-check.sh` against a mock receiver (8 scenarios) | The client names the receiver and reader; operator configures | No | No receiver or checker; no paid service approved (free options exist) |
| EP-09 | CLIENT-SPECIFIC, conditional (milestone 3; gate item 5 says "if existing data is migrated") | Proves 0034 on the client's real data | Synthetic business-data test passes on PG16 and PG18 | Operator on a copy of the client's database | No | A client database copy; **not applicable** to a client who starts with an empty database (the gate's own condition) |
| EP-10 | CLIENT-SPECIFIC, complete during installation (gate item 10) | Dedicated database, fresh secrets, owner PIN at setup, `SETUP_TOKEN` removed | Setup, PIN rule and preflight tested; local synthetic installs only | Operator with the client's owner (the owner chooses the PIN) | No | Install day not scheduled; needs a host, domain, secrets |
| EP-11 | MUST COMPLETE BEFORE FIRST PRODUCTION DEPLOYMENT (D4 for the exact release tag; gate item 11); client acceptance signed at handover | Authorisation is per client and per tag and never follows from merge or CI | None; D4 OPEN | Founder (D4); client and founder (handover) | No | Every other gate item must be true first |
| EP-12 | CLIENT-SPECIFIC, release-day task (not one of the 11 gate items; the briefs say "should be done before production") | A moving `node:22-slim` tag can change between builds | D10 OPEN; no digest recorded | Founder decides D10; operator records the digest from the registry on release day | The decision can be taken today; the digest only on release day | D10, and a release to pin |
| EP-13 | OPTIONAL | WhatsApp reminders are optional; manual sharing works without them | Mock-level only | Client (Meta account), only if chosen | n/a | Client's choice |
| EP-14 | MUST COMPLETE BEFORE CLIENT ONBOARDING (the handoff says "before go-live"); mostly CLIENT-SPECIFIC | These are choices that depend on the real shop and its CA or lawyer | None found. The defaults used are in the handoff table; B2 says IGST columns exist but are unused | Owner, CA, and legal advice for B8 (DPDP) | Owner-only rows (B3, B4, B9, B10) could be answered today; CA and legal rows cannot | No legal or CA input is recorded. **No legal approval is assumed or invented here** |

**Related items that are post-launch or optional but are not among the EPs** (all recorded elsewhere in this guide): strict CSP enforcement (deferred under D1), extra monitoring alerts (L-6), automatic rollback (L-2), SMS delivery reports (L-8), a base-image refresh cadence, and an owner-run retention job for the limit counters (R12).

### 5.2 Smoke test: what the operations-status check requires, and whether a production-like local run is possible
- **Why check 10 rejects demo mode:** `scripts/smoke-test.mjs` calls `/api/ops/status` with `CRON_SECRET` and fails if `body.integrations.demo` is true (smoke-test.mjs, the "operations status" check). The route reports `demo: isDemoMode()`. A demo install shows sign-in codes on screen and shares one synthetic owner, so it must never pass as a client installation. The check is correct and was not changed.
- **Legitimate configuration it needs** (`src/server/env.ts`): `APP_ENV=production`, no `DEMO_MODE`, `SMS_PROVIDER=msg91` with `MSG91_AUTH_KEY` of 16 or more characters and a `MSG91_TEMPLATE_ID`, `OTP_PEPPER` and `CRON_SECRET` of 32 or more characters, `APP_DATABASE_URL` using the `nexora_app` role, and a migrated database. Also `status` must be `ok`: database under 1 s, reminder queue healthy, `signInConfigValid` true.
- **Is a production-like local run possible? Yes, and it was done.** The validator checks only the presence and length of the MSG91 values; the application calls MSG91 only when someone requests a sign-in code, and the smoke test never does. So synthetic placeholder values are enough, with no real SMS, no real credential, no paid service, no production database and no external contact. Do not request a sign-in code against such an instance: the provider host is fixed in code (`control.msg91.com`).
- **Result 2026-12-29 (section 7.2d):** `SMOKE TEST PASSED (10 checks)`, exit 0.
- **What this still does not prove:** the HTTPS check is **skipped** on an http target (printed PASS); the "setup closed" expectation was run as `SETUP_EXPECT=open` because a fresh database has no shop (run without it the check correctly fails with "/setup is still open"); real SMS, a real certificate, a real host, a browser flow and the compose/`deploy.sh` path (rehearsed on 2026-12-28 with the old smoke test) were not part of this run.

### 5.3 Can we deploy today? No.
| Dimension | State | Basis |
|---|---|---|
| Code readiness | **Ready for human review, not ready to merge** | No Critical or High defect known; RI-02 done; RI-01 partial by D1; and the commit `e82956e` passed CI (run 52476591916, 2026-12-29); PR 5 is still an unreviewed, unmerged draft |
| Test readiness | **Ready: local and CI evidence for `e82956e`** | Consolidated final verification of 2026-12-29 (section 7.2e): full suites PG16 and PG18 passed (151 files, 1,254 tests, 11 Windows-only skips that passed on Linux), lint, typecheck, schema, build, audit and syntax checks clean. GitHub CI has not run on the uncommitted tree; the 11 Linux-only tests have never run in CI |
| Infrastructure readiness | **Not ready** | No server, domain, certificate, off-server backup, alert receiver or uptime checker; host rehearsal not done (EP-02, EP-03, EP-08) |
| Security readiness | **Not ready for production** | Internal evidence only; D5 open, D3 open, D1 CSP is a temporary acceptance, strict CSP stays report-only |
| Business and legal readiness | **Not ready** | No accountant review (EP-05), refund caps undecided (D7), B1 to B10 unconfirmed (EP-14), 0033 unchecked (EP-04) |
| Founder and client approval | **Not given** | D1 and D2 approved; D3, D4, D5, D7, D8, D9, D10, D11 open; no client has signed anything |
The blockers are missing external inputs and approvals, not implementation defects; no EP item is treated as a code task.

---

## 6. Founder decisions and scope boundaries

Source: `docs/founder-decision-register.md` and `docs/founder-decision-briefs.md`. A decision exists only when the founder writes it with a date in the register. Never fill a decision in for the founder.

| # | Decision | Status |
|---|---|---|
| D1 | CSP acceptance | **APPROVED (a) 2026-12-27**, first-client readiness phase only. Enforced allow-list CSP accepted; strict nonce CSP stays report-only; D5 still mandatory; does not authorise production |
| D2 | Owner PIN mandatory at activation | **APPROVED (b) 2026-12-27**. New installs only; existing owners untouched and not locked out |
| D3 | Accept documented risks R1 to R12 (and S-01 to S-14) | OPEN. Recommendation (not a decision): accept R3 to R8 and R10 to R12 with monitoring and handover; decide R9 explicitly |
| D4 | Production release authorisation | OPEN. Per client and per release tag; never follows from merge, CI or any report |
| D5 | Independent security test | OPEN. No paid service engaged |
| D6 | Manager closing the day | Approved rule stands: **owner-only**. Any exception OPEN |
| D7 | Refund caps | OPEN, needs the accountant first |
| D8 | Production 0033 per-shop correction | BLOCKED, database-owner verification. Never a blanket change |
| D9 | Required approving reviews on `master` | OPEN. Current 0 |
| D10 | Base image pinning | OPEN |
| D11 | First-client hosting | OPEN. No paid infrastructure approved |
| D12 | Fixed rules | Owner-only day close; gross "Payments received" with refunds reported separately; Business Accounts disabled until accountant sign-off; payment-provider webhooks deferred; one dedicated database per client; no real SMS or real client data in the public demo |

**Scope boundaries.**
- **O1 vs O2.** O1 (internal events, notifications, audit) is implemented. O2 (payment-gateway routes and provider webhooks) is deliberately **not** implemented and must not be added without a new dated founder decision. The exact spec definitions of O1 and O2 were not found in `docs/spec-digest.md`; the wording above comes from the readiness report and register D12.
- One shop per installation; one dedicated database per client; running several clients on one server is not rehearsed.
- The public demo uses synthetic data only and never real SMS; client installs refuse demo mode.
- Accountant recommendations never replace a founder decision, and a founder decision never replaces the accountant's sign-off.
- Existing installations without an owner PIN are not forced; a later migration is the founder's choice.
- Nothing in the register authorises a merge, a deployment, a purchase or database access.

---

## 7. Verification evidence register

### 7.1 CI (Ubuntu), commit-bound
| Commit | Run | Result |
|---|---|---|
| `e82956e` (closure commit, pushed; HEAD at 2026-12-29) | 52476591916 | **success**: job "verify / Lint, types, schema and tests" 3m8s; 151 files, 1,265 tests passed, 0 skipped, including the 31 tests of `client-preflight.test.ts` (the 11 Linux-only ones ran). PR 5 checks for Vercel and Netlify previews also passed ("Pages changed" skipped) |
| `ac465bc` | 52257386945 | success (the parent; does not cover the later changes) |
| `ed0526a` | 52146928852 | success |
| `e0e19b0` | 52112993763 | success |
| `227adcc` | 52108762176 | success |
| `5538150` | 52098665147 | success |
| `03e5bb0` | 52097136711 | failure (executable bit and root-owned file), fixed by `5538150` |

### 7.2 Current uncommitted tree, TREE-1229 (2026-12-29, local Docker Desktop, synthetic data)
Docker Engine 29.10.2 answered; PostgreSQL containers started.
| Check | Result |
|---|---|
| `tests/db/migration-0034-business-data.test.ts` and `tests/db/backup-restore-business-data.test.ts` | PG16: 2 files, 4 tests passed. PG18: 2 files, 4 tests passed |
| Script groups `backup-ops-scripts`, `deploy-config`, `host-preflight`, `release-pipeline` (all in `tests/unit/`) | 4 files, 42 tests passed |
| Full suite PostgreSQL 16 (`postgres:16-alpine`) | 150 files, 1,248 tests passed, 0 failed, 0 skipped |
| Full suite PostgreSQL 18 (`postgres:18-alpine`) | 150 files, 1,248 tests passed, 0 failed, 0 skipped |
| ESLint, `tsc --noEmit`, `drizzle-kit check` | clean; "Everything's fine" |
| `npm audit --omit=dev` | 0 vulnerabilities |
| `bash -n` on the 11 files in `scripts/*.sh` | all parse |
| Diff scan of scripts and new files | no secrets found; destructive commands only against a test-created database and a test-owned temp directory |
Results come from the session transcript of 2026-12-29 and have not yet been written into the readiness report. This closes the "re-verification gap" that report section 3 still describes. It was **not** CI-run, and the tree has not been committed.

### 7.2b RI-01 / RI-02 batch, TREE-1229b (2026-12-29, after the full runs in 7.2; targeted only)
**Section 7.2's results do NOT cover these changes**: they were made afterwards in `src/app/layout.tsx`, `src/server/csp.ts`, `scripts/smoke-test.mjs`, `scripts/client-preflight.mjs` and tests. The full suites on PG16 and PG18 must be repeated after the freeze (section 8, step 5).
| Check | Result |
|---|---|
| `npx vitest run tests/unit/csp.test.ts tests/unit/csp-html-check.test.ts tests/unit/client-preflight.test.ts tests/unit/deploy-config.test.ts tests/security/access-surface.test.ts` | 5 files passed; 56 tests passed, **11 skipped** (the new POSIX-only file-mode tests, skipped on Windows by design) |
| Linux container check of the file-mode rules (`node:22-slim`, files created inside it; MOCK/CONTAINER) | 600 and 400 pass; env 644 and 640 refused; passphrase 644 refused; missing passphrase file gives a note and passes. Exit codes not captured |
| `npm run build` (Turbopack production build) | succeeded |
| Static check of a served `/login` from that build (`next start`, demo mode, synthetic env, no database; the server process was stopped afterwards) | 22 scripts; plain `theme-init.js` in `<head>`; only un-nonced inline script hashes to `NEXT_TIMING_SCRIPT_HASH`; `strictScriptProblems` = `[]` |
| `node --check` on the 3 changed `.mjs` scripts; ESLint on `src`, `tests/unit`, `scripts/*.mjs`; `npm run typecheck` | clean (one scoped `eslint-disable-next-line @next/next/no-sync-scripts` in `layout.tsx`) |
**Not done:** no browser run under enforcement (nothing is enforced); no full suite; no CI. (The real `smoke-test.mjs` run that was missing here was done afterwards, see 7.2c.)
**Note on closed item C-10:** the install rehearsal ran the old smoke test. The smoke test is still 10 checks, but its headers check is now stricter (requires the report-only header and checks the page's scripts), so it has not yet run end to end on a real install.

### 7.2c RI-02 Linux verification, CSP checker and smoke run (TREE-1229c, 2026-12-29; targeted only; MOCK/CONTAINER and local synthetic)
**RI-02 on Linux.** Container `node:22-slim` (Node v22.24.0, kernel `6.18.58.1-microsoft-standard-WSL2`), run as a non-root user, with copies of `scripts/client-preflight.mjs`, `deploy/env.client.example` and `tests/unit/client-preflight.test.ts` and synthetic files created inside the container (removed with it, `--rm`). Two parts:
| Case (real process exit code of `node scripts/client-preflight.mjs`) | Exit | Output |
|---|---|---|
| env 600, passphrase 600 | **0** | `PREFLIGHT OK` |
| env 400, passphrase 400 | **0** | `PREFLIGHT OK` |
| env 644 | **1** | `deploy.env has mode 644 but holds secrets: run chmod 600 on it` |
| env 640 | **1** | `deploy.env has mode 640 ... chmod 600` |
| passphrase 644 | **1** | `BACKUP_PASSPHRASE_HOST_FILE has mode 644 ... chmod 600` |
| passphrase file missing | **0** | `note: the backup passphrase file was not found on this machine, so its mode was not checked (run the preflight on the server)` then `PREFLIGHT OK` |
`tests/unit/client-preflight.test.ts` on Linux: **1 file, 31 tests passed, 0 skipped**, including the 11 POSIX-only file-mode tests. Caveats: the container's vitest was **5.1.2** (the repository pins 5.0.5; `npx` fetched the newer one), run with a minimal config and none of the repository's database setup. The test titles were also fixed (they printed modes in decimal); that edit is in `tests/unit/client-preflight.test.ts`.
**CSP checker with the report-only configuration.** `src/proxy.ts`, `next.config.ts` and `src/server/security-headers.ts` are unchanged; the policy is still sent only as `Content-Security-Policy-Report-Only` (the enforced header is still the origin allow-list with `'unsafe-inline'`). On Windows: `tests/unit/csp.test.ts`, `csp-html-check.test.ts`, `client-preflight.test.ts`, `deploy-config.test.ts` = 4 files, 50 tests passed, 11 skipped (the Linux-only ones, which passed in the container above).
**Smoke test, narrowest real run.** A throwaway PostgreSQL 16 container (`nexora-smoke-pg`, synthetic credentials, removed afterwards) with the repository's role-init script, 35 migrations applied with `drizzle-kit migrate` and `scripts/apply-app-grants.mjs` (owner connection only to that container), a fresh `npm run build` and `next start` in demo mode (`APP_ENV=demo`, `DEMO_MODE=true`, `SMS_PROVIDER=demo`, synthetic pepper and cron secret; my own process, stopped afterwards). Health returned `status ok, database ok, migrations current, config ok`. The unmodified `scripts/smoke-test.mjs` with `SETUP_EXPECT=open`:
- **Exit 0, `SMOKE TEST PASSED (9 checks)`**, including "security headers present, and the sign-in page's scripts fit the strict policy" against the real report-only header and real page. The "HTTPS only" check printed PASS but was **skipped** (the target was http), so 8 checks ran for real.
- With `CRON_SECRET` supplied, the 10th check ("operations status: no attention items") **FAILED with exit 1**: "this installation reports demo mode". That is the check working as designed on a demo install; it cannot pass here.
**What was NOT exercised (exact missing prerequisites):** the full 10-check pass needs a production-class installation (`APP_ENV=production`, `SMS_PROVIDER=msg91`, i.e. a real or stub MSG91 configuration, which was deliberately not used, and no demo mode); the HTTPS check needs a real HTTPS domain; setup-closed (`SETUP_EXPECT=closed`) needs a created shop; no browser was run; none of this is the real Linux host rehearsal (EP-02).

### 7.2d Production-mode local smoke test (TREE-1229d, 2026-12-29; local synthetic, MOCK/CONTAINER)
Same throwaway PostgreSQL 16 container recipe as 7.2c (recreated, removed afterwards), the current `.next` build (no code change since 7.2c), `next start` with `APP_ENV=production`, `NODE_ENV=production`, `SMS_PROVIDER=msg91` with **synthetic placeholder** `MSG91_AUTH_KEY` and `MSG91_TEMPLATE_ID`, synthetic `OTP_PEPPER` and `CRON_SECRET`, `APP_DATABASE_URL` as `nexora_app`; no `DEMO_MODE`. No sign-in code was requested, no network call to MSG91 was made, no `SETUP_TOKEN` was set. Health: `ok`, `ok`, `current`, `ok`. `/api/ops/status`: `status ok`, no problems, `integrations.demo: false`, `signInConfigValid: true`.
| Run | Exit | Result |
|---|---|---|
| `scripts/smoke-test.mjs` with `CRON_SECRET`, default `SETUP_EXPECT` (closed) | 1 | 9 pass, **1 FAIL: "/setup is still open"**. Correct: a fresh database has no shop, so setup is open. |
| Same with `SETUP_EXPECT=open` (the runbook's expectation for a fresh install) | **0** | **SMOKE TEST PASSED (10 checks)**, including the operations-status check and the strict-script check |
Limits: the HTTPS check is skipped on http; the "setup closed" state after creating an owner was not run; this is not the `deploy.sh install` / compose path and not a real host.

### 7.2e CONSOLIDATED FINAL VERIFICATION of the current tree (TREE-FINAL, 2026-12-29; supersedes the staleness note in 7.5 for everything listed here)
Run once, on the tree that contains the RI-01/RI-02 changes and this guide, HEAD `ac465bc`, nothing staged. Docker Engine 29.10.2 answered. Synthetic data, local Docker Desktop on Windows; no network service, SMS or database outside the test containers was used.
| Check | Result |
|---|---|
| Full suite PostgreSQL 16 (`postgres:16-alpine`) | **151 files passed; 1,254 tests passed, 11 skipped, 0 failed** (332 s) |
| Full suite PostgreSQL 18 (`postgres:18-alpine`) | **151 files passed; 1,254 tests passed, 11 skipped, 0 failed** (298 s) |
| The 11 skips | the POSIX-only file-mode tests in `tests/unit/client-preflight.test.ts`, skipped by design on Windows; they passed on Linux Node 22 in 7.2c (31 tests) and **ran and passed in GitHub CI** on `e82956e` (run 52476591916: 151 files, 1,265 tests passed, 0 skipped; 1,254 + 11 = 1,265) |
| Script groups `backup-ops-scripts`, `deploy-config`, `host-preflight`, `release-pipeline` plus `client-preflight`, `csp`, `csp-html-check` (rerun on this tree) | 7 files, 75 tests passed, 11 skipped (the same 11) |
| ESLint (`npx eslint .`) | clean, exit 0 |
| Typecheck (`npm run typecheck`, and `npx tsc --noEmit` separately) | clean, tsc exit 0 |
| `drizzle-kit check` | "Everything's fine" |
| `npm run build` | succeeded (exit 0) |
| `npm audit --omit=dev` | 0 vulnerabilities |
| `bash -n` on all 11 `scripts/*.sh`; `node --check` on all 7 `scripts/*.mjs` | clean |
| Secret and unsafe-command scan of the added lines in `src`, `scripts`, `tests` | no hit for private keys, cloud keys or long hard-coded passwords; no `rm -rf` added (the earlier test-owned cleanup commands in `backup-restore-business-data.test.ts` are unchanged) |
| Test counts vs the earlier run (150 files / 1,248 tests) | +1 file (`csp-html-check.test.ts`) and +6 tests net: the new CSP-checker, smoke and 11 POSIX-only tests, offset by edits to existing tests |
**Not rerun (and why):** the production-mode smoke test of 7.2d and the Linux container runs of 7.2c were not repeated, because nothing in `src`, `scripts` or the tests they cover changed afterwards (the only later edits are in documents). No GitHub CI run exists for this tree. No browser check, no real host, no real HTTPS. **Git notes:** four changed files (`scripts/client-preflight.mjs`, `scripts/smoke-test.mjs`, `src/server/csp.ts`, `tests/unit/csp.test.ts`) draw the "LF will be replaced by CRLF" warning, as did six docs earlier; the line-ending behaviour of the commit was not examined.

### 7.3 Earlier uncommitted-tree evidence, TREE-1228 (from the readiness report)
Full suites PG16 and PG18 150 files / 1,248 tests; security groups 27 files / 218 tests; financial groups 24 files / 195 tests; install, failed upgrade, rollback, restart recovery, restore into the container stack with a second app container, `systemd-analyze verify`, `ops-check.sh` against a mock receiver (8 scenarios). All MOCK/CONTAINER.

### 7.4 Mock or environment-only (never counts as real-world proof)
Alert receiver (local mock on 127.0.0.1:3099); MSG91 and WhatsApp (injected mock `fetch`); backup and restore on the same machine; ssh off-server copy to a destination nothing listens on; systemd (static validation); Docker Desktop on Windows instead of Linux; synthetic data only.

### 7.5 Missing or expired
- **MISSING:** real Linux host rehearsal; real ssh off-server copy; systemd run and reboot persistence; real HTTPS certificate; low-disk alert on Linux; real SMS or WhatsApp delivery; external alert receiver and uptime checker; independent security test; accountant sign-off; 0033 result from Production and Staging; 0034 on a real client database; recovery-time measurement; incident drill; second-machine restore; upgrade between two tagged releases.
- **EXPIRED/STALE:** TREE-1228 test results for the 0034 test file (superseded by TREE-1229). **Everything in section 7.2 (full suites, lint, typecheck, audit, `bash -n`) is stale for the current tree since the RI-01/RI-02 edits (7.2b, targeted checks only).** It expires on any change to `src`, `db`, `tests`, scripts, Dockerfile, compose files or dependencies.
- **Not validating the working tree:** CI run 52257386945 and every earlier run.

---

## 8. Exact next execution plan

1. **Record the evidence.** In the readiness report, replace the "re-verification gap" paragraph with the TREE-1229 results (documentation only). Do not rerun anything for this.
2. **DONE 2026-12-29 (uncommitted):** RI-02 implemented; RI-01 steps 1 to 3 implemented (section 4). Targeted evidence in 7.2b.
3. **RI-01 enforcement is deferred under D1** (user confirmation of 2026-12-29): the strict policy stays report-only; do not enforce. Revisit only on a new, dated founder decision, after a clean report-only period and the unexercised UI flows listed under RI-01.
4. **RI-02 is verified on Linux locally** (7.2c); its first GitHub CI run passed (section 7.1, run 52476591916 on `e82956e`).
5. **DONE 2026-12-29 (section 7.2e): all green; the tree is commit-ready, nothing is committed.** Any further code change invalidates it. Original step: **Freeze implementation**, then run **one consolidated final verification**: ESLint, typecheck, `drizzle-kit check`, `npm audit --omit=dev`, `bash -n scripts/*.sh`, the four script groups, the full suite on PG16 and PG18. Docker must be healthy first. If Docker fails, stop and report; do not restart it automatically.
6. **With explicit user approval only:** stage specific files, commit, push, and wait for a green CI run on the new HEAD. Record the SHA and run id here.
7. **External prerequisites** (section 5.1) run in parallel with steps 5 and 6 because none depends on code. Actions that can start **today** (each is a founder or owner action, not engineering): decide D3, D5 (fund a test or sign a superseding waiver), D10, D11; send the 0033 request to the database owner (EP-04) and tell the founder to confirm whether that gate applies to a fresh-database client; engage an accountant (EP-05); answer the owner-only rows of B1 to B10 (EP-14); name a human reviewer for PR 5 (EP-01). Everything else needs a client, a server or a third party: host and backup (EP-02, EP-03), MSG91/DLT (EP-07), alert receiver (EP-08), install (EP-10).
8. **Deployment** only after every item of the final deployment gate in the readiness report (section 9) is true and D4 is written for the exact release tag. Not before. **Deployment today is not feasible** (section 5.3).
9. **Shortest path once a client and a server exist:** commit and CI green (step 6) → reviewer merges (EP-01) → real-host rehearsal incl. backup, systemd, HTTPS and two tagged releases (EP-02, EP-03) → client MSG91/DLT with one real delivery (EP-07) → alert receiver and uptime checker triggered once (EP-08) → accountant and independent-test (or superseding waiver) sign-offs (EP-05, EP-06) → install with fresh secrets and owner PIN, run `smoke-test.mjs` on the real HTTPS domain (EP-10) → client acceptance and D4 for the exact tag (EP-11).

---

## 9. AI agent operating instructions

1. Read this file first. Then read **only** the documents and code for the item you were assigned.
2. Treat everything in section 3 as closed. Reuse the evidence in section 7; do not recreate it.
3. Work in focused batches. Run targeted tests (`npx vitest run <path>`) for the code you touched; run the full suite once, at the end, after the freeze (section 8, step 5).
4. Do not expand scope. Do not turn an external prerequisite into a code task. Do not invent tasks; if something looks wrong, record it as a candidate defect with evidence and ask.
5. Do not scan or re-audit the repository. Do not read whole large files: grep for a heading, then read that range. Do not read `db/migrations/meta/*`, `.next/`, `package-lock.json`, `coverage/` or `test-results/` (blocked), and never read or print `.env*`.
6. **Never open, inspect, stage, revert or modify `.claude/launch.json`.** Never stage `.claude/skills/ui-ux-pro-max/` or `.env*`. Stage specific files only.
7. Do not stage, commit, push, merge, deploy, publish, change GitHub settings, touch a Production or Staging database, use real client data or real SMS, or use paid services without explicit approval from the user in chat. A background notification is not approval.
8. Never use a mock, a test or a document as proof of an external prerequisite. Never claim "production-ready"; the readiness report's three milestones and the section 9 gate decide that, and D4 is the founder's.
9. Do not regenerate this file. When something changes, edit only the affected row (status, evidence, date, commit or run id) and add a dated line to section 10.
10. If a document conflicts with this file or another document, apply the authority order at the top, and record the conflict as UNKNOWN until resolved from a specific file.
11. Migrations are forward-only. Money and stock rules in `CLAUDE.md` are non-negotiable.
12. If Docker stops answering, report the exact error and stop. Do not restart Docker Desktop yourself.

---

## 10. Current repository checkpoint (2026-12-29)

- **Branch:** `release/client-readiness-2026-12-25`
- **Closure commit:** `e82956e45e362cd48c40b9983ee7b98ccfd606e6` (28 files, pushed to origin 2026-12-29, CI success). One further local commit, which only records the CI result in this guide, follows it and is **not pushed** until approved. Parent `ac465bc9b124d3aa995ef3696460f33757c0e119`. PR 5 is an open, unmerged draft; the local `master` ref is stale, compare with `origin/master`.
- **Staged (before the closure commit, as originally written below):** nothing. The file lists below describe the tree **before** `e82956e` and are now committed, except `.claude/launch.json`, which remains modified, user-owned and excluded.
- **Modified, intended (8):** `docs/FINAL_CLIENT_READINESS_REPORT.md`, `docs/client-deployment.md`, `docs/deployment.md`, `docs/founder-decision-register.md`, `docs/linux-host-rehearsal-plan.md`, `docs/migration-0033-day-close-verification.md`, `scripts/deploy.sh` (one message), `scripts/ops-check.sh` (one message and keeping a 503 body).
- **Untracked, intended (10 before this guide):** `docs/accountant-signoff.md`, `docs/csp-investigation.md`, `docs/first-client-installation-runbook.md`, `docs/founder-decision-briefs.md`, `docs/integration-readiness.md`, `docs/migration-0033-owner-request.md`, `docs/monitoring-readiness.md`, `docs/security-test-scope.md`, `tests/db/backup-restore-business-data.test.ts`, `tests/db/migration-0034-business-data.test.ts`. **Plus this file**, `docs/PROJECT_CLOSURE_GUIDE.md`, once created.
- **Excluded, user-owned:** `.claude/launch.json` shows as modified. It has not been opened and must stay out of every commit.
- **Changed by the 2026-12-29 RI-01/RI-02 batch (all uncommitted):** modified `src/app/layout.tsx`, `src/server/csp.ts`, `scripts/client-preflight.mjs`, `scripts/smoke-test.mjs`, `tests/unit/csp.test.ts`, `tests/unit/client-preflight.test.ts`, `tests/unit/deploy-config.test.ts`; new `scripts/csp-html-check.mjs`, `tests/unit/csp-html-check.test.ts`. So the earlier statement "no `src` change in the uncommitted set" no longer holds, and the readiness report's "No application source changed" line (its section 4) is now out of date. No migration, schema or database was touched. `.next/` was rebuilt locally (git-ignored).
- **Known CI checkpoint:** run 52476591916, **success on `e82956e`** (pushed 2026-12-29, the closure commit; job "verify / Lint, types, schema and tests", 3m8s; 151 files, 1,265 tests passed, 0 skipped). Previous: run 52257386945, success on `ac465bc`. CI proves lint, types, schema and tests on Ubuntu only; it is not a host rehearsal and not an approval.
- **Line endings:** Git warns that LF will become CRLF in six modified docs. `docs/FINAL_CLIENT_READINESS_REPORT.md` shows 232 changed lines, which may include line-ending churn (not checked).
- **Restrictions in force:** no staging, committing, pushing, merging, deploying or publishing without the user's explicit approval. No migrations run and no environment changed. `docs/backup-recovery.md` was not updated (a past attempt was blocked by the safety check); its drill evidence lives in the runbook section 3 and in `docs/monitoring-readiness.md`.

### Change log of this guide
- 2026-12-30 (review remediation, uncommitted): PR 5 review findings M-1 to M-3 implemented. M-3: `deploy.sh` keeps the running image under an immutable tag and rollback refuses an identical image (`tests/unit/deploy-rollback.test.ts`). M-2: the business backup/restore test now compares triggers, indexes, constraints, sequences and migration history, writes as the app role after the restore, checks append-only protections and proves negative cases (PG16 and PG18). M-1: `scripts/ci-csp-smoke.sh` and `scripts/csp-live-check.mjs` run in `verify.yml` after `npm test` (local clean-copy run passed; a wrong hash failed it); **not yet run on GitHub**. Also: `tests/unit` 508 passed, 11 skipped (POSIX-only); ESLint, `tsc`, `bash -n` and `node --check` clean. Strict CSP remains report-only (D1); nothing is production approval. Remaining limitations are in the remediation report given to the user (L-1 to L-6 of the review are untouched).
- 2026-12-29 (CI result): GitHub Actions run 52476591916 on `e82956e` succeeded (3m8s; 151 files, 1,265 tests passed, 0 skipped; the 11 Linux-only preflight tests ran and passed). Updated RI-02 status, 5.3 code and test readiness, 7.1, 7.2e (skips line), section 8 step 4 and section 10. No code changed. Still not deployment-ready: PR 5 unreviewed and unmerged, external prerequisites EP-01 to EP-14 and decisions D3, D4, D5, D7 to D11 unchanged.
- 2026-12-29 (closure commit): `docs/FINAL_CLIENT_READINESS_REPORT.md` corrected (stale "no application source changed" and the 0034 re-verification gap replaced by the 7.2e evidence; L-4 marked fixed; git-state section updated). The intended commit holds **28** files (15 modified, 13 new), not 29: the earlier "29" was a counting error in a summary (15 + 13 = 28; `git status` showed 28). Line endings: the index and the working files are LF (`git ls-files --eol`: `i/lf w/lf`); the "LF will be replaced by CRLF" warnings come from `core.autocrlf=true` on this machine and do not change what is committed, so no line-ending conversion was done. Sections 7.2e and 10 describe the tree **before** the closure commit; after it, HEAD is that commit (see `git log`), `ac465bc` is its parent, and nothing is pushed.
- 2026-12-29 (final verification): section 7.2e added (full suites PG16 and PG18, script groups, lint, typecheck, schema, build, audit, syntax, secret scan: all passed); 5.3 test readiness and section 8 step 5 updated. No code changed in this batch. Current tree inventory: 15 modified and 14 untracked entries (this guide included), plus the excluded `.claude/launch.json`. Counts unchanged (33 inventory entries, 16 closed items, 14 external prerequisites). Not deployment-ready; commit-ready pending your approval.
- 2026-12-29 (blocker classification): section 5 gained EP-14 (business/legal confirmations B1 to B10 from `implementation-handoff.md` section 2.4, found missing from the original list; status UNKNOWN) and new subsections 5.1 (classification of all 14), 5.2 (smoke-test requirements and why the ops check rejects demo mode) and 5.3 (deployment feasibility); evidence 7.2d (production-mode local smoke, 10 checks passed with `SETUP_EXPECT=open`); section 8 steps 7 to 9. External prerequisites now **14** (13 original plus EP-14). Inventory (33) and closed items (16) unchanged. `docs/implementation-handoff.md` B2 says IGST columns exist but are unused, which supports (but does not settle) the IGST half of I-31; the supplier debit-note half stays UNKNOWN. Not deployment-ready.
- 2026-12-29 (verification batch): RI-02 Linux results and exit codes recorded (7.2c); RI-01 stays PARTIAL, enforcement deferred under D1 per the user; CSP checker confirmed against a real report-only page; real `smoke-test.mjs` run on a local synthetic demo install (9 checks passed, the demo-only ops check fails by design); new changed file `tests/unit/client-preflight.test.ts` (test titles only). Counts unchanged. Not deployment-ready.
- 2026-12-29 (implementation batch): RI-02 marked implemented, awaiting Linux CI for its POSIX tests; RI-01 marked PARTIAL (steps 1 to 3 done, enforcement waits for a founder decision and unmet prerequisites); sections 2 (I-16, I-17), 4, 7 (7.2b, 7.5), 8 and 10 updated; the wrong test-file name for RI-02 corrected. Counts unchanged: 33 inventory entries (13 V, 12 L, 1 P, 6 N, 1 U), 16 closed items, 13 external prerequisites. Not deployment-ready.
- 2026-12-29: created. Sources used: the readiness report, the decision register and briefs, `implementation-handoff.md` section 7, the first-client runbook, the integration, monitoring and security-scope documents, the Linux rehearsal plan (result record), the opening sections of the accountant sheet and the 0033 owner request, `launch-readiness.md`, `PRODUCTION_READINESS_GATE.md` lines 690-739, headings of `client-deployment.md`, and a grep of `spec-digest.md`.

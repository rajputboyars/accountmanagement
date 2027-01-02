# Nexora — Production Readiness Audit

> **Status update, 23 Dec 2026 (branch `feat/least-privilege-db-foundation`, last commit `910d8a9` plus uncommitted work).** The body below is the audit as written on 16 Dec 2026 and is kept unchanged as the record. Where this block and the body differ, this block is current. "Fixed in the repository" means the code, workflow or document changed and a targeted check passed on this branch; it does **not** mean it is live. **No Production, staging or GitHub/Vercel setting was changed.** Scope decision: **single-shop V1** (one deployment and database per shop).
>
> | Group | Findings |
> | --- | --- |
> | Fixed in the repository (not yet released) | F-005 (PR workflow `ci.yml` + shared `verify.yml`; release preflight), F-009 (Next.js 16.5.3; `shadcn` moved to devDependencies; `npm audit --omit=dev` = 0), F-011 and F-012 (uniform OTP responses; per-phone, per-IP and global DB-backed limits; tested), F-013 (owner-PIN step-up on sensitive actions, session list and revoke), F-022, F-024 (health compares the exact last migration, `unknown`/`ahead` are not healthy, shows the commit id), F-006 in part (structured error events with request id; CSP report events) |
> | Repository work done, external setup still required | F-017 and F-010 (least-privilege runtime, grants, fail-closed env and preflight script are done and rehearsed on a staging branch; the Production role, rotation, `APP_DATABASE_URL`, and the release are **not**), F-005 (GitHub `production` environment, secrets, `master` ruleset), F-006 (an uptime monitor and log drain), F-007 (backup tool exists and restore is local-only; a drill on this machine and off-site storage are owner tasks), F-008 (MSG91 account, DLT template, variables) |
> | Partially addressed | F-015 (CSP is **report-only**, not enforced, not browser-validated; see `docs/deployment.md` section 11) |
> | Deferred by scope decision | F-001, F-002, F-003, F-004, F-016, F-020, F-023 (multi-tenant SaaS and billing), F-018 (offline), F-028 (WhatsApp outbox cron), F-019 |
> | Not addressed in this pass | F-014 (import limits), F-021 (other stale docs), F-025 (CSRF test), F-026 (browser/E2E tests) |
>
> Remaining moderate advisories (11, development tooling only) are listed in `docs/deployment.md` section 12. Production readiness is **not** claimed: see `docs/deployment.md` section 8 for what must happen first, and the founder approvals it names.

**Audit date:** 16 Dec 2026 · **Branch audited:** `feat/purchase-quick-create` (12 commits ahead of `master`, PR #2 still draft) · **Mode:** audit only; no application code, configuration, database or Vercel/Neon setting was changed. The only file created is this report.

**How to read the evidence.** Every finding names the file or command it rests on. Statements are labelled **VERIFIED** (I ran it or read the code that proves it today), **DOC-ONLY** (a project document says so; I did not re-check) or **UNKNOWN / NOT VERIFIED**. Earlier audit reports and `docs/launch-readiness.md` were used as leads, not as proof; where they disagree with today's code or tooling, that is called out (F-021).

---

## 1. Executive Summary

Nexora is a **well-engineered single-shop billing, stock, dues and daily-closing application** for one Indian building-materials shop. Money and stock integrity is its strength: ledger/stock journals are append-only (database triggers), integer-paise arithmetic, idempotent writes, server-side recomputation of every price and tax, day locks, shop-scoped queries and a 106-file automated test suite aimed at those rules.

It is **not a commercial multi-customer SaaS yet**. The product the audit brief describes — "real businesses can register, onboard, use the platform and purchase subscriptions" — **does not exist in the code**:

- There is **no self-service registration**. First-time setup creates exactly one shop per server and is gated by a secret `SETUP_TOKEN` (`src/modules/settings/setup.ts`). The pilot plan is one Vercel project + one database per shop (`docs/pilot-checklist.md`).
- There is **no subscription, plan, trial, invoice-to-customer or payment-gateway code at all** (no Razorpay/Stripe/Cashfree dependency; no plan or subscription tables).
- There are **no Privacy Policy / Terms pages**, no consent capture, no data-export-on-exit or account-deletion flow.
- There is **no error tracking, alerting or uptime monitor configured**, **no CI pipeline** (`.github/` absent), and **restore of the managed database has never been drilled**.
- **Sign-in depends on SMS OTP**; the only real provider (MSG91) is coded but not configured, and the live site is a public demo that prints OTPs on screen.

**Verdict: NOT safe to launch publicly or to accept paying customers.** It **is** a credible base for a controlled, supervised pilot with one shop per installation once the open items in §14 (P0) are closed.

**Current operational hazard (needs a decision this week):** the production database is already migrated to 0033 (34 migrations) while the deployed code is `master` (25 migrations). Old code on the new schema is expected to fail on stock writes until PR #2 is merged and deployed. This is derived from reading the migrations and the code; it has **not** been tested on the live site (F-010).

**What the checks showed today (details in §11):** `tsc --noEmit` passes; ESLint 0 errors / 1 warning; all 921 automated tests (106 files) pass and the production build succeeds; `npm audit --omit=dev` reports **9 vulnerabilities (1 critical, 8 moderate)**, contradicting the "3 low" in `docs/launch-readiness.md`.

---

## 2. Existing Platform Overview

| Item | Fact | Evidence |
| --- | --- | --- |
| Product | Billing, pricing, stock, purchases, dues, cashbook, bank reconciliation, accountant reports, daily closing for one shop; Hindi / English / Hinglish UI | `CLAUDE.md`, `src/shared/i18n` |
| Size | ~49,900 lines in `src`, ~15,400 lines in `tests`, 57 pages, 4 route handlers, 20 server-action files, 17 modules, 34 migrations, ~70 tables | `find`/`wc` on repo |
| History | 61 commits, 25 Oct – 16 Nov 2026 (about 3 weeks of development) | `git log` |
| Tenancy model | Data model is multi-tenant-shaped (`shop_id` on tables; 87 module files reference it) but the product flow creates **one shop per server** | `setup.ts`, `docs/pilot-checklist.md` |
| Live state | `master` (commit b145490) on Vercel Hobby + Neon Free; public demo with sample data, `DEMO_MODE=true`; production DB at migration 0033 | session evidence; `docs/deployment.md` §7 |

## 3. Technology Stack and Architecture

Next.js 16.4.3 App Router (React 19, `cacheComponents`), TypeScript strict, Tailwind 4 + shadcn/ui, PostgreSQL 16 via Drizzle ORM (Neon in hosting), Zod 4, own phone-OTP sessions (Argon2id for owner PIN), Vitest + Testcontainers. Modules in `src/modules/<name>` own their tables; `src/shared/**` holds pure money/GST/pricing maths; services follow permission → Zod → transaction (+ idempotency) → audit row.

Architecture is sound and consistent with its stated rules. Strong points: transactional services, advisory locks for OTP/setup, documented lock order, DB timeouts (`lock_timeout` 3 s, `statement_timeout` 10 s; set per transaction on poolers), append-only triggers, split owner/app database roles in the design.

Weak points for a SaaS: single-shop assumptions (F-001, F-003), no database-level tenant isolation (F-016), no background-job infrastructure (a `pg-boss` job queue was planned in the handoff; only one cron-style route exists, F-028), no offline layer despite the spec (F-018).

---

## 4. Implemented Features and Modules

Status labels follow the brief. "Tests" means automated tests exist in `tests/`; their pass/fail result is in §11.

| Module / Area | Status | Evidence | Remaining Work | Priority |
| --- | --- | --- | --- | --- |
| Billing (invoices, orders, challans, returns, per-item discounts) | IMPLEMENTED BUT NOT VERIFIED (in this audit); tests exist | `src/modules/sales`, `tests/sales`, `tests/accounts` | Browser walk-through at launch; GST edge cases with an accountant | P1 |
| Pricing and price lists | IMPLEMENTED BUT NOT VERIFIED | `src/modules/pricing`, `tests/pricing` | — | P2 |
| Inventory, godowns, stock audit, not-selling ranking | IMPLEMENTED BUT NOT VERIFIED | `src/modules/inventory`, `tests/inventory` | Live write check after PR #2 deploy (F-010) | P0 |
| Purchasing (orders, receipts, returns, supplier payments) | IMPLEMENTED BUT NOT VERIFIED | `src/modules/purchasing`, `tests/purchasing` | — | P2 |
| Customers/suppliers, dues, ageing, statements | IMPLEMENTED BUT NOT VERIFIED | `src/modules/parties`, `ledger`, `payments` | — | P2 |
| Cashbook, drawer count, day close/reopen | IMPLEMENTED BUT NOT VERIFIED | `src/modules/cashbook`, `src/server/day-lock.ts` | — | P2 |
| Banking and reconciliation | IMPLEMENTED BUT NOT VERIFIED | `src/modules/banking`, `tests/banking` | — | P2 |
| Accounting foundation and accountant reports | IMPLEMENTED BUT NOT VERIFIED | `src/modules/accounting`, `tests/accounting` | CA review of reports | P1 |
| Reports, CSV exports, Needs-attention | IMPLEMENTED BUT NOT VERIFIED | `src/modules/reporting`, `tests/reports` | — | P2 |
| CSV import / onboarding checklist | IMPLEMENTED BUT NOT VERIFIED | `src/modules/imports`, `tests/imports` | Size/abuse limits (F-014) | P2 |
| Roles, permissions, staff limits, approvals | IMPLEMENTED BUT NOT VERIFIED | `src/shared/permissions.ts`, `tests/identity`, `tests/security` | — | P1 |
| Phone-OTP sign-in and sessions | IMPLEMENTED BUT NOT VERIFIED; real SMS **BLOCKED BY EXTERNAL DEPENDENCY** | `otp.ts`, `sessions.ts`, `otp-provider.ts` | MSG91 DLT template and account | P0 |
| First-run setup (one shop) | VERIFIED COMPLETE as designed (single shop) | `setup.ts` | Not a SaaS onboarding flow (F-001) | P0 |
| Audit log with secret redaction | IMPLEMENTED BUT NOT VERIFIED | `src/modules/audit/service.ts` | — | P3 |
| WhatsApp reminders (Meta Cloud API) | IMPLEMENTED BUT NOT VERIFIED; **BLOCKED BY EXTERNAL DEPENDENCY** (Meta account/templates) | `reminder-provider.ts`, `api/webhooks/whatsapp`, `api/jobs/whatsapp` | Scheduler not configured (F-028) | P2 |
| Notifications (in-app) | IMPLEMENTED BUT NOT VERIFIED | `tests/notifications` | — | P3 |
| Health endpoint | PARTIALLY IMPLEMENTED | `api/health/route.ts` | Cannot prove which DB or build is live (F-024) | P1 |
| Self-service registration / tenant provisioning | **NOT IMPLEMENTED** | `setup.ts` | F-001 | P0 |
| Subscriptions, plans, billing, payment gateway | **NOT IMPLEMENTED** | no gateway dependency; no plan tables | F-002 | P0 |
| Legal pages, consent, data export/deletion | **NOT IMPLEMENTED** | no privacy/terms files under `src` | F-004 | P0 |
| Super-admin / support console | **NOT IMPLEMENTED** | no such routes | F-023 | P1 |
| Email delivery | **NOT IMPLEMENTED** | no mail dependency | F-020 | P2 |
| Offline billing / PWA | **NOT IMPLEMENTED** (planned in handoff) | no service worker, IndexedDB or manifest in `src` | F-018 | P2 |
| GST filing, e-invoice, e-way bill | **NOT IMPLEMENTED** (declared out of V1) | `docs/launch-readiness.md` | F-019 | P3 |
| Error tracking and alerting | **NOT IMPLEMENTED** | only JSON stdout logging, `src/instrumentation.ts` | F-006 | P0 |
| CI/CD pipeline | **NOT IMPLEMENTED** | no `.github/` | F-005 | P1 |

---

## 5. Incomplete Features and Missing Requirements

Product requirements for the SaaS are not written anywhere in the repository (the specs describe the single-shop product only). The items below are what the stated objective implies; **the commercial model (price, plans, trial, who is the customer — shops vs. accountants) needs a product decision before building** (§15, Milestone 0).

1. Registration → verify phone → create business → guided onboarding.
2. Tenant lifecycle: trial, active, past-due, suspended, cancelled; read-only mode on non-payment; data export on exit.
3. Plans and limits (users, invoices, branches) and enforcement.
4. Payments: Indian gateway (Razorpay/Cashfree-class) with signed webhooks, GST invoices for Nexora's own subscription, refunds, dunning.
5. Operator tooling: tenant list, support impersonation with audit, usage and health per tenant.
6. Legal and compliance: Terms, Privacy Policy, DPDP Act consent/retention, data-processing details for Neon/Vercel/MSG91/Meta.

## 6. Bugs and Functional Issues

No failing automated test or type error was found in today's run (see §11). Functional issues found by reading code and configuration:

| ID | Issue | Severity |
| --- | --- | --- |
| F-010 | Deployed code and production schema are out of step (see §14) | High |
| F-011 | Rate-limit message reveals which phone numbers are registered (sign-in enumeration) | Medium |
| F-003 | Same phone in two shops makes sign-in fail with `MULTIPLE_ACCOUNTS` | High for SaaS |
| F-028 | WhatsApp outbox is never processed automatically (no cron configured) | Medium |
| F-024 | Health check passes with `count >= expected`; cannot show which DB it is connected to | Low |

---

## 7. Security Findings

Credentials and secrets were never read or printed in this audit (`.env*` untouched).

**Verified strengths:** opaque 256-bit session tokens stored as SHA-256 hashes; `__Host-` cookie, `httpOnly`, `secure`, `SameSite=Lax` in production (`src/server/auth.ts`); new session per sign-in, old one revoked; OTPs HMAC-hashed with a pepper, constant-time compare, 5-attempt lock, row-level `FOR UPDATE` against races, advisory lock per phone; 5 requests/hour and 30 s cooldown per phone; owner sessions 30 days, staff 12 h; deactivated users lose access immediately (the session join checks `is_active`); setup disabled unless `SETUP_TOKEN` is set; cron and webhook routes fail closed (secret / HMAC signature, `timingSafeEqual`); audit logger redacts secret-named fields; security headers (HSTS, X-Frame-Options DENY, nosniff, Referrer-Policy, Permissions-Policy) in `next.config.ts`; production refuses the console OTP provider; all 20 server-action files call a session/permission helper (checked by grep; per-action coverage inside each file is covered by `tests/identity` and `tests/security` but was not re-audited line by line).

| ID | Finding | Severity |
| --- | --- | --- |
| F-009 | `npm audit --omit=dev`: 9 vulnerabilities (1 critical, 8 moderate). Critical is `cross-spawn` (Windows-only command injection) reached through `shadcn`, a CLI wrongly listed as a **runtime dependency**; moderate `next@16.4.3` advisories (cache information disclosure across root params in `use cache`; fix available in 16.5.2, non-major). Exploitability against this app **not verified**; app uses `cacheComponents`. | High |
| F-011 | OTP request: unknown numbers return a generic success; known numbers return "Please wait N seconds" within 30 s and a rate-limit message after 5 requests (`otp.ts`). An attacker can distinguish registered numbers. | Medium |
| F-012 | Rate limiting is per phone only: no per-IP or global limit, no bot protection on `/login` or `/setup`. Allows targeted SMS bombing of a known staff number (5/h) and unthrottled enumeration attempts. | Medium |
| F-013 | OTP is the only factor and an owner session lasts 30 days with no visible device/session list. Owner PIN exists (`pin.ts`); where it is required was not audited end to end. SIM-swap risk is material for owner accounts that approve discounts and reversals. | Medium |
| F-015 | No `Content-Security-Policy` header; one inline script (`dangerouslySetInnerHTML` theme script in `layout.tsx`) is the only use found. No XSS sink beyond that was found by grep, but there is no second layer. | Medium |
| F-016 | No PostgreSQL row-level security (no RLS statements in migrations). Tenant isolation rests on every query filtering `shop_id`; isolation tests exist (`tests/identity/isolation.test.ts`, `tests/security/hardening.test.ts`). Acceptable for one shop per database; **not** acceptable as the only guard if many tenants share a database. | High (for shared-DB SaaS) |
| F-017 | Production database role: per `docs/deployment.md` the app should connect as restricted `nexora_app`; the earlier audit found the production environment likely connects as the schema owner and the `nexora_app` role is not created there. Append-only **triggers** still protect journals, but least privilege is not in place. | High |
| F-014 | CSV import and uploads: size limits and row caps not re-verified; a hostile or huge file could hit the 10 s statement timeout or memory. | Low |
| F-025 | CSRF: relies on `SameSite=Lax` plus Next.js server-action Origin checks; not independently tested. | UNKNOWN |

## 8. UI/UX Findings

**Not re-verified in this audit.** No browser walk-through was run for this report (no dev server was running; the brief forbids changing the application, and I preferred not to start one against a shared database). Claims below are from code inspection or project docs.

- Loading and error states: a single `(app)/loading.tsx` and `(app)/error.tsx` exist for the whole app group; per-screen skeletons were not found (`find` shows no other `loading.tsx`). **Partial.**
- Accessibility: 364 `aria-` attributes in components; a visible-label rule is in the project skill; no automated accessibility test (axe/Lighthouse) exists. **UNKNOWN.**
- Responsiveness at 1440/1024/390 and light/dark: DOC-ONLY (`docs/launch-readiness.md`: walkthroughs at 375 px on local databases).
- Onboarding: checklist, CSV import and sample guidance exist for a **shop that already exists**; a prospective customer cannot reach any of it without a developer creating the installation (F-001). This is the largest adoption friction.
- Money inputs, Hindi/Hinglish text and guided help are strong differentiators and well covered by unit tests (`tests/unit/i18n-*`).
- No pricing page, marketing site, signup, trial banner or in-app billing screen exists.

## 9. Performance and Scalability Findings

- Single Postgres per shop, pool max 10 per process (configurable), timeouts enforced; adequate for one shop. **No load or concurrency testing at scale was done** (UNKNOWN).
- Neon Free: compute sleeps when idle (slow first request) and has a 100 compute-hour/month allowance — unsuitable for paying customers (F-007).
- One Vercel project + one database per customer (the current pilot model) multiplies deploys, migrations, secrets and backups per customer; migrations run during each production build with no advisory lock, so concurrent deploys must be avoided. This does not scale past a handful of customers (F-001).
- Indexes: present on main tables (about 55 `index()` declarations in module schemas); report queries were not profiled with realistic volumes (UNKNOWN). Reports use bounded date ranges (`src/shared/report-range.ts`); list pagination was not audited.

---

## 10. Infrastructure and Deployment Readiness

| Area | State | Verified? |
| --- | --- | --- |
| Hosting | Vercel Hobby (terms restrict commercial use), region `sin1` | Plan not verified from here; Hobby terms DOC-ONLY |
| Database | Neon Free, Singapore; production branch `main`, staging branch `nexora-staging` (schema-only) | Verified via dashboard in this session |
| Domain / HTTPS | `*.vercel.app` only; no custom domain; HSTS set in production | Header DOC-ONLY (earlier `curl`) |
| Env/secrets | Production-only DB variables after the Neon integration scope change (done this session); `DATABASE_MIGRATION_URL` not set anywhere; Preview has no DB variables yet | Verified in dashboard |
| Migrations | `scripts/migrate-on-deploy.mjs` runs only for `VERCEL_ENV=production` (or `MIGRATE_ON_BUILD`); forward-only; stops the build on failure; production 0025–0033 applied and audited (34/34, 0 mismatches) | Verified |
| Backups / restore | Neon Free has a short restore window; no off-site dump; **no restore drill on the managed database**; owner accepted the risk for the pilot | NOT VERIFIED (F-007) |
| Monitoring / alerting | None configured; JSON logs only; no uptime monitor; no log drain | F-006 |
| Cron/jobs | `vercel.json` has no `crons`; WhatsApp outbox route exists but nothing calls it | F-028 |
| CI/CD | None; releases are Vercel Git deployments; checks are run by hand | F-005 |
| Rollback | Vercel rollback never exercised; because schema is already ahead, rollback of app code is **not** a safe recovery now | F-010 |
| Email/SMS | SMS: MSG91 coded, not configured; email: none | F-008, F-020 |
| Payments | none | F-002 |

---

## 11. Testing and Verification Results

| Check | Command | Result |
| --- | --- | --- |
| Type check | `npm run typecheck` | **Passed**, no errors |
| Lint | `npm run lint` | **Passed**, 0 errors, 1 warning (unused `Session` in `tests/banking/settlement-closed-day.test.ts:33`) |
| Unit + integration tests | `npm test` (Vitest + Testcontainers, Docker running) | **Passed: 106 of 106 files, 921 of 921 tests** (147 s) |
| Production build | `npx next build` | **Passed** (all routes compiled; `npx next build` used, not `build:deploy`, so no migration ran) |
| Dependency audit | `npm audit --omit=dev` | **9 vulnerabilities: 1 critical, 8 moderate** (F-009) |
| Browser / E2E / accessibility / load / penetration tests | — | **Not performed.** No E2E framework exists in the repo (F-026). |
| Live-site write test (stock receipt, bill) | — | **Not performed** (outside audit scope; planned after PR #2 deploy) |

Test suite shape: 106 test files; ~15,400 lines; heavy on money, stock, tenancy, OTP/session, migrations, i18n. No tests cover signup, subscriptions or payments (they do not exist).

---

## 12. Technical Debt

- `shadcn` (CLI) and the package named `cn` are in `dependencies`; the CLI belongs in `devDependencies` (F-009). Verify the `cn` import path is the intended one.
- Stale documentation: `.env.example` still says MSG91 is "not implemented yet" (it is); `docs/launch-readiness.md` (28 Oct) predates 14 migrations and states "3 low advisories", "20 migrations", "no purchase returns" (F-021).
- `tsconfig.tsbuildinfo` is committed-looking in the repo root (check `.gitignore`).
- Handoff-planned components absent: offline client (Dexie), job queue (pg-boss), device number blocks table exists but no client uses it.
- Local leftovers from release work (`.next/master-sim`, `prodsim` DB in the throwaway container) are intentionally untouched.

## 13. External Dependencies and Unverified Integrations

| Dependency | Status |
| --- | --- |
| MSG91 (OTP SMS, DLT template/sender registration) | Code present; account/template **not configured**; delivery rates **NOT VERIFIED** |
| Meta WhatsApp Cloud API | Code present; **not configured**; webhook never exercised against Meta |
| Payment gateway | None |
| Email provider | None |
| Neon (database, PITR/backups, plan) | In use; restore **not verified**; Free plan limits |
| Vercel (hosting, plan, cron, log drain) | In use on Hobby; commercial-use terms **not verified** |
| Error tracker, uptime monitor | None |
| GST portal / e-invoice / e-way bill | Out of scope for V1 |
| Legal: DPDP Act, GST invoicing for Nexora's own fees | Not addressed |

---

## 14. Findings Register and Production Launch Blockers

Severity scale per the brief. "Blocker" = must be closed before accepting paying customers.

| ID | Category | Description | Severity | Evidence | Business impact | Recommended resolution | Dependencies |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **F-001** | Product / Architecture | No tenant onboarding: setup creates exactly one shop per server; one deployment+DB per customer | **Critical** (blocker) | `setup.ts` (`SETUP_COMPLETE` conflict, advisory lock); `docs/pilot-checklist.md` | Cannot sign up customers without a developer; ops cost grows linearly | Decide tenancy model (shared DB with `shop_id`, or provisioned DB per tenant); build signup → phone verify → create shop (reuse `runFirstTimeSetup` body) → onboarding | Product decision, F-003, F-016 |
| **F-002** | Billing | No subscription, plans, trials, payment gateway, webhooks or Nexora invoices | **Critical** (blocker) | no gateway in `package.json`; no plan tables | No revenue; no way to suspend non-payers | Choose gateway; plan/subscription tables; signed webhook handler; entitlement checks; tenant status | F-001, legal (F-004) |
| **F-004** | Legal / Compliance | No Terms, Privacy Policy, consent, retention or deletion/export flow | **High** (blocker) | no files named privacy/terms under `src` | Unlawful to collect customers' business and staff personal data under DPDP; gateway KYC needs these pages | Draft with counsel; add pages + acceptance at signup; export and delete flows | none |
| **F-006** | Operations | No error tracking, alerting, uptime monitor or log drain | **High** (blocker) | `src/instrumentation.ts` logs only; `docs/launch-readiness.md` "Not set up" | Outages found by customers; no on-call signal | Uptime monitor on `/api/health`; error tracker or log drain with alert rules; on-call owner | none |
| **F-007** | Data protection | Backups on Neon Free; restore never drilled on managed DB; restored DB never run with the app | **High** (blocker) | `docs/deployment.md` §4; owner accepted the risk | Data loss = loss of a customer's books | Paid Neon plan with PITR, nightly off-site dump, one full restore drill that boots the app | spend |
| **F-008** | Auth / External | Real SMS provider not configured; live site is the public demo with OTP on screen | **High** (blocker) | `otp-provider.ts`; `env.ts` demo rules | No real user can sign in securely | MSG91 account, DLT template, test delivery; remove `DEMO_*` before real data | external lead time |
| **F-017** | Security | Production likely connects as schema owner; no `nexora_app` role there | **High** (blocker for real data) | `docs/deployment.md`, earlier read-only inspection | Application bug could alter/delete data beyond intended privileges | Create role, use pooled app URL as `nexora_app`, owner URL only for migrations | Neon access |
| **F-010** | Release | Production schema at 0033 while code is master (25 migrations) | **High** | migrations 0029–0033 change `godown_id` NOT NULL/PK; `health` uses `>=`; live write **not tested** | Stock writes on the live demo likely failing until deploy | Merge PR #2 after Preview cleanup; verify commit via `/api/health`; test one bill + one stock receipt; rerun 7-check audit | approval |
| **F-009** | Dependencies | 9 advisories incl. critical `cross-spawn` (via runtime-listed `shadcn`) and Next.js 16.4.3 advisories | **High** | `npm audit --omit=dev` | Supply-chain exposure; Next advisory touches caching features this app enables | Move `shadcn` to devDependencies; upgrade Next to ≥16.5.2 with full test + build; re-audit | tests |
| **F-003** | Auth | Login resolves user by phone only; two shops with the same phone → `MULTIPLE_ACCOUNTS` | **High** (SaaS) | `otp.ts` `signInWithCode`; unique index `(shop_id, phone)` only | An owner/accountant in more than one business cannot sign in | Tenant picker after OTP, or global unique phone with membership table | F-001 |
| **F-016** | Security | No RLS; isolation by query filters only | **High** (shared DB) | no RLS in migrations; 87 files filter `shop_id` | One missed filter leaks another tenant's books | Keep DB-per-tenant, or add RLS with `SET LOCAL app.shop_id` + tests | F-001 |
| **F-005** | Delivery | No CI; checks run by hand; Preview isolation was misconfigured until this session | **High** | no `.github/` | Regressions reach production; no gate on migrations | GitHub Actions: typecheck, lint, tests (with Postgres service), build, `db:check`, audit; protect `master` | none |
| **F-023** | Operations | No super-admin console, tenant metrics, support impersonation | **High** | no such routes | Cannot support or bill customers at scale | Minimal internal admin with audit | F-001 |
| **F-011** | Security | Sign-in enumeration through rate-limit messages | Medium | `otp.ts` lines for cooldown/limit | Reveals customer staff numbers | Return identical response/timing for known and unknown numbers; count unknown numbers too | none |
| **F-012** | Security | Per-phone limits only; no IP/global limits | Medium | `otp.ts` | SMS-bombing, cost abuse | Edge rate limiting (Vercel Firewall / Upstash), global OTP budget, bot challenge | none |
| **F-013** | Security | OTP-only owner auth, 30-day sessions, no device list | Medium | `sessions.ts` | Account takeover by SIM swap | Owner PIN on sign-in from new device; session list/revoke; shorter owner TTL | none |
| **F-015** | Security | No Content-Security-Policy | Medium | `next.config.ts` | No second line of defence vs XSS | Nonce-based CSP in report-only first | none |
| **F-028** | Operations | No cron for WhatsApp outbox | Medium | `vercel.json` has no `crons` | Queued reminders never send once a provider is set | Add cron (or external scheduler) with `CRON_SECRET` | WhatsApp provider |
| **F-018** | Product | No offline mode though spec expects it | Medium | no service worker/IndexedDB in `src` | Counter stops when internet drops | Decide with pilot feedback; minimal "retry/queue bill" first | pilot data |
| **F-026** | Quality | No E2E/browser, accessibility, load tests | Medium | repo has none | Unknown regression risk in UI paths | Playwright smoke for sign-in, bill, receipt, close day; axe checks | CI |
| **F-020** | Product | No email channel (no receipts, invoices, notices) | Medium | no mail dependency | Weak customer communication and billing receipts | Transactional email provider for subscription mail | F-002 |
| **F-019** | Product | No GSTR exports, e-invoice, e-way bill | Low–Medium | `launch-readiness.md` | Accountants still re-key data | Prioritise after paying-customer feedback | none |
| **F-024** | Operations | Health check cannot prove DB identity/build | Low | `api/health/route.ts` | False comfort in releases | Return migration hash and a non-secret DB fingerprint; compare to the journal | none |
| **F-014** | Security | Import size limits not re-verified | Low | `src/modules/imports` | Memory/timeout abuse | Enforce max file size and row count server-side | none |
| **F-021** | Documentation | Stale statements in docs/`.env.example` | Low | see §12 | Wrong decisions from old docs | Refresh docs | none |
| **F-022** | Quality | 1 lint warning | Low | `settlement-closed-day.test.ts:33` | none | Remove unused import | none |
| **F-025** | Security | CSRF protections not independently tested | UNKNOWN | — | — | Add a cross-origin server-action test | none |

### Launch blockers (must all be closed)

F-001, F-002, F-004, F-006, F-007, F-008, F-017, F-010 (immediate), F-009, F-003 and F-016 (depending on tenancy model), F-005.

---

## 15. Prioritized Remediation and Execution Roadmap

Each task lists: **problem · solution · modules · dependencies · acceptance criteria · verification.** Nothing here has been started.

### P0 — Critical blockers

| ID | Task |
| --- | --- |
| **P0-0** | **Decide the commercial model and tenancy.** *Problem:* no written SaaS requirements. *Solution:* one-page decision: customer type, plans/price, trial, shared DB vs DB per tenant, data residency. *Modules:* none. *Dependencies:* owner. *Acceptance:* signed-off document; F-001/F-003/F-016 path chosen. *Verification:* review. |
| **P0-1** | **Close the release gap (F-010).** *Problem:* schema ahead of deployed code. *Solution:* delete stale Preview deployments → mark PR #2 ready → merge → deploy. *Modules:* release. *Dependencies:* approval. *Acceptance:* `/api/health` shows the new commit (not b145490); one demo bill and one stock receipt succeed; 7-check production audit passes. *Verification:* manual calls + `prod-full-audit` read-only script. |
| **P0-2** | **Dependency fixes (F-009).** *Solution:* move `shadcn` to devDependencies, upgrade Next to ≥16.5.2, re-run tests/build/audit. *Acceptance:* `npm audit --omit=dev` shows 0 critical/high; CI green. *Verification:* audit + full test + build. |
| **P0-3** | **Production data-protection set-up (F-007, F-017).** *Solution:* paid Neon plan with PITR; create `nexora_app`; Production-only `DATABASE_MIGRATION_URL`; nightly off-site dump; restore drill that boots the app on the restored DB. *Acceptance:* drill report with row counts, integrity queries = 0, app health OK on restored DB. *Verification:* documented drill. |
| **P0-4** | **Real sign-in (F-008).** *Solution:* MSG91 account + DLT template; production env without `DEMO_*`; test on 3 carriers. *Acceptance:* OTP delivered < 30 s; demo seed removed from real data store. *Verification:* live test numbers. |
| **P0-5** | **Monitoring (F-006).** *Solution:* uptime monitor on `/api/health` (2-failure alert), error tracker or log drain with alert rules, named on-call. *Acceptance:* a forced failure raises an alert within 5 min. *Verification:* controlled test in staging. |
| **P0-6** | **Tenant onboarding (F-001, F-003).** *Solution:* signup + phone OTP + create business (extract the transaction in `runFirstTimeSetup`), tenant picker or global phone identity, remove `SETUP_TOKEN` dependence for customers. *Acceptance:* a new business registers and reaches an empty dashboard with no developer action; two tenants with overlapping staff phone can sign in; isolation tests pass for N tenants. *Verification:* new integration + E2E tests. |
| **P0-7** | **Subscriptions and payments (F-002).** *Solution:* plans, trial, subscription state machine, gateway checkout, signed webhooks (idempotent), GST invoice for Nexora fees, suspend/read-only on lapse, export on cancel. *Acceptance:* test-mode payment activates a plan; failed payment suspends after grace; webhook replay is harmless. *Verification:* gateway sandbox + tests. |
| **P0-8** | **Legal and consent (F-004).** *Solution:* Terms, Privacy Policy, consent at signup, retention, delete/export. *Acceptance:* pages live and linked from signup; export and deletion tested. *Verification:* counsel review + test. |

### P1 — High priority for a reliable commercial launch

| ID | Task |
| --- | --- |
| P1-1 | **CI pipeline (F-005):** GitHub Actions with Postgres service: typecheck, lint, tests, build, `db:check`, `npm audit`; branch protection. *Acceptance:* red CI blocks merge. |
| P1-2 | **Tenant isolation hardening (F-016):** RLS or enforced DB-per-tenant, plus an automated "every table has `shop_id` filter" test. |
| P1-3 | **Support/admin console (F-023):** tenant list, status, usage, audited impersonation. |
| P1-4 | **Auth hardening (F-011/012/013/015):** uniform OTP responses, edge rate limits, owner device approval and session list, CSP in report-only then enforce. *Verification:* abuse tests. |
| P1-5 | **Health v2 (F-024)** and rollback rehearsal on a staging copy; documented rollback that accounts for schema. |
| P1-6 | **E2E smoke suite (F-026)** for sign-in, bill, receipt, purchase, day close at 390 and 1440 px, plus axe checks. |
| P1-7 | **Accountant review** of GST, ledger and accountant reports against real sample books. |

### P2 — Important, before or shortly after launch

P2-1 Email provider for receipts/billing mail (F-020) · P2-2 WhatsApp provider, cron and webhook verification (F-028) · P2-3 Import limits (F-014) · P2-4 Offline resilience decision (F-018) · P2-5 Load test with a realistic year of data and index review · P2-6 Doc refresh (F-021) · P2-7 Lint warning (F-022) · P2-8 CSRF test (F-025).

### P3 — Future

GSTR exports, e-invoice and e-way bill (F-019) · multi-branch · accountant portal · shop logo/file storage · mobile app/PWA install.

---

## 16. Concise Summary

1. **Built:** a deep single-shop business OS — billing, stock, purchases, dues, cashbook, bank reconciliation, accountant reports, roles/approvals, audit log, Hindi/English/Hinglish UI, CSV import, health check, release and migration tooling.
2. **Genuinely working (evidence):** type check and lint pass; 921 automated tests pass, including money, stock, isolation and OTP suites, and the production build succeeds; production database migrated and audited at 34/34 migrations. Browser behaviour, live writes and real SMS were **not** re-verified here.
3. **Incomplete:** registration, subscriptions/payments, legal pages, support console, email, offline, CI, monitoring, restore drill.
4. **Most serious blockers:** F-001 (no tenant onboarding), F-002 (no billing), F-004 (no legal/consent), F-006/F-007 (no monitoring or proven restore), F-008/F-017 (no real SMS; production DB role), F-010 (code and schema out of step), F-009 (dependency advisories).
5. **Task list:** 9 P0, 7 P1, 8 P2, 5 P3 groups (§15).
6. **Safe to launch and take payments now?** **No.** A supervised single-shop pilot is reasonable after P0-1 to P0-5 and P0-3's restore drill.
7. **First milestone:** *M0 — "Safe pilot baseline"*: P0-1 (merge and verify PR #2), P0-2 (dependencies), P0-3 (backups, restore drill, `nexora_app` role), P0-4 (real SMS), P0-5 (monitoring), P1-1 (CI). Product decision P0-0 runs in parallel. Then *M1 — "Multi-tenant core"* (P0-6, P1-2, P1-3), then *M2 — "Paid launch"* (P0-7, P0-8).

*Approval requested before any implementation work starts.*

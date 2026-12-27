# Production readiness gate (Single-shop V1)

Updated 23 Dec 2026. Branch `feat/least-privilege-db-foundation`, PR #4 (open, **not merged**). **Verdict: B. NOT READY — specific blockers remain.** Statuses: READY, BLOCKED, UNVERIFIED, DEFERRED, NOT REQUIRED FOR SINGLE-SHOP V1. The procedure is `docs/deployment.md` section 8; the read-only checker is `scripts/prod-preflight.mjs`.

## What was verified from this session (metadata only, no values read)

| Area | Result |
| --- | --- |
| GitHub `production` environment | Exists; one required reviewer; deployment branches limited to `master` |
| GitHub environment secrets | `VERCEL_ORG_ID` only. **Missing:** `DATABASE_MIGRATION_URL`, `VERCEL_TOKEN`, `VERCEL_PROJECT_ID` |
| GitHub repository variables | `PRODUCTION_URL`, `PRODUCTION_DB_ENDPOINT` set |
| `master` ruleset | Active: no deletion, no force push, pull request required (0 approvals, because the sole maintainer cannot approve their own PR; the environment reviewer is the second control), conversations resolved, check `verify / Lint, types, schema and tests` required and up to date |
| PR CI | Green on PR #4 (Linux runner); required by the `master` ruleset |
| Vercel | The connector lists the team and **no projects**; the project exists (preview checks link to it) but its settings cannot be read or changed here |
| Neon | No Neon CLI, token or console API access in this session; nothing read or changed |
| Live demo (public GET) | Older build, demo mode with on-screen codes, health ok |

## Checklist

| # | Item | Status | Detail |
| --- | --- | --- | --- |
| 1 | Repository changes and PR #4 | READY | Committed and pushed; `.claude/launch.json` excluded; not merged. PR CI is **green on GitHub's Linux runner** (`npm ci`, lint, typecheck with `next typegen`, `db:check`, 114 files and 1040 tests, production audit). Three CI-only defects were fixed on the way: the lockfile lacked Linux optional packages (also on `master`), `typecheck` needed generated route types on a clean checkout, and test cleanup used a forced `DROP DATABASE` that raced pool shutdown |
| 2 | GitHub environment and branch protection | BLOCKED | Environment, reviewer, branch policy, variables and ruleset are in place. Three secrets cannot be created until their values exist: the migration URL needs the rotated owner credential, the token and project id need Vercel access |
| 3 | Neon credential rotation | BLOCKED | Not performed. No Neon API access here, and a reset now would take the live demo down: its running (old) build reads the owner connection that the reset invalidates, and the replacement build cannot be deployed until the separate release approval. Needs the founder to choose the maintenance window (see actions) |
| 4 | Production `nexora_app` role and grants | BLOCKED | Not created (no Neon access). Rehearsed on staging only. The role can be created ahead of the rotation without breaking anything |
| 5 | Vercel runtime configuration | UNVERIFIED | Project not visible to the connector; `APP_DATABASE_URL` and the demo variables cannot be set or read here |
| 6 | Demo / commercial separation | READY (code) / UNVERIFIED (Production settings) | Code: `console` refused in production, `demo` needs `DEMO_MODE=true` and the sender re-checks it, `msg91` needs its settings, or the server does not start. Production environment values not inspected |
| 7 | MSG91 and DLT | BLOCKED | Needs the founder's MSG91 account, DLT entity, sender id and an approved OTP template; none exist in this repository or session |
| 8 | Monitoring and logging | BLOCKED | No uptime monitor, alert destination or log drain exists. Repo side ready: `/api/health` (200/503, commit id), structured error lines without secrets |
| 9 | Backup and restore readiness | READY (drill on dummy data) / BLOCKED (real Production backup) | 2026-12-23: `scripts/prod-backup.mjs --rehearse` ran on this machine against a throwaway local PostgreSQL 18.7 holding the real migrations (34) and the synthetic sample shop. Result VERIFIED: 71 tables fingerprinted, snapshot-consistent `pg_dump -Fc` streamed into GPG AES-256 (45 KB, no plaintext file), restored into a second throwaway server, and the restore matched rows, sequences, full schema, owners and grants; party balances matched the ledger, stock matched movements, every journal balanced, append-only triggers refused updates and deletes. Temporary servers and files were removed. Not done on purpose: no Production backup of dummy data. A real encrypted Production backup (founder, with the passphrase kept safe) is still mandatory before the credential rotation and before real customer data |
| 10 | Staging accounting reconciliation | UNVERIFIED (hosted staging) / READY (automated, real PostgreSQL) | No Neon staging access in this session, so no hosted rehearsal was run. The scenarios are exercised by the integration suites on real PostgreSQL 16 and 18 (1040 tests each): invoices and cancellation with owner PIN, purchases and goods receipts, customer receipts, supplier payments, sales returns, purchase returns, stock adjustments, cashbook, party balances = ledger, stock = movements, balanced journals, audit rows, idempotent repeats and reversals (for example `tests/accounting/workflows.test.ts`, `tests/reports/accounting-audit.test.ts`, `tests/cashbook/cash-reliability.test.ts`). No defect was found, so no code change |
| 11 | CSP and other security items | READY / DEFERRED | CSP is **report-only**; enforcement DEFERRED (unsafe under `cacheComponents`: 14 of 23 shell scripts lack a nonce; options in `docs/deployment.md` section 11). Import limits: enforced server-side, 900 KB and 2,000 rows. CSRF: Next.js same-origin check on server actions, session cookie `httpOnly`, `sameSite=lax`, `secure` in production. OTP enumeration and timing closed. Release secret isolation tested | **[SUPERSEDED by Prompt 5 section C: an origin-allowlist CSP is now enforced; the strict nonce policy is still report-only]**
| 12 | Production preflight | BLOCKED | Cannot pass until items 3 to 5 exist (no role, old credential not yet proven rejected) |
| 13 | PR #4 merge approval | BLOCKED | Separate final approval required; not given |
| 14 | First deployment approval | BLOCKED | Separate final approval required; not given. The release workflow also cannot pass its preflight until the three missing secrets exist |

Not required for Single-shop V1 / deferred: multi-tenant, subscriptions and billing, offline mode, WhatsApp outbox automation.

## Tests (unchanged code since these runs)
PostgreSQL 16 and 18 full suites: 114 files, 1040 tests each, 0 failed, 0 skipped. Lint, typecheck, `db:check`, `npm audit --omit=dev` (0), full audit (11 moderate, dev tooling only), production build (65 pages). The PR CI repeats lint, typecheck, `db:check`, tests and the audit on GitHub's runner.

## Founder actions, in execution order
1. Give the assistant access, or do these yourself in the Neon console: create the Production `nexora_app` role, then run `npm run db:grants` with the owner connection (no outage; nothing uses the role yet).
2. Open the Vercel project and add Production `APP_DATABASE_URL` (the pooled `nexora_app` string, sensitive). Share the project with the connector if you want it inspected.
3. Choose the rotation window and accept that the live demo is offline from the Neon password reset until the release is deployed (alternatively accept leaving the owner credential until release day). Then reset the Production owner password and every staging branch's.
4. Add the GitHub `production` environment secrets: `DATABASE_MIGRATION_URL` (new direct owner string), `VERCEL_TOKEN`, `VERCEL_PROJECT_ID`.
5. Set up the uptime monitor (alert destination) and a log drain.
6. Commercial SMS: MSG91 account, DLT entity, sender and approved template; set `SMS_PROVIDER=msg91`, `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID`, `MSG91_OTP_VARIABLE`; remove `DEMO_MODE`.
7. Take one real encrypted Production backup with the script on your machine and keep the passphrase safe (the drill on dummy data passed on 2026-12-23).
8. Run `node scripts/prod-preflight.mjs` (settings in the environment, including the old credential in `PREFLIGHT_REVOKED_URL`); every check must pass.
9. Separate approvals: merge PR #4, then approve the `production` environment run. Afterwards remove the owner `DATABASE_URL` and `DATABASE_URL_UNPOOLED` from Vercel.

## Closure pass of 2026-12-23: what could and could not be done here
- **Merge starts a Production release.** `release.yml` runs on `push` to `master` (and manual dispatch): verify, then migrate, deploy and smoke test behind the `production` environment reviewer. Merging PR #4 is therefore the first Production release and must wait for every item above.
- **No access in this session** to Neon (no API key or CLI), Vercel (the connector sees the team but no projects) or MSG91. Free staging databases, Vercel preview variables, uptime monitor, log drain, MSG91 sandbox and Production role or secret creation were therefore not performed and are not claimed. Nothing was put into a Production secret as a placeholder.
- **Free-tier notes (to verify at signup, not assumed):** Vercel Hobby is restricted to non-commercial use, so it can host the public demo but not commercial Production (use Pro); Neon Free suits an isolated staging project; MSG91 needs a DLT-approved sender and template before any commercial OTP.
- **Verdict B, not ready:** blockers are items 2 to 5, 7, 8, 12 to 14 above.

## Provider inspection of 2026-12-24 (read-only except where stated)
Method: the user's signed-in Chrome (Neon console, Vercel dashboard). No secret was read, copied or entered. The built-in browser was not signed in to Neon.

**Staging (Neon `neon-copper-candle`, branch `nexora-staging`, schema-only, created 2026-11-17; Production is the `main` branch of the same project):**
- Existing, not created today. One read-only SQL query (the editor woke the archived branch; Neon Free suspends it again) showed: migrations applied 34; 1 shop and 8 products (synthetic sample data).
- `nexora_app`: not superuser, no createrole, createdb, bypassrls or replication; owns 0 public objects; no UPDATE or DELETE on `audit_log`, no DELETE on `journals`, no CREATE on schema `public` or on the database. `neondb_owner` is the separate migration/owner role.
- Not done: staging connection strings were not extracted, so no app-level staging smoke test ran and no Vercel Preview `APP_DATABASE_URL` was set. Entering a database password into Vercel is a credential entry the founder must do. The accounting and workflow checks remain the automated PostgreSQL 16 and 18 suites.

**Vercel (project `accountmanagement`, team plan shown as Hobby):**
- All 22 project variables are scoped to Production only (database vars from the Neon integration including `DATABASE_URL`, `DATABASE_URL_UNPOOLED` and the password variables, plus `DEMO_MODE`, `DEMO_SEED`, `SMS_PROVIDER`, `OTP_PEPPER`). **None** is scoped to Preview or Development, so Preview deployments cannot read Production credentials; they also have no database yet. There is **no `APP_DATABASE_URL`** in Production yet (release blocker). Nothing was changed.
- Plan/terms: the team is on **Hobby**, which Vercel positions for personal, non-commercial use (not confirmed from the docs search this session; check the current terms). Treat the current deployment as the public demo, not commercial Production.

**Production database (read-only):** the `main` branch has only the `neondb_owner` role, so **`nexora_app` does not exist**. The Neon project is on the **Free plan** (Singapore, PostgreSQL 18, 6-hour history retention): confirm Free is acceptable for a commercial shop's data, or upgrade by the founder's choice. The live demo `/api/health` reports ok, current migrations, build `13114c3921a9` (not PR #4).

**GitHub Production environment:** variables `PRODUCTION_URL`, `PRODUCTION_DB_ENDPOINT` and secret `VERCEL_ORG_ID` present; `DATABASE_MIGRATION_URL`, `VERCEL_TOKEN`, `VERCEL_PROJECT_ID` still missing.

**Monitoring and SMS:** no monitor created (no authorized account or verified alert destination). Free option compatible with this deployment: a scheduled GitHub Actions or third-party free monitor hitting `/api/health`; not set up. MSG91: no signed-in account was available to inspect; no OTP delivery enabled.

**Remaining preflight blockers:** `nexora_app` role and grants on Production, Production `APP_DATABASE_URL`, rotation of the owner credential and proof the old one is rejected, the three GitHub secrets, a real encrypted Production backup, MSG91/DLT approval (or an explicit decision to keep demo mode), and the plan decisions above.

## Preview connection check of 2026-12-24 (stopped)
The founder reset the staging `nexora_app` password and attempted to add `APP_DATABASE_URL` (Preview only). A read-only search of the `accountmanagement` project's Environment Variables in Vercel returned **no `APP_DATABASE_URL`** (the 22 earlier Production-only variables are unchanged). Preview connectivity, runtime identity, migration status and staging smoke tests were therefore not run. Possible causes: the variable was not saved, or was added to another project or team. Nothing was modified.
Second and third checks the same day (after a hard refresh, and again after the founder reported saving it): `APP_DATABASE_URL` is still absent from both the Project and Shared variable lists of `accountmanagement` as seen in the automation-controlled Chrome. Preview connectivity and staging smoke tests remain not run.

## Preview variable verified, Preview not yet functional (2026-12-24)
- Fresh reload of Vercel `accountmanagement` → Environment Variables (value never read): `APP_DATABASE_URL` exists, scope **Preview only**, type Secret (entered by the founder; lock icon in the list). The 22 earlier variables are all still Production-only and show their original Dec 11 dates, so none was changed. The "Redeploy" prompt shown after saving was not used (it would not be a safe action to click blindly).
- The PR #4 Preview (`accountmanagement-git-a5cd3e-…vercel.app`, commit `453d221`, behind Vercel Authentication) was built before the variable existed. Its `/api/health`, opened as the signed-in owner, returns `degraded`, database `down`, migrations `unknown`: expected, not a defect.
- **Preview still lacks the other runtime settings**, because they exist only for Production: `OTP_PEPPER` (at least 32 characters, required), `SMS_PROVIDER` (`console` is refused in production builds, so `demo` plus `DEMO_MODE=true`) and optionally `DEMO_SEED`. Without them the runtime refuses to start even with a correct `APP_DATABASE_URL`. They must be Preview-scoped with staging-only values (never copy the Production pepper).
- Not run: Preview connectivity, runtime identity (`nexora_app`), migration count and focused smoke tests. They need a redeployed Preview with the variables above; this session has no staging credential to test from outside Vercel. Staging role privileges were verified earlier today (`nexora_app`: no elevated attributes, owns nothing, no UPDATE/DELETE on `audit_log`, no DELETE on `journals`, no CREATE); a password reset does not change them.

## Preview variables complete; redeploy awaiting identity check (2026-12-24)
- Verified after a fresh reload (values never read): `APP_DATABASE_URL` and `OTP_PEPPER` are Secret (lock icon), Preview only; `SMS_PROVIDER=demo` and `DEMO_MODE=true` are Config, Preview only. All 22 original variables remain Production-only with unchanged Dec 11 dates. The temporary pepper file was deleted after the founder saved it.
- PR #4 head is `453d221`. `vercel.json` disables Vercel's own Git deployment of `master`; the Production deploy runs only from `release.yml` (the `production` environment reviewer, not Vercel Git). A Vercel "Redeploy" with environment **Preview** reuses the PR commit and cannot touch Production.
- Redeploy of the `453d221` Preview was started (dialog showed environment Preview, branch `feat/least-privilege-db-foundation`) but Vercel asked to **Verify Your Identity** (authenticator app or recovery code). That step needs the founder; nothing further ran. Health, runtime identity, migration count and smoke tests are therefore still pending.

## Preview redeploy result (2026-12-24): blocked by the fail-closed role guard
The Preview redeploy of `453d221` (environment Preview) built and is Ready. Its `/api/health` still returns `degraded`, database `down`, migrations `unknown`. The Vercel runtime log for the Preview shows the app refusing to start its database layer: `Invalid database environment: APP_DATABASE_URL must use the restricted application role (nexora_app), not an owner, admin or superuser…` (`event: health_db_down`). **The saved `APP_DATABASE_URL` therefore names a different role than `nexora_app`** (most likely the owner string was copied from the Neon Connect dialog). This is the guard working as designed: nothing connected, so neither Production nor the owner role was used. No credential was read. Fix: replace the Preview value with the pooled string for role `nexora_app` (Neon Connect: Branch `nexora-staging`, Database `neondb`, Role `nexora_app`, Connection pooling on), then redeploy the Preview again. Runtime identity, migration count and smoke tests are pending that fix.

## Staging Preview connected and verified (2026-12-24)
- Cause of the earlier failure: Neon's Connect dialog defaults the Role to `neondb_owner`; the first saved string used it and the app's role guard refused it. The founder re-saved the pooled string for role **`nexora_app`** (Neon: branch `nexora-staging`, database `neondb`, pooling on, `-pooler` host, `sslmode=require`). The guard was not changed.
- Verified after reload: `APP_DATABASE_URL` Secret, Preview only (Updated, value never read); the other three Preview variables unchanged; the 22 Production variables still Production-only, dated Dec 11.
- Redeploy: environment Preview, branch `feat/least-privilege-db-foundation`, commit `453d221` (PR #4 head at the time). It did not touch Production (`vercel.json` disables Git deploys of `master`; Production deploys only through `release.yml`).
- Preview `/api/health`: `status ok`, `database ok`, `migrations current` (the endpoint compares the exact newest of the 34 migrations), version `453d221e4752`.
- Runtime identity: the app refuses any role but `nexora_app`, and the staging branch's `pg_stat_activity` shows a live session for `nexora_app` (application name `nexora`) alongside only the console's own owner session. The `ssl` flag on that session is the pooler-to-compute hop; the client leg is `sslmode=require`.
- Smoke test on the Preview app, fictional sample owner: on-screen demo sign-in code issued and verified (so `nexora_app` can write OTP/session rows), dashboard rendered from staging (customers, suppliers, stock, dues).
- Read-only invariants on staging data: party balance vs ledger mismatches 0; stock level vs movement mismatches 0; unbalanced journals 0; audit-log triggers present; only 1 shop in products. Role privileges verified earlier (no elevated attributes, no UPDATE/DELETE on `audit_log`, no DELETE on `journals`).
- **Not done:** UI write rehearsals on staging (invoice and cancellation, receipts and reversals, purchase/GRN, supplier payment, returns). They remain covered by the automated PostgreSQL 16 and 18 suites only. Staging is therefore **partly verified**; do not read this as a completed staging accounting rehearsal.
- Hygiene: the Preview shows the demo sign-in code on screen by design (`DEMO_MODE=true`) and sits behind Vercel Authentication; keep it that way. The temporary tabs left open are a Neon SQL editor and a signed-in Preview session.

## Staging write-flow rehearsal through the Preview UI (2026-12-25)
Run on the PR #4 Preview (commit `453d221`, Neon `nexora-staging`, runtime role `nexora_app`), signed in as the fictional sample owner; sample customer Anil Kumar, sample supplier Astral Distributors, sample product Astral CPVC Pipe. Counts read before and after in the Neon SQL editor (read-only).

| Step | Result |
| --- | --- |
| Cash sale, 1 pipe | INV/26-27/00002, 540.00 + CGST 48.60 + SGST 48.60, round-off -0.20, total 637.00 |
| Cancel that bill | Cancelled with a reason; cash shown refunded 637.00; stock returned; bill kept as Cancelled. No PIN prompt: this staging owner has no PIN set (PIN step-up itself was verified earlier) |
| Credit sale to a customer | INV/26-27/00003, 637.00; the form showed outstanding 4,250 to 4,887 |
| Sales return of that item | Credit note saved, settled against outstanding; outstanding back to 4,250 |
| Customer receipt | 1,000 recorded; outstanding 4,250 to 3,250 |
| Purchase / GRN | First attempt with bill `STG-REHEARSAL-001` was refused: the duplicate-bill guard found the same bill from the 22 Dec rehearsal (nothing saved). With `STG-REHEARSAL-102`: GRN/26-27/00003, value 4,000.00 + GST 720.00 = 4,720.00 |
| Supplier payment | 2,000 recorded; owed 1,18,496 to 1,16,496 |

Reconciliation (before to after): invoices 2 to 4; credit notes 1 to 2; GRNs 3 to 4; ledger rows 17 to 22 (credit sale, return, receipt, GRN, supplier payment); stock movements 13 to 18 (sale, cancel, credit sale, return, GRN); audit rows 14 to 21 (one per write above); customer balances total 162,150.00 to 161,150.00 (the 1,000 receipt; sale and return net zero); supplier balances total moved by 2,720.00 (4,720 bought less 2,000 paid); stock total 2,397 to 2,407 (the 10 received; sale, cancel and return net zero). **Party balance versus ledger mismatches 0; stock level versus movement mismatches 0.** Duplicate-bill and idempotency guards behaved correctly. All writes were made by `nexora_app`, so its grants cover these flows.

Not run through the UI: purchase return, stock adjustment, owner-PIN cancellation (no PIN set on staging), accounting journals (Business Accounts is off on this sample shop, journals count 0). Those stay covered by the automated PostgreSQL 16 and 18 suites. Test records (INV 00002 cancelled, INV 00003, one credit note, GRN 00003, one receipt, one supplier payment) were left in staging as append-only history; nothing was deleted.

## Staging acceptance: remaining UI workflows (2026-12-25)
Same Preview (commit `453d221`, `/api/health` ok, database ok, migrations current, Neon `nexora-staging`, runtime role `nexora_app`), fictional owner, synthetic records only. This is **staging acceptance only, not Production readiness**.

| Workflow | Result |
| --- | --- |
| Purchase return | Debit note DN/26-27/00002 against GRN/26-27/00003: 2 pc, 800.00 + GST 144.00 = 944.00. Supplier owed fell by 944.00; stock movement -2; stock history shows it |
| Stock adjustment | "Damaged" 1 pc with a reason: movement -1 pc, shown in product stock history with the reason and user |
| Owner PIN | Temporary PIN set in Settings (value not recorded). New cash bill INV/26-27/00004 (637.00). Cancel with no PIN: refused ("Enter your owner PIN to confirm this"). Wrong PIN: refused ("Wrong PIN, 4 attempts left"); bill stayed active. Valid PIN: cancelled, cash shown refunded, bill kept as Cancelled. The cancel form clears its fields after each refusal, so re-enter before retrying |
| Business Accounts journals | **Not enabled.** Setup offers only a start date from 2026-12-26 (the day after the last recorded business), and starting the books is a one-way step. Nothing could be exercised on 2026-12-25 and enabling would change shop configuration, so it was left off. Journal posting, balance and reversal stay covered by the automated PostgreSQL 16 and 18 suites. Journals count 0 |

Final reconciliation (read-only SQL): invoices 5 (INV 00002 and 00004 cancelled), credit notes 2, GRNs 4, ledger rows 23, stock movements 22, audit rows 28, customer balances total 161,150.00, supplier balances total -186,409.60 (receivable view; moved 944.00 from the purchase return), stock total 2,404 (2,407 less 2 returned, 1 damaged, 1 sold, plus 1 restored by the cancel). **Party balance versus ledger mismatches 0; stock level versus movement mismatches 0; shops 1.** Audit rows rose by 7 across these actions; they were not itemised individually. Duplicate supplier bill refusal was seen again earlier the same day.

Not verified in this round:
- Cross-shop isolation: staging has one shop, so it cannot be shown there. It stays covered by the automated suites.
- Audit append-only: shown earlier by grants (no UPDATE/DELETE for `nexora_app`) and triggers, not re-attempted as an UPDATE.
- Journal balance: no journals exist on staging.

Left in place: the temporary staging owner PIN (staging only; change it in Settings when finished) and all test records. Nothing deleted, nothing committed or pushed.

Production blockers are unchanged: Production `nexora_app` role and `APP_DATABASE_URL`, owner-credential rotation, the three GitHub secrets, a real Production backup and verified restore, MSG91/DLT approval, and the reviewer-gated first release (merging PR #4 triggers it).

## Final staging closure checks (2026-12-25)
Preview and Neon `nexora-staging` only. No Production, GitHub secret, owner-credential or release change; nothing committed or pushed.

**1. Temporary owner PIN.** Settings offers only "Change PIN" (current PIN, new PIN, confirm); there is no remove option. A read-only check shows exactly one user has a PIN set (the staging owner). It was left unchanged: changing it to a value only I know would leave staging with an unknown PIN, and the supported way to choose a new one needs the owner to type it. **Manual action:** the owner changes this PIN to one of their own in Settings (or leaves it, staging only). The PIN value is not recorded anywhere here.

**2. Audit reconciliation.** The seven rows added in the latest rehearsal, oldest first: `purchasing.return_created`, `inventory.adjustment_recorded`, `identity.pin_set`, `sales.invoice_issued` (INV/26-27/00004), `identity.pin_failed`, `identity.pin_verified`, `sales.invoice_cancelled` (reason recorded). All by role owner. Only one `pin_failed` row exists although two refusals were seen in the UI (no PIN, wrong PIN); the no-PIN refusal produced no audit row of its own, and no cause is inferred. The PIN rows carry no before/after payload. For the other rows a pattern check for pin, hash, secret, token or otp in before/after found none. No credentials or PIN values appear in audit payloads. The check read only action names, flags and lengths, not payload contents.

**3. Audit append-only.** A literal UPDATE/DELETE as `nexora_app` could not be run: the Neon owner role has no right to `SET ROLE nexora_app`, and granting that membership would change staging roles, so it was not done. Instead, read-only evidence: `has_table_privilege('nexora_app','audit_log', ...)` gives SELECT true, INSERT true, **UPDATE false, DELETE false, TRUNCATE false**; triggers `audit_log_append_only` (BEFORE UPDATE OR DELETE, per row) and `audit_log_no_truncate` (BEFORE TRUNCATE) are present. So append-only holds by grants and by triggers. **Manual action if a literal attempt is wanted:** run an UPDATE inside a rolled-back transaction using the staging `nexora_app` connection, entered by the owner.

**4. Business Accounts: deferred.** Setup is one-way and the earliest books start is 2026-12-26; nothing could be exercised on 2026-12-25 and it would change shop configuration. Journal posting, balance and reversal rely on the automated PostgreSQL 16 and 18 suites.

**Staging closure:** complete except the two manual items above and the Business Accounts exercise. This is not Production readiness. **Production: NOT READY.** Blockers: Production `nexora_app` role and `APP_DATABASE_URL`, owner-credential rotation, the three GitHub secrets, a real Production backup and verified restore, MSG91/DLT approval, and the reviewer-gated first release (merging PR #4 triggers it).

# Live rehearsal and client-delivery readiness (2026-12-25)
Scope: existing Vercel Preview (commit `453d221`) and Neon `nexora-staging` only, plus disposable local Docker stacks. No Production, GitHub secret, credential or release change; nothing committed, pushed, merged or deployed. Statuses: VERIFIED, PASSED, NOT VERIFIED, BLOCKED, DEFERRED, MANUAL ACTION REQUIRED.

## A. Application production readiness
| Area | Status | Evidence |
| --- | --- | --- |
| Automated suites on PostgreSQL 16 and 18, lint, typecheck, build, `db:check` | PASSED | CI on PR #4 head `453d221`: 114 files, 1040 tests (earlier run; reused, no relevant code change since) |
| Runtime role least privilege, fail-closed role guard | VERIFIED | `src/server/env.ts`; fresh Docker install ran as `nexora_app`; `audit_log` UPDATE/DELETE/TRUNCATE denied, two triggers present |
| Money and stock integrity on shared staging | VERIFIED | 0 party-balance and 0 stock mismatches after all rehearsal writes (previous sections) |
| Dependency vulnerabilities (production deps) | VERIFIED | `npm audit --omit=dev`: 0 low, moderate, high, critical |
| Multi-shop isolation | VERIFIED (automated only) | `tests/identity/isolation.test.ts` and shop-scoped tests in accounting, accounts, cashbook, catalog; staging has one shop so it cannot be shown live: NOT VERIFIED live |
| Content-Security-Policy | PARTIAL | Only a minimal policy (`object-src`, `base-uri`, `form-action`, `frame-ancestors`) is enforced; the full nonce-based policy is **report-only**. Not claimed as enforced | **[SUPERSEDED by Prompt 5 section C: an origin-allowlist CSP is now enforced; the strict nonce policy is still report-only]**
| Log secret redaction | NOT VERIFIED | Not reviewed in this task |

## B. Live free-tier rehearsal evidence (Preview + Neon `nexora-staging`)
- Baseline: branch `feat/least-privilege-db-foundation`, HEAD `453d221`; only `.claude/launch.json` and the gate doc were modified at the start. `/api/health` ok, database ok, migrations current, version `453d221e4752`; sessions run as `nexora_app` (verified earlier this session); 34 migrations. PASSED.
- Cash sale, credit sale, cancellation, customer receipt, GRN, supplier payment, sales return, purchase return, stock adjustment: PASSED (see earlier sections; reconciled 0/0).
- Owner PIN: set, no-PIN and wrong-PIN refusals, valid-PIN cancellation, PIN-gated day reopen: PASSED. Temporary PIN still set: MANUAL ACTION REQUIRED (change in Settings).
- Cashbook for 2026-12-25: PASSED. Opening 9,250.00 + cash on bills 1,274.00 + old dues in cash 1,000.00 - cash refunds 1,274.00 = expected 10,250.00 (matches the arithmetic); bank out 2,000.00 equals the supplier payment.
- Day close and reopen: PASSED. Closed with counted cash equal to expected ("Drawer matches"), day locked, then reopened with a reason and the owner PIN; the closing history shows "Reopened".
- Dashboard: customers owe 1,61,150 equals the ledger-derived customer balance total (16,115,000 paise); today's sales 637 (1 bill) correct after two cancellations. PASSED.
- Observation, not changed: dashboard "Payments received" 2,274 counts cash taken on the two later-cancelled bills (1,274) plus the 1,000 receipt; the matching refunds are reported separately. Confirm with the product owner that this gross presentation is intended.
- Not exercised live: login/logout cycle in this round (logout not run), staff-role permissions (earlier suites only), reports pages (only dashboard), Business Accounts (DEFERRED: irreversible, earliest start 2026-12-26; keep off on shared staging). Journals equality therefore NOT VERIFIED live; covered by the automated suites.

## C. Client deployment readiness
Rehearsal on a disposable Docker stack (Docker Desktop on Windows, Linux containers, PostgreSQL 16 alpine, Node 22 slim), using only the written instructions in `docs/client-deployment.md`, a throwaway env file kept outside the repository (no real credentials):
| Step | Status |
| --- | --- |
| Image build from `Dockerfile` (npm ci, `next build`), no DB or secrets needed at build time | PASSED |
| Roles created by init script, fresh database | PASSED, after finding that a CRLF working copy of the init script breaks on Linux; `.gitattributes` already forces LF for `*.sh` in Git, I added `Dockerfile`/`scripts/*.sh` rules |
| `migrate` ran twice: all 34 migrations, grants applied and verified, second run safe | PASSED |
| App started as non-root user `node`; `/api/health` ok, current | PASSED |
| First administrator through `/setup` with a 43-character token; `/setup` then 404 | PASSED |
| Demo mode absent on the sign-in page; HSTS, X-Frame-Options, nosniff, referrer and permissions headers present | PASSED |
| `scripts/client-preflight.mjs` rejects placeholders, demo and seed switches, owner URLs; accepts a valid env | PASSED (tested on three env files) |
| Encrypted backup (gpg, piped, 0 plaintext files), checksum, restore into an empty database, refusal to restore into a non-empty one | PASSED |
| Restored database: per-table row-count digest identical to source; 34 migrations; grants re-applied; `audit_log` UPDATE denied, 2 triggers present | PASSED |
| Financial and stock reconciliation after restore | NOT VERIFIED in this drill (the fresh database held no transactions). The earlier local PostgreSQL 18 drill reconciled dummy ledger and stock data; reuse that as evidence |
| HTTPS reverse proxy, real SMS delivery, WhatsApp, bare-metal install, PostgreSQL 18 Compose stack, a real Linux host, upgrade and rollback steps | NOT VERIFIED (written, not rehearsed) |
All rehearsal containers, volumes and the image were removed afterwards.

Files added (uncommitted): `Dockerfile`, `.dockerignore`, `deploy/docker-compose.client.yml`, `deploy/env.client.example`, `scripts/backup.sh`, `scripts/restore.sh`, `scripts/client-preflight.mjs`, `docs/client-deployment.md`; `.gitattributes` extended.

Portability findings: the app writes no files, has no hardcoded hostnames except the MSG91 and WhatsApp APIs, and uses Vercel only for optional version labels (`VERCEL_GIT_COMMIT_SHA`, `x-vercel-id`, falling back to `APP_VERSION` and `x-request-id`). `release.yml` is Vercel- and Neon-specific and is not part of a client install. `scripts/prod-backup.mjs` is Windows-only; Linux uses `scripts/backup.sh`. `docs/setup.md` still describes `SMS_PROVIDER=msg91` as a placeholder although it is implemented: stale text, not changed.

## D. Client-specific deployment requirements (MANUAL ACTION REQUIRED per client)
Own server and domain, DNS, TLS proxy, own MSG91 account and DLT-approved template, own database and backup passphrases, an off-server backup location, a named administrator who completes `/setup` and sets the owner PIN, and a scheduled quarterly restore test.

## E. External service requirements
MSG91 (OTP, DLT registration, client's responsibility), optional WhatsApp Business API, a certificate authority (Let's Encrypt or the client's), optional uptime monitor. None is configured by us.

## F. Known limitations and deferred features
Full CSP is report-only. Business Accounts not exercised on shared staging (DEFERRED). Release smoke test is only `GET /api/health` (it does not exercise a business workflow). Rollback across schema changes needs a backup restore. No log-redaction review. Dashboard gross "Payments received" wording to confirm. **[SUPERSEDED by Prompt 5 section C: an origin-allowlist CSP is now enforced; the strict nonce policy is still report-only]**

## G. Remaining security and business risks
1. The previously exposed owner credential is an unresolved incident. Required remediation, in this order: (a) verify a restorable Production backup first; (b) create the Production `nexora_app` role and set the Production `APP_DATABASE_URL`; (c) rotate the owner credential in Neon and update the GitHub `DATABASE_MIGRATION_URL` secret in the same window; (d) re-run the release preflight; (e) revoke the old credential. Not done here by instruction.
2. Staging temporary owner PIN remains set.
3. Cross-shop isolation is proven only by automated tests, not on a live multi-shop deployment.
4. Real OTP delivery has never been exercised end to end (MSG91/DLT approval pending).

## H. Items requiring manual client configuration
Everything in D and E, plus choosing backup schedule and retention.

## Verdict
**Client delivery: NOT YET READY.** The application passes its automated and live staging checks and a fresh Docker install, backup and restore were rehearsed successfully. The delivery package is new and uncommitted, the HTTPS proxy, real SMS, upgrade and rollback paths and a real Linux host are untested, and the first-run support process is undefined. **Our Production environment: NOT READY** (blockers unchanged: Production role and URL, credential rotation, GitHub secrets, real backup and restore, MSG91/DLT, reviewer-gated first release).

# Prompt 1: live deployment and installation readiness (2026-12-25)
Reused Preview and Neon `nexora-staging` read-only; disposable Docker PostgreSQL for installs. No Production, credential, GitHub-secret, role or grant change; nothing committed, pushed or deployed.

**Part A, live Preview.** PASSED: `/api/health` ok, database ok, migrations current, version `453d221e4752` (matches PR #4 head). Neon `pg_stat_activity`: 9 application sessions as `nexora_app` (application_name `nexora`); the only `neondb_owner` session was the Neon SQL editor. Demo banner active. All 14 main routes returned 200 (`/inventory/stock`, `/billing`, `/customers`, `/suppliers`, `/purchases`, `/cashbook`, `/reports`, `/approvals`, `/settings`, `/pricing`, `/billing/invoices`, `/billing/returns`, `/dashboard`, `/login`); no console errors on the dashboard. A text match for "Something went wrong" is the app's own i18n string, not an error. NOT VERIFIED: the Vercel deployment record itself (the Vercel API connector returned 403 for the deployment list); the commit is taken from `/api/health`. `SMS_PROVIDER=demo` and `DEMO_MODE=true` are inferred from the active demo banner and working demo sign-in, not read from Vercel (values are secret-adjacent and not read).

**Part B, portability.** One real blocker found and fixed: the sign-in-code rate limit read the FIRST `X-Forwarded-For` entry, which a client can forge behind a proxy that appends (nginx, Caddy), bypassing the per-IP limit. Now `src/server/client-ip.ts` counts from the right with `TRUSTED_PROXY_HOPS` (default 1, which equals the single value Vercel sets, so Preview behavior is unchanged). Focused test `tests/unit/client-ip.test.ts`: 6 passed; eslint and `tsc --noEmit` clean. Not blockers: no files written to disk; no hardcoded hostnames except the MSG91 and WhatsApp APIs; Vercel only supplies optional labels (`VERCEL_GIT_COMMIT_SHA`, `x-vercel-id`) with fallbacks; Neon only through connection strings (pooler detected by host or `DATABASE_POOLER`); pooling default 10 per process; the only scheduled task is optional (WhatsApp). The Docker image has no `curl` (health check uses Node).

**Part C, fresh install (disposable PostgreSQL 16, rebuilt image, nothing from staging).** PASSED: empty database, init script created `nexora_owner` and `nexora_app`; `migrate` twice, 34 migrations, 70 tables, 44 triggers, all public tables owned by `nexora_owner`; grants applied and verified both times. `nexora_app`: not superuser, createrole, createdb, bypassrls or replication; owns 0 objects; member of 0 roles. Attempted AS `nexora_app` and refused: CREATE TABLE, DROP TABLE, ALTER TABLE, CREATE ROLE, CREATE SCHEMA, CREATE EXTENSION (hstore), TRUNCATE, UPDATE and DELETE on `audit_log`, DELETE on `journals`, COPY PROGRAM, `pg_read_file`. SELECT on application tables works. App container (non-root `node` user) reported `/api/health` ok and current. NOT VERIFIED this run: the app refusing the owner role in a container (the `curl` step in my probe failed because the image has no curl); that guard is covered by the unit tests and was seen firing on Preview earlier. All rehearsal containers, volumes and the image were removed.

**Part D, documentation.** `docs/client-deployment.md` (full guide, `TRUSTED_PROXY_HOPS` and proxy requirements added) and `docs/deployment.md` (pointer note and section 13 summary). `Dockerfile` now builds as the `node` user (faster, no recursive chown).

**Remaining for Prompt 2.** Vercel deployment record check (connector scope), HTTPS proxy and real SMS, upgrade and rollback rehearsal, bare-metal install, PostgreSQL 18 Compose stack, post-restore financial reconciliation with real transactions, owner-role refusal observed in a container, log redaction review, stale text in `docs/setup.md` (`msg91` "placeholder"). Client delivery: NOT YET READY. Our Production: NOT READY.

# Prompt 2: security, business acceptance and recovery (2026-12-25)
Disposable Docker PostgreSQL only for destructive tests; no change to Production, Neon staging, credentials, roles or GitHub secrets; nothing committed, pushed or deployed. Production: NOT READY. Client delivery: NOT YET CLAIMED.

**A. Review of Prompt 1 changes.**
- `client-ip.ts`: one genuine defect found and fixed. With fewer `X-Forwarded-For` entries than `TRUSTED_PROXY_HOPS`, the old code returned the FIRST (client-controlled) entry. It now returns the rightmost. `TRUSTED_PROXY_HOPS` outside 1 to 5 or non-numeric falls back to 1. A value larger than the real number of proxies lets a client pick which entry is read: documented ("set the exact number"). Default 1 equals the single address Vercel supplies, so Preview behaviour is unchanged by design (not observed live: the rate-limit address is not visible from outside). Tests: forged left entries, multiple hops, fewer entries than hops, blank entries, NaN/0/negative hops, missing headers, `x-real-ip` fallback, env parsing: 8 passed.
- Dockerfile: runtime user `node` (checked with `id -un` in the running container). `deploy/env.client.example` holds `CHANGE_ME_*` placeholders only; `client-preflight.mjs` rejects it.
- `backup.sh` and `restore.sh` hardened: backup writes `.partial`, verifies the archive decrypts and lists before renaming, refuses a passphrase file readable by group or others, leaves no file on any failure; restore refuses missing or mismatching checksum, non-empty target, wrong passphrase, each leaving the target empty. Exercised (all refusals observed).

**B. Security acceptance** (existing automated suites are the evidence unless stated; they were NOT re-run in full this session).
| Area | Evidence | Status |
| --- | --- | --- |
| Authentication, sessions | `tests/identity/sessions`, `otp`, `pin-stepup-sessions` | VERIFIED by existing tests |
| Owner PIN, protected operations | `pin.test`, `pin-stepup-sessions`, `hardening.test` (cashier refused owner actions) | VERIFIED by existing tests |
| Staff permissions, deny by default | `permissions.test` | VERIFIED by existing tests |
| Shop scoping | `isolation.test`, `hardening.test` (cross-shop writes refused, caches unchanged). Live staging has ONE shop, so no live isolation claim | VERIFIED by automated tests only |
| OTP rate limit, enumeration | `otp.test` (same limits and shape for unknown numbers, per-address limit, delivery after response) | VERIFIED by existing tests |
| Proxy and client IP | `client-ip.test` (8) | VERIFIED (unit); behind a real proxy NOT VERIFIED |
| CSRF, origin | Live on the RC container: forged `Origin` (also with `X-Forwarded-Host`) rejected with a generic 500 and digest; same-origin and proxy-forwarded matching host accepted. Cookie flags (`__Host-`, Secure, httpOnly, SameSite=Lax) from earlier evidence | VERIFIED for server actions. Route handlers rely on session or secrets, not Origin |
| SQL injection, validation | Drizzle parameterised queries, Zod parsing in services | NOT fuzzed; no raw string-built SQL review beyond earlier audits |
| XSS | No `dangerouslySetInnerHTML` in `src`; React escaping | NOT VERIFIED dynamically |
| CSV injection | `src/shared/csv.ts` prefixes `= + - @ tab CR` text; every export route uses it (statement, reports, setup export, import problems, template); tests in `reports.test`, `csv-parse.test` | VERIFIED |
| Log and error redaction | NEW `tests/unit/request-error-log.test.ts` (2): production error log has no message, query string, cookie, authorization or connection string; one line per error; logger never throws. Other `console.*` calls reviewed: phones masked, CSP reports path-only. `db.ts` logs the idle-client error message (no credentials expected) | VERIFIED for request errors; full log review NOT done |
| Audit append-only | Fresh install and restored DB: UPDATE and DELETE on `audit_log` and `journals` refused as `nexora_app`; 44 triggers | VERIFIED |
| Runtime least privilege | Role attributes and 12 refused admin actions (Prompt 1); post-restore: no access before grants, access after, `CREATE TABLE` refused | VERIFIED |
| Headers, CSP | Enforced: `object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy, HSTS (production). The full nonce-based CSP is **report-only, NOT enforced** | VERIFIED headers; CSP enforcement NOT achieved | **[SUPERSEDED by Prompt 5 section C: an origin-allowlist CSP is now enforced; the strict nonce policy is still report-only]**

**C. Business acceptance.** Reused earlier staging evidence (cash and credit sale, cancellation with PIN, receipts, GRN, supplier payment, sales and purchase return, stock adjustment, day close and reopen, dashboard, reconciliation with 0 mismatches). No new workflows were run on Preview this session and the shared staging was not touched. New automated-flow evidence on disposable databases: the same mixed flow (credit and cancelled bills, receipt and reversal, return, goods receipt, supplier payment, damage adjustment, expense) run three times by two releases' code; stock 111 as expected each time, balances equal ledger sums and stock equals movements with 0 mismatches, also after upgrade and after restore. NOT VERIFIED this session: a fresh read-only reconciliation of Neon staging; purchase return, day close and accounting journals in the disposable runs. Dashboard "Payments received" is net of reversed receipts in `moneySummary`; whether cash taken on a later-cancelled bill should be netted remains a product-owner decision (unchanged).

**D. Backup and restore (disposable, PostgreSQL 16).** PASSED: encrypted `.gpg` (no readable dump header, no plaintext file written), checksum and decrypt-list integrity; restore into an empty database; 70 tables, 34 migrations, row counts, party balances, stock, audit digest, ledger digest and 5 sequences IDENTICAL to the source; roles exist, grants absent after restore until `db:grants` (verified), then app role works and cannot update `audit_log`/`journals` or create tables; 44 triggers; the RC app ran on the restored database (`/api/health` ok). Failure handling: wrong DB password, group-readable or missing passphrase, tampered file, missing checksum, wrong passphrase, non-empty target: all refused, nothing partial left. Plaintext check: only `.gpg` and `.sha256` files existed; the whole backup folder (including the throwaway passphrase) was deleted. NOT VERIFIED: restore on PostgreSQL 18, backups larger than the synthetic data, time to restore, off-server copies.

**E. Upgrade and rollback (disposable).** Previous release = commit before migration 0033 (33 migrations, old `DATABASE_URL` contract, owner-style connection; built with HEAD's dependency lockfile because that commit's own lockfile fails `npm ci`). Current RC installed over it: synthetic transactions created on the old schema, backup taken, RC `migrate` applied 0033 and grants, app started (`ok`, non-root). Data digests before and after identical except the intended additions (2 new tables, 40 new `role_permissions` rows, migration count 33 to 34). New transactions then written by RC code. Rollback A (old image and code on the upgraded DB): health ok and new transactions written: works because 0033 is additive. Rollback B (restore the pre-upgrade backup): digest IDENTICAL to pre-upgrade; data entered after the backup is gone, as designed. RC image on the old schema: 503 `degraded`, so it refuses to serve. **Forward-fix only (no code rollback possible):** 0004, 0029, 0033 (see client-deployment.md section 9). **0033 sets `day.close` to allowed for managers who had it off**: re-check permissions after upgrading. NOT VERIFIED: upgrade between two releases that both carry the least-privilege role contract (none exists), downtime length, a failed-midway migration.

**F. Documentation.** `docs/client-deployment.md` (host forwarding, backup failure handling, rollback, irreversible migrations, troubleshooting), `docs/deployment.md`, `docs/setup.md` (stale "msg91 is a placeholder" text replaced; real MSG91 delivery to a phone is still NOT VERIFIED), this section.

**Process note.** Removing the temporary git worktree used for the previous release followed a `node_modules` junction and emptied the project's `node_modules`; it was restored with `npm ci` from the lockfile (no source, uncommitted work or lockfile changed).

**Remaining blockers for Prompt 3.** Real SMS delivery with the client's DLT template; HTTPS proxy and real-host install (and a bare-metal path); PostgreSQL 18 Compose stack and restore; enforcing the full CSP (currently report-only); dynamic XSS and injection testing; fresh Preview/staging reconciliation and purchase-return, day-close and accounting-journal runs on the disposable stack; owner decision on cancelled-bill cash in "Payments received"; owner-confirmation of the 0033 manager `day.close` change; a second release with the least-privilege contract to rehearse a true upgrade; staging owner PIN still set; all Prompt 1 and 2 changes uncommitted.

# Prompt 3: final client readiness and release closure (2026-12-25)
Disposable Docker (PostgreSQL 18 with Caddy) and disposable Testcontainers databases only; synthetic data; no change to Production, Neon staging, credentials, roles, GitHub secrets; Business Accounts enabled only inside disposable test databases; nothing committed, pushed or deployed.

## Verdicts
| | Verdict | Why |
| --- | --- | --- |
| A. Application readiness | **CONDITIONALLY READY** | Money, stock, journal and audit invariants verified after every operation (below); CI green on the pushed head; build, lint, typecheck, schema check pass. Conditions: two founder decisions open, full CSP not enforced, no dynamic XSS/injection scanner run |
| B. Client installation readiness | **CONDITIONALLY READY** | Fresh install, migrations, restricted role, health, Caddy HTTPS (local certificate), restart recovery, encrypted backup and restore verified on PostgreSQL 16 and 18. Not verified: a public domain with a real certificate, a real Linux host, nginx, a bare-metal (non-Docker) install |
| C. Client-specific production activation | **NOT READY** | Needs the client's MSG91 account and DLT-approved template (real delivery unverified), domain and server, off-server backup location, first-administrator setup, the two founder decisions |
| D. Overall delivery | **NOT READY for a client go-live; a CONDITIONALLY READY release candidate** | All Prompt 1 to 3 work is uncommitted and unreviewed; C is open. Production (ours) remains NOT READY |

## A. Business acceptance and reconciliation (disposable PostgreSQL)
New `tests/acceptance/final-reconciliation.test.ts` (Business Accounts ON, synthetic): cash sale, credit sale, receipt, supplier payment, purchase return, invoice cancellation (journal reversal), expense, day close with a posted shortage, day reopen (shortage journal reversed), day close again. After EVERY step it asserts: each journal balances (SQL, all journals), trial balance balanced, party balances equal their ledgers, stock equals movements, cashbook cash equals book cash (a closed day: counted cash equals book cash), audit rows grow, and every journal written earlier is still present and byte-identical (reversals are new journals, nothing is edited or deleted). PASSED on PostgreSQL 16 and 18. Purchase return, day close and reopen, journal posting and reversal are now covered by this test as well as their own suites. NOT VERIFIED: the same flows through the browser UI on Preview (not repeated; earlier staging evidence stands) and a fresh read-only reconciliation of Neon staging.

## FOUNDER DECISION REQUIRED (both BLOCKED; no code, migration or data was changed)
**1. Cash from a later-cancelled bill in "Payments received".**
- *Where:* `src/modules/payments/reports.ts` `PAYMENT_REPORT_KIND_SQL` (a payment tied to an invoice is kind `bill`; money out tied to an invoice or credit note is kind `refund`; only a customer receipt reversed by mistake is netted); `src/modules/reporting/business.ts` line 66 `collectedPaise = bill + collection - receipt_reversed`, line 71 `refundsPaise` shown separately, and `byMethod` (cash/UPI split) which also ignores refunds; `collectionsByDay` for the trend; the dashboard card label `setup.paymentsReceived` in `src/components/nexora/setup-checklist.tsx:76`.
- *Current behaviour (as observed on staging earlier):* cash taken on a bill that is cancelled the same day stays in "Payments received" and the cash split; the refund appears on its own "Refund to customer" line. Cashbook and books cash are correct in either case because the refund is a real payment row.
- *Impact:* dashboard "Payments received", the money summary and its cash/UPI split, and the collections trend read higher than money actually kept on days with cancellations; nothing in ledgers, balances or tax changes.
- *Alternatives:* (a) keep gross plus a visible refunds line (current; matches how receipts and refunds are recorded); (b) subtract refunds of cancelled bills from "Payments received" and the split (matches money kept, hides that a cancellation happened); (c) show both "Received" and "Net after refunds". Owner must choose; reports and tests would then change.

**2. Migration `0033` and manager `day.close`.**
- *Where:* `db/migrations/0033_daily_operations_reliability.sql:85` (`UPDATE role_permissions SET allowed = true WHERE role = 'manager' AND permission = 'day.close' AND allowed = false`); code default `src/shared/permissions.ts:37` (`day.close`: owner and manager); `docs/setup.md` line 268 still says "`day.close` (owner)" (the document disagrees with the code default: also needs the decision); consumers `DAY_CLOSE` in `src/modules/cashbook/service.ts` and the "Needs attention" task in `src/modules/reporting/attention.ts:101`.
- *Current behaviour:* the migration switches the permission on for every manager row that was off, without telling the owner. A fresh install is unaffected (no row is off). A shop that existed before 0033 and had managers off (by old default or by the owner's choice: the data cannot tell which) gets managers able to close the day, which locks the day and posts cash-difference journals when Business Accounts is on.
- *Alternatives:* (a) keep as is; (b) remove the `UPDATE` so existing choices stand and only new shops get the new default; (c) apply it only where the row was never edited by the owner (needs an edit marker that the table may not keep); (d) keep, but tell the owner once after upgrade. Do not change history or the migration without approval; if (b) or (c) is chosen it must be a new forward migration for already-upgraded shops.

## B. Security (bounded, synthetic, disposable)
- **New:** `tests/security/injection-and-xss.test.ts` (3): ten injection/XSS/formula/null-byte payloads put through product search and creation, customer creation, sign-in phone and code. Results: stored and returned as plain text, search never widens, `users`/`shops` untouched, `audit_log` never shrinks, tables intact, sign-in refuses every payload and sends nothing; CSV cells never start a formula; a source scan finds no `dangerouslySetInnerHTML`, `innerHTML =`, `eval` or `new Function`. PASSED on PostgreSQL 16 and 18.
- **New:** `tests/security/health-config.test.ts` (2) and a code change: `/api/health` now returns `config: "ok" | "invalid"` and 503 when the sign-in settings are unusable (console or demo provider in production, msg91 without key or template), without saying which. Verified live on the rebuilt container for five SMS settings (four invalid: 503, one complete: 200).
- **Verified live (container, HTTPS via Caddy):** forged `Origin` rejected with a generic 500 and a logged digest only; the log line carries a `requestId` (Caddy adds `X-Request-Id`) and no message, query or cookie; none of the five generated secrets appears in app, proxy or database logs; HTTP to HTTPS redirect, HSTS, `X-Frame-Options`, `nosniff`, referrer and permissions policies, minimal enforced CSP.
- **Previously verified and reused (not re-run in full):** sessions and cookie flags, owner PIN, deny-by-default permissions, shop scoping (automated tests only, live staging has one shop), OTP limits and enumeration resistance, audit append-only and runtime least privilege.
- **Not done:** an automated XSS/SQL scanner, authenticated browser pass for rendered-HTML escaping, rate-limit behaviour behind a real second proxy.

### CSP (client-readiness limitation: remains REPORT-ONLY) **[SUPERSEDED by Prompt 5 section C: an origin-allowlist CSP is now enforced; the strict nonce policy is still report-only]**
Inspected on a local production container with the browser console. Each page load reports about 12 same-site script files from `/_next/static/chunks/` plus `/theme-init.js` (no nonce on their `<script src>` tags) and two inline scripts, against `script-src 'self' 'nonce-…' 'strict-dynamic'`. Cause: the app renders a static shell (`cacheComponents`), so scripts in the shell cannot carry a per-request nonce, and `strict-dynamic` disables the `'self'` allowance. Nine inline streaming scripts per page do carry nonces. Candidates considered: (1) enforce the current policy: would block the application's own JavaScript; (2) `script-src 'self'` without nonces: the Next.js inline bootstrap and streaming scripts need nonces or hashes that vary per page; (3) `'unsafe-inline'`: rejected, it removes the protection and was not used to silence reports. A safe enforcement needs dynamic rendering for every page so every script is nonce'd (a performance and architecture change to `cacheComponents`/partial prefetching) or build-time hashing support in Next.js. Nothing was changed. **Enforced today:** `object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` only.

## C. PostgreSQL 16 and 18 evidence
PostgreSQL 16: Prompts 1 and 2 (fresh install, 12 refused administrative actions, backup and restore, upgrade over 33 migrations), not repeated. PostgreSQL 18.7 (disposable Compose stack): empty database, init script created `nexora_owner` and `nexora_app`, 34 migrations twice, 70 tables, 44 triggers, grants verified, app as non-root `node` on `nexora_app`, `/api/health` ok, synthetic flow (credit and cancelled sales, receipt and reversal, sales return, goods receipt, purchase return, supplier payment, stock adjustment, expense) with stock 107 as expected and 0 balance and 0 stock mismatches; encrypted backup into the persistent volume; restore into an empty database from a different folder; digest (row counts for all 70 tables, party balances, stock, audit and ledger hashes, 5 sequences, migration count) IDENTICAL; app role refused `audit_log` and `journals` changes and `CREATE TABLE` on the restored database. Focused suites (acceptance, security, OTP, PIN) 36 tests passed on PostgreSQL 18 via `PG_IMAGE`. The full suite was not re-run on 18.

## D. Fresh client installation with HTTPS (disposable Docker)
Using `deploy/docker-compose.client.yml` as documented: image build, db, migrate, app, `--profile proxy` Caddy with `NEXORA_DOMAIN=localhost` (Caddy's own test certificate; the check used `-k`). HTTP redirects to HTTPS (308); health over HTTPS; headers as above; Caddy replaced a forged `X-Forwarded-For` and `X-Forwarded-Host` with the real peer (checked against an echo upstream), so `TRUSTED_PROXY_HOPS=1` is right for one proxy. Crash recovery: PID 1 killed in the database and app containers, the restart policy brought both back healthy and the data digest was identical. (A first attempt with `docker kill` did not restart them: Docker treats that as a manual stop. Documented in the test notes, not an application issue.) Persistent backup volume holds only `.gpg` and `.sha256` files (mode 600); no plaintext dump exists. **Defects found and fixed in this prompt:** the `.sha256` file stored an absolute path, so a backup copied to another folder or server could not be verified or restored (now folder-independent; restore from a different folder verified); the proxy did not provide a request id (Caddyfile now adds `X-Request-Id`). **Not verified:** public domain and certificate issuance/renewal, nginx, a real Linux host, bare-metal Node install, a log-shipping or alerting setup.

## E. SMS readiness
Verified by code and tests: credentials only from `MSG91_AUTH_KEY` and `MSG91_TEMPLATE_ID` (plus optional `MSG91_OTP_VARIABLE`); no hardcoded key and no fixed code in `src`; demo codes only with `DEMO_MODE=true` and refused otherwise; console provider refused in production; failures return a generic message and log only status and masked phone (new `tests/unit/msg91-safety.test.ts`, 2); rate limits and enumeration protections (`tests/identity/otp.test.ts`). Misconfiguration is now caught by `/api/health` (see B). Sender ID and DLT template setup is documented in client-deployment.md section 11 (the sender ID lives in the client's MSG91/DLT account). **Real delivery: CLIENT ACCOUNT / DLT APPROVAL REQUIRED.** No SMS was sent and no approval was assumed.

## F. Upgrade and migration limitations
See client-deployment.md sections 9 and 14. Application rollback and database restore are different operations; 0004, 0029 and 0033 are forward-fix only; a failed `migrate` run rolls back its whole batch (from the migrator source, not induced). **Second runtime-role release: NOT AVAILABLE.** No release tag exists; the earliest commit with the `nexora_app` contract (`860e119`) already has all 34 migrations and the older release lacks the role contract, so a genuine upgrade across a schema change cannot be rehearsed. No previous release was fabricated. **Genuine upgrade compatibility: NOT VERIFIED**; the procedure for when two such releases exist is written in section 14.

## H. Final verification
`npm run lint` clean; `tsc --noEmit` clean; `npm run db:check` "Everything's fine"; production build passed (twice, inside the image build); focused suites 247 tests in 29 files passed on PostgreSQL 16 (acceptance, security, identity, accounting, cashbook, purchasing, client-ip, log redaction, MSG91, CSV, CSP, env, health); 36 on PostgreSQL 18. Dependency manifests and lockfile are unchanged, so no new Linux `npm ci` was needed (the image build ran `npm ci`). CI on PR #4 is green for the pushed head `453d221` (lint, types, schema and tests; Vercel Preview); it does not cover the uncommitted work. The full suite was not re-run.

## Remaining
Founder decisions 1 and 2; client MSG91/DLT delivery test; public-domain HTTPS; real Linux host and optional bare-metal/nginx rehearsals; CSP enforcement (architecture decision above); automated security scanning; a genuine two-release upgrade; fresh Preview/staging UI reconciliation; staging owner PIN still set; commit, review and release of all uncommitted work; a stray Docker volume `nexora-preview_nexora-db` that this session did not create was left untouched.

# Final go-live readiness cycle (2026-12-25)
Scope: working tree on `feat/least-privilege-db-foundation`, HEAD `453d221` plus UNCOMMITTED changes (nothing committed, pushed, merged or deployed). Disposable Docker/Testcontainers databases and synthetic data only. No Production, Neon staging, credential, GitHub-secret or Vercel change. **This section supersedes the two "BLOCKED" founder decisions in the Prompt 3 section above.**

## Decisions
1. **"Payments received" with cancelled bills: APPROVED by the founder on 2026-12-25 as Option B** (gross "Payments received", refunds displayed separately; nothing about accounting entries changes). The code already behaved this way (`moneySummary`: `collectedPaise = bill + collection - receipt_reversed`, `refundsPaise` separate, `byMethod` and `collectionsByDay` gross). Added the decision comment on `moneySummary` and `tests/reports/payments-received-gross.test.ts` (4 tests: cash cancel with full refund, UPI cancel, two payment methods on one bill then cancel, partial return plus an uncancelled bill; each checks gross, refunds, cash/UPI split, trend, net cash equals gross minus refunds, and that the customer ledger sums to zero).
2. **Manager `day.close`: code and file corrected; existing databases NOT corrected (BLOCKED — DATABASE OWNER VERIFICATION).** The handoff (permissions table), `docs/spec-digest.md` and `docs/setup.md` all say day close and reopen are owner-only. Migration `0033` (commit `bc256c4`) **was merged into `master`** (pull request 2, 2026-12-16) with an `UPDATE role_permissions ... 'manager' ... 'day.close'` statement; this branch removes that statement from the file and sets `src/shared/permissions.ts` `day.close: ["owner"]`, with `tests/unit/migration-permissions.test.ts` forbidding any migration from widening a permission. **Editing the file does not change any database that already ran 0033**: the migrator compares only journal timestamps, never the stored hash. Production is documented as already migrated to 0033 before this branch existed, so it very probably ran the original statement (inference, not observation); shared staging, Preview and demo data are in the same position. Whether any of them holds manager `day.close = true`, and whether a manager has closed a day, has **not been checked**. The read-only verification queries, how to read them and the correction strategy are in `docs/migration-0033-day-close-verification.md`. Still a founder decision: whether a client's managers may ever close the day (no screen edits role permissions, so it would be a database edit). Nothing was changed in any database.

## Defects found and fixed in this cycle
- **Install blocker (found by the fresh-install rehearsal):** files that run in Linux containers were CRLF in this working copy, so the database container skipped `01-app-role.sh` (`/bin/sh^M: bad interpreter`) and `migrate` stopped with "nexora_app role does not exist". Converted `Dockerfile`, `.dockerignore`, `scripts/*.sh`, `deploy/Caddyfile`, `db/docker/init/01-app-role.sh` to LF (the index and `.gitattributes` already require LF, so a clone is correct); documented in `client-deployment.md`.
- `scripts/client-preflight.mjs` now also refuses reused secrets, repetitive secrets, a missing or placeholder/localhost domain and a missing backup passphrase file path (13 tests in `tests/unit/client-preflight.test.ts`).
- `/setup` wording corrected (404 page, HTTP status 200).

## Verification on the final tree
| Check | Result |
| --- | --- |
| Full suite, PostgreSQL 16 | 123 files, **1078 tests passed** (184 s) |
| Full suite, PostgreSQL 18 (`PG_IMAGE=postgres:18-alpine`) | 123 files, **1078 tests passed** (154 s) |
| `tsc --noEmit`, `npm run lint`, `npm run db:check` | clean / clean / "Everything's fine" |
| Production build and Docker image | built (the image build runs `npm run build`) |
| `git diff --check` | no whitespace errors (only CRLF conversion notices) |
| Secret scan of changed and untracked files | nothing found (one synthetic phone number in a redaction test fixture) |
| Fresh install (disposable, PostgreSQL 16, compose project `nexora-p4`) | preflight OK; 34 migrations; grants verified; `/api/health` ok / ok / current / config ok; first shop and owner created through `/setup`; `/setup` then shows Page not found; `nexora_app` is not superuser, cannot UPDATE or DELETE `audit_log`, cannot DELETE `ledger_entries`, cannot CREATE in `public`; manager `day.close` = false |
| Backup and restore (compose `backup` service) | AES-256 gpg file + checksum written; restore into an empty database matched counts (1 shop, 1 user, 1 audit row, 34 migrations); a second restore into the non-empty target was refused; the runtime role was denied until `db:grants` was re-run, then could read and still could not delete audit rows |
| Crash recovery | `kill -9` of the app process: container restarted by policy, health ok again; the app container has no owner connection string; no secret names in its log |
| Not re-run this cycle | PostgreSQL 18 compose install, Caddy HTTPS and the log redaction scan (done in the Prompt 3 section on the same Dockerfile and compose file; only LF normalisation, preflight, permissions and tests changed since); sign-in and owner PIN through the browser (SMS cannot be delivered here; PIN and sign-in are covered by the identity tests in the full suites) |

## Verdicts
| | Verdict | Why |
| --- | --- | --- |
| 1. Application readiness | **READY as a release candidate, after review and commit** | Both decisions resolved as above; 1078/1078 on PG16 and PG18; lint, types, schema check and build clean. Open: full CSP is report-only (architecture decision), no automated vulnerability scanner or penetration test was run, accountant sign-off for Business Accounts |
| 2. Client installation readiness | **READY (rehearsed on Docker)** | Fresh install, restricted role, backup, restore, crash recovery verified. Not verified: a public domain with a real certificate, a real Linux host, nginx, bare-metal install, a genuine upgrade between two releases |
| 3. Client-specific production activation | **NOT READY** | No client server, domain/DNS, certificate, client database, owner/app credentials, off-server backup destination, passphrase custody, client MSG91 account with sender id and DLT template, first administrator, or client acceptance has been provided |
| 4. Overall go-live | **NOT READY** | Verdict 3; plus the uncommitted work still needs review and a release commit |
| 5. Production deployment happened | **NO** | No client target exists or was authorized; nothing was deployed, pushed or merged. The Vercel Hobby project and Neon staging are rehearsal-only and must never hold a commercial client |

## Open items
Founder: whether managers may close the day; Business Accounts and accountant sign-off; client business-rule acceptance; confirm and authorise the exact diff before any commit, push, merge or deployment. Client: everything listed under verdict 3. Engineering: CSP enforcement, security scanner, MSG91 delivery test, public-domain HTTPS. The historical Production owner password remains compromised and was never used, printed or copied; rotating it is a separate founder-approved action. The stray Docker volume `nexora-preview_nexora-db` was not created here and was left untouched.

## First-administrator flow fix (2026-12-25, after `cdf3370`)
Reported: after first-owner creation the browser showed "Page not found". Traced in a disposable stack with a 40 ms page-state poller: the creation itself always went `/setup` to `/login?setup=done` (Sign in) with the owner created in one transaction; the "Page not found" was the **next visit to `/setup`**, where the guard deliberately called `notFound()`. Root cause: a post-setup refresh, back button or bookmark of `/setup` ended on a not-found screen that looks like a failed setup (and, because the page streams, with HTTP status 200). Fix: `/setup` now redirects to `/login` once a shop exists (`SETUP_CLOSED_PATH`); the action still redirects to `SETUP_DONE_PATH`. Unchanged: the token check, the advisory lock plus in-transaction check (only one shop can ever be created), no default PIN, no demo or fake SMS in production. Tests: `tests/settings/setup-flow.test.ts` (failed transaction leaves nothing and retries cleanly, owner has no PIN and no session until a real one-time-code sign-in, a second setup is refused, destinations and guard order, unauthenticated tokens rejected and the protected layout requires a session) plus the existing `tests/settings/setup.test.ts` (concurrent setups, wrong token, disabled without token, redacted audit). Browser (disposable, PostgreSQL 16 compose stack): wrong token shows an error and creates nothing; correct token goes to Sign in; revisiting `/setup` goes to `/login`; unauthenticated `/dashboard`, `/billing`, `/settings`, `/inventory`, `/reports` return 307 to `/login`; with a session minted by the real sign-in service in the disposable network (SMS cannot be delivered there), `/login` goes to `/dashboard` and `/settings` loads. Setup token not present in app logs.

# Workstreams 1 and 2: environment separation and security hardening (2026-12-26, uncommitted)
Scope: working tree on `release/client-readiness-2026-12-25` (HEAD `0af6595`). Nothing pushed, merged, deployed or rotated; no database, Netlify, Vercel or staging access; synthetic values only. Existing audit findings reused (no new broad audit); only gaps confirmed by reading the code were changed.

## Workstream 1: environment separation
| Gap found | Fix | Evidence |
| --- | --- | --- |
| No explicit installation kind; demo and live rules were implied by `NODE_ENV` plus `DEMO_MODE` | `APP_ENV` (development, test, demo, staging, production) with a strict derivation when unset: `DEMO_MODE=true` means demo, any other `NODE_ENV=production` server is production (`src/server/env.ts`) | `tests/unit/environments.test.ts` (derivation, an unknown label never relaxes rules) |
| `DEMO_MODE=true` could be combined with a real SMS provider; staging/production could carry demo or seed switches | Refused at validation: demo needs `SMS_PROVIDER=demo` and vice versa; staging/production need `msg91`, refuse `DEMO_MODE`, `SEED_ALLOW`, `DEMO_SEED` (explicit `false` is fine) | same file; the live demo configuration (no `APP_ENV`) still validates |
| `isDemoMode()` trusted `DEMO_MODE` alone | False for staging and production even if the flag leaks in; "Explore the demo" and every `assertNotDemo` guard follow it | same file |
| Environment was validated only on first use | `register()` in `src/instrumentation.ts` validates database and sign-in settings at server start (production only, skipped during `next build`); names and reasons, never values; owner role, console/demo provider, weak secrets stop the boot | Real `next start` rehearsal: console provider and a leaked `DEMO_MODE` in `APP_ENV=production` both refused with a clear list; a valid set booted, `/api/health` `config: ok`. Unit tests of `register()` |
| `CRON_SECRET` unvalidated | 32+ characters when set | tests |
| Client Compose could in principle be given a wrong class | `APP_ENV: production` fixed in `deploy/docker-compose.client.yml`; preflight refuses another `APP_ENV` and a weak `CRON_SECRET`; Compose passes no demo or seed variable | `tests/unit/client-preflight.test.ts`, `environments.test.ts` |
| Templates stale or missing | `.env.example` rewritten for SMS, `APP_ENV`, `DEMO_MODE`, client-IP and cron settings; new `deploy/env.staging.example`, `deploy/env.demo.example`; `deploy/env.client.example` notes; new `docs/environments.md` (matrix and rules); `client-deployment.md` variable table | a test fills each template's placeholders and checks it validates; no real secret in any template |

## Workstream 2: security
| Area | Result |
| --- | --- |
| Authentication, sessions, cookies, OTP, PIN, brute force | Reviewed from the existing audit and code: opaque hashed tokens, `__Host-` cookie, per-phone, per-IP and global limits, 5-attempt lock, owner/staff TTL, deactivated users cut off. No new defect found; not re-tested beyond the existing suites |
| Authorization and IDOR | New source guards (`tests/security/access-surface.test.ts`): every server-action file except sign-in and setup resolves a session or permission; every API route is on a reviewed public list or reads the session; the two secret-protected routes fail closed. Existing isolation, permission and hardening suites unchanged and green |
| Owner setup | Constant-time token compare, advisory lock, single shop, redirect after setup (existing tests). **Residual:** no attempt throttle on `/setup` token guesses (needs a 32+ character token; infeasible to guess, not changed) | **[SUPERSEDED by Prompt 5 section B: wrong `/setup` tokens are now rate limited]**
| **Fixed:** unbounded body on unauthenticated routes | `/api/csp-report` and the WhatsApp webhook buffered the whole body before checking its size. New `src/server/bounded-body.ts` refuses on declared length and stops reading at the cap; tests prove the stream is abandoned early |
| **Added:** security headers | `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy: same-origin`, `X-Permitted-Cross-Domain-Policies`, wider `Permissions-Policy`; list moved to `src/server/security-headers.ts` and pinned by a test; verified on a running production server |
| Secrets in bundles, logs, source | No `NEXT_PUBLIC_*` anywhere; client components read no environment; nothing logs a secret-named variable (tests). Startup and health output carry names and reasons only (test with sentinel values) |
| XSS, SQL injection | Existing `tests/security/injection-and-xss.test.ts` (Drizzle parameterisation, no HTML sinks) unchanged |
| CSRF | `SameSite=Lax` plus the framework's Origin check (verified live earlier: forged Origin refused). Unchanged |
| Tenant isolation | Application-level `shop_id` filtering with isolation tests; one shop per database by design (F-016 stands for shared-database SaaS) |
| Dependencies | `npm audit --omit=dev`: **0 vulnerabilities**. `npm audit` (all): 11 moderate, all in development or test tooling (drizzle-kit's esbuild dev server, testcontainers' glob/minimatch, shadcn CLI's postcss-selector-parser); `npm audit fix` changes nothing and the rest needs `--force` major upgrades, so none applied. They do not ship in the runtime image |

## Verification
| Check | Result |
| --- | --- |
| New tests | 21: `environments.test.ts` (14), `access-surface.test.ts` (6), preflight (1); `public-demo.test.ts` now sets `SMS_PROVIDER=demo` with `DEMO_MODE=true` because that pairing is now the only valid demo configuration (no assertion removed) |
| Full suite PostgreSQL 16 | 128 files, **1118/1118 passed** |
| Full suite PostgreSQL 18 | 128 files, **1118/1118 passed** |
| `tsc --noEmit`, `npm run lint`, `npm run db:check` | clean / clean / "Everything's fine" |
| Production build | passed |
| Live running-server rehearsal (local `next start`, synthetic values) | bad environments refused at start; valid one boots; headers present |

## Client-only activation (unchanged by this work, still required)
Client server and domain with DNS and a public certificate; client database and the two role passwords; client MSG91 account, sender ID and DLT-approved template (real delivery untested); off-server backup location and passphrase custody; first-administrator setup with `SETUP_TOKEN` removed afterwards; client acceptance and the owner's decision on managers closing the day; accountant sign-off for Business Accounts.

## Remaining blockers and notes
- Full CSP still report-only (architecture decision); no automated scanner or penetration test run; no `/setup` attempt throttle. **[SUPERSEDED by Prompt 5 sections B and C: `/setup` is rate limited; an origin-allowlist CSP is enforced, strict nonce CSP still report-only]**
- The deployed public demo and staging are untouched: the demo has no `APP_ENV` (derived as demo, still valid). Optional founder action: add `APP_ENV=demo` in Netlify at the next deploy. Existing Preview/staging variables were not inspected here; if staging carries `SMS_PROVIDER` other than `msg91`/demo, the new start check will refuse it on its next deploy, so set `APP_ENV` and a valid provider there first.
- The historical Production credential remains compromised and was not touched.
- All of this work is uncommitted.

# Workstreams 3 and 4: database readiness, backup and recovery (2026-12-26, uncommitted)
Scope: working tree on `release/client-readiness-2026-12-25`, after the Workstream 1 and 2 changes. Disposable Testcontainers databases and disposable `postgres:16` / `postgres:18` tools containers only; synthetic data. No production, staging or demo database touched; nothing pushed, merged, deployed or rotated. Earlier evidence reused (restricted role, append-only triggers, grants inventory, concurrency suites, 2025-12 backup rehearsals); only gaps found below were changed.

## Workstream 3: database
| Check | Result |
| --- | --- |
| Least privilege, append-only history, grants | Already covered (`tests/db/app-privileges.test.ts`, `schema.test.ts`): runtime role plain `LOGIN`, no DDL, cannot update, delete or truncate journals, ledger, stock movements or audit, even the owner is stopped by triggers. Unchanged |
| **Gap fixed:** foreign keys without a lookup index | 19 FK columns that reports and screens join on had no index (for example `payments.invoice_id`, `journal_lines.account_id`, `credit_notes.customer_id`, `bank_statement_lines.statement_id`, `sessions.user_id`). Forward migration **0034_fk_lookup_indexes** (generated by drizzle, `CREATE INDEX` only, schema files updated, `db:check` clean). `tests/db/structural-integrity.test.ts` now fails on any new unindexed foreign key; the remaining ones (actor columns such as `created_by`, single-shop `shop_id`, and 20 named parent-side lookups) are an explicit, reasoned list. The migration takes a short write lock per table while indexes build: run it at upgrade time, not mid-trading |
| Exact money types | No float, real or money column; every `*_paise` column is `bigint` except `round_off_paise` (a bill's rounding, always under 100). Test added |
| Journal balance | Enforced in the database by deferred constraint triggers (verified present; unchanged) |
| Shop scoping | Every table has `shop_id` or a foreign-keyed parent that does; test added. **Accepted, not changed:** `audit_log`, `idempotency_keys`, `import_jobs`, and the two cache tables have `shop_id` without a foreign key to `shops` (audit rows are meant to outlive what they describe; one shop per database) |
| Migrations ordered and documented | `tests/db/migration-recovery.test.ts`: journal contiguous, timestamps increasing, one SQL file per entry, snapshot per entry, LF endings; no migration truncates, drops or rewrites history tables (the released 0029 backfill of `godown_id` is the single, named exception) |
| **Migration failure and recovery (induced, not read from source)** | A disposable database is migrated, then a broken extra migration (first statement creates a table, second fails) is run: the run fails, the table list and migration history are exactly as before (nothing half applied), and the real set still applies as a no-op. Re-running the real migrations changes nothing |
| Existing installations | 0034 only adds indexes (test asserts it), so an upgrade over existing data cannot change data |
| **Gap fixed:** connection pool could hang | `connectionTimeoutMillis` 5 s (pool exhausted or database down fails fast instead of hanging the counter), idle recycling at 30 s, TCP keep-alive; statement 10 s, lock 3 s and idle-in-transaction 30 s timeouts retained (per connection, or per transaction behind a pooler). Tests in `tests/unit/db-connection.test.ts` |
| **Gap fixed:** demo data in a live database | `/api/health` now reports `config: invalid` (503) when a server that is not the public demo finds a shop flagged `demo` (only the demo seed writes that flag). The seed scripts and preflight already refuse production; this catches a wrongly restored or pointed database. Test in `health-config.test.ts`. Per-client isolation is by design one database, role pair and secrets per installation (Compose project); nothing is shared |
| Concurrency | The existing race suites (double bills, last units, parallel payments, receipts, returns, adjustments, setups, sign-ins) stand. **New** `tests/acceptance/concurrency-mix.test.ts`: ten bills at once, then bills, cancellations and receipts together on one customer and product: no deadlock or serialization error, only business refusals, journals balanced, party balances equal the ledger, stock equals movements, invoice numbers gap-free |

## Workstream 4: backup and recovery
New or changed scripts (all LF, `bash`, run in the PostgreSQL tools image): `scripts/backup-cycle.sh` (backup, verify, off-server copy, optional restore drill, retention, `last-backup.status`; exit non-zero on any failed step), `verify-backup.sh`, `backup-offsite.sh`, `backup-retention.sh`, `restore-drill.sh`, `verify-restore.sql`; `backup.sh` and `restore.sh` unchanged. The Compose `backup` service now runs the cycle; systemd units `deploy/nexora-backup.service` and `.timer`; plan, retention, recovery steps, objectives and responsibilities in new `docs/backup-recovery.md`; `client-deployment.md` section 7 and variable table updated.

Evidence (`tests/db/backup-restore.test.ts`, 13 tests, the real scripts in a `postgres:<major>` container against a Testcontainers server of the same major version; **passed on PostgreSQL 16 and 18**):
- backup is AES-256 `gpg` (not a `PGDMP` header), the checksum file has no folder, no plaintext or partial file remains, no password in output; refused: missing, empty or group-readable passphrase file; a failed dump leaves no file;
- the pair copied to another folder verifies; one damaged byte, a missing checksum and a wrong passphrase are each detected;
- restore into a new, empty, separate database after real shop activity (product, stock, customer, two bills): a content digest of **every table** (row count and hash) and of the migration history equals the source; after `apply-app-grants.mjs` the application role can read and write data but cannot delete audit rows, update journals, truncate the ledger or create tables;
- `verify-restore.sql` passes on the restore, and a second migrate run is a no-op; restore refuses a non-empty database and a damaged file and leaves the target empty;
- restore drill passes and drops its scratch database; **fails on a backup whose party balances drifted from the ledger** (`party_balance_mismatches`), exits non-zero, still cleans up; it can only create and drop `nexora_drill_*` databases;
- off-server copy is verified at the destination and refuses an unmounted destination; retention dry run changes nothing, apply removes only old named backups beyond the newest N and never other files, a stalled job keeps the newest N, bad numbers are refused;
- the cycle with off-server copy and drill reports `ok`; with no destination it honestly reports `ok-local-only`; a failing database records `failed`, exits 1 and leaves no backup file.

## Verification
| Check | Result |
| --- | --- |
| New tests | 26 (backup-restore 13, migration-recovery 5, structural-integrity 5, concurrency-mix 1, db pool 1, health 1) |
| Full suite PostgreSQL 16 | 132 files, **1144/1144 passed** |
| Full suite PostgreSQL 18 | 132 files, **1144/1144 passed** |
| `tsc --noEmit`, `npm run lint`, `npm run db:check`, production build | clean / clean / "Everything's fine" / passed |
| Existing database counts in tests | migrations 34 to 35 (two assertions updated) |

## Not verified here / remaining
- **Client-only (activation tasks, not defects):** off-server destination and its credentials or ssh keys; passphrase custody and the offline copy; who monitors `last-backup.status`; retention the client wants; a second or scratch server for drills; schedule time.
- **Not rehearsed:** the ssh/scp form of `BACKUP_OFFSITE_DEST` (only a local or mounted folder was tested); the systemd timer and the Compose `backup` service end to end on a real Linux host (the scripts they call were); a restore onto a different physical server; a bucket or NAS; backups of a database larger than the test data (timing).
- **Not provided:** point-in-time recovery, continuous replication, automatic alerting on a failed backup (the status file and exit code exist; a monitor must read them).
- The 20 parent-side foreign keys without an index are accepted for single-shop data volumes; revisit if a client has very large tables.
- Everything in this section is uncommitted; migration 0034 has not met a real existing client database (additive, indexes only).

# Prompt 3: business workflows and integrations

## Workstream 5: workflows verified (existing suites re-run, no rule changed)
Products, units, pricing, stock, godowns, parties and balances, sales and part payments, receipts, purchases and goods receipts, supplier payments, sales and purchase returns, cancellations (refunded payments stay in gross "Payments received", refunds reported separately), expenses, cash and bank, day close (owner-only), adjustments and movement history, reports and exports, staff, permissions and approvals, audit rows. Each already had tests for duplicates (idempotency replay), races, partial payments, cancellations and reversals. Probed on a disposable DB: zero, negative, fractional, future-dated, over-paid and switched-off-product inputs are refused with a clear message.

## Gaps found and fixed
| Gap | Fix | Evidence |
| --- | --- | --- |
| A return on a credit or part-paid bill could be settled as a **cash/UPI/bank refund for more than the customer paid** (a bill sold on credit refunded in cash, with the dues left standing). | `assertRefundCovered` in `src/modules/sales/returns.ts`: money back is capped at what was paid on the bill (net of refunds) or the credit the customer holds after the credit note; the rest must reduce dues. Inside the transaction, after the party lock. | `tests/sales/returns-refund-cap.test.ts` (5) |
| A purchase return could take a **refund from a supplier we still owe**. | `src/modules/purchasing/returns.ts`: a refund is allowed only for the part above what we owe; otherwise choose credit. | `tests/purchasing/returns.test.ts` updated, `tests/banking/bank-routing.test.ts` fixture pays the supplier first |
| WhatsApp settings were unvalidated at start; a real provider was possible in the demo. | `startupEnvProblems`: provider must be empty, `none` or `meta`; `meta` needs token and phone number id; the demo may never enable it; webhook secrets 16+ chars. `getReminderProvider` returns null in demo. | `tests/unit/integrations.test.ts` (3) |

New refusal messages have Hindi and Hinglish translations (`server.refundExceedsPaid`, `server.supplierRefundExceeds`). Historical records are never edited; no approved business rule changed.

## Workstream 6: integrations
- **SMS/OTP (MSG91):** 10 s timeout, no automatic resend (deliberate: a resend can double-bill and confuse the user), masked phone in logs, console provider refused in production, demo sender only with `DEMO_MODE=true`.
- **WhatsApp (Meta Cloud):** outbox claimed with `FOR UPDATE SKIP LOCKED`, 15 s timeout, exponential backoff to `MAX_ATTEMPTS`, rows stuck in "sending" failed as "outcome unknown" and never resent, consent re-checked before send, HMAC webhook signature, status moves forward only, unknown ids ignored (duplicate events idempotent). Internal notifications and audit rows work with no provider.
- **PAY-006 payment-provider webhooks (O2):** none exist; guarded by a test that scans source, `package.json` and `api/webhooks` for any gateway.
- Public demo cannot send real SMS or WhatsApp (startup check, runtime guard, test).

## Client activation (not code defects)
MSG91 account, sender ID, DLT entity and template approval, auth key; WhatsApp Business account, approved template, access token, phone number id, app secret and verify token; a scheduler calling the cron route with `CRON_SECRET`. None are in the repo; set them only in the client's secret store.

## Verification
| Check | Result |
| --- | --- |
| New tests | 8 (refund cap 5, integrations 3), plus 2 updated |
| Full suite PostgreSQL 16 | 134 files, **1152/1152 passed** |
| Full suite PostgreSQL 18 | 134 files, **1152/1152 passed** |
| `db:check` | "Everything's fine" |
| `tsc`, `lint`, build | clean |

## Not verified / remaining
- Real MSG91 and Meta delivery (no credentials, no real sends by design).
- Webhook status arriving before the provider message id is stored is ignored (minor; Meta resends).
- Everything is uncommitted.


# Prompt 4: deployment automation, monitoring and final certification (2026-12-26, uncommitted)
Reuses all earlier evidence; nothing deployed, pushed, merged or sent; rehearsals ran only in a disposable Docker project (`nexora-p5`, port 3100, synthetic secrets generated outside the repo, torn down with its volumes and images afterwards).

## Workstream 7: deployment automation
| Requirement | Status | Evidence |
| --- | --- | --- |
| Repeatable install of a fresh isolated client | **DONE AND VERIFIED** | `scripts/deploy.sh install`: preflight, build, db, migrate, start, wait for health, smoke test. Rehearsed end to end in 2 min 1 s: 10/10 smoke checks. Isolation by `COMPOSE_PROJECT_NAME`, own env file, volumes, backups: `docs/client-provisioning.md` |
| Container config, build, startup, health | **DONE AND VERIFIED** | Image builds with `npm run build`; compose app container healthy; Dockerfile `HEALTHCHECK`; non-root user; runtime container has no owner connection (checked in the running container and by `tests/unit/deploy-config.test.ts`) | **[CORRECTED by the final code review: before its fix the image contained `deploy/.env` and `deploy/backup-passphrase`; see "Final code review: blockers fixed"]**
| Graceful shutdown | **DONE AND VERIFIED (with a limit)** | **Defect fixed:** the image ran `npm start`, and npm does not forward SIGTERM; now `node_modules/.bin/next start` with `init: true` and `stop_grace_period: 30s` (db 60 s). Measured: `docker stop` completes in 0.7 s, exit 143 (terminated by SIGTERM, not a drained exit 0), restart healthy. In-flight requests are not drained: a cut request rolls back its transaction, and idempotency keys make a retry safe (existing race and replay tests) | **[SUPERSEDED by Prompt 5 section A: `scripts/serve.mjs`, bounded drain, exit 0 or 1, pool closed; the 143 and "not drained" statements here were wrong]**
| Config gap fixed | **DONE AND VERIFIED** | Compose did not pass `CRON_SECRET` or any WhatsApp setting to the app, so the reminder job and the new status route could never be enabled in a Compose install. Now passed through; preflight requires a distinct 32+ char `CRON_SECRET` and validates WhatsApp settings (6 new preflight cases) |
| Migrations safe on install and upgrade | **DONE AND VERIFIED** | `migrate` runs before the new app starts and a failure aborts with the old version untouched; migrations are per-file transactions; 0034 recovery tests (Prompt 2); rehearsed rc1 to rc2 upgrade |
| Upgrade procedure | **DONE AND VERIFIED (code path same)** | `scripts/deploy.sh upgrade`: refuses bad config, backup first (aborts if it fails), build, migrate, start, health, smoke; rehearsed OK in 1 min 16 s with a real encrypted backup. Both releases were the same code: a genuine two-release upgrade has not been rehearsed (no earlier release carries the role contract) |
| Failed deployment is never silent | **DONE AND VERIFIED** | Rehearsed: wrong owner password aborted at the backup step with "Nothing was changed" and the app stayed on rc2 healthy; a short `CRON_SECRET` was refused by preflight; each failure exits 1 and is appended to `deploy/.deploy-state` |
| Rollback | **DONE AND VERIFIED (application only)** | `scripts/deploy.sh rollback` put rc1 back, health ok. Database rollback = restore the pre-upgrade backup (`docs/backup-recovery.md`, restore proven in Prompt 2); additive-only caveat documented |
| Validation and smoke scripts | **DONE AND VERIFIED** | `scripts/smoke-test.mjs` (10 checks: health incl. version, sign-in, headers, HTTPS redirect, signed-out redirect, setup closed/open, scheduler and monitor routes closed, webhook unsigned refused, no payment-gateway route, detailed status). Failure paths shown against a live install and in `tests/unit/deploy-config.test.ts` (4 tests). Bug found and fixed by the rehearsal: `/setup` returns HTTP 200 even when closed (streamed redirect), so the check reads the body |
| Required infrastructure, DB provisioning, env vars, domains, HTTPS, secrets documented | **DONE AND VERIFIED (docs)** | `docs/client-provisioning.md`, `docs/client-deployment.md` sections 3 to 5, `deploy/env.client.example` (placeholders only; test asserts no real value) |
| Credentials outside source control | **DONE AND VERIFIED** | `.env*`, `deploy/.deploy-state`, `deploy/.previous-version`, `deploy/backup-passphrase` ignored; secret scan of the rehearsal's logs: no secret value present |
| Provisioning a client without touching the demo | **DONE AND VERIFIED (docs and guards)** | `docs/client-provisioning.md` section 5; client install refuses `APP_ENV` other than production and any demo switch (preflight, startup check, health) |
| Public domain with a real certificate; real Linux host; bare-metal install; nginx | **CLIENT-SPECIFIC ACTIVATION REQUIRED** | Caddy with a local certificate was rehearsed earlier; run the provisioning steps on the client's real server and smoke-test through the real domain |

## Workstream 8: monitoring and operations
| Requirement | Status | Evidence |
| --- | --- | --- |
| Structured logging without secrets or customer data | **DONE AND VERIFIED** | `src/server/log.ts` (JSON line, redacts sensitive keys, masks phones, cuts URLs and bearer values, never throws); OTP, action, db, health and instrumentation logs go through it; `tests/unit/log.test.ts` (3); live-install log scan found none of the six secrets |
| Health and readiness | **DONE AND VERIFIED** | `/api/health` (database, migrations current/pending/ahead/unknown, config, demo-data guard, version); new `/api/ops/status` (CRON_SECRET only): database latency, reminder queue waiting/oldest/stuck/failed, sign-in config, integrations; `tests/security/ops-status.test.ts` (2) proves closed without the secret, names problems, leaks no phone, text or secret |
| Critical dependencies covered | **PARTIALLY IMPLEMENTED** | Database, migrations, background reminder queue, sign-in config and backups (via `ops-check.sh`) are checked. MSG91 and Meta reachability are deliberately not probed (a probe would send traffic or cost money); failures surface as `otp_delivery_failed` and failed-reminder counts |
| Actionable alerting without paid services | **DONE AND VERIFIED** | `scripts/ops-check.sh`: health, detailed status, backup status file age and result, disk; plain-language reasons; optional free webhook (ntfy, chat, mail gateway), de-duplicated hourly. Rehearsed healthy, stale-backup, app-down and unreachable-webhook cases. Bug fixed: an unreadable `df` no longer alerts |
| Runbook: checks, backups, drills, incidents, recovery | **DONE AND VERIFIED (docs)** | `docs/operations-runbook.md` sections 2 to 5 (routine checks, 10-step incident procedure, honest recovery targets, restore drill) |
| Security updates, dependency updates, DB upgrades, maintenance | **DONE AND VERIFIED (docs)** | Runbook section 6. `npm audit --omit=dev`: 0 vulnerabilities today. Major PostgreSQL upgrade is dump and restore into a new volume; not rehearsed on an existing client |
| Handover checklist | **DONE AND VERIFIED (docs)** | `docs/client-handover.md` |
| Demo vs client monitoring | **DONE AND VERIFIED (docs)** | Runbook section 1 |
| External uptime checker, alert receiver, log shipping | **CLIENT-SPECIFIC ACTIVATION REQUIRED** | Client picks a free receiver; `ops-check.sh` and `/api/health` are ready |

## Final certification: all eight workstreams
| # | Workstream | Classification | Basis |
| --- | --- | --- | --- |
| 1 | Environment separation | DONE AND VERIFIED | `APP_ENV` classes, startup guard, templates, 11+ tests (Prompt 1); demo cannot enable real SMS or WhatsApp (Prompt 3) |
| 2 | Security | PARTIALLY IMPLEMENTED | Verified: access surface, bounded bodies, headers, origin check, secrets, `npm audit` 0 prod vulnerabilities. Not done: full nonce CSP is report-only (architecture decision); no DAST or penetration test; no `/setup` attempt throttle (token needs 32+ chars) | **[SUPERSEDED by Prompt 5 sections B and C: `/setup` is rate limited; an origin-allowlist CSP is enforced, strict nonce CSP still report-only]**
| 3 | Database readiness | DONE AND VERIFIED | 35 migrations, FK indexes, pool limits, structural and recovery tests on PG16 and PG18 (Prompt 2). Migration 0034 has not met a real existing client database (additive) |
| 4 | Backup and recovery | DONE AND VERIFIED (local) / CLIENT-SPECIFIC ACTIVATION for the off-server leg | Encrypted, verified, retention, restore drill; ssh/scp off-server form and the systemd timer were not rehearsed |
| 5 | Business workflows | DONE AND VERIFIED | Prompt 3: full suites plus two refund gaps fixed |
| 6 | Integrations | IMPLEMENTED BUT NOT VERIFIED against real providers | Timeouts, retries, signatures, duplicate handling tested with fakes; real MSG91 and Meta delivery untested by design; PAY-006 payment webhooks INTENTIONALLY DEFERRED (O2) |
| 7 | Deployment automation | DONE AND VERIFIED on Docker; real host CLIENT-SPECIFIC | Above | **[Qualified by the final code review: see its fixes and the open items there]**
| 8 | Monitoring and operations | DONE AND VERIFIED; dependency probes PARTIALLY; receivers CLIENT-SPECIFIC | Above |

Other classifications: **INTENTIONALLY DEFERRED:** O2 payment-provider webhooks (PAY-006), automatic OTP resend, replication or point-in-time recovery, paid monitoring. **NOT IMPLEMENTED:** DAST/penetration test, full enforced CSP, `/setup` throttle, in-flight request draining on shutdown.

## Genuine blockers (independent of any client)
1. **All work from Prompts 1 to 4 is uncommitted and unreviewed** on `release/client-readiness-2026-12-25` (never merged): needs the founder's review and approval to commit; nothing can be called a release until then.
2. **Security assurance gap:** no independent scan or penetration test, and the full CSP is report-only. Founder decision: accept for V1 (pilot with one trusted shop) or require a test first. **[SUPERSEDED by Prompt 5 section C: an origin-allowlist CSP is now enforced; the strict nonce policy is still report-only]**
3. **Accounting sign-off:** the accountant has not approved Business Accounts (it is permanent once switched on); keep it off until approved.

## Client activation tasks (not product defects)
Server, domain and DNS; client PostgreSQL passwords and `.env` secrets; MSG91 account, sender id, DLT template and a real sign-in code test; optional WhatsApp approval and scheduler; off-server backup destination and offline passphrase custody; backup timer and `ops-check.sh` schedule; alert receiver; first-administrator setup; optional data migration; restore drill on the client's machine; business-rule acceptance; handover signatures (`docs/client-handover.md`).

## Decisions still needing the founder
Approve the diff for commit (blocker 1); accept or fund security testing (blocker 2); accountant sign-off timing for Business Accounts (blocker 3); optionally add `APP_ENV=demo` to the Netlify demo at its next deploy (not required).

## Verification (final tree)
| Check | Result |
| --- | --- |
| New tests this prompt | 18 (log 3, ops status 2, deploy config and smoke 9, preflight 4) |
| Full suite PostgreSQL 16 | 137 files, **1170/1170 passed** |
| Full suite PostgreSQL 18 | 137 files, **1170/1170 passed** on the rerun; the first run had one failure in `tests/db/backup-restore.test.ts` (the scheduled-cycle test, 33 s, a Docker-heavy test under full parallel load); that file passed 13/13 alone and the whole suite passed on rerun. Treat it as a load-sensitive test, not fixed |
| `tsc --noEmit`, lint, `db:check`, production build | clean / clean / "Everything's fine" / passed (route `/api/ops/status` present) |
| Deployment rehearsal | install, upgrade, rollback, three failure paths, graceful stop, ops-check cases, log secret scan: all as above; the rehearsal project was removed |
| Line endings | Files edited by script on Windows had become CRLF; normalised back to LF (Dockerfile and shell scripts are LF-only by `.gitattributes`); `.claude/launch.json` untouched |

## Verdict
**NOT declared production-ready.** The product is a **release candidate** that is client-deployable on a Docker host with the evidence above. Blockers 1 to 3 stand. After the founder resolves them, client activation needs only infrastructure, domain, credentials, integrations, owner setup, deployment, smoke tests and acceptance, with no further development expected, except fixes from the first real-host rehearsal.


# Prompt 5: final defect closure and release verification (2026-12-26, uncommitted)
Scope: four confirmed gaps, a cross-workstream consistency review, final verification. Rehearsals ran only in disposable Docker projects (synthetic secrets generated outside the repo; all removed afterwards). Nothing committed, pushed, merged or deployed; `.claude/launch.json` untouched.

## Corrections to earlier statements in this register
| Earlier statement | Correction |
| --- | --- |
| Prompt 4, graceful shutdown: "DONE AND VERIFIED (with a limit)"; "in-flight requests are not drained" | **Wrong on both counts.** `next start` does drain (its source awaits `server.close`), but it has no upper bound, exits 143, never closes the database pool, and nothing had tested an active request. The 0.7 s stop measured an idle server. Replaced and now verified (A below) |
| Prompt 4 and earlier: "no `/setup` throttle" | Fixed (B below) |
| Earlier: "full CSP is report-only" | Still true for the strict nonce policy; an enforced origin allowlist now exists (C below). The exact wording matters: see C |
| Prompt 2/4: backup and verify scripts "DONE AND VERIFIED" on PostgreSQL 16 and 18 | **A latent defect existed**: any backup larger than the pipe buffer (about 64 KB, i.e. any real database) was reported as failed. The suites passed only because the test database sat at that size. Fixed (D below) |

## A. Graceful shutdown (VERIFIED)
- **Cause:** `next start` drains but is unbounded (only Docker's SIGKILL ends a hung request), exits 143 and leaves the pool open; the idle-only stop test proved nothing about active requests.
- **Fix:** `scripts/serve.mjs` starts the same Next.js app through its documented programmatic API; `scripts/lib/graceful.mjs` (typed by `graceful.d.mts`) owns the sequence: stop accepting, sweep idle keep-alive sockets (a socket that finishes its response while draining is idle only afterwards, so one sweep hangs; found by the first test), wait for active requests up to `SHUTDOWN_TIMEOUT_MS` (default 20 s, clamped 1 to 25 s), release the app and `globalThis.nexoraPool.end()` (itself bounded to 5 s), exit 0; a request still running at the limit is cut, exit 1, `shutdown_forced` logged; a second signal is ignored. Dockerfile `CMD ["node","scripts/serve.mjs"]`; compose passes `SHUTDOWN_TIMEOUT_MS`, `init: true`, `stop_grace_period: 30s`.
- **Evidence:** `tests/unit/graceful-shutdown.test.ts` (4: active request completes and a new connection is refused, bounded cut with exit 1, idle keep-alive does not delay, hung release is bounded and a second signal ignored); `tests/db/graceful-shutdown-transactions.test.ts` (2, real PostgreSQL: a transaction inside the request commits and the pool closes; past the bound the caller is cut and nothing is committed once the connection drops); `tests/unit/deploy-config.test.ts` updated. **Real container:** a request held open across `docker stop` was answered 204, the container exited 0 in 2.4 s, log `shutdown_started activeRequests=1` then `shutdown_complete forced=false`; a request that never finished was cut at 20.0 s, exit 1, `docker stop` took 20.4 s, `shutdown_forced` logged; a start with an invalid production environment still refuses to boot through the new entry point (instrumentation guard), and the install, health and 10-check smoke test pass on it.
- **Limits:** a cut request's transaction is rolled back by PostgreSQL when the process exits (shown by dropping the connection in the test and by the exit in the container; not separately observed server-side in the container). An unbounded-length upload would be cut at the bound.
- Files: `scripts/serve.mjs`, `scripts/lib/graceful.mjs`, `scripts/lib/graceful.d.mts`, `Dockerfile`, `deploy/docker-compose.client.yml`, `docs/client-deployment.md`, `docs/operations-runbook.md`, two test files above.

## B. `/setup` token protection (VERIFIED)
- **Fix:** `src/modules/identity/setup-limit.ts` (`checkSetupToken`), called from `runFirstTimeSetup` with the caller address from `clientIpFromRequest(await headers())` in `src/app/(auth)/setup/actions.ts`. Only WRONG tokens count; limits are 5 per address per 15 minutes and 60 per hour for the server; the limit check, the comparison and the count run in one transaction under advisory locks, so parallel guesses cannot pass the check together; the check precedes the comparison, so a blocked caller learns nothing; counters reuse `otp_requests` (no migration; prefixed keys `s`+9 hex and `SETUP-FAIL`, written consumed and expired, raw addresses never stored). The one-shop guarantee and the first-owner flow are unchanged (their tests pass).
- **Evidence:** `tests/settings/setup-rate-limit.test.ts` (6: blocked after 5 wrong tokens even for the correct one; another address and one honest typo still succeed and exactly one shop exists; forged left-hand `X-Forwarded-For` entries share one bucket; global ceiling; 20 parallel guesses yield exactly 5 refusals and 15 rate-limited; window expiry, no raw address stored), `tests/settings/setup-action-ip.test.ts` (1: the real server action, forged headers), existing `setup.test.ts` and `setup-flow.test.ts`. In the rehearsal container a wrong token through the real form returned "The setup token is not correct." and wrote one address counter and one global counter (consumed). Hindi and Hinglish messages added (`server.setupTooMany`, `server.setupTooManyGlobal`).
- **Limits:** with `TRUSTED_PROXY_HOPS` set wrongly, or an app exposed without its proxy, the address is whatever the first hop supplies (existing, documented behaviour of the shared mechanism); the server-wide ceiling still applies. An attacker who burns the 60-per-hour ceiling can delay the legitimate owner by up to an hour; the 32-character token makes guessing infeasible regardless.

## C. Content Security Policy
- **Decision: an origin-allowlist CSP is now ENFORCED. The strict nonce CSP is still REPORT-ONLY.** Do not call the application "strict CSP".
- **Measured blockers for the strict policy:** on the production build `/login` carries 22 `<script>` tags and 8 have a nonce; 14 (static-shell chunks) do not, and with `'strict-dynamic'` a browser blocks them (the app would not start). The Next.js CSP guide states partial prerendering is incompatible with nonce CSP. Remediation options (SRI/hash, dynamic rendering, hashes for the inline scripts) are listed in `docs/deployment.md` section 11.
- **Enforced policy** (`enforcedCsp()` in `src/server/csp.ts`, sent by `next.config.ts`): `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; report-uri /api/csp-report` (`'unsafe-eval'` only under `next dev`). It stops third-party loading and cross-origin sending; it does NOT stop injected inline script.
- **Evidence:** production image in demo mode, real browser: demo sign-in (server action), 22 client-side route changes, 4 full loads, theme toggle: 0 `securitypolicyviolation` events, no broken images, hydrated. `tests/unit/csp.test.ts` pins the policy, the header, and that the strict policy is only ever sent as report-only.
- **Not exercised under the enforced policy:** print/PDF views, file downloads, the offline queue and service worker, WhatsApp share links. Check `csp_violation` log lines on the first client install.
- **Explicit V1 security acceptance needed from the founder:** accept shipping with the enforced allowlist plus report-only strict policy (and no penetration test), or require the strict-policy work first.

## D. PostgreSQL 18 reliability (ROOT CAUSE FOUND AND FIXED)
- **Reproduced** in the full PG18 suite (2 of 5 runs failed; each time the second scheduled cycle in `tests/db/backup-restore.test.ts`, "backup step", with no reason shown). Peak shared test-database connections were 59 of 100, so connection exhaustion was ruled out.
- **Cause (a real product defect, not the test):** `scripts/backup.sh` verified its own output with `gpg --decrypt | pg_restore --list`. pg_restore stops reading after the table of contents, so gpg met a closed pipe ("error writing to '-': Broken pipe") on any dump larger than the pipe buffer, and `set -o pipefail` failed the backup. Isolated rig: **36 of 36 runs failed on a 1 MB dump**; the test database sits near the buffer size, so only timing under load decided pass or fail. `scripts/verify-backup.sh` had the same pattern. A client's real database would have failed every scheduled backup.
- **Fix:** `scripts/backup.sh` and `scripts/verify-backup.sh` drain the rest of the stream after pg_restore (and report gpg's message on failure, never the passphrase); decrypting to the end now also detects truncated or damaged files, which the old check could not. After the fix: 24 of 24 concurrent runs passed on the same 1 MB dump.
- **Evidence:** new regression test (a multi-megabyte database is backed up and verified; a truncated copy with a recomputed matching checksum is refused); `tests/db/backup-restore.test.ts` 14/14; compose backup with `RESTORE_DRILL=1` in the rehearsal: `ok-local-only` (backup, verify, restore drill reconcile); full suites below.
- Parallel coverage was not reduced and no timeout was changed.

## Cross-workstream consistency review (integration defects only)
| Area | Result |
| --- | --- |
| Environment validation vs demo/production | consistent; the new `SHUTDOWN_TIMEOUT_MS` is clamped in code, not an env-class setting; `CRON_SECRET` is now required by the preflight and passed by compose |
| Compose variables and startup validation | every variable the app reads is passed (test); invalid production environment still refuses to start under the new entry point (rehearsed) |
| Migration 0034 and ordering | journal and files agree (35 entries), `db:check` clean; no new migration this prompt (the setup limiter reuses `otp_requests`) |
| Backup, encryption, checksum, restore, status | defect found and fixed (D); status file, retention, off-server copy, restore drill re-run in the suite and rehearsal |
| Install, upgrade, rollback | install and drain rehearsed on the final tree; upgrade and rollback were rehearsed in Prompt 4 on the previous entry point and are not re-run end to end (only the container entry point changed) |
| Monitoring endpoints, scripts | unchanged and tested; `shutdown_*` events added to the log vocabulary and the runbook |
| Headers, logging, secrets | enforced CSP added; scan of the full change set for credentials found only a synthetic test fixture; log scan of the rehearsal found no secret value |
| Business workflows | no business code changed this prompt; full suites include the approved-rule tests |
| Documentation vs code | docs reference existing scripts (checked mechanically; only two older Vercel-era audit documents mention the retired `scripts/migrate-on-deploy.mjs`, left as history); CSP and shutdown sections rewritten to match measured behaviour |

## Final verification (2026-12-26)
| Check | Result |
| --- | --- |
| `tsc --noEmit`, `npm run lint`, `npm run db:check`, `npm run build` | all clean |
| Full suite, PostgreSQL 16 | 141 files, 1185 tests passed |
| Full suite, PostgreSQL 18 (`postgres:18-alpine`) | 141 files, 1185 tests passed on two consecutive runs after the fix (the same run failed 2 of 5 times before it) |
| Backup and restore suite alone | 14 of 14 (13 earlier plus the large-database regression) |
| `npm audit --omit=dev` | 0 vulnerabilities (shipped dependencies) |
| `npm audit` (all) | 11 moderate, all in dev tooling (drizzle-kit's esbuild, testcontainers' archiver/glob/minimatch, postcss-selector-parser); not shipped in the image; `npm audit fix --force` would change major versions, so it is deliberately not applied; review separately |
| Secret scan of the 94 changed or new files | one hit, a synthetic fixture string in `tests/unit/environments.test.ts`; no real credential. Rehearsal secrets lived only in the scratchpad and were deleted |
| `.claude/launch.json` | still the user's uncommitted modification, untouched |
| Rehearsal artefacts | compose projects `nexora-p6`, `nexora-p7`, containers, images, `deploy/backup-passphrase`, `deploy/.deploy-state`, `deploy/.previous-version` all removed |
| Clean install on the final tree | `scripts/deploy.sh install` to a healthy, 10 of 10 smoke-tested stack; drain on `docker stop` (204, exit 0); compose backup with restore drill `ok-local-only`; first-run `/setup` with a wrong token refused and counted |

## Answers requested by the founder
- **Graceful shutdown genuinely verified?** Yes: unit, real-PostgreSQL and real-container evidence for both the drain (exit 0) and the bounded cut (exit 1). Not from rollback or idempotency.
- **`/setup` rate limiting verified?** Yes: service-level, action-level (forged headers) and container-level tests; first-owner and one-shop guarantees unchanged and re-tested.
- **CSP enforced or report-only?** An origin allowlist is **enforced**; the strict nonce policy is **report-only** and cannot be enforced with partial prerendering. `'unsafe-inline'` scripts remain allowed, so it is not an XSS defence. Founder acceptance needed.
- **PG16 and PG18 stable?** Yes on the evidence above (the real defect was in `backup.sh`; PG18 had only exposed it). Two consecutive green PG18 runs is evidence, not proof; watch the next runs.
- **Clean client install and recovery reproducible?** Yes in Docker on this Windows host (install, drain, backup, verify, restore drill, previous upgrade and rollback rehearsals). Not on a real Linux host with a real domain.
- **Work remaining before release approval?** Yes: the items below.

## Remaining items by category
1. **Engineering blocker:** none known. (An unreviewed, uncommitted change set of 94 files is a process blocker: nothing can ship until it is reviewed and committed by the founder's decision.)
2. **Implemented but not verified:** strict nonce CSP (report-only only); CSP behaviour for print/PDF, downloads, offline queue and WhatsApp share links; real MSG91 SMS and WhatsApp delivery; systemd backup timer; ssh form of the off-server copy; the host cron entry for `/api/jobs/whatsapp`; a genuine two-release upgrade and rollback on the final entry point (the earlier rehearsal predates `serve.mjs`; only the container command changed); a forced-stop transaction rollback observed server-side inside the container.
3. **Client-specific activation:** domain and DNS, HTTPS proxy, real Linux host, SMS/WhatsApp provider accounts and templates, per-client secrets, backup passphrase custody, off-server backup target, monitoring contact, first-owner setup and `SETUP_TOKEN` removal.
4. **External approval required:** founder acceptance of the CSP position and of shipping without an independent penetration test; accountant sign-off for Business Accounts; approval to commit, push, open or merge a PR.
5. **Intentionally deferred:** O2 features including PAY-006 payment webhooks, OTP auto-resend, replication and point-in-time recovery, dev-tooling dependency major upgrades.

## Final code review: blockers fixed (2026-12-26, uncommitted)
- **Image secrets (HIGH, fixed).** `.dockerignore` excluded `.env` only at the context root, so `deploy/.env` (every production secret) and `deploy/backup-passphrase` were copied into the app image by `COPY . .`. This made two earlier rows wrong ("runtime container has no owner connection", "credentials outside source control"); both are superseded by this fix. Now `**/.env`, `**/.env.*`, `**/.env.ops`, `**/backup-passphrase`, `**/.deploy-state`, `**/.previous-version` are excluded at any depth. Evidence: a probe build with the real `.dockerignore` and dummy files now contains only `.env.example`, `Dockerfile`, the compose file and `deploy/env.client.example`; `tests/unit/deploy-config.test.ts` pins the patterns. **Any image built earlier from a populated `deploy/` folder must be treated as exposing those secrets** (the rehearsal images were local, disposable and are deleted).
- **Secret generator (HIGH, fixed).** `openssl rand -base64 32` yields a `/` about 48% of the time, which breaks the database URLs the two database passwords are placed in. The preflight now refuses database passwords with characters other than letters, digits and `_ . ~ -` (two new refusal tests); docs and `deploy/env.client.example` now say `openssl rand -hex 32` or `npm run secret`.
- Still open from the review: MEDIUM off-server backup wiring and `ok-local-only` not alerting, pool-close not observed in a container, superseded register rows (rows above in this file still show the old shutdown, CSP and `/setup` claims); LOW items as reported. Not re-run: full suites (only the two touched test files, 36/36, plus `tsc`).

### Final code review: MEDIUM findings fixed (2026-12-26, uncommitted)
- **Off-server backup under Compose.** `scripts/backup-offsite-sync.sh` (new, host side) copies the newest pair to `BACKUP_OFFSITE_DEST`, verifies it there, applies retention to a folder destination and only then changes `ok-local-only` to `ok` (a failed copy records `failed`); `deploy/nexora-backup.service` runs it after the backup (`ExecStartPost`, `-T` added to `docker compose run`, `EnvironmentFile=-/opt/nexora/deploy/.env.ops`); `scripts/ops-check.sh` now alerts on `ok-local-only` unless `BACKUP_ALLOW_LOCAL_ONLY=1`; the volume's host path and the flow are documented in `docs/backup-recovery.md`. Evidence: `tests/unit/backup-ops-scripts.test.ts` (4: copy and mark ok, unmounted destination records failed, failed backup is not copied, the alert and its opt-out). **Not rehearsed:** the ssh/scp form, the systemd `ExecStartPost` on a real host, retention on an ssh destination.
- **Pool close in the real container.** `closeDatabasePool` (`scripts/lib/graceful.mjs`) logs `database_pool_closed {hadPool}`. In a rehearsed install (project `nexora-p8`, hex secrets, torn down afterwards) `/api/health` created the pool and `docker stop` logged `shutdown_started`, `database_pool_closed hadPool=true`, `shutdown_complete forced=false`, exit 0. Unit tests cover the helper and pin the `nexoraPool` key shared with `src/server/db.ts`. The image was also checked: `deploy/backup-passphrase` (present on disk during the build) is absent from it. Still not observed in a container: an in-flight database transaction at stop (in-process test only).
- **Register.** Superseded or corrected rows are now marked inline (CSP, `/setup` throttle, graceful shutdown, image secrets).

## Final code review: LOW findings resolved (2026-12-27, uncommitted)
| Finding | Resolution | Evidence |
| --- | --- | --- |
| Forced shutdown had no hard-exit fallback (`scripts/lib/graceful.mjs`) | **Fixed.** After cutting connections it exits 1 after at most `hardExitMs` (2 s) even if `server.close` never calls back, so Docker never has to SIGKILL (137) | `tests/unit/graceful-shutdown.test.ts` (a server whose `close` never completes) |
| Log redaction regex hid `pgCode`, `statusCode` | **Fixed.** `code` and `pin` match only as whole keys or as sign-in, verification, auth, access, security or OTP codes | `tests/unit/log.test.ts` (keeps `pgCode`, `statusCode`, `mapping`; still redacts `code`, `pin`, `signInCode`, `otpCode` and the rest) |
| Rollback printed success when the old version was unhealthy; no lock against concurrent deploys | **Fixed.** Rollback now exits 1 unless the old version answers with database and config ok (`migrations` current, or `ahead` after an application-only rollback, which is expected). `install`, `upgrade` and `rollback` take a per-project lock folder (`deploy/.deploy-lock-<project>`, ignored by Git and Docker) | Lock released on exit in the container rehearsal; rollback path is the changed code only: **a full rollback was not re-rehearsed** after this change |
| `TRUSTED_PROXY_HOPS` and `CLIENT_IP_HEADER` not passed to the app; misplaced comment | **Fixed.** Both are passed by Compose (default hops 1) and documented; comment moved to `CRON_SECRET` | `deploy/docker-compose.client.yml`, `docs/client-deployment.md` |
| Migration 0034 uses plain `CREATE INDEX` | **Accepted, documented.** drizzle runs each file in a transaction (no `CONCURRENTLY`); additive; the old code ignores the indexes, so an application-only rollback is safe. Upgrade note: run outside trading hours | `docs/client-deployment.md` section 9 |
| `outboxHealth` not shop-scoped | **Accepted, documented in code.** V1 is one shop per installation (setup refuses a second); the route is bearer-protected; returns counts only | comment in `src/modules/reporting/whatsapp.ts` |
| New refund rules are a business-behaviour change | **Informational: founder and accountant decision**, not a code defect. Rules and tests are in Prompt 3 (`tests/sales/returns-refund-cap.test.ts`, `tests/purchasing/returns.test.ts`) | listed under decisions required |
| docs cite `csp.test.ts` for the no-`dangerouslySetInnerHTML` claim | **Fixed.** Cites `tests/security/injection-and-xss.test.ts` (all of `src/`) and the layout check | `docs/deployment.md` section 11 |
| systemd unit: `$BACKUP_DIR` inside `bash -c` would be expanded by systemd | **Fixed.** `$$` escapes; `network-online.target` added for the ssh copy; `-T` for `compose run` | `systemd-analyze verify` (below) |
| Offsite sync could not retry after its own failure | **Fixed (found in this round).** A failed earlier off-server copy (`offsite_*`) is retried; a failed backup is not | `tests/unit/backup-ops-scripts.test.ts` (5) |

## Container shutdown with a database transaction in flight (VERIFIED, real containers)
Method (rehearsal project `nexora-p9`, hex secrets, torn down afterwards; helper kept outside the repo): the app's real first-run-setup request opens its real transaction, which a test session then blocks on a PostgreSQL advisory lock; `docker stop` is issued while the request is waiting inside its transaction (confirmed in `pg_stat_activity`: `application_name=nexora`, state active, wait event Lock).
| | Drain (`SHUTDOWN_TIMEOUT_MS=20000`, lock held 2.5 s) | Cut (`SHUTDOWN_TIMEOUT_MS=1000`, lock held 4 s) |
| --- | --- | --- |
| Request in flight at stop | yes (activeRequests 1) | yes |
| New request during shutdown | not answered (connection closed) | not answered |
| In-flight request | HTTP 200, correct answer, 2 rows committed | connection cut at the bound, 0 rows written (rolled back) |
| `docker stop` | 3.2 s, exit **0** | 2.4 s, exit **1** |
| Log | `shutdown_started`, `database_pool_closed hadPool=true`, `shutdown_complete forced=false` | `shutdown_started`, `shutdown_forced` (waited 1002 ms), `shutdown_complete forced=true` |
| App connections left in PostgreSQL | 0 | 0 (process exit) |
The cut case does not close the pool by design (the process exits at once); PostgreSQL removed the connections and rolled the transaction back. The transaction was held by blocking it on a lock because no application route holds a transaction open on demand.

## Off-server backup flow (VERIFIED locally; real SSH and real host NOT verified)
- **Real, in this round:** Compose `backup` service with a real PostgreSQL and gpg (volume bound to a host folder) ended `ok-local-only`; `ops-check.sh` **alerted** on it; a copy to an **unmounted folder** and to an **ssh destination nothing listens on (real ssh client, "Connection refused")** both recorded `failed offsite_*` and exit 1, never `ok`; after the destination worked the same sync **retried and recorded `ok`**; the copy at the destination was independently verified in a separate tools container (checksum, decryption with the install's passphrase, 599 archive entries); `ops-check.sh` then reported OK.
- **systemd:** `systemd-analyze verify` (systemd 257, in a Debian container) accepts `deploy/nexora-backup.service` and `.timer`; `systemd-analyze calendar` shows 02:30 daily. This is **static validation only**: units were not started, `ExecStartPost` and `$$` expansion were not exercised, and no real Linux host was used.
- **Not verified:** a successful copy over a real SSH destination (key setup, `scp`, remote checksum), retention on an ssh destination (not applied by design), the timer firing on a real host, `Persistent=true` catch-up, Docker volume permissions on a real Linux host.

## Final full regression (2026-12-27, after all review fixes, uncommitted)
| Check | Result |
| --- | --- |
| Full suite, PostgreSQL 16 (`postgres:16-alpine`, default parallelism) | **142 files, 1203 tests, all passed** |
| Full suite, PostgreSQL 18 (`postgres:18-alpine`, default parallelism) | **142 files, 1203 tests, all passed** |
| `tsc --noEmit`, `npm run lint` | clean |
| `.claude/launch.json` | unchanged since 2026-12-11; still the user's uncommitted edit; excluded from every proposed commit |
| Diff scan (97 changed or new files, excluding launch.json and generated migration meta) | only placeholders and synthetic test fixtures; no real credential; no stray files |

## Correction after the first GitHub CI run (2026-12-27)
The first Linux run of CI (pull request 5) failed 6 of 1203 tests, all in the backup path. Two causes, both invisible on the Windows Docker Desktop machine used for every earlier "passed" row in this register:
- **Shell scripts were committed without the executable bit** (`100644`). Windows bind mounts report every file as executable, so scripts that call each other directly (`backup-cycle.sh` to `backup.sh`, `restore-drill.sh` to `verify-backup.sh`, `backup-offsite-sync.sh` to `backup-offsite.sh`) worked locally and failed with "Permission denied" on Linux. The same would have broken `scripts/deploy.sh ...` and the systemd `ExecStartPost` on a Linux clone. Fixed: all ten `scripts/*.sh` are committed `100755`.
- **A test read a root-owned file** written by the tools container (mode 600) as the unprivileged CI user. Test fix only (the container hands the files back to the test), no change to the production file permissions.

Consequence for the evidence above: the local PostgreSQL 16 and 18 results are **Windows Docker Desktop results**. They are not proof that the scripts run on Linux. Linux execution is shown only by a green GitHub Actions run (ubuntu) on this branch, and a real Linux host rehearsal remains NOT DONE.

## PR #5 finalisation pass (2026-12-27)
Not merge approval and not production approval. Evidence classes are stated per row: **CI** = GitHub Actions on Ubuntu; **local** = Windows Docker Desktop (Linux containers), which is not a Linux-host rehearsal.

| Item | Result | Evidence |
| --- | --- | --- |
| Executable bit on the ten `scripts/*.sh` | FIXED (`100755`) | CI green on `5538150`: 142/142 files, 1,203/1,203 tests |
| Migration 0033 and manager `day.close` in existing databases | **BLOCKED — DATABASE OWNER VERIFICATION** | Docs corrected (0033 was merged to `master`; editing the file does not change a database that already ran it). Read-only queries and the correction strategy: `docs/migration-0033-day-close-verification.md`. No database was contacted; no result exists. |
| Owner approval PIN is optional | ACCEPTED, founder decision recorded below | Behaviour covered by `tests/identity/pin.test.ts` and `pin-stepup-sessions.test.ts` (missing, wrong, right, locked, fresh-session recovery, non-owner refused) |
| Public demo guard was a deny-list | HARDENED | Six more configuration actions guarded (`createBankAccount`, `setBankAccountActive`, `setInputGstPolicy`, `recordOpeningBalances`, `confirmOpeningBalances`, `remapImport`); `tests/security/demo-policy.test.ts` refuses to pass while any new session-taking writer is neither guarded nor explicitly classified as a demo trading action |
| Server actions flagged by the source-text guard | VERIFIED at runtime | `tests/security/server-actions-runtime.test.ts` runs the real actions with no cookie, malformed tokens and a cashier: nothing succeeds, nothing is written |
| Runtime image shipped dev dependencies | FIXED | Dockerfile now builds a `runtime` image (`npm ci --omit=dev`, non-root, no drizzle-kit or typescript) and a separate one-shot `migrate` image (full dependencies). Local rehearsal on Windows Docker Desktop: `scripts/deploy.sh install` built both, applied 35 migrations and grants, passed the 10-check smoke test, and `docker stop` drained in 1 s with exit 0 and the pool closed (project removed afterwards). Not run on a Linux host; upgrade and rollback were not repeated with the split images. |
| Base image reproducibility | RECOMMENDED, not done | `node:22-slim` is a moving tag. At release time pin `node:22-slim@sha256:<digest>` obtained from the registry that day (`docker buildx imagetools inspect node:22-slim`), record it in the release notes and refresh it by reviewed pull request. No digest was added now because none could be verified for the release date. |
| GitHub protection of `master` | IN PLACE (earlier report corrected) | The review earlier in this thread checked only classic branch protection (404) and wrongly concluded there was none. Ruleset `master protection` (id 30298211) is active: pull request required, required check `verify / Lint, types, schema and tests` with branch up to date, deletion and non-fast-forward (force push) blocked, thread resolution required, no bypass actors. Required approving reviews is 0: the repository has one collaborator, and GitHub does not let an author approve their own pull request, so requiring one would block every merge. Raise it when a second reviewer exists. |

### Owner approval PIN: decision needed, not guessed
A new client can operate without a PIN: `requireOwnerPinIfSet` (`src/modules/identity/pin.ts`) asks for nothing until the owner sets one, Settings shows "not set", and the client checklist (`client-deployment.md`, handover) has a step to set it. Making it mandatory would change onboarding (the first-run form would need a PIN step in three languages) and could lock out existing owners who have none. **Founder decision:** keep optional with the activation checklist (current), or require a PIN at first-run setup for new installs only (existing owners untouched, prompt them in Settings). Until decided, treat "owner PIN set" as a manual activation gate.

### External release gates after this pass
| Gate | Status | Why |
| --- | --- | --- |
| Real Linux host install, upgrade, rollback | OPEN | Only Linux CI and Windows Docker Desktop so far |
| Real SSH off-server backup | OPEN | Only a local folder and a failing ssh destination were exercised |
| Real systemd timer and `ExecStartPost` run | OPEN | Units only passed `systemd-analyze verify` |
| Independent security / penetration test | OPEN | None performed |
| CSP acceptance | OPEN — founder | Enforced policy still allows inline scripts; strict policy is report-only |
| Accountant approval (refund caps, `day.close`) | OPEN | No approval on record |
| Real MSG91 and WhatsApp delivery | OPEN | Needs the client's DLT template and Meta approval |
| Two-release upgrade and rollback rehearsal | OPEN | Needs two tagged releases on a real host; the image split makes a fresh rehearsal necessary |
| Migration 0034 on an existing client database | OPEN | Tested on disposable databases only |
| Production and Staging 0033 permission check | BLOCKED — DATABASE OWNER | See `docs/migration-0033-day-close-verification.md` |

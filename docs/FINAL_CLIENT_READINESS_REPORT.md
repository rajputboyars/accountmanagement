# Final client readiness report

Date: 2026-12-27. Branch `release/client-readiness-2026-12-25`, pull request 5 (draft). Based on commit `227adcc`; the commit that adds this file is the one that pushes it. **This report is not merge approval, not client-onboarding approval and not production approval.** Passing tests and green CI are evidence about the code only.

Classification used throughout: **PASS** = supported by actual evidence; **FAIL** = confirmed defect; **OPEN** = work not completed; **BLOCKED** = needs an external person, permission or infrastructure.

## Three separate milestones

| Milestone | Verdict | Why |
|---|---|---|
| 1. Ready for human merge review | **READY** (see section 10 for the conditions a reviewer still decides) | Code complete for what could be done safely; CI green; ruleset enforces the check |
| 2. Ready for client onboarding | **NOT READY** | Real-host rehearsal OPEN; database-owner 0033 check BLOCKED; accountant sign-off OPEN; founder decisions D3/D5 OPEN |
| 3. Ready for production deployment | **NOT READY** | Everything in milestone 2, plus independent security testing, CSP decision, real SMS/WhatsApp delivery and per-client release authorisation |

## 1. Verified code and test results

| Check | Result | Evidence class |
|---|---|---|
| Full test suite, PostgreSQL 16 | **PASS** 146 files, 1,230 tests | local (Windows Docker Desktop) |
| Full test suite, PostgreSQL 18 | **PASS** 146 files, 1,230 tests | local (Windows Docker Desktop) |
| ESLint, `tsc --noEmit`, `drizzle-kit check` | **PASS** | local |
| `npm audit --omit=dev` | **PASS** 0 vulnerabilities (11 moderate in development tooling only, not in the runtime image) | local and CI |
| Shell scripts: syntax and mode | **PASS** all 11 `scripts/*.sh` are mode `100755` and pass `bash -n` | local |
| Linux CI on `227adcc` (previous commit) | **PASS** run 52108762176: 144 files, 1,224 tests | GitHub Actions, Ubuntu |
| Linux CI on the commit that adds this report | **OPEN** until the run finishes (see section 2) | GitHub Actions |
| Windows Docker Desktop rehearsal with split images: install, 35 migrations, grants, 10-check smoke test, graceful stop (exit 0, pool closed) | **PASS (disposable, 2026-12-27)** | local; **not** a Linux host |

New tests in this pass: `tests/db/migration-0034-upgrade.test.ts` (0034 over a database holding data: rows untouched, all 20 indexes valid, planner uses one, second run a no-op); `tests/unit/host-preflight.test.ts` (honest host check); earlier in the pass `tests/security/demo-policy.test.ts`, `tests/security/server-actions-runtime.test.ts` and the Dockerfile assertions in `tests/unit/deploy-config.test.ts`.

## 2. Current PR and CI state

| Item | State |
|---|---|
| PR | #5, **draft**, open, mergeable; not merged, not closed, auto-merge off |
| Diff against `master` | 30 commits before this report's commit; about 210 files (cumulative: includes PR #4's history and the earlier demo and deployment work, then the production-readiness work, the CI fixes and this finalisation) |
| Ruleset `master protection` (id 30298211) | **PASS** active, no bypass actors: pull request required, required check `verify / Lint, types, schema and tests` (branch must be up to date), deletion and force-push blocked, review threads must be resolved, required approving reviews **0** (single collaborator; see D9) |
| Production environment | One required reviewer and a branch policy are configured (read from the API); the three Vercel secrets are not available to this assessment |
| Reviews / comments | None from people; only the Vercel and Netlify bots |

## 3. Security status and remaining risks

Reassessed in this pass (each with the evidence that exists):

| Area | Status | Evidence / note |
|---|---|---|
| Authentication and sessions | **PASS** | Opaque token in an `httpOnly`, `SameSite=lax`, `Secure` (production) `__Host-` cookie; server validates every request; tests in `tests/identity` and `tests/security`. Owner sessions last 30 days (R11, accepted by design pending D3) |
| Owner PIN recovery | **PASS (as designed)** | Fresh-SMS-session reset window 10 minutes, otherwise current PIN required; lockout after 5 wrong tries; tested. **D2 APPROVED 2026-12-27:** a new installation cannot be created without the PIN (first-run setup requires and hashes it in the same transaction); existing installs unchanged and not locked out; tests in `tests/identity/owner-pin-activation.test.ts` |
| Server-action authorisation | **PASS** | `tests/security/server-actions-runtime.test.ts` runs the real actions with no cookie, malformed tokens and a cashier; nothing succeeds or is written |
| Demo-mode protection | **PASS (hardened)** | Six more configuration actions guarded; `tests/security/demo-policy.test.ts` fails when a new session-taking writer is neither guarded nor explicitly classified; demo never sends real SMS (provider is null in demo) |
| Secrets and environment separation | **PASS** | Fail-closed startup (`APP_ENV`), client installs refuse demo variables, `.dockerignore` excludes secrets at any depth, preflight rejects placeholders and unsafe passwords; no secret found in the committed diff |
| Database grants and shop isolation | **PASS** | `tests/db/app-privileges.test.ts`, `tests/identity/isolation.test.ts`; runtime role has no owner rights; every query filters by session shop |
| CSP | **ACCEPTED temporarily (D1 approved 2026-12-27; not a production authorisation)** | Enforced origin allow-list that still permits inline scripts; strict nonce policy stays report-only; enforcing it is a tracked follow-up; independent security test (D5) is mandatory and OPEN |
| Dependencies | **PASS** | 0 production vulnerabilities; development-tool advisories not shipped |
| Runtime and migration images | **PASS (locally)** | Runtime: production dependencies only, non-root, no drizzle-kit or typescript. Migrate: separate one-shot image. Base image is a moving tag (D10 OPEN) |
| Backup and restore security | **PASS (locally)**, real host **OPEN** | Streams straight into `gpg`; no plaintext file; checksum; restore refuses wrong passphrase, non-empty target, mismatching checksum; off-server copy verified |
| Independent penetration test | **OPEN (D5)** | None performed |

No confirmed code defect remained open after this pass. Documented residual risks R1-R12 with owners are in `docs/founder-decision-register.md`.

## 4. Migrations 0033 and 0034

| Item | Status |
|---|---|
| 0033 file corrected (no manager `day.close` UPDATE); code default owner-only; tests forbid widening migrations | **PASS** |
| 0033 verification in existing databases (Production, Staging, Preview/demo) | **BLOCKED — DATABASE OWNER VERIFICATION.** Procedures A and B, a result record and a per-shop correction procedure (no blanket migration, founder approval per shop, backup first, history untouched) are in `docs/migration-0033-day-close-verification.md`. No database was contacted. |
| 0034 (20 additive indexes, forward-only) on a populated disposable database | **PASS** (`tests/db/migration-0034-upgrade.test.ts`, PG16 and PG18) |
| 0034 on a copy of a real client database, and on the real host | **OPEN** (`docs/linux-host-rehearsal-plan.md` step 5) |

## 5. Database-owner actions (all BLOCKED until performed by the authorised owner)
1. Run Procedure A on Production and Procedure B on Staging (and Preview/demo if it is a separate database), read-only, and fill in the result record. Do not use historical credentials.
2. Send the redacted result record to the founder and engineering.
3. Only after founder approval per affected shop, apply the per-shop correction (backup first).

## 6. Accountant review requirements
`docs/accountant-review-package.md` (**OPEN**, no accountant has reviewed anything): customer and supplier refund caps; gross "Payments received" with refunds reported separately; owner-only day closing and review of any manager closings found by the database check; Business Accounts activation requirements (permanent once on, coverage start date, opening balances, input-GST policy, chart of accounts); other accounting points F1-F6, including whether the client needs GST filing exports, e-invoicing or e-way bills (the documents do not say). Business Accounts stays **off** until sign-off.

## 7. Founder decisions required
`docs/founder-decision-register.md`: **D1 CSP: APPROVED (2026-12-27, temporary, first-client readiness phase only; strict CSP stays report-only; independent security test mandatory; no production authorisation). D2 owner PIN: APPROVED (2026-12-27), implemented at first-run setup; existing installs unchanged.** Still **OPEN:** D3 accept documented risks; D4 production authorisation; D5 independent security test (mandatory, scope and spend); D6 manager day-close exception (owner-only stands); D7 refund caps (after accountant); D8 0033 per-shop correction (blocked on data); D9 approving-review count; D10 base-image pinning; D11 hosting and spend. Approved rules stay fixed (D12).

## 8. Linux and infrastructure rehearsal results
`docs/linux-host-rehearsal-plan.md` is the executable plan with pass criteria; `scripts/host-preflight.sh` is the read-only host check. **No real Linux host has been used**: clean install, upgrade R1 to R2, rollback after a failed deploy, split images on the host, SSH off-server backup, systemd timer with `ExecStartPost`, monitoring and incident drill, and graceful shutdown on a host are all **OPEN**. Local Docker Desktop and Linux CI results are listed in section 1 and are **not** claimed as host rehearsals.

## 9. First-client onboarding readiness
`docs/client-provisioning.md` now separates **mandatory**, **mandatory only if chosen**, **optional integrations** and **deferred** items; covers a dedicated database and isolated installation, infrastructure and domain, owner account and initial security setup, business configuration, optional data migration, MSG91 and WhatsApp credentials, backup/restore/monitoring setup, smoke tests, acceptance, handover and support responsibilities. **Documentation: PASS. Readiness to onboard a real client: NOT READY** (section 8, 5, 6, 7).

## 10. Exact remaining blockers before merge
There is no code blocker. A human merge reviewer should decide:
1. CI is green on the final commit (re-check once; this report's commit triggers a new run).
2. They accept that merging also brings in PR #4's history and migration 0034, and that **a merge to `master` starts `release.yml`**, which migrates the production database and deploys behind one required reviewer. Do not approve the production job until the database-owner 0033 check (section 5) has been seen, and consider whether the first merge should wait for it.
3. They accept that the external gates in section 11 are not merge conditions but production conditions.

## 11. Exact remaining blockers before production deployment (per client)
| # | Blocker | Class |
|---|---|---|
| 1 | Real Linux host rehearsal incl. HTTPS and certificate | OPEN |
| 2 | Upgrade R1 to R2 and rollback rehearsal on the host | OPEN |
| 3 | SSH off-server backup with independent verification | OPEN |
| 4 | systemd timer and `ExecStartPost` run on the host | OPEN |
| 5 | Migration 0034 on a copy of a real client database | OPEN |
| 6 | Database-owner 0033 verification (Production, Staging) | BLOCKED |
| 7 | Accountant sign-off (refund caps, day close, Business Accounts) | OPEN |
| 8 | Founder decisions D3, D5, D7, D4 (D1 and D2 approved 2026-12-27) | OPEN |
| 9 | Independent security test, or an explicit written acceptance | OPEN |
| 10 | Real MSG91 delivery with the client's DLT template; WhatsApp only if chosen | BLOCKED (client account) |
| 11 | Monitoring and alert receiver named and tested | OPEN |
| 12 | Per-client release authorisation and client acceptance sign-off | OPEN |

## 12. Practical execution order
1. **Founder (now, no cost):** D1 and D2 are decided. Decide D3 and D5 (scope and whether to spend); name the database owner.
2. **Database owner:** run the 0033 procedures (section 5); return the redacted record. Founder approves or declines per-shop corrections; apply only approved ones.
3. **Accountant:** complete the sign-off table in `docs/accountant-review-package.md`; their answers feed D7 and the Business Accounts decision.
4. **Engineering:** implement any further decision that needs code, with tests; re-run CI. (D2 is implemented; D1 follow-up: enforce the strict CSP before broad rollout.)
5. **Client's staging server (first approved spend, if any):** run `scripts/host-preflight.sh`, then `docs/linux-host-rehearsal-plan.md` steps 0-10 with two tagged releases, recording each result.
6. **Security:** commission or formally waive the independent test (D5); close findings.
7. **Client prerequisites:** domain and DNS, MSG91 DLT template, off-server destination, passphrase custody, alert receiver.
8. **Merge review of PR #5** by a human, with the production environment approval withheld until steps 2, 5 and the founder's D4 decision.
9. **Client onboarding and go-live** per `docs/client-provisioning.md` and `docs/client-handover.md`; production authorisation (D4) recorded per client and release tag.

## Files added or changed by this closure pass
New: `docs/FINAL_CLIENT_READINESS_REPORT.md`, `docs/accountant-review-package.md`, `docs/founder-decision-register.md`, `docs/linux-host-rehearsal-plan.md`, `scripts/host-preflight.sh`, `tests/db/migration-0034-upgrade.test.ts`, `tests/unit/host-preflight.test.ts`. Changed: `docs/migration-0033-day-close-verification.md`, `docs/client-provisioning.md`.

# Final client readiness report

Date: 2026-12-28. Branch `release/client-readiness-2026-12-25`, HEAD and origin both `ac465bc`; pull request 5 (draft, base `master`, mergeable, not merged; 33 commits and 224 files against `origin/master`; the local `master` ref is stale, compare with `origin/master`). **This report is not merge approval, not client-onboarding approval and not production approval, and it does not approve any founder decision.** Everything below was run locally on synthetic data; nothing touched Production, Staging, real client data, real SMS or WhatsApp, or any paid service. Nothing is pushed. **Update 2026-12-29:** the working tree described in section 4 is committed locally in one closure commit on top of `ac465bc` (not pushed; no CI has run on it); see `docs/PROJECT_CLOSURE_GUIDE.md` for the consolidated status and evidence.

Statuses: **PASS** verified with sufficient evidence; **PARTIAL** some verification done, important evidence remains; **BLOCKED** needs external access, authority or input; **FAIL** a defect or failed requirement remains; **NOT RUN** nothing done. A document or an automated test alone is never PASS for a real-world requirement.

## 1. Three separate milestones (one is never approval for another)
| Milestone | Verdict | Basis |
|---|---|---|
| Technical completion of what can be done locally | **DONE for local work** (section 2); external items remain | Workstreams 1 to 11 |
| 1. Ready for human merge review | **READY** (a reviewer can now review it; this is not an authorisation to merge or deploy) | CI green on `ac465bc`; full suites pass (section 3); lint, typecheck, `db:check` clean; no confirmed defect open |
| 2. Ready for client onboarding | **NOT READY** | Real host rehearsal, D3 and the D5 path, accountant sign-off, 0033 owner check, client MSG91/DLT, off-server backup, alert receiver |
| 3. Ready for production deployment | **NOT READY** | Everything in 2, plus D4 (OPEN), an independent security test or written waiver, 0034 on a copy of a real client database, real SMS delivery, the final gate (section 9) |

## 2. Eleven workstreams
| # | Workstream | Status | Done (evidence) | Files | Remaining / external |
|---|---|---|---|---|---|
| 1 | Docs corrections, diff review, CI | **PASS** | Migration transaction wording corrected in `scripts/deploy.sh`, `docs/deployment.md`, `docs/client-deployment.md` (verified in `drizzle-orm` 0.45.4 `pg-core/dialect.js:60-61`; `drizzle-kit migrate` 0.31.11 imports the installed node-postgres migrator): all pending migrations of one run share one transaction. Run IDs mapped to commits through GitHub. CI success on `ac465bc` (run 52257386945). No `src` change since the last reviewed commit | section 4 | Human review of PR 5 |
| 2 | Linux installation rehearsal | **PARTIAL** | Real `deploy.sh install` on Docker Desktop with generated synthetic secrets: 10-check smoke test, non-root, no secrets in logs, database and app restart recovery, failed upgrade then rollback, systemd unit and timer syntax verified | `docs/first-client-installation-runbook.md`, `docs/linux-host-rehearsal-plan.md` | **A real Linux host** (systemd run, public HTTPS, reboot, host permissions, second release): BLOCKED on a server (D11) |
| 3 | Backup, restore, DR | **PARTIAL** | Representative business database backed up, restored into a separate database (all tables identical, source unchanged), reconciliation passes; every trigger (including the append-only ones), index, constraint, identity-sequence value and the migration history equal the source; the application role can write after the restore (day lock still refuses a write on the closed day, a reopened day then accepts a credit sale, identity sequences advance without a duplicate, books balance); append-only protections refuse update, delete and truncate on the restored copy; an altered, missing or empty restore is shown not to pass the comparison; the same encrypted backup restored into the container stack and a second app container passed the smoke test; failure handling by existing tests | `tests/db/backup-restore-business-data.test.ts` | Not a second physical machine; no off-server destination; ssh/scp and systemd run unproven; recovery time untested |
| 4 | Migration 0034 business-data compatibility | **PARTIAL** | 0034 is exactly 20 `CREATE INDEX` statements; a business scenario survives it (every table's rows and content hashes, constraints, totals, journals); an interrupted run (connection killed) and a failing statement leave the database unchanged; app and health work afterwards; PG16 and PG18 | `tests/db/migration-0034-business-data.test.ts` | A copy of a **real** client database (BLOCKED, client data) |
| 5 | 0033 owner verification | **BLOCKED** | Ready-to-send request with exact expected outputs, stop conditions and return format; queries A0 to A9 run read-only on synthetic data; no Production or Staging access used | `docs/migration-0033-owner-request.md`, `docs/migration-0033-day-close-verification.md` | The database owner must run it (D8) |
| 6 | Accountant review package | **BLOCKED** | Package with code-labelled behaviour, 8 areas, GST items, an executed-evidence table (195 financial tests, 24 files; gross collections and separate refunds verified by test), blank sign-off; no rule changed, Business Accounts stays off | `docs/accountant-signoff.md` | Accountant's review and signature (external) |
| 7 | Independent security readiness | **PARTIAL** | 218 security-related tests pass; production audit 0 vulnerabilities; enforced CSP unchanged (D1); the hydration warning is a development-only issue, **now fixed in code on 2026-12-29** (plain theme script instead of `next/script`), the strict nonce policy is still report-only under D1 and now has no `'strict-dynamic'` and one hashed inline script, and `scripts/smoke-test.mjs` checks the sign-in page's scripts against it; tester scope, severity and remediation format | `docs/security-test-scope.md`, `docs/csp-investigation.md` | The independent test (D5 OPEN); strict CSP not enforced (no approval, no reviewed implementation) |
| 8 | Integrations | **PARTIAL** | Mocks and code reviewed; O2 boundary confirmed on the installed stack (no payment-gateway route); O1 internal events, notifications and audit implemented; WhatsApp status callbacks idempotent by construction; nothing sent | `docs/integration-readiness.md` | Client MSG91/DLT account and a real delivery; WhatsApp only if chosen |
| 9 | Deployment automation and installation package | **PARTIAL** | Fail-safe behaviour proven (missing env, placeholders, console SMS, demo switch, wrong database password); runbook, infrastructure and acceptance checklists; automation-versus-approval table | `docs/first-client-installation-runbook.md` | Real-host steps (runbook section 6) |
| 10 | Monitoring and operations | **PARTIAL** | `ops-check.sh` exercised with a mock receiver across 8 scenarios; one defect fixed (a 503 reported as "no answer"); coverage matrix and gaps | `scripts/ops-check.sh`, `docs/monitoring-readiness.md` | Real alert receiver and external uptime checker (client; no paid service approved); no memory, restart-loop, auth-anomaly or error-rate alerts |
| 11 | Final audit, decisions, gate | **PASS** (as a deliverable; its conclusions are the open items) | This report, `docs/founder-decision-briefs.md`, defect and dependency registers, final gate | this file, `docs/founder-decision-briefs.md` | Your decisions and the inputs in section 8 |

### The eight readiness areas
| Area | Status | Why |
|---|---|---|
| Environment separation | PARTIAL | Fail-closed `APP_ENV`, demo switches refused, preflight proven on the stack; Production, Staging and Preview configuration not verifiable here (BLOCKED, database owner) |
| Application and infrastructure security | PARTIAL | No confirmed defect; D5 OPEN; CSP temporary (D1) |
| Database and migration readiness | PARTIAL | 35 migrations on PG16 and PG18; 0034 proven on representative synthetic data; 0033 on real databases BLOCKED |
| Backup and disaster recovery | PARTIAL | Drill on one server; no off-server copy or second machine |
| Business workflows and financial correctness | BLOCKED | Tested, but no accountant review |
| External integrations | BLOCKED | Needs the client's accounts |
| Deployment automation | PARTIAL | Container rehearsal; no real host |
| Monitoring and operations | PARTIAL | Checks work locally; no receiver, no external checker, known gaps |

## 3. Test and verification evidence (commit `ac465bc` plus the uncommitted files in section 4)
| Check | Command | Result |
|---|---|---|
| CI (GitHub Actions, Ubuntu) | `gh run view 52257386945` | success on `ac465bc`; earlier: 52146928852 (`ed0526a`), 52112993763 (`e0e19b0`), 52108762176 (`227adcc`), 52098665147 (`5538150`) success; 52097136711 (`03e5bb0`) failure, fixed by `5538150` |
| Full suite PostgreSQL 16 (local) | `npm test` | **150/150 files, 1,248/1,248 tests passed** (301 s; includes the two new test files) |
| Full suite PostgreSQL 18 (local) | `PG_IMAGE=postgres:18-alpine npm test` | **150/150 files, 1,248/1,248 tests passed** (291 s) |
| New tests, PG16 and PG18 | `npx vitest run tests/db/migration-0034-business-data.test.ts tests/db/backup-restore-business-data.test.ts` | pass on both |
| Lint, typecheck, schema | `npx eslint .`, `npm run typecheck`, `npx drizzle-kit check` | clean |
| Production build | the runtime image build ran `next build` and TypeScript at this commit | succeeded (Docker) |
| Dependencies | `npm audit --omit=dev` | 0 vulnerabilities |
| Security groups | `npx vitest run tests/security tests/notifications tests/identity tests/settings` | 27 files, 218 tests pass |
| Financial groups | `tests/sales tests/cashbook tests/accounts tests/accounting tests/acceptance` and two report tests | 24 files, 195 tests pass |
| Script tests | `release-pipeline`, `host-preflight`, `backup-ops-scripts`, `deploy-config`; `bash -n` on `scripts/*.sh` | 42 tests pass, syntax clean |
| Installation | `scripts/deploy.sh install --env <synthetic>` | exit 0, `SMOKE TEST PASSED (10 checks)` |
| Failed upgrade, rollback | `deploy.sh upgrade` (wrong app database password), `deploy.sh rollback` | `DEPLOY FAILED` exit 1 after a verified backup; rollback exit 0, migrations current |
| Restart and recovery | stop and start the database and app containers | recovered in about 3 s without restarting the app; graceful stop exit 0, pool closed |
| Real-container restore | `restore.sh` into the stack's PostgreSQL, `db:grants`, `verify-restore.sql`, second app container | `RESTORE CHECK PASSED`, smoke test passed with setup closed |
| systemd | `systemd-analyze verify` (systemd 257, Debian container) | no syntax error; timer `*-*-* 02:30:00` |
| Alerts | `ops-check.sh` plus a local mock receiver | 8 scenarios as designed (`docs/monitoring-readiness.md` section 1) |

**CI distinction:** the green run 52257386945 verifies commit `ac465bc` only. It does **not** verify any of the uncommitted changes in section 4. A new GitHub CI run is required after they are committed and pushed, and no claim is made that the current working tree has passed CI.

**Re-verification (2026-12-29), closes the gap noted on 2026-12-28:** after Docker was restarted, `tests/db/migration-0034-business-data.test.ts` and `tests/db/backup-restore-business-data.test.ts` passed on PostgreSQL 16 and 18 (2 files, 4 tests each). After the two later code changes (CSP and preflight, section 4) the full suites were rerun once on the working tree: **PostgreSQL 16 and PostgreSQL 18 each 151 files, 1,254 tests passed, 0 failed, 11 skipped** (the skips are POSIX-only file-mode tests that run only on Linux; they passed in a Linux Node 22 container, 31 tests in that file, and later in GitHub CI run 52476591916 on `e82956e`: 1,265 passed, 0 skipped). ESLint, `tsc`, `drizzle-kit check`, `npm run build`, `npm audit --omit=dev` (0 vulnerabilities) and `bash -n` on all 11 scripts were clean. A local production-mode smoke test on a throwaway database with synthetic settings passed 10 checks only with the fresh-install setup expectation (`SETUP_EXPECT=open`); it skipped the HTTPS check. This is local evidence on Windows Docker Desktop and says nothing about a real host, a real SMS provider or a real client database. Details: `docs/PROJECT_CLOSURE_GUIDE.md` sections 7.2c to 7.2e.

**Review remediation (2026-12-30, uncommitted; PR 5 adversarial review findings M-1 to M-3):** (M-3) `scripts/deploy.sh upgrade` now keeps the running image under an immutable tag `nexora:<tag>-img<image id>` before it builds, and `rollback` returns to that tag, so `upgrade --force` with the same release tag can no longer overwrite the only rollback image; `rollback` refuses when the target image is identical to the running one instead of reporting success (`tests/unit/deploy-rollback.test.ts`, 6 tests against the real script with a fake `docker`; they fail on the previous script). (M-2) `tests/db/backup-restore-business-data.test.ts` now also compares triggers, indexes, constraints, identity sequences and migration history, performs real writes as the application role after the restore, checks the append-only protections, and proves that altered, missing or empty restores fail the same comparison (3 tests, PG16 and PG18 passed). (M-1) `scripts/ci-csp-smoke.sh`, run by `.github/workflows/verify.yml` after `npm test`, builds and serves the real application against a throwaway PostgreSQL container with generated synthetic settings and runs `scripts/csp-live-check.mjs` on `/login` and `/setup` plus the 10-check smoke test; run locally in a clean copy it passed, and with a deliberately wrong hash it failed with exit 1. **Not yet seen on GitHub:** these changes are uncommitted and the new CI step has not run on a GitHub runner. The strict CSP is still report-only (D1); the enforced policy is unchanged. None of this is production approval.

All of this is **local verification** on Windows Docker Desktop; none is independent or external verification. Earlier local timeouts under full-suite load (`db-scripts`, `operations-migration`) passed when rerun and in CI; attributed to local load, not proven.

## 4. Git state and files (nothing committed or pushed)
- Branch `release/client-readiness-2026-12-25`; base `ac465bc` = origin. The files below are committed locally in one closure commit (2026-12-29); pushed: nothing; staged beyond that commit: none.
- **Excluded user-owned modification:** `.claude/launch.json` (not opened, not staged, not changed).
- Modified tracked files: `docs/FINAL_CLIENT_READINESS_REPORT.md`, `docs/client-deployment.md`, `docs/deployment.md`, `docs/founder-decision-register.md`, `docs/linux-host-rehearsal-plan.md`, `docs/migration-0033-day-close-verification.md`, `scripts/deploy.sh` (one message), `scripts/ops-check.sh` (one message and keeping a 503 body), `scripts/client-preflight.mjs`, `scripts/smoke-test.mjs`, `src/app/layout.tsx`, `src/server/csp.ts`, `tests/unit/client-preflight.test.ts`, `tests/unit/csp.test.ts`, `tests/unit/deploy-config.test.ts`.
- New files: `docs/PROJECT_CLOSURE_GUIDE.md`, `docs/accountant-signoff.md`, `docs/csp-investigation.md`, `docs/first-client-installation-runbook.md`, `docs/founder-decision-briefs.md`, `docs/integration-readiness.md`, `docs/migration-0033-owner-request.md`, `docs/monitoring-readiness.md`, `docs/security-test-scope.md`, `scripts/csp-html-check.mjs`, `tests/db/backup-restore-business-data.test.ts`, `tests/db/migration-0034-business-data.test.ts`, `tests/unit/csp-html-check.test.ts` (28 files in the commit: 15 modified, 13 new).
- Application source: only `src/app/layout.tsx` (plain `<script src="/theme-init.js" />`) and `src/server/csp.ts` (report-only policy: no `'strict-dynamic'`, one hashed inline script; `NEXT_TIMING_SCRIPT_HASH`) changed, both after the first draft of this report (RI-01, report-only under D1; nothing is enforced). Scripts: `scripts/client-preflight.mjs` (mode check of the env and passphrase files, L-4), `scripts/smoke-test.mjs` (strict-script check) and new `scripts/csp-html-check.mjs`. New or changed tests: `tests/unit/csp-html-check.test.ts`, `csp.test.ts`, `client-preflight.test.ts`, `deploy-config.test.ts`. No migration, schema or configuration file changed.
- An update to `docs/backup-recovery.md` (drill evidence and a recommended off-server destination) was blocked by the session's safety check and was not applied by another route; that content is in the runbook (section 3) and in `docs/monitoring-readiness.md`.
- Cleaned up after the rehearsal: the Docker project `nexora-reh` (containers and volumes), the mock alert receiver and the git-ignored `deploy/.deploy-state` were removed or stopped; only the two built images (`nexora`, `nexora-migrate` tagged `rehearsal-r1`, `rehearsal-r2-broken`) remain in the local Docker cache.

## 5. Defect and limitation register
| ID | Severity | Description | Evidence | Recommended fix | Blocks onboarding / production |
|---|---|---|---|---|---|
| F-1 (fixed) | Low | `deploy.sh` said each migration has its own transaction | drizzle source | message corrected | no |
| F-2 (fixed) | Low | `deployment.md` and `client-deployment.md` repeated it / said the failure was not rehearsed | source and `tests/db/migration-recovery.test.ts` | corrected | no |
| F-3 (fixed) | Low | `ops-check.sh` reported a 503 as "no answer" | live stack | message corrected | no |
| F-4 (fixed) | Low | accountant sheet named a test folder that does not exist | filesystem | corrected | no |
| L-1 | Medium | Enforced CSP allows inline scripts; the strict policy cannot be enforced as written (static shell carries no nonce) | `docs/csp-investigation.md` | reviewed implementation, enforce with approval | no / production unless D3 accepts |
| L-2 | Medium | A failed `upgrade` leaves the new unhealthy container as the running app until `rollback`; no automatic rollback | rehearsal | upgrade outside trading hours; optional auto-rollback later | no / planning item |
| L-3 | Low | Runtime `/app` is writable by the `node` user | `touch` test | read-only root filesystem hardening | no |
| L-4 (fixed 2026-12-29) | Low | `client-preflight.mjs` did not check the mode of the env and passphrase files | source | Linux mode check added; verified in a Linux Node 22 container, not yet by CI | no |
| L-5 | Medium | 0033 grant state on Production and Staging unknown | owner check not run | owner request is ready | production |
| L-6 | Medium | No alerts for memory, restart loops, auth anomalies, error rates; a dead host is silent without an external checker | `docs/monitoring-readiness.md` | external checker now, further alerts later | production (checker) |
| L-7 | Low | Disk alert not proven on Linux | rehearsal | run on the host | no |
| L-8 | Medium | The shared 300-per-hour sign-in-code cap can lock out sign-in; no SMS delivery report; provider hosts fixed in code | `docs/integration-readiness.md` | accept under D3 or change later | no |
| L-9 | Low | Plain `CREATE INDEX` briefly blocks writes on large tables | migration 0034 | fine for a small shop; schedule the upgrade | no |
| L-10 | Info | Local `master` ref is stale | `git rev-list` | `git fetch` | no |
| L-11 | Info | Local full-suite timeouts under load | two earlier runs | none | no |

## 6. External dependency register
| Needs | Item | Status |
|---|---|---|
| Client infrastructure | Linux server, domain and DNS, off-server backup destination, passphrase holder, alert receiver and uptime checker | BLOCKED (D11) |
| Database owner | Run the 0033 read-only queries on Production and Staging and return the record | BLOCKED |
| Accountant | Review and sign `docs/accountant-signoff.md` | OPEN |
| Independent security tester | Test per `docs/security-test-scope.md` and deliver the report | OPEN (D5) |
| SMS/DLT | Client MSG91 account, entity, sender, approved template, one delivery check | BLOCKED |
| WhatsApp | Meta Business account and template, only if chosen | optional |
| Monitoring | Alert webhook and external uptime checker | BLOCKED |
| Human reviewer | Review of PR 5 before any merge | OPEN |
| Founder | The decisions in section 7 | OPEN |

## 7. Founder decisions
Briefs with evidence, recommendation and consequences: `docs/founder-decision-briefs.md`. Recorded statuses (unchanged by this audit): **D1 APPROVED** (2026-12-27; temporary CSP acceptance, first-client readiness phase only); **D2 APPROVED** (2026-12-27; owner PIN mandatory for new installs, existing owners untouched); **D3 OPEN; D4 OPEN (production not authorised); D5 OPEN (no independent test done); D7 OPEN (needs accountant first); D8 BLOCKED (database-owner verification); D9 OPEN; D10 OPEN; D11 OPEN (no paid infrastructure approved)**; D6 and D12 are fixed rules.

## 8. Inputs required
Founder decisions D3, D5 (and D9, D10, D11); name the database owner; arrange a disposable Linux server or the client's staging server; engage the accountant; decide on funding an independent tester; after a client is secured: MSG91/DLT, domain, off-server destination and passphrase custody, alert receiver, WhatsApp choice. Never send passwords or keys in chat: secrets go only into the client's `deploy/.env` on the server.

## 9. Final deployment gate (all must be true before a first client's production environment is deployed)
1. A human has reviewed PR 5 and decided the merge; the production job of `release.yml` is held until items 2 to 11 are true.
2. The database owner's 0033 record is received and reviewed; any shop correction is separately approved (D8).
3. Real Linux host rehearsal complete on the client's staging server: preflight, clean install, HTTPS with a public certificate, systemd timer and `ExecStartPost` run, reboot persistence, upgrade between two tagged releases, rollback.
4. Backup: off-server destination verified, passphrase held offline by the client in two places, restore drill on a second machine in front of the client.
5. Migration 0034 tried on a copy of the client's real database (if existing data is migrated) with the same snapshot comparison.
6. Accountant sign-off signed; D7 decided; Business Accounts stays off unless the accountant approves.
7. Independent security test delivered and findings closed or accepted in writing (D5, D3), or an explicit written waiver; CSP follow-up recorded.
8. The client's MSG91/DLT account configured; one real sign-in delivery to the owner's own number.
9. Monitoring: alert receiver and external uptime checker named and triggered once on purpose.
10. Dedicated database and installation for this client; fresh secrets; first-run setup with the owner's PIN; `SETUP_TOKEN` removed.
11. Client acceptance and handover signed (`docs/client-handover.md`); **D4 recorded in writing for the exact release tag**.

**Unmet today:** items 1 to 11; none can be completed without the external inputs above. Nothing was deployed.

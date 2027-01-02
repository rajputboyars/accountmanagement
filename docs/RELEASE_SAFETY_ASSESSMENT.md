# Release Safety Assessment — PR #2

> **Status update, 23 Dec 2026.** This assessment concerned PR #2 on 16 Dec 2026 and is kept as a historical record; its verdicts apply to that pull request, not to the current one. The active pull request is #4 (`feat/least-privilege-db-foundation`, "do not merge yet"). Superseded: "no CI" (a PR workflow and a shared `verify` workflow now exist), "health uses `>=` on a count" (health now compares the exact newest migration and treats `unknown` and `ahead` as not healthy), and the release workflow now stops at a preflight when a secret, variable or the expected database endpoint is missing. **Unchanged and external:** the GitHub `production` environment, its secrets and variables, the `master` ruleset, the Production role and credential rotation. The current gate is `docs/deployment.md` section 8; the verdict "safe to deploy" is **not** given for Production until that runbook has been completed and the founder approves the merge.

**Date:** 16 Dec 2026 · **Mode:** read-only. Nothing was merged, deployed, deleted, migrated or reconfigured; no environment variable values were read; production was not connected to by me. Evidence labels: **VERIFIED** (observed today), **NOT VERIFIED** (could not be checked from here), **UNKNOWN**.

---

## 1. Git and PR #2

| Item | Finding | Status | Evidence |
| --- | --- | --- | --- |
| Local branch / commit | `feat/purchase-quick-create` @ `30adbd2…` | VERIFIED | `git rev-parse HEAD` |
| Remote sync | local HEAD = `origin/feat/purchase-quick-create` | VERIFIED | `git rev-parse` after `git fetch` |
| Working tree | `.claude/launch.json` modified (local dev launcher, intentionally kept, not part of PR); `docs/PRODUCTION_READINESS_AUDIT.md` untracked. Both are outside the PR | VERIFIED | `git status --short` |
| PR #2 | OPEN, **DRAFT**, base `master`, head `feat/purchase-quick-create` @ `30adbd2`, 12 commits, mergeable `MERGEABLE`, state `CLEAN` | VERIFIED | `gh pr view 2` |
| Reviews | **0 reviews**, no review decision, no branch-protection output retrieved | VERIFIED (none exist) | `gh pr view` (`reviews: 0`, `reviewDecision: ""`) |
| Checks | `Vercel` = SUCCESS, `Vercel Preview Comments` = SUCCESS. **No CI tests run on GitHub** (no `.github/`) | VERIFIED | `gh pr view` checks; repo has no workflows |
| Local checks (audit, 16 Dec) | typecheck pass; lint pass (1 warning); 921/921 tests; `next build` pass | VERIFIED | `docs/PRODUCTION_READINESS_AUDIT.md` §11 |

## 2. Production versus PR #2

| Item | Finding | Status | Evidence |
| --- | --- | --- | --- |
| Deployed production commit | `b145490` ("Merge pull request #1 …"), `master`, Ready, Production, 3 Nov | VERIFIED | Vercel deployments list (Chrome, signed-in dashboard) |
| `origin/master` | `b145490` — identical to the PR's merge base | VERIFIED | `git rev-parse origin/master`, `git merge-base` |
| Branch distance | PR is **12 commits ahead, 0 behind** master → fast, conflict-free merge | VERIFIED | `git rev-list --count origin/master..HEAD` = 12 |
| Config files in the diff | `package.json`, `vercel.json`, `scripts/`, `next.config.ts`, `drizzle.config.ts`: **no changes** (empty diff). No dependency change, same build command (`npm run build:deploy`) | VERIFIED | `git diff --stat origin/master...HEAD -- <files>` |
| Migrations in deployed code | 25 (`0000`–`0024`, last `0024_user_guidance_integrity`) | VERIFIED | `_journal.json` at `origin/master` |
| Migrations in PR #2 | 34 (`0000`–`0033`, last `0033_daily_operations_reliability`); 9 added files `0025`–`0033`, all new (status `A`), none edited | VERIFIED | `_journal.json`; `git diff --name-status` |

## 3. Production database

| Item | Finding | Status | Evidence |
| --- | --- | --- | --- |
| Journal state | **34 of 34** migrations, 0 hash mismatches against the repo, 70 tables, 0 disabled triggers, verdict PASS | VERIFIED **by you** (output of the migration runner you executed, which I read in your terminal this session). I did not connect to production | session record |
| Before the migration | journal was exactly 25 rows matching `0000`–`0024` | VERIFIED (same source) | runner pre-check |
| Target | Neon project `neon-copper-candle`, branch `main`, endpoint `ep-holy-paper-aou6g8vt` | VERIFIED (Neon console earlier this session; runner endpoint guard) |
| Seven-check read-only audit (`prod-full-audit.mjs`: supplier backfill, permissions, Main Store/godowns, stock caches, triggers) | Passed 7/7 on a **local rehearsal database**; **never run on production** | NOT VERIFIED on production |
| Schema vs PR #2 code | PR #2 expects exactly the 34-migration schema; production is at that schema → **compatible by journal** | VERIFIED (journal) / NOT VERIFIED (data checks) |
| Master code vs current schema | Old code (25 migrations) on the 0033 schema is **expected to fail on stock writes** (`godown_id` NOT NULL and primary-key change in `0029`). Derived from reading the migrations; not exercised on the live site | NOT VERIFIED (reasoned, not tested) |
| `/api/health` limitation | master and PR both check `count(migrations) >= expected`; it cannot show which commit's schema or which database | VERIFIED (code) |

## 4. Vercel deployments

Source: Vercel dashboard in the user's signed-in Chrome, read-only (page text and the page's own deployment record). The Vercel connector returned **403 forbidden** for deployment listing; the Vercel CLI is not installed; GitHub's deployments API returned `[]`. IDs below are **taken from the deployment records**, not derived from the URL.

| # | Deployment ID (from record) | Environment | URL (hostname shown on its detail page) | Branch / commit | Status | Created |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `dpl_2hcwxmrGqfZr5yeHWt6AHQgCRMQp` | Preview | `accountmanagement-4bzhnrt1f-abhishek-rajputs-projects-f48e4f86.vercel.app` (also `accountmanagement-git-0506c7-…vercel.app`) | `feat/purchase-quick-create` @ `30adbd292876f1ec04e597126e3a30dd65f81ec3` | Ready | 16 Nov |
| 2 | `dpl_4x9eE7d8woMj7ZEspEHQv6pETX3Y` | Preview | `accountmanagement-37wafr828-abhishek-rajputs-projects-f48e4f86.vercel.app` (also `accountmanagement-git-d6e85e-…vercel.app`) | `feat/simple-shop-experience-final` @ `97ac2d4` | Ready | 3 Nov |

How verified: each detail page's embedded record has `"id":"dpl_…"` next to its `gitSource.sha`; the page header shows the same short ID with "Copy ID"; the page text lists Environment = Preview and the domains above. **VERIFIED.**

Other deployments in the list: Production `b145490` (current, Ready, 3 Nov), Production `af85ed5` and `469d585` (28 Oct). The full ID of the current Production deployment was **not** captured (not needed for this decision). **No Production deployment is among the two Preview deployments.** Deployment Retention is enabled. The deployment list was read once; the dashboard filter chip said Environment = Production while the list also showed previews, so the list's completeness is NOT VERIFIED beyond "these five entries".

## 5. Preview / Production database isolation

| Item | Finding | Status | Evidence |
| --- | --- | --- | --- |
| Neon integration variables (18 `DATABASE_*`, incl. pooled/unpooled URLs and passwords) | **Production only** | VERIFIED (names and scopes only, no values) | Vercel env page, earlier this session |
| `DATABASE_MIGRATION_URL`, `MIGRATE_ON_BUILD` | Not set in any environment → Previews cannot migrate | VERIFIED | same |
| Future Previews | Have no DB variables at all (so they would fail to connect rather than touch production). A Preview-only staging `DATABASE_URL` is not yet set | VERIFIED | same |
| Migration on deploy | `scripts/migrate-on-deploy.mjs` runs only for `VERCEL_ENV=production` or `MIGRATE_ON_BUILD=true` | VERIFIED (code) |
| **The two existing Preview deployments** | They were built **before** the scope change, when the production DB variables were also scoped to Preview. A deployment keeps the variables it was built with, so these two may still hold production database credentials at runtime | **UNKNOWN** — depends on Deployment Protection and whether the URLs are reachable by third parties; not tested (visiting them would use the production DB) |
| Neon branches | `main` (production), `nexora-staging` (schema-only), a snapshot branch; no per-preview branches | VERIFIED (Neon console) |

## 6. Database application role (question 10)

**NOT VERIFIED / UNKNOWN.** I did not connect to production and Vercel variable values were not read. Evidence points one way, but is circumstantial:

- The design expects `DATABASE_URL` to connect as `nexora_app` (data only) and migrations as `nexora_owner` (`docs/deployment.md`, `.env.example`).
- Migrations `0002`, `0003`, `0013`… grant to `nexora_app` **only if the role exists** (`IF EXISTS (SELECT 1 FROM pg_roles …)`).
- The earlier read-only inspection found no sign that `nexora_app` was created on the production project and the Neon integration injects a single owner-level credential pair. Therefore production most likely runs as the owner role.
- Mitigation that **is** in the code: append-only triggers (16 `_append_only` triggers, confirmed enabled by the post-migration check) protect `ledger_entries`, `stock_movements`, `audit_log` and journals even from the owner. What is lost without the restricted role: no privilege separation (the app could run DDL), and `REVOKE UPDATE/DELETE` protections do not apply.

To verify without writes: a read-only `select current_user, current_setting('is_superuser'); select rolname from pg_roles where rolname like 'nexora%';` through the same hidden-prompt runner pattern used before (user-run). I can prepare it on request.

## 7. Is deploying PR #2 safe? Can it be rolled back?

**Merge effect:** merging to `master` triggers a Production deployment through `npm run build:deploy`:
1. `scripts/migrate-on-deploy.mjs` calls drizzle migrate against the production DB (via `DATABASE_MIGRATION_URL` → else `DATABASE_URL_UNPOOLED`). With the journal already at 0033 it should find **nothing to apply** (drizzle compares the latest `created_at`) — VERIFIED by reading drizzle 0.45.4 and by the staging rehearsal; not exercised on production.
2. Because `DEMO_MODE` and `DEMO_SEED` are set in Production, the idempotent sample-shop seed runs. A local rehearsal (old-master seed → migrate → branch seed, `NODE_ENV=production`) left row counts unchanged — VERIFIED locally, not on production.
3. `next build`, then deploy.

There are no concurrent-migration protections (no advisory lock): avoid two production builds at once.

**Rollback:**
- *Application:* Vercel keeps `b145490` as a Ready deployment, so "Instant Rollback" is technically available (retention could delete older ones). **But rolling back to `b145490` is not a safe recovery**: that code cannot write stock against the 0033 schema. Rollback is useful only for a bug in PR #2 that is *not* schema-related, and even then master's stock writes fail.
- *Database:* migrations are forward-only; no down migrations exist. Recovery = **fix forward**, or restore into a *new* Neon branch/instance. The Free plan has no fresh recovery checkpoint (you accepted this) and a restore has never been drilled.
- Data at risk is the demo/sample data only (no real business data yet), which is why the risk is tolerable now and **not** after real data exists.

## 8. Risks

| # | Risk | Likelihood / impact | Status |
| --- | --- | --- | --- |
| R1 | Production currently runs code incompatible with its schema (stock writes) | High likelihood on writes; demo data only | NOT VERIFIED live |
| R2 | The two existing Preview deployments may carry production DB credentials | Unknown; impact high if reachable | UNKNOWN |
| R3 | Production DB role is probably the owner (no `nexora_app`) | High likelihood; privilege exposure | NOT VERIFIED |
| R4 | No GitHub CI: PR checks are only Vercel build; tests run manually | Medium | VERIFIED |
| R5 | PR #2 is a 12-commit, 34-migration-schema release with **0 reviews** | Medium | VERIFIED |
| R6 | Seven-check production audit never run; data backfills (suppliers, permissions, Main Store, stock caches) unconfirmed on production | Medium | NOT VERIFIED |
| R7 | Rollback to old code is unsafe; DB has no tested restore | High if a bug appears after real data | VERIFIED (design) |
| R8 | Seed re-runs on each production deploy (demo flags) | Low; idempotent, rehearsed locally | Rehearsed only |
| R9 | npm advisories (1 critical, 8 moderate) unchanged by PR #2 | Medium | VERIFIED |
| R10 | Health check cannot prove the release took effect | Low | VERIFIED |

---

## Conclusions

**A. Is PR #2 ready to merge?** **Not yet.** Technically it is clean (0 behind, no conflicts, builds, 921 tests pass, no config or dependency changes), but it is still a draft with no review, and three preconditions are open: the two old Preview deployments (R2) are not cleaned up, the production DB data audit (R6) has not been run, and the DB role (R3) is unverified. None of these makes the *code* wrong, but they should be settled first because the merge goes straight to production.

**B. Is the production database compatible with PR #2?** **Yes at the schema level (VERIFIED by the journal: 34/34, 0 mismatches).** Data-level compatibility (backfills, permissions, Main Store, stock caches) is NOT VERIFIED on production until the seven-check audit is run there. It is *incompatible* with the currently deployed `master`.

**C. Exact steps to release safely** (each needs your approval):
1. Run `prod-full-audit.mjs` on production (read-only, your terminal) and optionally the read-only role query. Share the PASS/FAIL output.
2. Delete the two Preview deployments `dpl_2hcwxmrGqfZr5yeHWt6AHQgCRMQp` and `dpl_4x9eE7d8woMj7ZEspEHQv6pETX3Y` (you do it, or approve me doing it).
3. Mark PR #2 "Ready for review", have it reviewed (at least your own pass over the diff summary), and merge using a normal merge (preserves the 12 commits).
4. Wait for the Production build (≈2 min). Don't trigger other deployments meanwhile.
5. Verify: `GET /api/health` shows the new short commit (not `b145490`); sign in on the demo; create **one demo bill and one stock receipt** (demo data only); confirm both appear.
6. Re-run the seven-check audit on production.
7. Then do Preview isolation: Preview-only `DATABASE_URL` → pooled `nexora-staging`, new Preview `OTP_PEPPER`, `DEMO_MODE=true`, `SMS_PROVIDER=demo`; deploy a Preview and check Neon activity shows only the staging branch.

**D. Rollback strategy.** Fix forward. If PR #2 misbehaves: (1) stop further writes (demo only, so low impact), (2) hotfix on a branch → PR → merge; (3) use Vercel Instant Rollback only if the fault is purely in the UI and you accept that master's stock writes are broken; (4) data recovery via a Neon branch restore into a **new** branch and repoint `DATABASE_URL`, accepting the Free-plan limits. Before real shop data: paid plan with point-in-time recovery, nightly off-site dump and one tested restore that boots the app.

**E. Remaining risks:** R1–R10 above; the most important after release are R3 (owner-role connection), R7 (no tested restore) and R4 (no CI).

**Safest next action:** run the read-only production audit (step 1) and send me the output. It needs no change to production, no approvals, and tells us whether the data matches the schema before anything is merged. Stopping here for your approval.

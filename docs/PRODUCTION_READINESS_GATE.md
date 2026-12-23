# Production readiness gate (Single-shop V1)

Date: 23 Dec 2026. Branch `feat/least-privilege-db-foundation` (HEAD `910d8a9` plus uncommitted work; not pushed). **Verdict: B. NOT READY — specific blockers remain.** Nothing in this pass changed GitHub, Vercel, Neon or Production. Statuses: READY, BLOCKED, UNVERIFIED, NOT REQUIRED FOR SINGLE-SHOP V1, DEFERRED. The procedure is `docs/deployment.md` section 8; the read-only checker is `scripts/prod-preflight.mjs`.

## What was actually inspected (read-only)

| Source | Result |
| --- | --- |
| GitHub API | No environments, no repository secrets, no repository variables, no rulesets, `master` not protected, no workflow has ever run. PR #4 is open and mergeable with only the Vercel preview check; its head is `910d8a9`, so the Prompt 2 to 4 work is **not on GitHub** |
| Vercel connector | Team visible, **zero projects visible**: project settings and environment variable names are not readable from here (UNVERIFIED) |
| Neon | No access or credentials in this session (UNVERIFIED) |
| Live demo `/api/health` (public GET) | `ok`, database ok, migrations current, build `13114c3921a9` (an older commit: none of this branch is deployed) |
| Live demo `/login` (public GET) | Demo mode with sign-in code on screen, HSTS and `X-Frame-Options` present, no CSP (older code). Correct for the public demo, wrong for a commercial shop |

## Checklist

| # | Item | Status | Evidence / reason |
| --- | --- | --- | --- |
| 1 | Repository implementation | READY | Complete on the working tree; **uncommitted and unpushed**, so it must be committed to PR #4 before any release |
| 2 | Automated tests and build | READY | PG16 and PG18: 114 files, 1040 tests, 0 failed, 0 skipped; lint, typecheck, `db:check`, audit, build pass. Run before the last uncommitted edits only if you change code again |
| 3 | Neon Production credential rotation | BLOCKED | Needs the founder's explicit authorization of that exact operation and Neon console access. Old credential is assumed compromised |
| 4 | Least-privilege Production role | BLOCKED | Production has no `nexora_app` (verified earlier, not re-verifiable now). Needs authorization to create the role and apply `db/ops/app-grants.sql`. Rehearsed on staging only |
| 5 | Vercel runtime configuration | UNVERIFIED | Project not visible to the connector. `APP_DATABASE_URL` presence, obsolete `DATABASE_URL*` removal, `DEMO_MODE`, `SMS_PROVIDER` and the production URL cannot be confirmed |
| 6 | GitHub Production environment and branch protection | BLOCKED | Verified absent. Needs repository-admin action by the founder |
| 7 | SMS / DLT | BLOCKED | Needs the founder's MSG91 account, DLT entity, sender and approved template. Code path is ready and gated (`console` refused in production; `demo` needs `DEMO_MODE=true`; `msg91` needs its settings) |
| 8 | Monitoring | BLOCKED | No monitor, alert destination or log drain exists. Repo side ready (`/api/health` 200/503, structured error lines, commit id) |
| 9 | Backup and independent restore | BLOCKED | Tool exists and is pinned to the Production endpoint; no verified backup and no restore drill has been performed on an authorized machine. Mandatory before real customer data |
| 10 | Staging accounting verification | BLOCKED | No staging credentials available (env files deleted). Accounting integration tests pass on PG16 and PG18; the Neon scenario is not run |
| 11 | Production preflight | BLOCKED | Needs steps 3 to 6 done first and the connection strings supplied securely; it cannot pass today (no role, old credential not proven rejected) |
| 12 | PR #4 merge authorization | BLOCKED | Not requested and not given. Merge only after items 3 to 11 and a pushed, reviewed diff |
| 13 | First Production deployment authorization | BLOCKED | Not requested and not given. The release workflow cannot run (no environment, secrets or variables) |
| — | Multi-tenant, billing, offline, WhatsApp outbox cron | NOT REQUIRED FOR SINGLE-SHOP V1 / DEFERRED | Founder decision: Single-shop V1. Offline, WhatsApp cron: DEFERRED |
| — | CSP enforcement | DEFERRED | Report-only; enforcement is unsafe with `cacheComponents` (see `docs/deployment.md` section 11). Not a launch blocker for a single shop; a hardening item |

## Completed repository work
Least-privilege runtime and fail-closed env; migration/runtime credential separation; grants and a grant-matrix test; release workflow with preflight, ordering, least-privilege permissions and SHA pins; PR CI; read-only Production preflight script; 16-step cutover runbook; health endpoint with exact migration comparison; structured error logging; OTP enumeration closed (uniform responses, deferred SMS) with per-phone, per-IP and global limits; PIN step-up; session list and revoke; day-lock date fix; CSP report-only; `shadcn` moved to dev dependencies.

## Completed external configuration
None. (The public demo runs older code and was not changed.)

## Founder authorizations needed
1. Rotate the owner credential on the Production Neon branch (and staging branches).
2. Create the Production `nexora_app` role and apply the grants.
3. Change Vercel Production variables (add `APP_DATABASE_URL`; later remove the owner `DATABASE_URL*`; set commercial `SMS_PROVIDER`, no demo variables).
4. Create the GitHub `production` environment, secrets, variables, reviewers and the `master` ruleset.
5. Push the branch and update PR #4 (commit and push of the uncommitted work).
6. Merge PR #4, then the first release.

## Minimum remaining founder actions, in order
1. Authorize commit and push of the current work to PR #4 (no merge).
2. Run `scripts/prod-backup.mjs` on your machine and complete one restore drill into a local throwaway server (`docs/deployment.md` section 10). No customer data yet, but the drill proves the tool.
3. Rotate the Neon owner credential, create `nexora_app`, apply grants (runbook steps 3 to 6).
4. Set `APP_DATABASE_URL` in Vercel Production (step 7). If the project is to be inspected by the assistant, give the connector access to it.
5. Create the GitHub `production` environment, add the secrets `DATABASE_MIGRATION_URL`, `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, the variables `PRODUCTION_URL`, `PRODUCTION_DB_ENDPOINT`, set required reviewers and the `master` ruleset (steps 9 to 11).
6. Create an uptime monitor with an alert destination on `/api/health`, and a log drain.
7. For a commercial shop: complete MSG91/DLT and set `SMS_PROVIDER=msg91` with its variables; ensure `DEMO_MODE` is unset.
8. Run `node scripts/prod-preflight.mjs` with the settings in the environment (step 12); every check must pass, including rejection of the old credential.
9. Approve the PR #4 merge; approve the `production` environment run; verify `/api/health` shows the new commit; remove the owner `DATABASE_URL*` variables from Vercel.
10. Optionally, before real customer data, run the staging accounting scenario.

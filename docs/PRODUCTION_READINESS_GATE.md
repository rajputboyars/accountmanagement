# Production readiness gate (Single-shop V1)

Updated 23 Dec 2026. Branch `feat/least-privilege-db-foundation`, PR #4 (open, **not merged**). **Verdict: B. NOT READY — specific blockers remain.** Statuses: READY, BLOCKED, UNVERIFIED, DEFERRED, NOT REQUIRED FOR SINGLE-SHOP V1. The procedure is `docs/deployment.md` section 8; the read-only checker is `scripts/prod-preflight.mjs`.

## What was verified from this session (metadata only, no values read)

| Area | Result |
| --- | --- |
| GitHub `production` environment | Exists; one required reviewer; deployment branches limited to `master` |
| GitHub environment secrets | `VERCEL_ORG_ID` only. **Missing:** `DATABASE_MIGRATION_URL`, `VERCEL_TOKEN`, `VERCEL_PROJECT_ID` |
| GitHub repository variables | `PRODUCTION_URL`, `PRODUCTION_DB_ENDPOINT` set |
| `master` ruleset | Active: no deletion, no force push, pull request required (0 approvals, because the sole maintainer cannot approve their own PR; the environment reviewer is the second control), conversations resolved, check `verify / Lint, types, schema and tests` required and up to date |
| PR CI | Runs on PR #4 and **fails at `npm ci`** (lockfile, see item 1); the `master` ruleset requires this check, so PR #4 cannot merge until it is green |
| Vercel | The connector lists the team and **no projects**; the project exists (preview checks link to it) but its settings cannot be read or changed here |
| Neon | No Neon CLI, token or console API access in this session; nothing read or changed |
| Live demo (public GET) | Older build, demo mode with on-screen codes, health ok |

## Checklist

| # | Item | Status | Detail |
| --- | --- | --- | --- |
| 1 | Repository changes and PR #4 | BLOCKED (one defect) | Committed and pushed; `.claude/launch.json` excluded; not merged. **The required PR check is red:** `npm ci` fails on Linux because `package-lock.json` (generated on Windows, identical on `master` and before this branch) lacks the optional `@emnapi/runtime` and `@emnapi/core` entries. Nothing ran CI before, so it was never seen. The release workflow's `verify` job would fail the same way. Fix: regenerate the lockfile on Linux (for example `docker run --rm -v "${PWD}:/w" -w /w node:22 npm install --package-lock-only --ignore-scripts`), confirm `npm ci --dry-run` passes there and on Windows, commit it. An attempt to do this from the assistant's session was denied by the session's safety check, so it was not done |
| 2 | GitHub environment and branch protection | BLOCKED | Environment, reviewer, branch policy, variables and ruleset are in place. Three secrets cannot be created until their values exist: the migration URL needs the rotated owner credential, the token and project id need Vercel access |
| 3 | Neon credential rotation | BLOCKED | Not performed. No Neon API access here, and a reset now would take the live demo down: its running (old) build reads the owner connection that the reset invalidates, and the replacement build cannot be deployed until the separate release approval. Needs the founder to choose the maintenance window (see actions) |
| 4 | Production `nexora_app` role and grants | BLOCKED | Not created (no Neon access). Rehearsed on staging only. The role can be created ahead of the rotation without breaking anything |
| 5 | Vercel runtime configuration | UNVERIFIED | Project not visible to the connector; `APP_DATABASE_URL` and the demo variables cannot be set or read here |
| 6 | Demo / commercial separation | READY (code) / UNVERIFIED (Production settings) | Code: `console` refused in production, `demo` needs `DEMO_MODE=true` and the sender re-checks it, `msg91` needs its settings, or the server does not start. Production environment values not inspected |
| 7 | MSG91 and DLT | BLOCKED | Needs the founder's MSG91 account, DLT entity, sender id and an approved OTP template; none exist in this repository or session |
| 8 | Monitoring and logging | BLOCKED | No uptime monitor, alert destination or log drain exists. Repo side ready: `/api/health` (200/503, commit id), structured error lines without secrets |
| 9 | Backup and restore readiness | BLOCKED | Tool reviewed (pinned to the Production endpoint, role and database; encrypted; restores only into a throwaway local server; row-fingerprint comparison). No restore drill has been run on a machine with PostgreSQL 18 and GPG here. Mandatory before real customer data |
| 10 | Staging accounting reconciliation | BLOCKED | No isolated staging credentials available. Local integration tests (PG16 and PG18, 1040 each) are not staging verification |
| 11 | CSP and other security items | READY / DEFERRED | CSP is **report-only**; enforcement DEFERRED (unsafe under `cacheComponents`: 14 of 23 shell scripts lack a nonce; options in `docs/deployment.md` section 11). Import limits: enforced server-side, 900 KB and 2,000 rows. CSRF: Next.js same-origin check on server actions, session cookie `httpOnly`, `sameSite=lax`, `secure` in production. OTP enumeration and timing closed. Release secret isolation tested |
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
7. Run the backup script and one restore drill on your machine.
8. Run `node scripts/prod-preflight.mjs` (settings in the environment, including the old credential in `PREFLIGHT_REVOKED_URL`); every check must pass.
9. Separate approvals: merge PR #4, then approve the `production` environment run. Afterwards remove the owner `DATABASE_URL` and `DATABASE_URL_UNPOOLED` from Vercel.

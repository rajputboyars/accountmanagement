# Deployment, backups and rollback

> **Two ways to deploy.** This file describes our own Vercel + Neon deployment (demo/staging). To install Nexora on a client's own Linux server with PostgreSQL, follow [client-deployment.md](client-deployment.md): it needs no Vercel, Neon or GitHub Actions. The shared rules are identical: separate owner and runtime roles, migrations before the app starts, no demo or seed switches in client production.

Hosting (handoff T1): **Vercel** (Node runtime, region `bom1` Mumbai) and **managed PostgreSQL 16** in Mumbai (`ap-south-1`). The free public demo instead runs in `sin1` (Singapore, `vercel.json`) because its free Neon database is in Singapore: keep the function region next to the database, since every page makes several database round trips. Nothing here deploys by itself: every step below is run by the owner or their developer, with their own accounts and billing.

## 1. One-time setup

**Database (managed PostgreSQL 16, Mumbai)**

1. Create the instance with automated backups and **point-in-time recovery (at least 7 days)**, encryption at rest, TLS required, and no public access other than from Vercel (allow-list or private networking).
2. Create two roles, as `db/docker/init/01-app-role.sh` does locally:
   - `nexora_owner` owns the schema and runs migrations and grants (used only by the release workflow).
   - `nexora_app` is what the app connects as: a plain `LOGIN` role with a password and no other attribute (not a member of any role, not `neon_superuser`). Create it with SQL, once, as the owner: `CREATE ROLE nexora_app LOGIN PASSWORD '<generated>';` and nothing else (generate the password, do not reuse another role's, and keep it out of logs and chat). Its privileges come from `db/ops/app-grants.sql`, applied by the release workflow after every migration (see `docs/database.md`, "Application grants").
3. Enable the extensions `pg_trgm` and `pgcrypto` (handoff §3).
4. Use connection strings with `?sslmode=require`.

**Vercel project**

1. Import the Git repository. `vercel.json` sets the region, the build command `npm run build` (**no migrations in the Vercel build**) and turns off Vercel's own Git deployment of `master`: Production is deployed only by the release workflow in section 2.
2. Add **Production** environment variables (Project → Settings → Environment Variables). Values never go in Git or chat:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` (Vercel sets it) |
| `APP_DATABASE_URL` | `nexora_app` pooled connection string, `sslmode=require`. **Required**: the app refuses to start without it and rejects owner/admin/superuser role names. The only database variable the app reads |
| `DATABASE_MIGRATION_URL` | **Not a Vercel runtime variable.** The `nexora_owner` direct connection lives only in the GitHub `production` environment secrets (section 2) |
| `DATABASE_POOL_MAX` | `5` (serverless functions each open a small pool) |
| `OTP_PEPPER` | `npm run secret` (32+ characters; changing it invalidates pending codes only) |
| `SESSION_COOKIE_NAME` | `nx_session` (sent as `__Host-nx_session` in production) |
| `SMS_PROVIDER` | `msg91` (the console provider is refused in production) |
| `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID` | from MSG91; the template must be DLT-approved, with the code variable named as `MSG91_OTP_VARIABLE` (default `otp`) |
| `SETUP_TOKEN` | `npm run secret`, only until the shop is set up; then delete it (setup closes) |
| `WHATSAPP_*`, `CRON_SECRET` | optional, see `.env.example`; leave empty to keep manual WhatsApp sharing |
| `SEED_ALLOW` | leave unset (the seed refuses production anyway) |

   **Preview** deployments get their own throwaway database (or none). Never give a Preview the production URLs.
3. First deploy, then open `/setup` with the `SETUP_TOKEN` to create the shop and owner. Remove `SETUP_TOKEN` and redeploy.

## 2. Every deploy

1. Merge to `master`. The GitHub Actions workflow `.github/workflows/release.yml` runs three jobs strictly in order; a failure stops everything after it, so new code never goes live ahead of its schema:
   - `verify`: lint, typecheck, `db:check`, the full test suite (disposable PostgreSQL in Docker). No secrets.
   - `migrate` (needs `verify`, environment `production`): `npm run db:migrate` applies pending migrations and then `db/ops/app-grants.sql` as `nexora_owner`; for the public demo only (`vars.DEMO_MODE` and `vars.DEMO_SEED` both `true`) `npm run db:seed` loads the idempotent sample shop.
   - `deploy` (needs `migrate`, environment `production`): `vercel pull`, `vercel build --prod`, `vercel deploy --prebuilt --prod` with a pinned CLI version. It has no database credential.
   **Preflight.** The first step of `migrate` lists every missing secret or variable by name (never a value), checks that `PRODUCTION_URL` is a plain `https://host`, that `DATABASE_MIGRATION_URL` is a direct (not `-pooler`) connection on the endpoint named in `PRODUCTION_DB_ENDPOINT` and not the `nexora_app` role, and stops the run before any database is touched. It also checks the three Vercel secrets exist (presence only), so a half-configured Production cannot migrate and then fail to deploy. A failure of `migrate` blocks `deploy`; a failed post-deploy health check shows as a red `smoke` job with the instruction to fix forward or use Instant Rollback (see the rollback rules below).
   `verify` is the shared workflow `.github/workflows/verify.yml`, which pull requests also run through `.github/workflows/ci.yml`: one definition, so a pull request is checked exactly like a release.
   Runs are serialised (`concurrency: production-release`, never cancelled mid-run). Releases run only from `master`.
2. Traffic switches to the new deployment only after the whole chain succeeds. **Do not redeploy or promote from the Vercel dashboard or re-enable Vercel's Git deployment of `master`**: that would bypass the migration step (a rollback to an earlier deployment is fine, see section 6).

**One-time GitHub setup** (repository owner; nothing in the repository changes these, and the workflow cannot be run until all of it exists):

| Where | Name | Value / purpose |
| --- | --- | --- |
| Environment `production` (Settings → Environments) | protection | Required reviewers; deployment branches limited to `master`. The `migrate` and `deploy` jobs both use this environment |
| Environment secret | `DATABASE_MIGRATION_URL` | Direct (unpooled) `nexora_owner` connection. Read only by the `migrate` job. Never set it in Vercel or anywhere else |
| Environment secret | `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | Used only by the `deploy` job to pull, build and deploy |
| Repository variable | `DEMO_MODE=true`, `DEMO_SEED=true` | Public demo only: loads the sample shop in the `migrate` job. Leave unset for a real shop (the seed step is then skipped) |
| Repository variable | `PRODUCTION_URL` | Required: `https://host`, no path. The `smoke` job reads `/api/health` after the deploy, and the preflight step rejects a release when it is missing |
| Repository variable | `PRODUCTION_DB_ENDPOINT` | Required: the Neon endpoint id of Production (`ep-...`, no host). The `migrate` preflight refuses to run unless `DATABASE_MIGRATION_URL` is on exactly this endpoint, which stops a release from migrating the wrong Neon project or branch |
| Ruleset on `master` | required before the first release | See [Recommended `master` ruleset](#recommended-master-ruleset) |

Actions in the workflow are pinned to full commit SHAs with a version comment; update them deliberately (Dependabot or Renovate can propose the new SHA). The pinned Vercel CLI (`69.7.0`, needs Node 22 or newer) was checked against the npm registry only; it has not been run by a real release.

**What blocks a release.** Each job `needs` the previous one, so a failure at any step stops everything after it and nothing is deployed: `verify` (lint, typecheck, `db:check`, tests) → `migrate` (migrations, then grants and their post-condition checks, then the optional demo seed, all in one job: a failure in any of them fails the job) → `deploy` → `smoke` (informational; the deployment is already live, so a failed health check only turns the run red). The `deploy` job holds no database credential. One caveat: `vercel pull` downloads the Production environment variables of the Vercel project to the runner, so the integration-managed `DATABASE_URL*` owner variables are visible to that job for as long as they remain in Vercel. Removing them after the verified rollout closes this.

**Vercel's Git deployment of `master` is switched off in `vercel.json`, so this workflow is the only automatic Production path.** Merge the change only after the GitHub setup above is complete and one rehearsal has proved the pipeline; if you merge earlier, Production simply stops receiving new deployments (the current deployment keeps serving, nothing breaks). To restore the old behaviour, revert `vercel.json` (and re-add migrations to a build step).

**Staging rehearsal result (Neon branch `nexora-staging`, PostgreSQL 18.7, run once; Production untouched).** Following the steps below on a Neon branch worked as designed:
- `CREATE ROLE nexora_app LOGIN PASSWORD ...` run as `neondb_owner` produced a role with no memberships (not `neon_superuser`), no superuser, create-role, create-db or bypass-RLS attribute, no owned objects and no default privileges. Roles made by SQL get no memberships on Neon.
- `drizzle-kit migrate` then `scripts/apply-app-grants.mjs` (direct endpoint, owner) succeeded; running the grants twice changed nothing. All 70 tables matched the privilege matrix in `tests/db/app-grants-inventory.ts`, with no TRUNCATE, REFERENCES, TRIGGER, sequence or schema CREATE grants.
- Through the **pooled** endpoint, `nexora_app` could read and write what the app needs, and was refused DDL, `CREATE ROLE/SCHEMA/EXTENSION`, `COPY ... PROGRAM`, reading `pg_authid`, TRUNCATE/DELETE/UPDATE on `ledger_entries`, `audit_log` and `stock_movements`, and `SET ROLE` to the owner or `neon_superuser`. Neon rejects `SET ROLE neon_superuser` with its own message ("It is not allowed to change role") and error code `XX000`, not the usual permission code.
- The demo seed on a non-local host needs `DEMO_MODE=true` and `DEMO_SEED=true` together (the workflow sets both); run twice it left identical row counts and consistent caches.
- The production build, started with only `APP_DATABASE_URL` and the other runtime variables (no `DATABASE_URL*`, no migration credential), passed `/api/health` (database ok, migrations current), signed in, saved a credit bill with correct numbering, stock and balance caches, and recorded a cash expense, each with an audit row.
- **Business workflows, second pass (same branch):** a goods receipt, a duplicate supplier bill (refused), a bank supplier payment, three cash customer receipts, a purchase return (debit note), a sales return (credit note), and a purchase order with a partial receipt all saved with the amounts predicted beforehand. Stock and balance caches matched their journals after every step, the cashbook drawer and bank-out figures matched, and each write left an audit row. Idempotency: the same key and body replayed the original receipt without a second payment; the same key with a different amount was refused.
- **Pending migration (isolated database inside the staging branch, dropped afterwards):** a database built to migration 0032 (33 of 34 recorded) reported `/api/health` `503 degraded` / `migrations: pending`. `drizzle-kit migrate` then applied only 0033, `apply-app-grants.mjs` verified, and health returned `200 ok` / `current`. The result matched `neondb` on columns, indexes, constraints, triggers, functions, views and per-table app grants; a second `migrate` was a no-op. Limits: the baseline was rebuilt from the SQL files plus the staging history rows (not from an older snapshot), 0033 ran on an empty database, and a failing migration blocking the deploy was not exercised.
- **Not rehearsed:** the Reverse buttons on payments and receipts, cash refunds on returns, order or receipt cancellation, a rapid double click on a submit button (replay of a key was tested), and the release workflow itself (it runs only on pushes to `master` with the `production` environment).
- A branch **inherits the owner password of its parent**. A staging owner connection string is therefore as sensitive as Production's: keep it in a file outside the repository, delete it afterwards, and verify the endpoint host is not Production's before running anything. Archived branches wake up when first connected to.
- `TEMP` on the database comes from PostgreSQL's default `PUBLIC` grant, not from `app-grants.sql`; the role still cannot create anything permanent.

**First rollout of the least-privilege runtime** is a separate, verified step and must happen **before** the release that contains this change reaches Production, because the app now fails closed without `APP_DATABASE_URL`: (1) take and verify a backup; (2) rehearse on a staging branch; (3) create `nexora_app` with SQL and run the grants; (4) set `APP_DATABASE_URL` (pooled `nexora_app`) in Vercel Production; (5) run the release. Existing owner variables stay in Vercel until that rollout is verified, then are removed (the integration's `DATABASE_URL*` variables are ignored by the app).
3. Migrations are **forward-only and backward-compatible** (add columns/tables, widen checks); the previous build must keep working on the new schema for a few minutes. Never drop or rename a column in the same release that stops using it.
4. Check `GET /api/health`: `200 {"status":"ok","database":"ok","migrations":"current"}`; `503` means the database is unreachable or migrations are behind.
5. Smoke test on the live site with the owner: sign in (SMS code arrives), make a ₹1 test bill and cancel it, open Reports.

### Neon credential rotation

Rotate connections without changing the database, schema, or migration files:

| Variable | Required credential | Use |
| --- | --- | --- |
| `APP_DATABASE_URL` | Pooled login for `nexora_app` (Vercel Production) | Application runtime; exactly the grants in `db/ops/app-grants.sql`, no DDL, no sequence access. `ledger_entries`, `stock_movements`, and `audit_log` remain append-only: the app role cannot update, delete, or truncate them. |
| `DATABASE_MIGRATION_URL` | Direct login for `nexora_owner` (GitHub `production` environment secret) | Migrations, grants and the demo seed. This role owns the schema. It is never read by the app and has no fallback. |
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | Integration-managed owner connections | Ignored by the app and the release workflow. Remove them from Vercel after the rollout is verified. |

1. **Neon Console:** confirm the intended project, database and branch; confirm a recent backup/PITR; identify the credentials for both roles. Do not rotate the app and owner credentials as if they were interchangeable.
2. Confirm Neon can keep old and replacement credentials valid simultaneously for the same role. If it can, issue replacements while retaining the old credentials. If it cannot, schedule a maintenance window: resetting a role password may invalidate the old password immediately, so there is no separate old-credential revocation step after verification. Do not assume a parallel-role replacement is equivalent; ownership and grants, including grants in future migrations, must be planned and tested first.
3. **Vercel → Project → Settings → Environment Variables:** update Production `APP_DATABASE_URL` with the pooled `nexora_app` credential, and the GitHub `production` environment secret `DATABASE_MIGRATION_URL` with the direct `nexora_owner` credential; never point Preview at Production. Give Preview a separate non-production database or no database, and update Development separately when appropriate.
4. With overlapping credentials, run the release workflow after saving the new values. Confirm the `migrate` job succeeded (a failed migration stops the workflow before `deploy` and leaves the current deployment serving), then check `/api/health` reports database OK and migrations current. Perform read-only smoke checks; do not create test financial records just to verify connectivity.
5. Confirm the healthy deployment is using the new Neon connections. Only then revoke the old credentials in Neon Console. If verification fails, keep the old credentials active and restore the previous Vercel values before retrying. Without overlap, perform the credential replacement and Vercel update in the agreed maintenance window, then verify immediately; recovery requires issuing a working credential and updating Vercel, not relying on the invalidated password.
6. Update any separately maintained Development connection only after Production is verified. Never place connection values in Git, logs, or chat.

## 3. Monitoring and error logging

- **Uptime (any monitor, free tier is enough):** an HTTPS check on `GET /api/health` every 1–5 minutes, alert after two consecutive failures. It needs no sign-in and no custom header. Healthy is HTTP `200` with `"status":"ok"`; anything else is `503` with `"status":"degraded"`. The body only says `database` (`ok` or `down`), `migrations` and `version` (the short commit id of the running build), never a host, role or count. `migrations` is `current`, `pending` (the database is behind this build), `ahead` (the database is newer, normally right after a code rollback) or `unknown` (the list could not be read). Only `current` is healthy. Set the monitor to match on the text `"status":"ok"` as well as the status code.
- **Errors:** `src/instrumentation.ts` writes one JSON line per unhandled server error (`event: "request_error"`) with `digest` (the reference shown to the user on the error page), `requestId` (the host's request id, matching the platform's request log), build commit, error name, Postgres code, method, path without query, and route. In production it never logs the message, query string, headers or body, and each error object is logged once. A failure inside the logger is swallowed and cannot affect the request. Add a Vercel Log Drain (or any stdout collector) to keep logs beyond Vercel's retention, and alert on `"event":"request_error"`.
- **Content Security Policy reports:** `"event":"csp_violation"` lines (path, directive, blocked origin only). See section 11.
- **WhatsApp job (optional):** Vercel Cron, `GET /api/jobs/whatsapp` every 5 minutes. Sub-daily crons need a paid Vercel plan; confirm with the owner before adding a `crons` entry.

## 4. Backups

| What | How | Keep |
| --- | --- | --- |
| Point-in-time recovery | Managed database setting | 7–35 days |
| Nightly logical backup | `pg_dump --format=custom --no-owner "$DATABASE_MIGRATION_URL" > nexora-YYYY-MM-DD.dump`, uploaded to encrypted S3-compatible storage in India (`ap-south-1`) | 30 daily + 12 monthly |
| Before every risky change | A manual snapshot in the database console | until verified |

**Monthly restore drill** (never against production):

1. Create a scratch database and restore: `pg_restore --no-owner --dbname "$SCRATCH_URL" nexora-YYYY-MM-DD.dump`.
2. Check that caches match journals; each query below must return 0:

```sql
select count(*) from party_balances pb
left join (select party_type, party_id, sum(debit_paise - credit_paise) t from ledger_entries group by 1, 2) le using (party_type, party_id)
where pb.balance_paise <> coalesce(le.t, 0);

select count(*) from stock_levels sl
left join (select product_id, sum(qty_base) t from stock_movements group by 1) sm using (product_id)
where sl.qty_base <> coalesce(sm.t, 0);
```

3. Compare a few bills, customer balances and stock figures with the live app, then delete the scratch database.

## 5. Rollback

### Rollback and promotion rules

The workflow is the only thing that migrates the database, so anything that puts a different build live outside it must be safe on its own:

- **Never use a manual Vercel redeploy, a "Promote to Production" of a Preview, or a rebuild from the dashboard to ship new code.** They skip `migrate`: the code can go live against a schema that lacks its migration. Ship by merging to `master`.
- **Instant Rollback to an earlier Production deployment is allowed only when that build works on the current schema and with the current runtime variables.** Migrations are forward-only and backward-compatible for one release (add before you use; never drop or rename in the same release), so the previous build normally works. Check that the target deployment is not older than the least-privilege release: older builds read `DATABASE_URL` (the owner role) instead of `APP_DATABASE_URL`, so after the owner variables are removed from Vercel they would fail to connect (the failure is closed, not insecure). Roll back only to deployments from the same or a later release.
- **A rollback never undoes a migration.** If the new schema is the problem, ship a new forward migration through the workflow.
- **After an Instant Rollback, Vercel pauses automatic assignment of new Production deployments to the domain** (check the dashboard and re-enable it or promote deliberately after the next release; not exercised here).
- **A failed release leaves the previous deployment serving.** If `migrate` fails nothing is deployed and every pending migration of that run is rolled back together (one `drizzle-kit migrate` run is one transaction), so the database stays at the previous release's schema and the next run re-applies them all, and the app keeps running on the old build against an additive schema. If `deploy` fails after `migrate` succeeded, the schema is ahead of the code, which is safe by the backward-compatibility rule; fix and re-run the workflow.
- **The app fails closed without `APP_DATABASE_URL`**, so a deployment missing it returns errors instead of connecting as the owner. The `smoke` job (when `PRODUCTION_URL` is set) reports this.


- **Bad app release, schema unchanged or additive:** in Vercel, Deployments → previous production deployment → **Instant Rollback**. Safe because migrations are backward-compatible.
- **A migration broke something:** do not edit or reverse the migration. Ship a new forward migration that fixes it, or roll the app back if the old build still works on the new schema.
- **Data damaged** (bad import, operator mistake): prefer fixing with the app's own reversals (credit notes, adjustments, receipt reversal) so the audit trail stays complete. Only if that's impossible: restore point-in-time into a **new** instance just before the incident, verify with the queries above, then switch `DATABASE_URL`/`DATABASE_MIGRATION_URL` to it and redeploy. Entries made after the restore point must be re-entered; take the list from the old instance before switching.
- Write down every rollback (time, reason, what was restored) for the owner.

## 6. Security checklist before go-live

- [ ] Secrets only in Vercel environment variables; none in Git (`.env*` is ignored; only `.env.example` placeholders).
- [ ] `SETUP_TOKEN` removed after setup; `SEED_ALLOW` unset.
- [ ] Database not publicly reachable; TLS required; app connects as `nexora_app`.
- [ ] Owner PIN set; staff accounts per person; nobody shares the owner login.
- [ ] HTTPS only (HSTS is sent in production); custom domain with Vercel-managed certificate.
- [ ] Backups and PITR on; first restore drill done.

## 7. Free public demo (sample data only)

Vercel Hobby + Neon free Postgres. Set on the Vercel project (Production): `DEMO_MODE=true`, `SMS_PROVIDER=demo` (sign-in code shown on screen, allowed only with `DEMO_MODE`), `OTP_PEPPER` (`npm run secret`), and `APP_DATABASE_URL` (the pooled `nexora_app` string). `DEMO_SEED=true` is now a GitHub repository variable (with `DEMO_MODE=true`): each release loads the idempotent sample shop in the `migrate` job, using `DATABASE_MIGRATION_URL`, never inside the Vercel build. Neon from Vercel → Storage provides `DATABASE_URL` / `DATABASE_URL_UNPOOLED` as the **owner** role; the app ignores them, so create `nexora_app` yourself and set `APP_DATABASE_URL`. Anyone who knows a sample staff number (owner `9000000001`) can sign in, so never put real data in the demo; a banner says so on every screen.

## 8. Production cutover runbook (least-privilege runtime, rotated credentials)

Status: **not done**. Nothing in this section has been performed. Production still runs on the Neon owner role, the owner credential that was used for staging rehearsals is treated as compromised, there is no `nexora_app` role in Production, Vercel has no verified `APP_DATABASE_URL`, and the GitHub `production` environment, its secrets and the `master` ruleset do not exist. The release containing the least-privilege runtime must not reach Production before this runbook is complete, because the app now fails closed without `APP_DATABASE_URL`. **Keep PR #4 unmerged until step 14.** Never type a credential into chat, a ticket, a commit or a command line; use the Neon and Vercel consoles, or a password manager, and keep local copies only in a file outside the repository that you delete afterwards. (Deleting a local file is not rotation.)

Values are never written here. Names only.

1. **Identify the target.** In the Neon Console confirm the project (`neon-copper-candle`), the Production branch and database, and write down the Production endpoint id (`ep-holy-paper-aou6g8vt`, the id only). This is the value of `PRODUCTION_DB_ENDPOINT` and of `PREFLIGHT_EXPECTED_ENDPOINT`. Confirm the staging branch has a different endpoint id.
2. **Back up first.** Run `scripts/prod-backup.mjs` (section 4) and complete one local restore from the backup. Rollback of a credential change does not need data restore, but nothing risky starts without a verified backup. Confirm Neon point-in-time recovery is on.
3. **Rotate the compromised owner credential.** Neon Console → the Production branch → Roles → reset the password of the owner role (`neondb_owner`). The reset invalidates the old password immediately, so the integration-managed `DATABASE_URL*` variables in Vercel stop working for the running app **at that moment**. Do steps 3 to 7 in one sitting, in a quiet period, with step 7 ready. Because staging branches inherit the parent's owner password, also reset the owner password on every staging branch that is still needed, or delete those branches.
4. **Update only the trusted locations.** The new owner (direct, unpooled) connection string goes only into the GitHub `production` environment secret `DATABASE_MIGRATION_URL` (step 10) and, temporarily, into your own shell for steps 5 and 6. It does not go into Vercel and not into a file in the repository.
5. **Create the runtime role.** In the Neon SQL editor (or `psql` through the direct endpoint, with the password supplied from your password manager): `CREATE ROLE nexora_app LOGIN PASSWORD '<a generated password of at least 32 random characters>';`. Nothing else: no `GRANT` of other roles, no attributes. Save the password in the password manager only.
6. **Verify role attributes, memberships and ownership**, then **apply and verify the grants**. With the new owner connection in `DATABASE_MIGRATION_URL` for this shell only, run `npm run db:grants` (it refuses a missing role, any privileged attribute, any membership, and runs post-condition checks: no UPDATE on `ledger_entries`, no DELETE on `audit_log`, no TRUNCATE/TRIGGER, no schema CREATE, the one column-level exception, and read access to the migration list). Running it twice must change nothing.
7. **Set `APP_DATABASE_URL` in Vercel** (Production only): the **pooled** `nexora_app` connection string, host `...-pooler...`, `sslmode=require`. Mark it sensitive. Redeploying is not needed to change the value, but the running deployment only picks it up on its next deployment; the controlled release in step 15 provides that.
8. **Remove the obsolete runtime variables only after the new path is confirmed** (steps 12 and 13 pass): delete `DATABASE_URL`, `DATABASE_URL_UNPOOLED` and any other `POSTGRES_*`/`PG*` integration-managed variables from Vercel Production, and disconnect the Neon integration from writing them back. The app ignores them, but they hold the owner credential and must not stay in a place the runtime can read.
9. **Create the GitHub `production` environment** (Settings → Environments), deployment branches limited to `master`.
10. **Add the minimum secrets and variables.** Environment secrets: `DATABASE_MIGRATION_URL` (direct owner, step 4), `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`. Repository variables: `PRODUCTION_URL`, `PRODUCTION_DB_ENDPOINT` (and `DEMO_MODE`/`DEMO_SEED` only for the public demo). Use a Vercel token scoped to this one project if the plan allows.
11. **Set required reviewers** on the `production` environment (the founder, not the person who triggers the run), and **create the `master` ruleset** below.
12. **Run the preflight** (read-only, fail-closed, prints no secrets) from a trusted machine, with the settings in the environment, never on the command line:
    - `PREFLIGHT_TARGET=production`, `PREFLIGHT_EXPECTED_ENDPOINT=<Production endpoint id>`, `PREFLIGHT_CONFIRM=<the same id, typed again>`
    - `APP_DATABASE_URL`, `DATABASE_MIGRATION_URL`, optional `PRODUCTION_URL`
    - `PREFLIGHT_REVOKED_URL`: the **old** compromised owner connection, which must now be refused. Without it the preflight reports that rotation was not proven.

    Then `node scripts/prod-preflight.mjs`. It checks the endpoint and database identity, TLS, the pooled/direct split, that the runtime role is `nexora_app` with no privileged attribute, membership or owned object, every table privilege against `tests/db/app-grants-inventory.ts`, that the migration role is separate, owns the schema and sees exactly the migrations this commit ships, and the deployed `/api/health`. Do not continue after any `FAIL`. To rehearse, use `PREFLIGHT_TARGET=rehearsal` with a staging endpoint and `PREFLIGHT_PRODUCTION_ENDPOINT`; a rehearsal refuses the Production endpoint.
13. **Verify health and runtime database identity.** The preflight in step 12 proves the role, its grants and the schema state. The live app proves the runtime path only after a deployment that uses `APP_DATABASE_URL` exists (step 15), so until then the currently serving deployment, which still holds the old `DATABASE_URL*` variables, stops answering once step 3 resets the owner password. Keep that window short; if it does not end cleanly, go to step 16.
14. **Founder approval.** Only when every preflight check passes and the backup is verified, the founder explicitly approves merging PR #4. Until then nothing is merged.
15. **Controlled release.** Merge PR #4 (the ruleset requires review and the `verify / Lint, types, schema and tests` check). The `release` workflow runs `verify`, then `migrate` (waits for the environment reviewer), then `deploy`, then `smoke`. Approve the environment only after reading the preflight output of the `migrate` job. Afterwards: `/api/health` is `200 ok/current` with the new commit id, sign in as the owner, make a ₹1 test bill and cancel it, and re-run the preflight with `PRODUCTION_URL`. Then do step 8 if not already done.
16. **Rollback and failure handling.**
    - **Preflight or preparation fails:** fix the named item. Nothing has been released.
    - **`migrate` fails:** `deploy` does not run and the current deployment keeps serving. Database migrations are forward-only and can **not** be rolled back; a failed migration runs in a transaction per file, so inspect which migration applied (`/api/health` shows `pending`) and fix forward with a new migration.
    - **Deploy or health fails after migrate:** the schema is already new and stays new. Use Vercel Instant Rollback only to a build that is compatible with the current schema (the rollback rules in section 5); otherwise fix forward.
    - **`APP_DATABASE_URL` wrong or the role lacks a grant:** the app fails closed and `/api/health` reports `down` or `unknown`. Correct the variable or re-run `npm run db:grants`; there is no fallback to the owner role by design, and none should be added.
    - **Credential suspected leaked again:** repeat steps 3 to 7.

### Recommended `master` ruleset

Create under Settings → Rules → Rulesets → New branch ruleset. This is a recommendation; the repository does not change it.

- Target: the default branch (`master`). Enforcement: Active.
- Restrict deletions; block force pushes.
- Require a pull request before merging: at least 1 approval, dismiss stale approvals on new commits, require review from someone other than the last pusher, require conversation resolution.
- Require status checks to pass: `verify / Lint, types, schema and tests` (from `ci.yml`), branch up to date before merging.
- Restrict creation of matching tags if tags are used for releases. Do not add bypass actors except the owner account, if solo.
- Consequence: because a push to `master` deploys to Production, require the reviewer on the `production` environment as the second control.

## 9. SMS and the public demo

- **Provider is explicit.** `SMS_PROVIDER` is `console` (development only; the server refuses to start with it in production), `demo` (refused unless `DEMO_MODE=true`, and the sender itself refuses a second time) or `msg91`. The default is `console`, so a Production deployment with no SMS setting fails to start rather than falling back to anything. `SMS_PROVIDER=msg91` fails to start without `MSG91_AUTH_KEY` and `MSG91_TEMPLATE_ID`.
- **Only the demo shows codes.** The on-screen code appears only when `SMS_PROVIDER=demo` and `DEMO_MODE=true`, and a deployment of a real shop sets neither. Provider failures reach the user only as "couldn't send the code"; the code and the provider's response are never logged or returned, and the failure message is the same for known and unknown numbers.
- **MSG91 requirements for a real shop (not configured):** an MSG91 account with the sender registered on the DLT portal of an Indian operator (principal entity id, sender/header id), an OTP **template registered and approved on DLT** and linked in MSG91 (Flow API, one variable for the code; its name is `MSG91_OTP_VARIABLE`, default `otp`), and then the Vercel Production variables `SMS_PROVIDER=msg91`, `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID`, `MSG91_OTP_VARIABLE`. Use a Production-only key, send one real code to the owner's phone, and check delivery before go-live. Do not enable the demo variables in that deployment.
- **Request limits** (`src/modules/identity/otp.ts`): each request is limited per phone number (one per 30 s, five per hour), per caller address (20 per hour) and for the whole shop (300 per hour). Unknown numbers are limited exactly like known ones (the response, the limits and the messages are identical), the address is stored only as a peppered 9-hex hash, the counters live in the existing `otp_requests` table (no new table, no Redis), and if the database is unavailable the request fails instead of skipping the check. Known and unknown numbers run the same database statements (older codes invalidated, a code generated and hashed, one row written; an unknown number's row is already consumed), and the SMS call, the only step that differs, runs **after the response is sent** (Next.js `after`) for every real provider, so response time does not reveal whether a number exists. The demo provider returns its code on screen by design and is therefore not enumeration-safe; it is for sample data only. A delivery failure is logged (provider name and masked number, never the code) and is not shown to the caller.

## 10. Backup restore drill

`scripts/prod-backup.mjs` (Windows) is the supported backup and restore check. It is pinned to the Production endpoint, database and role (it refuses any other host, the pooler, and any host override), exports one snapshot, encrypts with GPG, restores into a **throwaway local PostgreSQL** (never into Neon), compares row fingerprints, sequences, schema, owners, and balance and stock consistency of the source and the restored copy, and keeps the file only if every check passed. It has no code path that writes to a remote database, and a restore error (`pg_restore --exit-on-error`) discards the backup. Practice, in this order, never against Production or staging:

1. Run the script in rehearsal mode against a dummy database (see its header) and confirm it ends with a verified backup.
2. Follow the `.RECOVERY.txt` written beside the backup on a computer with PostgreSQL 18 and GPG, in one Command Prompt window: private encrypted folder, local server on port 55432, decrypt, `pg_restore --exit-on-error`, then run the checks in section 4 (each must return 0) and `select count(*) from drizzle.__drizzle_migrations` (must equal the migration count in `/api/health`'s build).
3. Always run its step 6 (stop and delete the local server and the plaintext) even after a failure.
4. Restoring **over** a live Neon database is a disaster-recovery action that is not scripted and needs the founder's explicit approval: restore into a new Neon branch or project, verify, then repoint (`APP_DATABASE_URL`, `DATABASE_MIGRATION_URL`, `PRODUCTION_DB_ENDPOINT`), and never overwrite in place.

## 11. Content Security Policy

Status: **an origin-allowlist policy is ENFORCED; the strict nonce policy is still REPORT-ONLY.** Do not describe the app as having a strict (no inline script) CSP.

- **Enforced on every response** (`next.config.ts` via `src/server/security-headers.ts`; the policy is `enforcedCsp()` in `src/server/csp.ts`): `default-src 'self'`; `script-src 'self' 'unsafe-inline'` (plus `'unsafe-eval'` only under `next dev`); `style-src 'self' 'unsafe-inline'`; `img-src 'self' blob: data:`; `font-src 'self'`; `connect-src 'self'`; `manifest-src 'self'`; `worker-src 'self'`; `object-src 'none'`; `base-uri 'self'`; `form-action 'self'`; `frame-ancestors 'none'`; `report-uri /api/csp-report`. What it stops: loading scripts, styles, images, fonts or workers from any other origin, sending data to another origin with `fetch`/XHR/images, plugins, `<base>` hijack, posting forms elsewhere, framing. What it does NOT stop: injected inline script (`'unsafe-inline'`), so it is not an XSS defence by itself; the app's output encoding and tests are.
- **Verified before enforcing (2026-12-26, production build in Docker, demo mode, real browser):** demo sign-in (a server action), 22 client-side route changes and 4 full page loads across dashboard, billing, inventory, pricing, customers, purchases, suppliers, cashbook, reports, approvals, settings, notifications, a customer page and a bill, plus the theme toggle: **0 `securitypolicyviolation` events**, no broken images, pages hydrated. Not exercised: print or PDF views, CSV/Excel downloads, the offline queue (service worker), WhatsApp share links; re-check these on the first client install by watching `csp_violation` log lines (`/api/csp-report` still receives any violation).
- **Why the strict policy cannot be enforced yet (measured on the production build):** every route is partially prerendered (`cacheComponents`), so the static shell is built before the request and its scripts cannot carry the per-request nonce. On `/login`, 14 of 22 `<script>` tags had no nonce (same-origin `/_next/static` chunks and inline bootstrap scripts). With `'strict-dynamic'` a browser would block all of them and the app would not start. The Next.js CSP guide states that partial prerendering is incompatible with nonce-based CSP. The strict policy is still sent as `Content-Security-Policy-Report-Only` (`src/proxy.ts`, fresh nonce per request) so regressions are visible.
- **Remediation to reach a strict policy (not done):** (a) drop nonces for the SRI/hash option in the Next.js guide (experimental; keeps static rendering), or (b) make the pages dynamic and give up partial prerendering, or (c) `script-src 'self'` plus hashes for the few inline scripts (hashes change with each Next.js upgrade, so it needs a test that recomputes them). Whichever is chosen, repeat the measurement above, then rename the header in `src/proxy.ts`.
- **V1 acceptance decision (founder):** ship V1 with the enforced origin allowlist and report-only strict policy, relying on React's output escaping and the absence of `dangerouslySetInnerHTML` (checked by `tests/security/injection-and-xss.test.ts` across `src/`, and for the root layout by `tests/unit/csp.test.ts`); revisit the strict policy before a client handles public-facing forms. This needs the founder's explicit acceptance.
- The theme script is `public/theme-init.js` (a file, no inline script). Report volume: `/api/csp-report` logs one line per distinct violation per server instance per 10 minutes.

## 12. Dependencies

- `shadcn` is a build-time dependency (a CSS import) and is in `devDependencies`. The production audit (`npm audit --omit=dev`) reports 0 vulnerabilities and runs in the PR workflow at `--audit-level=high`.
- The full `npm audit` reports 11 **moderate** advisories, all in development tooling (`drizzle-kit` and its `esbuild` chain, `testcontainers` and its `archiver`/`glob`/`minimatch` chain, and `postcss-selector-parser` through the `shadcn` CLI). None is installed at runtime. `drizzle-kit` runs in the release workflow's `migrate` job against trusted repository files only, where the esbuild advisory (a development server) does not apply. They are not fixed with `npm audit fix --force`; upgrade them deliberately when their upstream releases a compatible version.

## 13. Self-hosted install summary (client servers)
Full procedure: [client-deployment.md](client-deployment.md). In short:
- **Prerequisites:** Linux x86-64, 2 vCPU / 4 GB / 20 GB, Docker 24+ with Compose (or Node.js 22 LTS; minimum 20.9), PostgreSQL 16 or 18 (both rehearsed), a domain with HTTPS, outbound HTTPS to the SMS API (`control.msg91.com`).
- **Roles:** `nexora_owner` (migrations, backups) and `nexora_app` (runtime, data only). The app refuses to start on any other kind of role.
- **Commands:** `node scripts/client-preflight.mjs deploy/.env`, then `docker compose --env-file deploy/.env -f deploy/docker-compose.client.yml build`, `up -d db`, `--profile ops run --rm migrate`, `up -d app`. Without Docker: `npm ci`, `npm run build`, `DATABASE_MIGRATION_URL=... npm run db:migrate`, `npm start` (bare-metal path **not rehearsed**).
- **Reverse proxy:** `--profile proxy` runs Caddy (local test certificate rehearsed; public certificate not). It must forward the public Host and replace or append `X-Forwarded-For`; set `TRUSTED_PROXY_HOPS` to the exact number of proxies (default 1).
- **Storage:** none on disk besides PostgreSQL; back up the database only (`scripts/backup.sh`).
- **Background jobs:** none required; optional WhatsApp reminders need a once-a-minute call to `/api/jobs/whatsapp` with `CRON_SECRET`.
- **Upgrade and rollback:** back up first, `migrate`, then swap the image; database rollback means restoring the pre-upgrade backup (data entered since is lost). Migrations 0004, 0029 and 0033 change existing data or constraints and are forward-fix only. Details: client-deployment.md section 9.
- **Health:** `GET /api/health` returns `{"status":"ok","database":"ok","migrations":"current","config":"ok"}`; anything else means do not serve traffic.
- **Common errors:** see the troubleshooting table in client-deployment.md (owner role in `APP_DATABASE_URL`, missing `nexora_app`, CRLF init script, HTTP sign-in with the `__Host-` cookie).

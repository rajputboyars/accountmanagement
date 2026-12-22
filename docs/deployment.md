# Deployment, backups and rollback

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
   Runs are serialised (`concurrency: production-release`, never cancelled mid-run). Releases run only from `master`.
2. Traffic switches to the new deployment only after the whole chain succeeds. **Do not redeploy or promote from the Vercel dashboard or re-enable Vercel's Git deployment of `master`**: that would bypass the migration step (a rollback to an earlier deployment is fine, see section 6).

**One-time GitHub setup** (repository owner; nothing in the repository changes these, and the workflow cannot be run until all of it exists):

| Where | Name | Value / purpose |
| --- | --- | --- |
| Environment `production` (Settings → Environments) | protection | Required reviewers; deployment branches limited to `master`. The `migrate` and `deploy` jobs both use this environment |
| Environment secret | `DATABASE_MIGRATION_URL` | Direct (unpooled) `nexora_owner` connection. Read only by the `migrate` job. Never set it in Vercel or anywhere else |
| Environment secret | `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | Used only by the `deploy` job to pull, build and deploy |
| Repository variable | `DEMO_MODE=true`, `DEMO_SEED=true` | Public demo only: loads the sample shop in the `migrate` job. Leave unset for a real shop (the seed step is then skipped) |
| Repository variable | `PRODUCTION_URL` | Optional, for example `https://your-domain`. Enables the post-deploy `/api/health` check |
| Branch protection / ruleset on `master` | recommended | Require a pull request and passing checks; the workflow runs on every push to `master` |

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

- **Uptime:** point an uptime monitor at `/api/health` every minute; alert on two failures.
- **Errors:** `src/instrumentation.ts` writes one JSON line per server error (`event: "request_error"`, digest, error name, Postgres code, route; no messages, no customer data). Add a Vercel Log Drain to keep logs beyond Vercel's retention. A digest shown to staff on the error page finds the matching log line.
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
- **A failed release leaves the previous deployment serving.** If `migrate` fails nothing is deployed; if a migration is half-applied the next run re-applies the remaining ones (each migration runs in its own transaction), and the app keeps running on the old build against an additive schema. If `deploy` fails after `migrate` succeeded, the schema is ahead of the code, which is safe by the backward-compatibility rule; fix and re-run the workflow.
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

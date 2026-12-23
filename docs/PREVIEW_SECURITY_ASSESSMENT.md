# Preview Security Assessment

> **Status update, 23 Dec 2026.** Written on 16 Dec 2026 and kept as the record. Superseded: section 6 ("restricted role, not implemented") and section 8 item on the role are now **implemented in the repository** (`db/ops/app-grants.sql`, fail-closed `APP_DATABASE_URL`, verified against a Neon staging branch and by `tests/db/app-privileges.test.ts`). **Still true and still open:** Production has no `nexora_app` role, still connects as the Neon owner role, and that owner credential must be treated as compromised and rotated. The ordered, reversible procedure is `docs/deployment.md` section 8; a read-only checker is `scripts/prod-preflight.mjs`. Deleting a local env file is not rotation. Nothing in this document was executed against Production or staging in the current pass. Items about deleting old Preview deployments were never carried out by the repository work and remain founder decisions.

**Date:** 16 Dec 2026 · **Mode:** read-only. Nothing was deleted, rotated, merged, deployed or reconfigured. No secret or environment variable value was read or printed. Labels: **VERIFIED**, **NOT VERIFIED**, **UNKNOWN**.

## 0. Production audit result (reported by you, read from your terminal)

| Item | Result | Status |
| --- | --- | --- |
| Seven read-only checks | **7/7 PASS** against endpoint `ep-holy-paper-aou6g8vt` (journal 34/34 with matching hashes, no pending/duplicate/out-of-order, 44 expected triggers enabled incl. 16 append-only, supplier backfill 1 pair / 0 unlinked, permissions 140 rows for 1 shop, 1 default "Main Store", stock 9 movements / 8 levels / 0 cache mismatches) | VERIFIED |
| Database role used by the audit | `neondb_owner`, superuser **off** | VERIFIED |
| `nexora_*` roles on production | **none** (`nexora_app` and `nexora_owner` do not exist) | VERIFIED |

Caveat: the audit used the **direct** connection string you pasted. That proves the role behind *that* credential. The app connects with the pooled `DATABASE_URL`; the Neon integration normally issues the same role for both, but that is not proven (see §5).

## 1. The two Preview deployments

| | `dpl_2hcwxmrGqfZr5yeHWt6AHQgCRMQp` | `dpl_4x9eE7d8woMj7ZEspEHQv6pETX3Y` |
| --- | --- | --- |
| Environment | Preview | Preview |
| Branch / commit | `feat/purchase-quick-create` @ `30adbd2` | `feat/simple-shop-experience-final` @ `97ac2d4` |
| Hostnames checked | `…-4bzhnrt1f-…` and `…-git-0506c7-…` | `…-37wafr828-…` and `…-git-d6e85e-…` |
| Unauthenticated request (`HEAD /`, which the proxy answers with a redirect and never queries the database) | **302 → `vercel.com/sso-api`** on both hostnames | **302 → `vercel.com/sso-api`** on both hostnames |

**Access status — VERIFIED:** all four hostnames demand a Vercel login. Project setting "Vercel Authentication" is shown as *Standard Protection* (page text of Settings → Deployment Protection). The behaviour was confirmed independently by the redirects above, so I am not relying on the toggle label alone. These deployments are **not publicly accessible** to an anonymous visitor.

**Remaining ways in, all still needing someone to have created them:**
- Shareable Links: the project list showed no active link (the section lists none) — VERIFIED from page text; team-level list not opened → mark as *probably none*.
- Protection Bypass for Automation secrets: none visible ("Add a secret" only) — VERIFIED from page text.
- Deployment Protection Exceptions (public pre-production domains): none listed — VERIFIED from page text.
- Anyone who is a member of your Vercel team (Hobby team: just you) — by design.
- Password protection and Trusted IPs are not available on the Hobby plan.

## 2. Could the old Preview deployments hold Production database credentials?

**Reasoned: yes, probably. Not verifiable from the dashboard.**

- Both deployments were built **before** the Neon integration was restricted to Production. Before that change all 18 `DATABASE_*` variables were scoped to Production **and** Preview (VERIFIED earlier this session, names and scopes only).
- Vercel resolves a deployment's environment variables at build/deploy time and keeps them with that deployment. Changing scopes afterwards does not remove them from deployments that already exist. This is documented platform behaviour; it was not independently tested here.
- The deployment records I could read contain no environment-variable section; the dashboard shows names and values only for the *project's current* settings. So I **cannot confirm or rule out** which variables these two deployments carry. Status: **NOT VERIFIED (likely yes)**.
- Impact if present: the credential is the production `neondb_owner` password. It is usable by (a) code running inside those deployments (any request a signed-in team member makes) and (b) anyone with access to the Vercel team/project. It is not exposed to anonymous internet visitors because of §1.
- The production build of 3 Nov and the current Production deployment hold the same credentials by design.

## 3. Safest way to remove exactly these two deployments

*Proposed only. Not executed.*

1. Open each deployment's own page by its ID (`/…/accountmanagement/2hcwxmrGqfZr5yeHWt6AHQgCRMQp` and `/…/4x9eE7d8woMj7ZEspEHQv6pETX3Y`). Confirm the header shows the short ID (`2hcwxmrGq` / `4x9eE7d8w`), **Environment = Preview**, and the expected commit (`30adbd2` / `97ac2d4`).
2. Delete from that page (menu → Delete), one at a time. Deleting from the detail page ties the action to that exact deployment; avoid bulk selection in the list.
3. Do **not** use `vercel remove <project>` (removes *all* deployments of a project). If you use the CLI instead, use the single URL form with `--safe`, which refuses deployments that still carry an alias. Vercel CLI is not installed here.
4. The Deployments page shows a "Recently Deleted" view, so a mistaken delete is recoverable for a limited time (retention is enabled for the project).
5. After deleting, re-list deployments: expect Production `b145490` and the older Production builds untouched, and no Preview left.

## 4. What deletion affects

| Question | Answer | Status |
| --- | --- | --- |
| Current Production (`b145490`) | Not touched. A deployment is deleted on its own; production aliases/domains point to a different deployment | Platform behaviour; VERIFIED that the Production deployment is a separate record with its own ID |
| Git history, branches, commits, PR #2 | Not touched. Deleting a Vercel deployment does not change GitHub | VERIFIED by design; GitHub holds the commits |
| PR #2's Vercel check | The PR's "Vercel" status link (`…/2hcwxmrGq…`) will point at a deleted deployment. The recorded status stays "success" until the next push or deploy; the PR may show a dead link. After merge, the Production build creates a new status | Reasoned |
| Preview comments / branch alias `…-git-0506c7-…` | Disappear with the deployment; a later push to the branch makes a new one (with **no** DB variables now) | Reasoned |
| Production database | No effect | VERIFIED |
| Retention | Vercel may also delete these automatically (retention is on) | VERIFIED (banner) |

## 5. Verifying the application's real database role, without credentials

Two read-only options. Neither needs credentials in chat; both are run by you.

**Option A — Neon console (no code).** Neon → project → Branch `main` → *Roles & Databases* lists the roles; *Monitoring → Connections* or the SQL Editor (read-only) can be used. Compare to Vercel's *names* (not values) of `PGUSER` / `POSTGRES_USER` for the integration — the role name appears in plain text there; only the password is secret. Use only if you are comfortable opening that page.

**Option B — one read-only query on production, run while the app is connected.**
1. Open the demo site's `/api/health` once (a `SELECT 1`; the app tags its connections `application_name = 'nexora'`, `src/server/db.ts`).
2. Immediately run through the same hidden-prompt, endpoint-guarded read-only runner (I can prepare it):
   ```sql
   SELECT usename, application_name, count(*) FROM pg_stat_activity
   WHERE application_name = 'nexora' GROUP BY 1, 2;
   ```
   It shows which role the application's connections use. Caveat: connections close when idle (Neon pooler), so the query must follow the health call within seconds; an empty result proves nothing.

Until one of these is done, the status stays **NOT VERIFIED (likely `neondb_owner`)**.

## 6. Restricted application role — recommended strategy (not implemented)

**Why it matters.** With owner credentials at runtime, an application bug or injection can run DDL or edit append-only journals' *privileges*. Triggers still block UPDATE/DELETE on the journals, but the owner could drop or disable them.

**Key facts from the repo (VERIFIED by reading):**
- Migrations grant to `nexora_app` only `IF EXISTS` the role at migration time (e.g. `0002`, and again in `0025`, `0026`, `0028`–`0031`, `0033`). On production the role did not exist, so **none of those grants were applied**. Creating the role later gives it nothing by itself.
- Locally, `db/docker/init/01-app-role.sh` creates the role and sets `ALTER DEFAULT PRIVILEGES` for the owner's future tables. Production has neither.
- `REVOKE UPDATE, DELETE, TRUNCATE ON ledger_entries, stock_movements, audit_log FROM nexora_app` exists in `0002`; later journal tables rely on triggers and their own revokes.
- Real owner role in production is `neondb_owner`, not the repo's `nexora_owner`. Only `nexora_app` is referenced by name in migrations, so the owner name can stay as it is.

**Strategy (each step approved separately):**
1. **Rehearse on a Neon branch of production** (copy of data, no effect on `main`), not on production. Keep `nexora-staging` for schema-only checks.
2. **Create `nexora_app`** in Neon Console (LOGIN, no CREATEDB/CREATEROLE, password generated there and pasted only into Vercel).
3. **One-time ops script, reviewed first** (owner connection, read the script before running): `GRANT USAGE ON SCHEMA public`; `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES`; `GRANT USAGE, SELECT ON ALL SEQUENCES`; the same `REVOKE UPDATE, DELETE, TRUNCATE` list as the repo for journals and audit tables; `ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public` for future tables. Prefer committing the same statements as a **forward-only migration** so every environment ends identical. Check whether the app needs read access to `drizzle.__drizzle_migrations` (health tolerates its absence).
4. **Prove it on the branch:** point a Preview (with Preview-only variables) at the branch with the `nexora_app` pooled URL; run the full smoke path (sign-in, bill, receipt, stock receipt, purchase, day close, CSV import, reports) and negative tests (`UPDATE ledger_entries` and `DROP TABLE` must fail).
5. **App needs a variable it can use:** the integration manages `DATABASE_URL` and may overwrite it. Decide between a new explicit variable read first by the app (small code change, `APP_DATABASE_URL ?? DATABASE_URL`) or detaching the integration-managed value. Open decision.
6. **Cutover in a quiet window:** set the production app URL to `nexora_app` (pooled); keep the old value saved to revert; redeploy; check `/api/health` and one write.
7. **Owner credentials leave the runtime:** `DATABASE_MIGRATION_URL` becomes Production-only and is used only by the build/migration step.
8. **Then rotate** the `neondb_owner` password (procedure already in `docs/deployment.md`), after the two old Preview deployments are deleted and the cutover is verified.

**Rollback of the role change:** grants are additive; revert by restoring the previous `DATABASE_URL` value and redeploying. No schema change is involved.

## 7. Risk assessment

| Risk | Rating | Why |
| --- | --- | --- |
| Old Preview deployments expose production DB credentials to the public | **Low** | Both are behind Vercel login (VERIFIED); no bypass secret or exception listed |
| Those deployments carry production owner credentials | **Medium** (likely, unverifiable) | Built before the scope change; credentials persist per deployment |
| Anyone with team access can run code with those credentials via the Preview URLs | **Low–Medium** | Team is you only; still a standing path to a production owner credential |
| Production app runs as database owner | **High for real data / Low for demo data** | `neondb_owner`, no `nexora_app`; append-only triggers still hold |
| Deleting the two deployments harms production or Git | **Very low** | Separate records; Git unaffected; recoverable list |
| PR #2 merge changes this picture | **None**: unchanged config files; build uses Production env only | VERIFIED (diff) |

## 8. Recommended next actions (in order, each needs your approval)

1. **Delete the two Preview deployments** using the detail-page method in §3 (you do it, or approve me doing it in your Chrome). Verify the list afterwards.
2. **Merge PR #2** per `docs/RELEASE_SAFETY_ASSESSMENT.md` step list (mark ready, merge, verify `/api/health` shows the new commit, one demo bill + one stock receipt, rerun the 7-check audit).
3. **Verify the app's runtime role** with Option B (I prepare a read-only runner on request).
4. **Preview isolation**: Preview-only `DATABASE_URL` → pooled `nexora-staging`, new `OTP_PEPPER`, `DEMO_MODE=true`, `SMS_PROVIDER=demo`; deploy a Preview and confirm Neon activity shows only the staging branch.
5. **Restricted-role migration** (§6) on a production branch first, before any real shop data. Credential rotation comes last.

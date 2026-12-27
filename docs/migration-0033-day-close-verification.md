# Migration 0033 and manager `day.close`: database-owner verification

**Status: BLOCKED — DATABASE OWNER VERIFICATION.** Nobody has connected to Production or Staging for this check, so no result is recorded here. Do not treat any database as clean or affected until the owner has run the queries below and the results are written down.

## What is known (from git and the migration runner)

- Migration `0033_daily_operations_reliability.sql` was added in commit `bc256c4` and **was merged into `master`** (pull request 2, merged 2026-12-16). It was not an unreleased draft.
- That version ended with `UPDATE "role_permissions" SET "allowed" = true WHERE "role" = 'manager' AND "permission" = 'day.close' AND "allowed" = false;`. At the time the code default also let managers close the day.
- Commit `cdf3370` removed that statement from the file and made the code default owner-only (`src/shared/permissions.ts`). The approved business rule is: **`day.close` is owner-only.**
- **Editing the file does not correct any existing database.** The migrator (`drizzle-orm`, `pg-core/dialect.js`) compares only the newest `created_at` in `drizzle.__drizzle_migrations` with each migration's journal timestamp and never compares the stored file hash. A database that already ran 0033 will not run it again, so it keeps whatever the old statement did.
- Repository evidence says Production was migrated to 0033 (34 of 34) before this branch existed (`docs/PRODUCTION_READINESS_AUDIT.md`, `docs/RELEASE_SAFETY_ASSESSMENT.md`). Only the original text of 0033 existed then, so **Production very probably ran the UPDATE**. This is an inference, not an observation. Shared staging, Preview and the public demo database are in the same position.
- Authorization reads `role_permissions` and denies by default (`src/modules/identity/authorization.ts`), so a manager row with `allowed = true` really lets that manager close and reopen the day.
- No screen edits `role_permissions` (the only write is shop bootstrap), and `role_permissions` has `created_at` but no updated-by or updated-at. The old UPDATE did not touch `created_at`. **The data cannot show whether a manager grant came from the migration or from a deliberate decision by the owner.**

## Procedure for the database owner

Run each query separately on **Production** and on **Staging**, with a read-only session (for example `BEGIN READ ONLY;` or a role that has only `SELECT`). Record the output per database, with customer names and phone numbers redacted. Change nothing.

```sql
-- Q1. Current day.close rows, every role, every shop
SELECT s.id AS shop_id, s.name AS shop, rp.role, rp.permission, rp.allowed, rp.created_at
FROM role_permissions rp
JOIN shops s ON s.id = rp.shop_id
WHERE rp.permission = 'day.close'
ORDER BY s.name, rp.role;

-- Q2. Which migrations are recorded, newest first
SELECT id, hash, to_timestamp(created_at / 1000.0) AS applied_at
FROM drizzle.__drizzle_migrations
ORDER BY id DESC
LIMIT 5;

-- Q3. Has a manager ever closed or reopened a day?
SELECT shop_id, at, user_id, role, action, entity_id
FROM audit_log
WHERE role = 'manager' AND action IN ('cashbook.day_closed', 'cashbook.day_reopened')
ORDER BY at DESC
LIMIT 200;
```

The action names `cashbook.day_closed` and `cashbook.day_reopened` are the ones written by `src/modules/cashbook/service.ts`.

## How to read the results, and the limits of each query

| Query | What it proves | What it cannot prove |
|---|---|---|
| Q1 | The permission the application enforces **right now**. A manager row with `allowed = true` means managers can close the day in that shop. | Who set it. `created_at` is the row's creation time, not when it was switched on, so it cannot separate the old UPDATE from a deliberate choice. |
| Q2 | Whether 0033 was applied, and when. | Which text of 0033 ran: the runner never checks the stored hash. The file text on `master` hashes to `4e18ff4a7d8a2d6f18ab5faf2765335375129059a60c4ec114bd6fc5c310cd91`; this branch's text hashes to `c2bd78f354d0583dae438505c7b967c3d3d886b48c3e33410a6cb581f19ef329`. A stored hash equal to the first value supports (but does not prove) that the UPDATE ran. |
| Q3 | Whether the grant was ever used (rows with `role = 'manager'`). `role` is the role recorded at the time of the action. | Actions before audit existed, and any change made directly in the database, which leaves no audit row. |

Interpretation:

1. **No manager row has `allowed = true`:** nothing to correct for that shop.
2. **A manager row has `allowed = true` and Q3 shows no manager closings:** the grant exists but was never used. The owner decides whether to keep it.
3. **A manager row has `allowed = true` and Q3 shows manager closings:** those closings are valid historical records. Do not edit or delete them or the cash-difference journals they posted. Tell the accountant, and decide only the going-forward permission.

## Correction strategy (not applied)

Do **not** ship a blanket migration such as `UPDATE role_permissions SET allowed = false WHERE role = 'manager' AND permission = 'day.close'`. It would also remove a grant an owner chose on purpose, silently, and nothing records the difference. Instead:

1. The owner reviews the Q1 result per shop and confirms, shop by shop, which manager grants are unwanted.
2. Take a verified backup first.
3. For each confirmed shop, an owner-connection statement narrowed by `shop_id` (and recorded in the change log with the date and the approver) sets that one row back to `false`. If a migration is preferred, it must list the approved shop ids explicitly, be forward-only and write an audit row; it must never match on role and permission alone.
4. Historical financial and day-closing records are never changed by the correction.

No correction has been applied or prepared as a migration.

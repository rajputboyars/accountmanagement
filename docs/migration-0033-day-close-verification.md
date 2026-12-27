# Migration 0033 and manager `day.close`: database-owner verification package

**Status: BLOCKED — DATABASE OWNER VERIFICATION.** Nobody has connected to Production or Staging for this check, so **no result is recorded here and none may be assumed**. A database is "clean" or "affected" only after the authorised database owner has run the queries below and filled in the result record (section 5). Approved rule: **`day.close` is owner-only.**

## 1. What is known (git and the migration runner)

- Migration `0033_daily_operations_reliability.sql` was added in `bc256c4` and **was merged into `master`** (pull request 2, 2026-12-16). It was not an unreleased draft.
- That version ended with `UPDATE "role_permissions" SET "allowed" = true WHERE "role" = 'manager' AND "permission" = 'day.close' AND "allowed" = false;`. At that time the code default also let managers close the day.
- `cdf3370` removed that statement and made the code default owner-only (`src/shared/permissions.ts`).
- **Editing the file does not correct any existing database.** The migrator (`drizzle-orm`, `pg-core/dialect.js`) compares only the newest `created_at` in `drizzle.__drizzle_migrations` with each migration's journal timestamp. It never re-runs an applied migration and never compares the stored hash.
- Repository evidence says Production was migrated to 0033 (34 of 34) before this branch existed (`docs/PRODUCTION_READINESS_AUDIT.md`, `docs/RELEASE_SAFETY_ASSESSMENT.md`). Only the original text existed then, so Production **very probably** ran the UPDATE. That is an inference. Shared staging, Preview and demo data are in the same position.
- Authorization reads `role_permissions` and denies by default (`src/modules/identity/authorization.ts`): a manager row with `allowed = true` really lets that manager close and reopen the day.
- No screen edits `role_permissions` (the only write is shop bootstrap). The table has `created_at` but no updated-by or updated-at, and the old UPDATE did not touch `created_at`. **The data cannot show whether a manager grant came from the migration or from the owner's own decision.**
- A day closing locks the day, and when Business Accounts is on it posts a cash-difference journal. Those records are valid history; the correction (section 6) never touches them.

## 2. Rules for whoever runs the queries

1. Use the database owner's own authorised access. Do **not** use any historical credential, and never paste a connection string or password into chat, a ticket or this repository.
2. Run on **one database at a time**. Production and Staging are separate procedures (section 3 and 4); never run Staging output as evidence for Production.
3. Every query below runs inside `BEGIN READ ONLY; ... ROLLBACK;`. A read-only transaction makes PostgreSQL refuse any write, so a typing mistake cannot change data.
4. Redact customer names and phone numbers from anything you record. Shop ids and shop names are enough; staff user ids may be replaced by `U1`, `U2`, ... in the record.
5. Take no corrective action while verifying. Verification and correction are separate steps with separate approvals.

## 3. Procedure A: Production (read-only)

Connect with the database owner's authorised read access to the **Production** database only. Confirm which database you are on before anything else:

```sql
BEGIN READ ONLY;

-- A0. Which database is this? (record the output; stop if it is not the intended one)
SELECT current_database() AS database, current_user AS role, now() AS checked_at,
       current_setting('transaction_read_only') AS read_only;   -- must print: on

-- A1. Per-shop day.close permission, every role (one row per shop and role)
SELECT s.id AS shop_id, s.name AS shop, rp.role, rp.permission, rp.allowed, rp.created_at
FROM role_permissions rp
JOIN shops s ON s.id = rp.shop_id
WHERE rp.permission = 'day.close'
ORDER BY s.name, rp.role;

-- A2. Summary: how many shops have manager day.close switched on?
SELECT count(*) FILTER (WHERE rp.allowed)      AS shops_manager_allowed,
       count(*) FILTER (WHERE NOT rp.allowed)  AS shops_manager_denied,
       count(*)                                AS shops_with_manager_row
FROM role_permissions rp
WHERE rp.permission = 'day.close' AND rp.role = 'manager';

-- A3. Shops with no manager row at all (the default then applies: denied)
SELECT s.id AS shop_id, s.name AS shop
FROM shops s
WHERE NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.shop_id = s.id AND rp.role = 'manager' AND rp.permission = 'day.close');

-- A4. Migration history, newest first
SELECT id, hash, to_timestamp(created_at / 1000.0) AS applied_at
FROM drizzle.__drizzle_migrations
ORDER BY id DESC
LIMIT 40;

-- A5. Manager day closings and reopenings, per shop
SELECT shop_id, at, role, action, entity_id
FROM audit_log
WHERE role = 'manager' AND action IN ('cashbook.day_closed', 'cashbook.day_reopened')
ORDER BY shop_id, at DESC;

-- A6. Same activity as a count per shop (no row-level detail)
SELECT shop_id, action, count(*) AS times, min(at) AS first_at, max(at) AS last_at
FROM audit_log
WHERE role = 'manager' AND action IN ('cashbook.day_closed', 'cashbook.day_reopened')
GROUP BY shop_id, action
ORDER BY shop_id, action;

ROLLBACK;
```

## 4. Procedure B: Staging (read-only)

Identical statements, run **separately** against the Staging database (the shared Neon staging branch used for rehearsals, and, if it is a separate database, the Preview/demo database, each as its own run). Copy section 3 verbatim between `BEGIN READ ONLY;` and `ROLLBACK;`, then record the result under "Staging" in section 5. Staging results never stand in for Production.

## 5. Result record (fill in; contains no customer data)

Record one block per database. Leave a field blank if it was not run; do not guess.

```
Database:            [Production | Staging | Preview/demo]      A0 database name: ________
Run by (role/title): ________           Date/time (A0 checked_at): ________     read_only printed "on": [ ]
A4 newest migration id/tag (expect 0034 only after this release is deployed): ________   0033 present: [yes|no]
A4 stored hash of 0033 equals ...cd91 (original text): [yes|no|different]  (supporting evidence only, see limits)

A2: shops_manager_allowed = ___   shops_manager_denied = ___   shops_with_manager_row = ___
A3: shops without a manager row = ___

Per shop (use S1, S2, ... if names are sensitive):
  Shop | manager allowed? | managers active in shop | A6 manager closings (count) | A6 manager reopenings (count) | owner decision
  S1   |                  |                         |                              |                              |
  S2   |                  |                         |                              |                              |

Observations: ______________________________________________
Anything unexpected (extra roles with day.close, no owner row, etc.): ________
Signed (database owner): ________   Reviewed (founder): ________   Date: ________
```

## 6. How to read the results, and the limits of each query

| Query | What it proves | What it cannot prove |
|---|---|---|
| A1, A2 | The permission the application enforces **right now** (`allowed = true` for a manager means managers can close the day in that shop). | Who set it, or when. `created_at` is the row's creation time, not when it was switched on, so it cannot separate the old UPDATE from a deliberate choice. |
| A3 | Which shops fall back to the default (denied). | Nothing about intent. |
| A4 | Whether and when 0033 was applied. | Which text of 0033 ran: the runner never checks the hash. The file text on `master` hashes to `4e18ff4a7d8a2d6f18ab5faf2765335375129059a60c4ec114bd6fc5c310cd91`; this branch's text hashes to `c2bd78f354d0583dae438505c7b967c3d3d886b48c3e33410a6cb581f19ef329`. A stored hash equal to the first value supports (does not prove) that the UPDATE ran. |
| A5, A6 | Whether the grant was ever used: rows with `role = 'manager'` (the role recorded at the time of the action). | Closings before audit existed, and any change made directly in the database, which leaves no audit row. |

Decision table (per shop):

| Result | Meaning | Next step |
|---|---|---|
| Manager `allowed = false` | Matches the approved rule. | Nothing to do. |
| Manager `allowed = true`, no manager closings | Grant exists, never used. | Owner decides: keep (document it as a deliberate choice) or withdraw (section 7). |
| Manager `allowed = true`, manager closings exist | Grant was used. Those closings are valid history. | Do not change or delete them or their journals. Tell the accountant. Owner decides the permission going forward (section 7). |
| Manager row missing | Default applies (denied). | Nothing to do. |

## 7. Correction procedure (prepared, NOT applied; per shop, only with approval)

**No blanket migration and no automatic permission update.** A statement such as `UPDATE role_permissions SET allowed = false WHERE role = 'manager' AND permission = 'day.close'` would also withdraw a grant an owner chose on purpose, silently. Instead, for each affected shop, in order:

1. **Founder approval, per shop, in writing** (name the shop id, the date and the person approving). The shop's owner confirms they did not deliberately grant managers day-closing, or confirms they want it withdrawn anyway. If the owner wants managers to keep it, record that as a deliberate choice and stop.
2. **Verified backup** of that database immediately before (`docs/backup-recovery.md`), and note the backup file name.
3. **Dry check** (read-only) that exactly one row will change:
   ```sql
   BEGIN READ ONLY;
   SELECT shop_id, role, permission, allowed FROM role_permissions
   WHERE shop_id = '<approved shop id>' AND role = 'manager' AND permission = 'day.close';   -- expect exactly 1 row, allowed = true
   ROLLBACK;
   ```
4. **The change** (a human with the database owner's access, one shop per transaction, never a script that loops over shops):
   ```sql
   BEGIN;
   UPDATE role_permissions SET allowed = false
   WHERE shop_id = '<approved shop id>' AND role = 'manager' AND permission = 'day.close' AND allowed = true;
   -- the statement must report UPDATE 1; if it reports anything else, ROLLBACK and investigate
   COMMIT;
   ```
5. **Verify** with query A1 for that shop (manager row now `false`) and sign in as a manager of a test shop copy, or ask the owner to confirm in the app, that the day cannot be closed by the manager. Record the date, the approver and the backup name in the result record.
6. **Never** touch `day_closings`, journals, `cash_difference` entries or `audit_log` as part of the correction. If a manager-closed day needs review, that is the accountant's decision and is done with the app's own reopen and correction flows, by the owner.

If the shop needs an auditable trail of the change, the owner records it in the audit-note field of the next change log entry; the application has no screen to edit role permissions, which is why this is a database-owner procedure.

## 8. Status

| Item | Status |
|---|---|
| Procedures A and B prepared and reviewed for being read-only | PASS (prepared) |
| Production verification | **BLOCKED — DATABASE OWNER VERIFICATION** |
| Staging verification | **BLOCKED — DATABASE OWNER VERIFICATION** |
| Per-shop correction | **BLOCKED — requires the verification results and founder approval per shop; none applied** |

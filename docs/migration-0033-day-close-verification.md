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

-- A4. Migration history, newest first.
-- NOTE: drizzle stores the migration's JOURNAL timestamp in created_at (the "when" in db/migrations/meta/_journal.json),
-- NOT the time it was run on this database. So `journal_time` below says which migration it is, never when it was applied.
SELECT id, hash, to_timestamp(created_at / 1000.0) AS journal_time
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

-- A7. Who could use a grant: staff per shop and role (active and total). No names or phone numbers are selected.
SELECT shop_id, role, count(*) FILTER (WHERE is_active) AS active, count(*) AS total
FROM users
WHERE role <> 'owner'
GROUP BY shop_id, role
ORDER BY shop_id, role;

-- A8. Day closings and reopenings from the day_closings table itself (independent of audit_log), by the closer's CURRENT role.
-- A person's role can change after the act; treat this as supporting evidence together with A5/A6.
SELECT dc.shop_id, u.role AS closer_current_role, count(*) AS closings, min(dc.business_date) AS first_day, max(dc.business_date) AS last_day
FROM day_closings dc
JOIN users u ON u.id = dc.closed_by
GROUP BY dc.shop_id, u.role
ORDER BY dc.shop_id, u.role;

SELECT dc.shop_id, u.role AS reopener_current_role, count(*) AS reopenings
FROM day_closings dc
JOIN users u ON u.id = dc.reopened_by
WHERE dc.reopened_by IS NOT NULL
GROUP BY dc.shop_id, u.role
ORDER BY dc.shop_id, u.role;

-- A9. Any non-owner role (manager, cashier, inventory) with day.close or day.reopen switched on, in any shop.
SELECT shop_id, role, permission, allowed
FROM role_permissions
WHERE permission IN ('day.close', 'day.reopen') AND role <> 'owner' AND allowed
ORDER BY shop_id, role, permission;

ROLLBACK;
```

## 4. Procedure B: Staging (read-only)

Identical statements, run **separately** against the Staging database (the shared Neon staging branch used for rehearsals, and, if it is a separate database, the Preview/demo database, each as its own run). Copy section 3 verbatim between `BEGIN READ ONLY;` and `ROLLBACK;`, then record the result under "Staging" in section 5. Staging results never stand in for Production.

## 5. Result record (fill in; contains no customer data)

Record one block per database. Leave a field blank if it was not run; do not guess.

```
Database:            [Production | Staging | Preview/demo]      A0 database name: ________
Run by (role/title): ________           Date/time (A0 checked_at): ________     read_only printed "on": [ ]
A4 newest migration row id (0034 present only after this release is deployed): ________   0033 present: [yes|no]   (journal_time is NOT the run time)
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
| A4 | Whether 0033 is recorded as applied (its row exists). **Not when:** `created_at` is the journal timestamp, not the run time, so the application date of 0033 on this database is unknown from this table. | The run time, and which text of 0033 ran: the runner never checks the hash. The file text on `master` hashes to `4e18ff4a7d8a2d6f18ab5faf2765335375129059a60c4ec114bd6fc5c310cd91`; this branch's text hashes to `c2bd78f354d0583dae438505c7b967c3d3d886b48c3e33410a6cb581f19ef329`. A stored hash equal to the first value supports (does not prove) that the UPDATE ran. |
| A7, A8, A9 | A7: how many staff could use a grant. A8: closings and reopenings recorded in `day_closings`, grouped by the closer's current role. A9: any non-owner role with close or reopen allowed. | A8 uses the person's role today, which may differ from the role at the time; a grant could also have come from shop bootstrap before the code default changed (section 1), not only from the migration. |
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

## 7A. Safe review and evidence capture (Production and Neon Staging)

Who: the **database owner** (the person who legitimately holds the database's own access). Engineering does not run this, does not hold the credentials, and does not receive them.

1. **Before:** agree the date and the person in writing; confirm which database is which (Production, Neon staging branch, preview/demo). Use the owner's own tool (for example the Neon SQL editor with a read-only role, or `psql` from the owner's machine). Prefer a **read-only database role**; if only an owner-level role exists, the `BEGIN READ ONLY` in every block is the safeguard, and the first query (A0) must print `read_only = on`.
2. **Never** paste a connection string, password or token into chat, tickets, this repository or the evidence file. Do not use any historical or previously exposed credential: if only such a credential exists, stop and have the owner issue a fresh one first.
3. **Run** section 3 exactly as written, one database per run. Do not edit the statements; if a query errors, record the error text and stop rather than improvising.
4. **Capture:** save each query's result as a text or CSV file named `0033-<database>-<date>-<query>.txt` (for example `0033-production-2026-12-30-A1.txt`). Include the A0 line in every file's header. Open the files before sharing and remove customer names and phone numbers (shop ids and role names are enough; none of these queries selects staff names or phones).
5. **Record** the summary in the section 5 block and the per-shop findings in 7B. Keep the raw files with the database owner; share the filled record and, if asked, the redacted files.
6. **After:** confirm nothing changed (A1 and A2 again are identical, `ROLLBACK` was run). Staging and Production records are separate documents.
7. **Stop conditions:** A0 shows an unintended database; `read_only` is not `on`; a query would need a write; the owner is unsure which database they are on. Stop, record the reason, and ask.
8. **Any correction** is a separate step (section 7): founder approval per shop in writing and a verified backup first. Verification results alone never authorise it.

## 7B. Per-shop findings template (one block per shop; copy as needed)

```
Database: [Production | Staging | Preview/demo]      Shop id: ________      Shop label (S1, S2, ...): ____
Evidence files: A1 ____  A5 ____  A7 ____  A8 ____  A9 ____        Run by: ________   Date: ________

1. Current manager day.close row (A1):   [allowed = true | allowed = false | no row (default: denied)]
2. Other non-owner roles with day.close or day.reopen on (A9):   [none | list roles: ____ ]
3. Active managers who could use it (A7):   active ___ of total ___
4. Closings or reopenings by a manager (A5/A6, role recorded at the time):   closings ___  reopenings ___   first ____  last ____
5. Closings in day_closings by someone who is a manager now (A8):   ___   (supporting only)
6. Migration history for this database (A4): 0033 present [yes|no]; stored hash equals the original text [yes|no|different|not compared]
7. Assessment (tick one):
   [ ] Matches the approved owner-only rule: no non-owner grant.
   [ ] Grant exists, never used.
   [ ] Grant exists and was used: closings listed above are valid history and are not altered.
   [ ] Inconclusive (explain): ________
8. Owner's statement (record, do not assume): the shop owner [did deliberately allow managers | did not allow managers | could not say | was not asked]
9. Decision needed from the founder: [none | keep as deliberate choice | withdraw (requires written approval for this shop id, verified backup, section 7 steps)]
10. Accountant informed of manager-closed days: [n/a | yes, date ____ | no]
Reviewed by (database owner): ________      Founder decision and date: ________
```

## 8. Status

| Item | Status |
|---|---|
| Procedures A and B prepared and reviewed for being read-only | PREPARED (not yet run on Production or Staging; see the next row for what was executed) |
| Queries A0 to A9 executed against a **disposable, synthetic** PostgreSQL 16 database migrated with the repository's migrations (2026-12-28): every statement ran without error and returned the expected columns; A0 printed `read_only = on`; two synthetic shops (manager `day.close` true and false) gave A1/A2/A7/A9 the expected rows; an `UPDATE` inside the block was refused (`cannot execute UPDATE in a read-only transaction`) and the data was unchanged. This proves the SQL is valid and read-only, **not** anything about Production or Staging. | PASS (syntax and safety) |
| Correction made while reviewing | A4 labelled the migration's journal timestamp as `applied_at`; it is not the run time. Relabelled `journal_time` and the limits table corrected. Queries A7 to A9 and sections 7A and 7B added. No SQL that writes was added to the verification block. | Done in this document only |
| Observation, not changed | A comment at line 72 of `db/migrations/0033_daily_operations_reliability.sql` still says "and a manager may close the day", but the statements below it contain no `day.close` row and no UPDATE (checked). The comment is stale. It was left alone because editing an applied migration file changes its hash and the approved rule needs no change. | Informational |
| Ready for the authorised database owner | **READY to run** (read-only, per database). Results: none yet. | READY, results BLOCKED |
| Production verification | **BLOCKED — DATABASE OWNER VERIFICATION** |
| Staging verification | **BLOCKED — DATABASE OWNER VERIFICATION** |
| Per-shop correction | **BLOCKED — requires the verification results and founder approval per shop; none applied** |

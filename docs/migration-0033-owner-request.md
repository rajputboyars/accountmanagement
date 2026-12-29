# Request to the database owner: read-only check of day-close permissions (migration 0033)

**Status: PREPARED, NOT SENT, NOT RUN.** Nobody has connected to Production or Staging for this check; no result exists and none may be assumed. Engineering did not and will not use any stored or historical credential. This page is the short cover note; the queries, the result record and the interpretation are in `docs/migration-0033-day-close-verification.md` (sections 3, 4, 5, 6, 7A, 7B).

## What we are asking, in one paragraph
An early version of migration 0033 switched `day.close` on for managers. The approved rule is **owner-only**. The file on this branch no longer contains that statement, but a database that ran the early version may still hold the grant. We need to know, per shop, whether any manager (or other non-owner) is allowed to close or reopen the day, and whether they ever did. **Please only read. Do not change any permission, delete any row, or run any migration.**

## Who and where
| Item | Requirement |
|---|---|
| Who | The person who administers the database (the database owner), under their own authorised access. Not engineering, not a shared or historical credential. |
| Where | Production first; then the Neon Staging database; then Preview/demo only if it is a separate database. One run per database. |
| How | `psql` (or the provider's SQL console) with a **read-only role** if one exists; otherwise the owner role, but every query sits inside `BEGIN READ ONLY; ... ROLLBACK;` as written in section 3 of the verification document. |
| Time | About 15 minutes per database. No downtime, no application change, no backup needed for the read-only run. |

## What to run and what a correct output looks like
Run the block in section 3 of the verification document unchanged. Expected shape of each output (the numbers are yours to report; the shape is how you know it ran correctly):

| Query | Expected output shape | Good result (matches the approved rule) |
|---|---|---|
| A0 | one row: database name, role, time, `read_only = on` | `read_only` must be `on`, and the database name must be the intended one. If not: **stop**. |
| A1 | one row per shop and role for `day.close` | manager row `allowed = f`; only the owner row `allowed = t` |
| A2 | one row of three counts | `shops_manager_allowed = 0` |
| A3 | shops with no manager row | any list is fine (the default is denied) |
| A4 | up to 40 migration rows, newest first, with `journal_time` | a row for 0033 and (after this release) 0034; **`journal_time` is the migration's own timestamp, not when it ran** |
| A5, A6 | manager day-close or reopen activity from the audit log | zero rows |
| A7 | staff per shop and role (active and total) | information only: how many people a stray grant would affect |
| A8 | closings and reopenings by the closer's **current** role | only `owner` rows (a role can have changed since the act: read with A5/A6) |
| A9 | any non-owner role allowed `day.close` or `day.reopen` | zero rows |

## What to send back
Copy section 5 (result record) and section 7B (one block per shop) from the verification document, filled in, with:
- shop ids and names only; staff as U1, U2 (no names, no phone numbers, no customer data);
- the A0 line proving the database and `read_only = on`;
- counts and dates, not row dumps of anything else;
- never a password, connection string or token.

Send it to the founder and engineering through the channel you normally use for confidential operations notes.

## Stop conditions (do not continue, tell us)
`read_only` is not `on`; the database name is not the intended one; any statement errors; a query returns a very large result (more than a few hundred rows suggests the wrong database); you are asked to type a credential into any chat or ticket.

## After your result (not part of this request)
- Any shop with a grant or manager closings: the founder decides per shop; engineering prepares nothing automatically; the accountant is told about manager closings (they remain valid history).
- A correction, if approved, is **per shop**, after a verified backup, as in section 7 of the verification document. There is no blanket migration.
- Decision D8 stays **BLOCKED — DATABASE OWNER VERIFICATION** until your record is received and reviewed.

## Checks engineering already did (synthetic data only)
All queries A0 to A9 ran without error on a disposable PostgreSQL 16 database built from this repository's migrations (35 migrations), the read-only transaction refused an attempted write, and the text of 0033 on this branch contains no `day.close` change. This proves the queries are valid SQL and read-only. It proves nothing about Production or Staging.

# Backup and recovery (client installation)

A backup only counts once it has been **restored into a clean database and reconciled**. A successful backup command proves nothing about recovery. This page is the plan; the commands are in `docs/client-deployment.md` section 7.

## What is protected, how
| Item | Where | Notes |
| --- | --- | --- |
| Database (everything the shop owns: bills, ledgers, stock, audit, settings, users) | `pg_dump` custom format, piped into `gpg` AES-256, never written as plaintext | `scripts/backup.sh` |
| Checksum | `<file>.sha256` (names the file without a folder) | verifies after copying to any folder or machine |
| Backup passphrase | a root-only file on the server (`chmod 600`) **and** an offline copy kept by a named person | not recoverable: without it every backup is unreadable |
| Application code and `deploy/.env` | the client's own copy of the release and secrets | not in the database backup; keep the env file in the client's password manager |
| Database roles | recreated by the install (`db/docker/init`); never in a dump | restore then re-applies privileges with `npm run db:grants` |

## The scheduled cycle (`scripts/backup-cycle.sh`, run daily by `deploy/nexora-backup.timer` or cron)
1. **Back up** (refuses a weak passphrase file; a failed dump leaves no file).
2. **Verify** the new file: checksum, decrypt, read the archive.
3. **Copy off the server** to `BACKUP_OFFSITE_DEST` and verify the copy there (`scripts/backup-offsite.sh`). Without a destination the run ends `ok-local-only`, which is **not** a recovery-capable state.
4. Optional weekly **restore drill** (`RESTORE_DRILL=1`): restore the new file into a scratch database, run `scripts/verify-restore.sql`, drop it.
5. **Retention** on the local folder and the offsite folder.
6. Writes `last-backup.status` (`ok`, `ok-local-only` or `failed`, time, file). Monitor that file's age (alert after 26 hours) and its first word; exit code is non-zero on any failed step.

## Off-server copy with the Compose install

The `backup` container has no ssh client and cannot see the client's off-server destination, so the scheduled run always ends `ok-local-only` on its own. The host completes it:

1. `deploy/.env.ops` (mode 600, never committed) holds `BACKUP_DIR` (the host folder of the backup volume: `sudo docker volume inspect -f '{{.Mountpoint}}' <project>_nexora-backups`), `BACKUP_OFFSITE_DEST` (a mounted remote folder, or `user@host:/folder` with ssh keys and no password prompt) and the monitoring settings.
2. `deploy/nexora-backup.service` reads that file and, after a successful backup, runs `scripts/backup-offsite-sync.sh "$BACKUP_DIR"`. It copies the newest pair, verifies the copy at the destination, applies retention to a folder destination, and only then changes the status from `ok-local-only` to `ok`. A failed copy records `failed`.
3. `scripts/ops-check.sh` alerts on `ok-local-only` (set `BACKUP_ALLOW_LOCAL_ONLY=1` only if the client knowingly accepts backups that share the server's fate), on `failed`, and on a status older than `BACKUP_MAX_AGE_HOURS`.

Tested: `tests/unit/backup-ops-scripts.test.ts` (folder destination, unmounted destination, failed backup, the alert). **Not rehearsed:** the ssh/scp form, the systemd `ExecStartPost` on a real host, retention on an ssh destination (not applied: prune it on the destination).

## Retention and cleanup
Defaults: keep every backup from the last **30 days** (`BACKUP_RETENTION_DAYS`) and **never fewer than the newest 7** (`BACKUP_KEEP_MIN`), so a stopped job can never delete the last good copies. Age comes from the file name. Only `nexora-<UTC time>.dump.gpg` files and their `.sha256` are touched; leftover `.partial` files older than a day are removed. Preview with `scripts/backup-retention.sh <folder>` (dry run), apply with `--apply`. The client may keep longer (for example monthly copies for the accountant); that is a policy decision for the client.

## Recovery steps (server lost, database damaged or data wrongly changed)
1. Stop the application (`docker compose stop app proxy`). Do not delete the damaged database; keep it for inspection.
2. Get the newest verified backup pair and the passphrase (offsite copy and the offline passphrase if the server is gone). Verify: `BACKUP_PASSPHRASE_FILE=... scripts/verify-backup.sh <file>`.
3. Build a clean database from the install (new server: `docker compose up -d db` creates `nexora_owner` and `nexora_app`). Create an **empty** database for the restore.
4. `scripts/restore.sh <file>` into it (refuses a non-empty target, a missing or mismatching checksum, a wrong passphrase). If it stops partway the target is marked and unusable: restore into a new empty database, or empty that one with `scripts/restore-reset-partial.sh` (docs/client-deployment.md section 7, "A restore that stopped partway").
5. `npm run db:grants`, then run `npm run db:migrate` if the restored data is older than the running release (migrations are forward-only and safe to repeat).
6. `psql ... -f scripts/verify-restore.sql`: must print `RESTORE CHECK PASSED`.
7. Point `APP_DATABASE_URL` at the restored database, start the app, check `/api/health` (`ok`), sign in, open the dashboard, cashbook and one customer account.
8. Tell the owner the time of the backup used: everything entered after it must be re-entered (bills can be checked against paper or UPI/bank records).

## Objectives (realistic, for one server with daily backups)
- **Recovery point (data lost):** up to **24 hours** with the daily schedule (shorter if the client runs the cycle more often; each run costs a few seconds on a small shop). Nothing is replicated continuously.
- **Recovery time:** about **1 hour** for a person who has done the drill (new server install, restore, checks), **half a day** if the server, domain and passphrase must be found first. These are estimates from the rehearsals in `docs/PRODUCTION_READINESS_GATE.md`, not guarantees.
- Point-in-time recovery (WAL archiving) is **not** provided. Clients needing a smaller recovery point must use a managed PostgreSQL with PITR; that is a separate decision.

## Responsibilities
| Who | Does |
| --- | --- |
| Installer (us, at go-live) | configures the schedule, passphrase, offsite destination, runs the first restore drill with the client present, hands over this page |
| Client owner or named IT person | keeps the offline passphrase copy; owns the offsite destination and its credentials; checks `last-backup.status` weekly; runs or schedules a restore drill **at least quarterly** and after every upgrade |
| Us (support) | helps restore on request; does not hold the client's passphrase or offsite credentials |

## Client activation tasks (not code defects)
Offsite destination and its access (a second server, a NAS or a mounted bucket) and ssh keys; passphrase custody; which person monitors `last-backup.status`; the retention the client wants; a scratch or second server for restore drills; the schedule time that suits the shop.

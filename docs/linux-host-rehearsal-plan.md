# Linux host rehearsal plan (executable checklist)

**Status: OPEN. None of this has been performed on a real Linux host.** Evidence so far is Linux CI (GitHub Actions, Ubuntu) and Windows Docker Desktop with Linux containers. Neither is a host rehearsal: neither exercises a real systemd, a real SSH peer, a real domain with a public certificate, or a second release upgraded in place. This plan is what to run, in order, on a **disposable or not-yet-live Linux server**, and exactly what counts as a pass. Mark each step in the result record at the end only from what you actually saw.

**Rules:** use a throwaway domain or the client's own staging subdomain; synthetic data only; never point this at a live client database; never paste secrets into chat; generate fresh secrets for the rehearsal (`openssl rand -hex 32`). No paid infrastructure is bought for this without the founder's explicit approval.

## 0. Prepare
1. Server meets `docs/client-provisioning.md` section 1. Check it: `scripts/host-preflight.sh <domain>` must print `HOST PREFLIGHT OK`, and its `os-linux`, `systemd` and `clock-synchronised` lines must be PASS (a WARN on `systemd` means the timer steps below cannot be claimed).
2. Two release tags exist to rehearse an upgrade: `R1` (the previous release) and `R2` (the release under test). If only one exists, steps 3 and 4 stay OPEN.
3. Fill `deploy/.env` from `deploy/env.client.example` (preflight rejects placeholders and unsafe passwords).

## 1. Clean install of R1 (`scripts/deploy.sh install --env deploy/.env`)
Pass when: preflight prints `PREFLIGHT OK`; both images build (`nexora:<R1>` and `nexora-migrate:<R1>`); all migrations apply; grants verified; `SMOKE TEST PASSED (10 checks)`; `docker compose ps` shows `app` healthy.
Then HTTPS: `docker compose ... --profile proxy up -d proxy`, wait for the certificate, run `SMOKE_INSECURE=0 SETUP_EXPECT=open node scripts/smoke-test.mjs https://<domain>`. Pass when the checks pass over the real domain with a publicly trusted certificate.
Then first run: `/setup` with `SETUP_TOKEN`, choose an owner approval PIN on the form (setup is refused without one), remove `SETUP_TOKEN`, restart, sign in by SMS (the client install refuses test senders, so use a rehearsal MSG91 account and a phone number you control; never a real client number), confirm cancelling a test bill asks for the PIN and refuses a wrong one, re-run the smoke test: it must report setup closed.

## 2. Separate runtime and migration images
Pass when: `docker image inspect nexora:<R1>` has no `drizzle-kit` or `typescript` (`docker run --rm --entrypoint sh nexora:<R1> -c 'ls node_modules | grep -E "^(drizzle-kit|typescript|tsx)$"'` prints nothing); the app container runs as `node` (`docker exec <app> id -un`); `migrate` runs from `nexora-migrate:<R1>` and exits 0; the app container never receives `DATABASE_MIGRATION_URL` (`docker exec <app> env | grep -c MIGRATION` prints 0).

## 3. Upgrade R1 to R2 on the same server
1. Set `NEXORA_VERSION=<R2>` in `deploy/.env`; first take a backup (step 6) and note its name.
2. `scripts/deploy.sh upgrade --env deploy/.env`.
Pass when: a verified backup is taken first; both images build; migrations apply (including **0034**, see step 5); `SMOKE TEST PASSED`; `scripts/deploy.sh status` shows `running: <R2>`; data entered before the upgrade (a bill, a receipt, a stock receipt) is still present and balances agree (`scripts/verify-restore.sql` style checks or the app's Needs Attention page shows nothing new).

## 4. Rollback after a failed application deployment
Simulate a bad release **safely**: set `NEXORA_VERSION=<R3-broken>` where `R3-broken` is an image you build with a deliberately failing health check, or stop the new container's database access by wrong `APP_DATABASE_URL` in a copy of `.env` (never in the live one).
Pass when: `scripts/deploy.sh upgrade` stops with `DEPLOY FAILED` and a non-zero exit; the previous version is still serving or `scripts/deploy.sh rollback --env deploy/.env` returns it, exits 0, and the smoke test passes; the database was not changed by the rollback (it stays migrated: an application rollback is **not** a database rollback; see `docs/client-deployment.md` section 9).

## 5. Migration 0034 on an existing database
Local evidence exists for a synthetic database: `tests/db/migration-0034-upgrade.test.ts` (shops, users, sessions) and `tests/db/migration-0034-business-data.test.ts` (a representative business scenario: every table's rows and content hashes, constraints, totals and journals identical before and after; an interrupted run and a failing statement leave the database as it was; the application and health route work afterwards; PostgreSQL 16 and 18). On the host:
1. Before upgrading, check table sizes (read-only): `SELECT relname, pg_size_pretty(pg_total_relation_size(oid)) FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace ORDER BY pg_total_relation_size(oid) DESC LIMIT 20;`. Index creation takes a short write lock per table; for a single-shop database this is seconds, but note the largest table.
2. Upgrade (step 3). Pass when all 20 indexes exist and are valid: `SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname LIKE '%\_idx' AND i.indisvalid AND c.relname IN (<the 20 names in db/migrations/0034_fk_lookup_indexes.sql>);` prints 20, and the row counts of `users`, `sessions`, `payments`, `journal_lines` are unchanged.
3. This is **not** a substitute for trying 0034 on a copy of a real client database before that client's upgrade.

## 6. Encrypted backup and restore
1. `docker compose --env-file deploy/.env -f deploy/docker-compose.client.yml --profile ops run --rm -T backup`. Pass when `last-backup.status` starts with `ok`, the `.gpg` has no plaintext (`head -c 5 <file>` is not `PGDMP`), and a `.sha256` is beside it.
2. Restore drill on a **different** machine or scratch database (`docs/backup-recovery.md` recovery steps): `scripts/verify-backup.sh`, `scripts/restore.sh` into an empty database, `npm run db:grants`, `scripts/verify-restore.sql` prints `RESTORE CHECK PASSED`. Pass when counts and balances match the source.
3. Wrong passphrase must be refused; a corrupted copy must be refused (try both on copies).

## 7. SSH off-server backup
Set `BACKUP_OFFSITE_DEST=user@backuphost:/srv/nexora-backups` in `deploy/.env.ops` with a key that has **no password prompt** and access to that folder only.
Pass when: `scripts/backup-offsite-sync.sh <BACKUP_DIR>` exits 0, the status becomes `ok`, **and** an independent check on the backup host verifies the copy (`sha256sum -c`); with the key removed or the host unreachable the status becomes `failed offsite_...` and `scripts/ops-check.sh` alerts; after the host works again the next run recovers to `ok`.

## 8. systemd timer and ExecStartPost
`sudo cp deploy/nexora-backup.service deploy/nexora-backup.timer /etc/systemd/system/`, edit `WorkingDirectory`/paths, `sudo systemctl daemon-reload && sudo systemctl enable --now nexora-backup.timer`.
Pass when: `systemd-analyze verify` is clean; `sudo systemctl start nexora-backup.service` succeeds; `journalctl -u nexora-backup` shows the backup and the off-site sync both ran **from `ExecStartPost`** (so the `$$` escapes and the `BACKUP_OFFSITE_DEST` environment worked); `systemctl list-timers nexora-backup.timer` shows the next run; after a reboot the timer is still active (`Persistent=true` catch-up).

## 9. Monitoring, alerting and an incident drill
1. `scripts/ops-check.sh` in cron or a timer every 10 minutes with `ALERT_WEBHOOK_URL` set to a free receiver the rehearsal owns. Pass when a healthy run is silent and exit 0.
2. Induce each of: stop the app container; stop the database; fill `last-backup.status` with an old date (copy, not the live file); fill disk to the threshold only on a disposable volume. Pass when each produces one plain-language alert, no more than one per hour, and recovers silently.
3. Incident drill using `docs/operations-runbook.md` section 4: a named person acts on one induced incident end to end and writes the short note. Pass when the runbook was sufficient without extra help.

## 10. Graceful shutdown on the real host
`docker stop <app>` with a request in flight (the smoke test's slow path or the `/setup` transaction used in `tests/db/graceful-shutdown-transactions.test.ts`). Pass when the logs show `shutdown_started`, `database_pool_closed` and `shutdown_complete`, exit code 0, and the request completed.

## Result record (fill in; engineering does not tick these without the evidence)

| Step | Host (provider, OS, kernel) | Date | Result | Evidence reference | Performed by |
|---|---|---|---|---|---|
| 0 host preflight | | | OPEN | | |
| 1 clean install and HTTPS | | | OPEN | | |
| 2 split images | | | OPEN | | |
| 3 upgrade R1 to R2 | | | OPEN | | |
| 4 rollback | | | OPEN | | |
| 5 migration 0034 on existing data | | | OPEN | | |
| 6 backup and restore | | | OPEN | | |
| 7 SSH off-server backup | | | OPEN | | |
| 8 systemd timer and ExecStartPost | | | OPEN | | |
| 9 monitoring and incident drill | | | OPEN | | |
| 10 graceful shutdown | | | OPEN | | |

Disposable-environment evidence that exists already (not a substitute): Linux CI on every commit; Windows Docker Desktop rehearsal of install, 35 migrations, the 10-check smoke test and graceful stop with the split images (2026-12-27); `tests/db/migration-0034-upgrade.test.ts`; `tests/db/backup-restore.test.ts`; `tests/unit/backup-ops-scripts.test.ts`; `tests/db/graceful-shutdown-transactions.test.ts`.

## Container evidence added on 2026-12-28 (still NOT a host rehearsal; every host row above stays OPEN)
See `docs/first-client-installation-runbook.md` section 3: install, failed upgrade with `DEPLOY FAILED`, rollback, database and application restart recovery, non-root runtime, no secrets in logs, encrypted-backup restore into the stack's PostgreSQL with a second application container passing the 10-check smoke test, and `systemd-analyze verify` of the unit and timer. These ran in Docker Desktop on Windows with Linux containers; `host-preflight.sh` run in a Linux container correctly reports Docker, systemd and clock as failing or unknown there.

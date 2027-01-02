# Nexora client deployment guide (self-hosted Linux + PostgreSQL)

This is the procedure for installing Nexora on a client's own server. It does not use Vercel, Neon or GitHub Actions. Everything below was rehearsed on a disposable Docker stack (see "Rehearsal status" at the end). Items marked **not rehearsed** were written but not exercised.

## 1. Requirements

| Item | Requirement |
| --- | --- |
| Server | Linux x86-64, 2 vCPU, 4 GB RAM, 20 GB disk (database grows with use) |
| Container runtime | Docker Engine 24+ with the Compose plugin (reference install), or Node.js 22 LTS (22.x; the app requires 20.9 or newer) for a bare-metal install |
| PostgreSQL | 16 (default) or 18. Both were installed, migrated and backed up/restored in the rehearsals (`NEXORA_PG_IMAGE=postgres:18-alpine`, `NEXORA_PG_TOOLS_IMAGE=postgres:18`). Do not mix majors between server and the backup tools |
| Network | A domain name, ports 80 and 443 open, outbound HTTPS to `control.msg91.com` (sign-in codes) |
| Accounts | MSG91 account with a DLT-approved OTP template (client's own) |

## 2. Roles and secrets (read first)

Two PostgreSQL roles, never merged:

- `nexora_owner` owns the schema and runs migrations. Its password (`POSTGRES_PASSWORD`) is used only by the migrate step and by backups.
- `nexora_app` is what the running application uses (data read/write only, no DDL, cannot change the audit log or journals). Its password is `NEXORA_APP_PASSWORD`. The application refuses to start on an owner, admin or superuser role.

**Line endings.** Files that run inside Linux containers (`db/docker/init/01-app-role.sh`, `scripts/*.sh`, `Dockerfile`, `deploy/Caddyfile`) must have LF line endings. `.gitattributes` enforces this on a `git clone`; a copy made from a Windows folder or a zip may carry CRLF, in which case the first database start silently skips creating the `nexora_app` role (`/bin/sh^M: bad interpreter` in the `db` log) and `migrate` stops with "The nexora_app role does not exist". Found and fixed in the final rehearsal; if it happens, convert the files to LF, run `docker compose ... down -v` (only on a brand-new empty install) and start again.

**Credentials rule.** A historical Production owner password was exposed in local Git history and is treated as compromised. Never reuse it, or any value from our staging, demo or rehearsal environments, for a client. A client gets a brand-new database, a brand-new owner password and a brand-new runtime password created at install time and held only in the client's secret store (the preflight refuses repeated or equal secrets but cannot recognise an old one: that is a human check). The runtime application never receives the owner credential: it exists only in the one-shot `migrate` and `backup` containers.

Generate every secret with `openssl rand -hex 32` (or `npm run secret`). Do not use `-base64`: its `/` and `+` characters break the database URLs the two database passwords are placed in, and the preflight refuses them. Keep them in `deploy/.env` (mode 600). Never commit it, never paste it into chat or tickets.

## 3. Install (reference: Docker Compose, one server)

**Automated path (recommended; rehearsed):** `scripts/deploy.sh install --env deploy/.env` runs the preflight, builds the image, creates the database, migrates, starts the app, waits for health and runs `scripts/smoke-test.mjs`; it stops at the first failure and writes the result to `deploy/.deploy-state`. Upgrades and rollbacks: `scripts/deploy.sh upgrade|rollback` (section 9). Provisioning a new client from scratch, with the isolation rules: `docs/client-provisioning.md`. The manual steps below are what the script does.

```bash
git clone <your Nexora source or release archive> nexora && cd nexora
cp deploy/env.client.example deploy/.env      # then edit every CHANGE_ME value
chmod 600 deploy/.env
node scripts/client-preflight.mjs deploy/.env   # must print PREFLIGHT OK
docker compose --env-file deploy/.env -f deploy/docker-compose.client.yml build
docker compose --env-file deploy/.env -f deploy/docker-compose.client.yml up -d db
docker compose --env-file deploy/.env -f deploy/docker-compose.client.yml --profile ops run --rm migrate
docker compose --env-file deploy/.env -f deploy/docker-compose.client.yml up -d app
docker compose --env-file deploy/.env -f deploy/docker-compose.client.yml --profile proxy up -d proxy   # HTTPS (Caddy), see section 5
curl -s http://127.0.0.1:3000/api/health      # {"status":"ok","database":"ok","migrations":"current","config":"ok",...}
```

**Format of `deploy/.env`.** One `NAME=value` per line, written from the first column, with no spaces around `=`; blank lines and `#` comment lines are fine; a second `=` belongs to the value. A value is plain text, or wrapped in one pair of single or double quotes. Put no comment after a value, no `export`, and no `$` or `\` except inside single quotes (Docker Compose would interpret them). The preflight and `deploy.sh` read the file with one shared parser (`scripts/lib/env-file.mjs`) and refuse anything else, naming the line number and the rule, never the value, so they and Docker Compose always see the same values.

The running `app` container is built from the `runtime` stage of the Dockerfile (production dependencies only). Migrations run from a separate one-shot `migrate` image (`nexora-migrate:<version>`, same code plus the development dependencies drizzle-kit needs) that exists only while `migrate` runs. `scripts/deploy.sh` builds both. The base image `node:22-slim` is a moving tag: for a client release, pin `node:22-slim@sha256:<digest>` taken from the registry on the release day and keep that digest in the release notes.

What each step does: `db` creates the database and both roles on first start (`db/docker/init/01-app-role.sh`, LF line endings enforced by `.gitattributes`); `migrate` applies all 34 migrations as the owner and then applies the least-privilege grants (`db/ops/app-grants.sql`) and verifies them; `app` runs as the unprivileged `node` user with only the `nexora_app` connection. Running `migrate` again is safe (it applies nothing new and re-verifies grants).

The preflight refuses placeholders, equal owner/app passwords, `SMS_PROVIDER` other than `msg91`, any `DEMO_MODE`, `DEMO_SEED` or `SEED_ALLOW`, and owner connection strings in the runtime file.

`config` in the health answer is `invalid` (and the status 503) when the sign-in settings are unusable for production, for example `SMS_PROVIDER` missing or `console`, or `msg91` without its key or template. The response never says which setting. Use `/api/health` as the deploy gate and the uptime check.

### First administrator

1. Keep `SETUP_TOKEN` (32+ random characters) in `deploy/.env` for the first start only.
2. Open `https://<your-domain>/setup`, enter shop name, state, optional GSTIN, the owner's name and mobile number, and the token.
3. Remove `SETUP_TOKEN` from `deploy/.env` and run `docker compose ... up -d app`. After a shop exists the setup form is never rendered again: opening `/setup` sends the visitor to `/login`, and the setup action itself refuses a second shop (advisory lock plus a check inside the transaction). A failed attempt (wrong token, or any error part-way) creates nothing and can be retried.
4. Sign in with the owner's mobile number (code arrives by SMS). The owner approval PIN was chosen on the setup form (mandatory for a new installation); the owner may change it in Settings.

## 4. Environment variables

Build time: none. The image contains no configuration; all values are read when the server starts.

| Variable | Required | Secret | When | Placeholder | Purpose and client production value |
| --- | --- | --- | --- | --- | --- |
| `APP_DATABASE_URL` | Yes | Yes | Runtime | `postgresql://nexora_app:<pw>@db:5432/nexora` | Only connection the app uses. Must be the `nexora_app` role. Compose builds it from `NEXORA_APP_PASSWORD` |
| `DATABASE_MIGRATION_URL` | For migrate, grants, backup | Yes | Ops only | `postgresql://nexora_owner:<pw>@db:5432/nexora` | Owner connection. Never in the runtime environment (the app rejects the same role as `APP_DATABASE_URL`) |
| `DATABASE_POOL_MAX` | No | No | Runtime | `10` | Connections per process, 1 to 50 |
| `DATABASE_POOLER` | No | No | Runtime | `transaction` | Set only behind a transaction-mode pooler (PgBouncer); hosts containing `-pooler.` are detected automatically |
| `APP_ENV` | No | No | Runtime | `production` | Kind of installation (see `docs/environments.md`). The Compose file fixes it to `production`; the preflight refuses any other value. Production refuses `DEMO_MODE`, `DEMO_SEED`, `SEED_ALLOW` and any SMS provider but `msg91`, and the server will not start with a wrong mix |
| `CRON_SECRET` | Yes (the preflight requires it) | Yes | Runtime | 32+ random chars, distinct from every other secret | Bearer token for `POST /api/jobs/whatsapp` and `GET /api/ops/status`; both routes stay closed without it |
| `SHUTDOWN_TIMEOUT_MS` | No (20000) | No | Runtime | 1000 to 25000 | How long active requests may finish during a stop (section 9) |
| `BACKUP_OFFSITE_DEST` | Strongly | No | Backup job | `backupuser@host:/srv/nexora-backups` | Where the encrypted backup pair is copied outside this server (folder or `user@host:/folder`). Without it the cycle reports `ok-local-only` |
| `BACKUP_RETENTION_DAYS`, `BACKUP_KEEP_MIN` | No | No | Backup job | `30`, `7` | Keep backups newer than the days, never fewer than the newest N (see `docs/backup-recovery.md`) |
| `OTP_PEPPER` | Yes | Yes | Runtime | 32+ random chars | Hashes sign-in codes. Changing it invalidates codes in flight |
| `SMS_PROVIDER` | Yes | No | Runtime | `msg91` | Must be `msg91` in a client install. `console` is refused in production; `demo` is for public demos |
| `MSG91_AUTH_KEY` | With msg91 | Yes | Runtime | client's key | MSG91 account key |
| `MSG91_TEMPLATE_ID` | With msg91 | No | Runtime | client's template id | DLT-approved OTP template |
| `MSG91_OTP_VARIABLE` | No | No | Runtime | `otp` | Template variable name |
| `SETUP_TOKEN` | First start only | Yes | Runtime | 32+ random chars | Enables `/setup`; remove afterwards. Wrong tokens are limited: 5 per address per 15 minutes and 60 per hour for the whole server (a correct token is never counted) |
| `CLIENT_IP_HEADER` | No | No | Runtime | empty | A header your edge always overwrites with the real client address (passed to the app by Compose); overrides the hop count |
| `TRUSTED_PROXY_HOPS` | No | No | Runtime | `1` | Number of trusted reverse proxies in front of the app (1 to 5, default 1). The per-IP sign-in-code rate limit reads `X-Forwarded-For` from the right, so forged left-hand entries are ignored. Use 2 for a CDN plus a proxy. **Set it to the exact number of proxies:** a larger number lets a client choose which entry is read |
| `SESSION_COOKIE_NAME` | No | No | Runtime | `nx_session` | In production the cookie is `__Host-<name>` (needs HTTPS) |
| `NODE_ENV` | Yes | No | Runtime | `production` | Set by the image |
| `APP_VERSION` | No | No | Runtime | `1.0.0` | Shown by `/api/health` and in logs |
| `CRON_SECRET` | If WhatsApp reminders used | Yes | Runtime | 32+ random chars | Bearer token for `POST /api/jobs/whatsapp` |
| `WHATSAPP_PROVIDER`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE_NAME`, `WHATSAPP_TEMPLATE_LANG*`, `WHATSAPP_API_VERSION`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` | Optional | Tokens and secrets yes | Runtime | client's | WhatsApp reminders (off when empty). Compose file passes none of them; add to the `app` service environment if used (**not rehearsed**) |
| `DEMO_MODE`, `DEMO_SEED`, `SEED_ALLOW`, `SEED_*` | **Never** | No | None | unset | Demo and synthetic-data switches. Must be absent in client production |
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | **Never** | n/a | None | unset | Ignored by the app; hosting integrations put the owner role there |
| `PORT`, `HOSTNAME` | No | No | Runtime | `3000`, `0.0.0.0` | Set by the image |

Vercel-only variables (`VERCEL_GIT_COMMIT_SHA`, `x-vercel-id` header) are optional fallbacks; self-hosting uses `APP_VERSION` and `x-request-id`.

## 5. HTTPS reverse proxy and domain

The app listens on `127.0.0.1:3000` only. The Compose file includes a Caddy proxy (`--profile proxy`, config in `deploy/Caddyfile`) that terminates TLS and forwards to the app. Set `NEXORA_DOMAIN` in `deploy/.env`. Rehearsed with `NEXORA_DOMAIN=localhost` (Caddy's local test certificate): HTTP redirects to HTTPS (308), the health check answers over HTTPS, HSTS and the security headers are present, and a client-forged `X-Forwarded-For`/`X-Forwarded-Host` is replaced by Caddy with the real peer address (so `TRUSTED_PROXY_HOPS=1`, the default, is correct). **Not verified:** a public domain with a publicly trusted certificate (needs DNS and open ports 80/443), so certificate issuance and renewal are unproven here. With a real domain, point the DNS A record at the server first.

The proxy also adds `X-Request-Id`, which appears as `requestId` in the app's error log lines. If you use nginx instead, it must provide the same: `proxy_set_header Host $host; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto $scheme;` and (as nginx does not remove a client-supplied `X-Forwarded-For`, it appends) keep `TRUSTED_PROXY_HOPS=1`. nginx was not rehearsed.

The proxy must **append** the connecting address to `X-Forwarded-For` (Caddy and nginx `proxy_add_x_forwarded_for` do) and must not be bypassable: keep the app bound to `127.0.0.1` or a private network, never the public interface. If the proxy does not set the header, rate limiting sees no client address.

**Forward the public host.** Server actions refuse a request whose `Origin` does not match the `Host` (or `X-Forwarded-Host`) the app sees (built-in CSRF protection, verified: a forged origin gets a generic 500, a matching one passes). Caddy keeps `Host` by default; with nginx add `proxy_set_header Host $host;` (and `X-Forwarded-Host $host`). If the proxy rewrites the host to an internal name, every form on the site fails.

Point the domain's DNS A record at the server first. HTTPS is required: the production session cookie is `__Host-` prefixed and `Secure`, and HSTS is sent. The app sets `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and an enforced minimal Content-Security-Policy; the full nonce-based CSP is **report-only** and is not enforcing.

## 6. File storage and background work

- No file storage: the app writes nothing to disk (verified by source search). Imports are processed in memory; exports stream.
- Scheduled tasks: only WhatsApp reminders need one. If used, call every minute from the host:
  `* * * * * curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" http://127.0.0.1:3000/api/jobs/whatsapp` (the route and its secret check are tested; the host cron entry itself is **not rehearsed**).
- There is no other cron, queue or webhook dependency. WhatsApp inbound webhook (`/api/webhooks/whatsapp`) is only needed with WhatsApp.

## 7. Backup and restore

Full plan, retention, recovery steps, objectives and responsibilities: **`docs/backup-recovery.md`**. Summary of the commands:

Backups are encrypted as they are written (the dump is piped into `gpg`; no plaintext file is created). The scheduled cycle `scripts/backup-cycle.sh` backs up, verifies, copies the pair off the server, applies retention and writes `last-backup.status`:

```bash
# passphrase in a file only root can read; store a second copy of the passphrase offline
export BACKUP_PASSPHRASE_FILE=/root/.nexora-backup-pass
export DATABASE_MIGRATION_URL='postgresql://nexora_owner:<pw>@127.0.0.1:5432/nexora'
export BACKUP_OFFSITE_DEST='backupuser@backup-host:/srv/nexora-backups'   # or a mounted remote folder; unset = "ok-local-only"
scripts/backup-cycle.sh /var/backups/nexora
```

With the Compose install, the `backup` service runs the same cycle into the persistent `nexora-backups` volume (put a long random passphrase in `BACKUP_PASSPHRASE_HOST_FILE`, `chmod 600`, keep a second copy offline). Schedule it daily with the systemd units `deploy/nexora-backup.service` and `.timer` (or cron), and complete the off-server copy with `scripts/backup-offsite-sync.sh` on the host (see `docs/backup-recovery.md`, "Off-server copy with the Compose install"; the unit runs it for you when `BACKUP_OFFSITE_DEST` is in `deploy/.env.ops`) (the volume is on the same disk as the database):

```bash
docker compose --env-file deploy/.env -f deploy/docker-compose.client.yml --profile ops run --rm backup
```

Individual steps: `scripts/backup.sh <dir>`, `scripts/verify-backup.sh <file>` (works on a copy anywhere), `scripts/backup-offsite.sh <file>`, `scripts/backup-retention.sh <dir> [--apply]`, `scripts/restore-drill.sh <file>` (restores into a scratch database, reconciles with `scripts/verify-restore.sql`, drops it; prints `DRILL PASS` or `DRILL FAIL`).

`pg_dump` must be the same major version as the server. Restore always goes into an **empty** database (never over live data):

```bash
createdb -h <host> -U nexora_owner nexora_restore
DATABASE_MIGRATION_URL='postgresql://nexora_owner:<pw>@<host>:5432/nexora_restore' scripts/restore.sh /var/backups/nexora/<file>.dump.gpg
DATABASE_MIGRATION_URL='...nexora_restore' npm run db:grants      # re-applies least-privilege grants
psql 'postgresql://nexora_owner:<pw>@<host>:5432/nexora_restore' -v ON_ERROR_STOP=1 -f scripts/verify-restore.sql   # must print RESTORE CHECK PASSED
```

**Failure handling (automated tests in `tests/db/backup-restore.test.ts`, PostgreSQL 16 and 18):** `backup.sh` writes to a `.partial` file and renames it only after the encrypted archive decrypts and `pg_restore --list` reads it, so a failed run leaves no output file; it refuses a passphrase file that group or others can read, or that is missing or empty. `restore.sh` refuses a missing or mismatching `.sha256`, a non-empty target database and a wrong passphrase, and in each case leaves the target empty. A damaged copy and a wrong passphrase are detected by `verify-backup.sh`. The cycle records `failed` and exits non-zero on any failed step. Backups are AES-256 `gpg` files. The passphrase is not recoverable: keep an offline copy.

**A restore that stopped partway (disk full, killed, lost connection).** `pg_restore` is not transactional, so the target keeps the tables and rows it had written. `restore.sh` writes a marker on the database (`ALTER DATABASE ... SET nexora.restore_marker`, invisible to the empty-database check and never overwritten by `pg_restore`) *before* it writes anything, and removes it only when the restore finished. After a failure it prints `restore STOPPED PARTWAY` (or `nothing was written, the target is still empty` when no object was created, in which case it clears the marker itself) and it **never drops anything**. The next `restore.sh` run refuses with the marker message. Do not use the partial database. Two ways forward:

1. **New empty database** (always safe; keep the partial one for inspection or drop it yourself): `createdb ... nexora_restore2`, then `restore.sh` into it.
2. **Empty the same database**, only if it is a disposable restore target nobody is using: stop everything connected to it, then
```bash
RESTORE_RESET_CONFIRM_DATABASE=nexora_restore DATABASE_MIGRATION_URL='postgresql://nexora_owner:<pw>@<host>:5432/nexora_restore' scripts/restore-reset-partial.sh /var/backups/nexora/<file>.dump.gpg
```
It needs `BACKUP_PASSPHRASE_FILE` too, because it reads the backup's contents, and it refuses unless: the database name you typed equals the target; the database carries the marker of a restore of THIS backup on THIS database (a finished restore, the live database and any database `restore.sh` never touched have none); the backup checksum matches (the file is only read and re-hashed); nobody else is connected; the target is not `postgres`, a template or the database `APP_DATABASE_URL` names; **every schema, table, index, function, type and extension in the database is one the backup creates** (anything else, such as a table someone added after the failure, makes it refuse, name the object and delete nothing); and the database does not already hold every table and index of the backup (a finished restore). It then runs one transaction that re-checks all of this, and a failure changes nothing and keeps the marker: it drops only the objects the backup names (no `CASCADE`, nothing by schema), checks that nothing is left, and removes the marker; the `public` schema itself is never touched. Anything someone else creates while it runs is never deleted: the reset fails and rolls back instead. Only one `restore.sh` or reset runs per database at a time; a second one is refused ("another restore or reset is running"), and both refuse while any other connection is attached to the target. Run `restore.sh` again afterwards. Nothing calls this script automatically; repeating it is harmless (`nothing to do`). **What it cannot know:** rows that someone added to the restored tables after the failure look like restored rows and are deleted with them, so nobody may use or load data into a marked database; if anyone did, restore into a new database instead. If `restore.sh` reports that it finished but could not remove the marker, or the reset says the database looks like a finished restore, verify the data and clear the marker by hand (`ALTER DATABASE "<name>" RESET nexora.restore_marker`); never reset that database.

Roles must exist first (`nexora_app` with `LOGIN`, no other attributes); the Compose database creates them on first start. After restoring, point `APP_DATABASE_URL` at the restored database, start the app and check `/api/health`. **Test a restore at least quarterly** (`scripts/restore-drill.sh`, weekly with `RESTORE_DRILL=1` in the cycle). Existing `scripts/prod-backup.mjs` is a Windows-only operator tool; Linux installs use the scripts above.

## 8. Logging and monitoring

- Logs go to stdout as one JSON line per event (`src/server/log.ts`; unhandled request errors via `src/instrumentation.ts`): level, event, time, build, and flat facts only. Secret-named fields are replaced, phone numbers masked, connection strings cut from text; request bodies, headers, customer names and amounts are never logged. Verified by `tests/unit/log.test.ts` and a scan of a live install's logs for every secret value (none found). Compose rotates container logs (20 MB x 10); ship them off-server if the client wants history longer than that.
- Monitor `GET /api/health` from an external uptime checker (alert on anything other than `"status":"ok"`). For the detailed check (reminder queue, database latency, backup age, disk) run `scripts/ops-check.sh` from cron every 10 minutes; it needs no paid service. Everything operational (checks, incidents, maintenance, demo-vs-client monitoring) is in `docs/operations-runbook.md`.
- Watch disk space and the database volume, and the age of the latest verified backup.

## 9. Upgrade and rollback

**Upgrades and indexes:** migration 0034 adds 20 plain indexes, which block writes to their table while each builds (seconds on a small shop: a local proxy measurement on synthetic rows gave about 3.6 s for one index on 1,000,000 rows, so roughly 0.35 s per 100,000 rows; the indexes of all 20 tables stay locked until the migration commits; measure on a copy of the client's data, EP-09). Run the upgrade outside trading hours; the pre-upgrade backup is taken first.

**Stopping the app (restart, upgrade, `docker stop`):** the container runs `scripts/serve.mjs`. On SIGTERM it stops accepting connections, lets active requests (including their database transactions) finish for up to `SHUTDOWN_TIMEOUT_MS` (default 20000, maximum 25000), closes the database pool and exits 0. A request still running at the limit is cut, its connection drops so PostgreSQL rolls the transaction back, and the container exits 1 (the log shows `shutdown_forced`). Docker's `stop_grace_period` (30 s) is longer than the limit, so Docker never has to kill a healthy drain. Rehearsed: a request held open during `docker stop` completed (204) and the container exited 0 in 2.4 s; a request that never finished was cut at 20.0 s and the container exited 1 (20.4 s).

**Scripted upgrade (rehearsed):** set the new release tag as `NEXORA_VERSION` in `deploy/.env`, then `scripts/deploy.sh upgrade --env deploy/.env`. It refuses a bad configuration, takes and verifies a backup (aborting if that fails), builds, migrates (the running version is never touched until migration succeeds), starts the new version, waits for health and runs the smoke test. Any failure prints what failed, records it in `deploy/.deploy-state` and exits non-zero. Before it builds, the upgrade keeps the running release under an immutable tag (`nexora:<tag>-img<image id>`, recorded in `deploy/.previous-version`), so even `--force` with the same release tag cannot overwrite the image a rollback returns to. `scripts/deploy.sh rollback` restores that image (application only; the database stays migrated, and health then reports `migrations: ahead`, which is expected). It refuses, and changes nothing, when that image is identical to the one already running (a second rollback, or a rebuild that produced the same image). Retained tags are small (layers are shared) but are not removed automatically: clean old `nexora:*-img*` tags with `docker image rm` after a release has proven itself. Manual steps (take and verify a backup first):

1. `git fetch` and check out the new release tag; run `node scripts/client-preflight.mjs deploy/.env`.
2. `docker compose ... build app`
3. Run `migrate` (migrations are forward-only and re-runnable). If it fails, **stop**: do not start the new app version.
4. `docker compose ... up -d app`; confirm `/api/health` shows `"migrations":"current"` and the new `version`.

**Rollback.** Migrations are forward-only (no down scripts), so there are two kinds of rollback:

1. *Application only* (previous image, same database): safe only when every migration since that release was additive. Rehearsed for the current release candidate: the previous release's image and code ran on the upgraded database and wrote new transactions (the one migration in between, 0033, added tables and rows).
2. *Database rollback* (restore the pre-upgrade backup into a new empty database, re-apply grants, point `APP_DATABASE_URL` at it, start the previous image): always possible, but **everything entered after the backup is lost**. Rehearsed: the restored database was byte-for-byte the same in row counts, balances, stock, audit and ledger digests as before the upgrade. Take a fresh backup immediately before every upgrade and keep it until the new version has run for a few days.

The new image refuses to serve an older schema: against a 33-migration database it answered `503 {"status":"degraded","migrations":"unknown"}`. Do not route traffic until health is `ok`.

**Migrations that change existing data or constraints (forward-fix, not reversible by code rollback):** `0004` (backfills `price_slabs.shop_id`, makes it NOT NULL), `0029` (backfills `godown_id` on all stock rows, makes it NOT NULL, replaces the `stock_levels` primary key and an index) and `0033` (replaces the `cash_movements` kind check and **sets `day.close` to allowed for managers who had it switched off**; re-check manager permissions after upgrading from a release before 0033). The remaining migrations only add objects. If an upgrade fails midway, restore the backup rather than editing the schema by hand.

## 10. Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| App exits: "APP_DATABASE_URL must use the restricted application role" | The URL uses the owner or an admin role. Use `nexora_app` |
| Health says `database: down` | Wrong password, database not reachable, or `nexora_app` missing grants. Run `migrate` again |
| Health says migrations not current | Run the migrate step; never start a new app version on an old schema |
| `migrate` says "nexora_app role does not exist" | The database was created without the init script. Create the role once (`CREATE ROLE nexora_app LOGIN PASSWORD '...'`, `GRANT CONNECT`, `GRANT USAGE ON SCHEMA public`) and re-run |
| Init script "bad interpreter /bin/sh^M" | The script was checked out with Windows line endings. Check out on Linux or keep `.gitattributes` |
| Cannot sign in over HTTP | The production cookie needs HTTPS. Use the reverse proxy |
| No SMS arrives | Check `MSG91_AUTH_KEY`, the DLT template id and approval, and outbound access; server logs show the provider response without the key |
| Every form fails with a generic error (500) after putting a proxy in front | The proxy changes `Host`. Forward the public host (`Host` or `X-Forwarded-Host`), see section 5 |
| Health 503 `degraded`, `migrations: unknown` | The database is older than the app (for example after a database rollback). Run `migrate` with the same image, or start the matching older image |
| A restore stopped partway (disk full, killed) | The half-restored database is marked and unusable; `restore.sh` says so and refuses to run again on it. Either create a NEW empty database and restore again (simplest, always safe), or empty the same one with `scripts/restore-reset-partial.sh` (section 7, "A restore that stopped partway") |
| `backup.sh`: "passphrase file must not be readable by group or others" | `chmod 600` the passphrase file |
| `/setup` says not found | A shop already exists (expected) |

## 11. SMS sign-in codes (MSG91) and OTP configuration

Everyone signs in with a six-digit code sent by SMS. Indian rules require a registered sender and template, so this is the client's own account, not ours:

1. The client registers with MSG91 and with DLT (their telecom operator's portal): an entity, a **sender ID (header)** and an **OTP template** with one variable for the code. DLT approval takes days; start early. The sender ID is attached to the template inside the MSG91 account: the application does not send it.
2. In `deploy/.env`: `SMS_PROVIDER=msg91`, `MSG91_AUTH_KEY` (the account's auth key), `MSG91_TEMPLATE_ID` (the approved template id) and, if the template variable is not named `otp`, `MSG91_OTP_VARIABLE`. These are secrets (the key) and account settings; they are never in the source.
3. Check: `node scripts/client-preflight.mjs deploy/.env` (rejects placeholders, console and demo providers) and `/api/health` (`"config":"ok"`).
4. Before go-live, sign in once with the owner's real mobile number and confirm the SMS arrives. **Real delivery has not been verified by us: it needs the client's approved DLT template. Status: CLIENT ACCOUNT / DLT APPROVAL REQUIRED.**

What the software guarantees (tests: `env-and-helpers`, `msg91-safety`, `otp`, `health-config`): no demo or fixed codes outside `DEMO_MODE`; the console provider is refused in production; a missing key or template is refused; a provider failure shows the person only "the code couldn't be sent" and logs only the HTTP status and a masked number (never the key, template, code or provider text); codes are stored only as keyed hashes; limits per number, per hour and per caller address apply equally to unknown numbers, so the answer never reveals whether a number is registered. If the SMS provider is down nobody can sign in who has no live session: keep the owner signed in on one device and know the MSG91 support route.

## 12. Security responsibilities

| Who | Responsibility |
| --- | --- |
| Whoever installs | Server patching, firewall (only 80/443 public; PostgreSQL and port 3000 never public), HTTPS, `deploy/.env` mode 600, removing `SETUP_TOKEN` after setup, not enabling demo or seed switches |
| Client owner | Choosing who gets which role, the owner approval PIN (set it; keep it private), reviewing the audit trail, signing staff out when they leave (deactivating a person ends their sessions) |
| Backups | Encrypted off-server copies, the passphrase kept offline in two places, a restore test at least once per quarter into an empty database |
| Nexora (software) | Server-side permission and shop checks on every action, least-privilege database role, append-only audit and journals, input validation, CSRF origin checks, secret-free logs. **Content-Security-Policy: only the minimal policy is enforced; the full script policy is report-only** (see the readiness gate) |

## 13. Client-specific configuration checklist

Before first use for a client, decide and record: legal and display name, state and GSTIN (or unregistered), financial year and invoice number prefixes, GST rates the shop sells at, language, staff list with mobile numbers and roles, who holds the owner PIN, opening cash, opening stock and opening dues (import or enter; see `docs/setup.md`), whether Business Accounts is wanted (**turning it on cannot be undone**; do it only with the client's accountant), MSG91 account and DLT template, domain name and DNS owner, backup location and who checks it, and who is called when health fails.

## 14. Upgrade and migration limitations

- *Application-only rollback* (older image, same database) and *database restore* (pre-upgrade backup) are different operations (section 9). Never assume the first implies the second is needed, or that a database can be rolled back by running an older image.
- Forward-fix-only migrations: `0004`, `0029`, `0033` (section 9).
- **Migration `0033` and manager day-closing (code corrected; existing databases NOT corrected):** the approved spec keeps closing and reopening the day **owner-only** (`docs/implementation-handoff.md` permissions table, `docs/spec-digest.md`). The original 0033 was merged into `master` and switched `day.close` on for managers whose row was off. That statement has been removed from the file and the code default is owner-only, so a **fresh install** never widens a manager's access. **Editing the file does not fix a database that already ran 0033**: the migrator never re-runs an applied migration and never compares its stored hash. A client database created from this release is clean; a database migrated earlier (our Production and shared staging, Preview and demo data) may hold manager `day.close = true` and must be checked by its database owner with the read-only queries in `docs/migration-0033-day-close-verification.md`. Do **not** apply a blanket `UPDATE ... WHERE role = 'manager'`: it cannot tell the old automatic grant from an owner's deliberate choice. Correct confirmed shops one at a time, by `shop_id`, after a backup and with the owner's approval. Whether managers should ever close the day is still a founder decision; there is no screen to grant it.
- **If a migration stops partway:** the migrator (`drizzle-orm` 0.45.4 `pg-core/dialect.js`, read in the installed source; `drizzle-kit migrate` 0.31.11 calls it; an induced failure is exercised in `tests/db/migration-recovery.test.ts` on a disposable database, not on a client host) runs every pending migration of one `migrate` run inside ONE transaction, so a failure rolls the whole batch back and leaves the database at the previous release's schema; `migrate` prints the error, exits non-zero and does not apply the grants, and `/api/health` says `pending`. Do not start the new app version. Read the error, fix the cause (disk space, a lock held by a leftover session, conflicting hand-made objects) and run `migrate` again; if you cannot, the database is still the old release's and the old image keeps working. The grants step is a separate second step: if it fails after the schema changed, the app cannot read its tables (health `database: down`); re-run `npm run db:grants`. Migrations already applied by an earlier run are never undone. Also note the migrator compares only against the NEWEST applied migration: never add a migration file older than the newest one already applied. Keep the pre-upgrade backup until the new version has run cleanly for a few days.
- **A genuine second-release upgrade is NOT VERIFIED.** No tagged release exists. The earliest commit with the `nexora_app` contract (`860e119`) already carries all 34 migrations, so there is no schema difference to upgrade across, and the only older release lacks the role contract. Future procedure once release N and N+1 both exist: (1) install N on a disposable stack and create synthetic transactions through the app; (2) `scripts/backup.sh`; (3) record a digest (row counts per table, party balances, stock, audit and ledger id hashes, sequences, migration count); (4) build N+1, run `migrate`, start the app, require health `ok`; (5) compare the digest (only intended additions may differ) and run the acceptance test `tests/acceptance/final-reconciliation.test.ts` against N+1; (6) rollback A: start N's image on the upgraded database and write one transaction (works only if every migration in between is additive); (7) rollback B: restore the backup into an empty database and compare the digest with step 3; (8) record which migrations were forward-fix only.

## 15. Go-live checklist (every box must be ticked by a named person)

Infrastructure and accounts (client-owned):
- [ ] Server identified and authorised in writing by the client; firewall allows only 80 and 443 inbound
- [ ] Domain owned by the client; DNS A record points at the server
- [ ] Publicly trusted HTTPS certificate issued (Caddy does this automatically once DNS is right); checked in a browser, not with `-k`
- [ ] New, client-specific PostgreSQL database; **new** owner and runtime passwords from the client's secret store (never any value from our staging, demo, rehearsal or the exposed historical Production password)
- [ ] Off-server encrypted backup destination chosen; backup passphrase stored in two offline places
- [ ] Client's own MSG91 account, DLT entity, sender ID and approved OTP template; one real sign-in code received on the owner's phone

Install and verification (run on the client server):
- [ ] `node scripts/client-preflight.mjs deploy/.env` prints PREFLIGHT OK
- [ ] build, `up -d db`, `migrate`, `up -d app`, `--profile proxy up -d proxy`; `https://<domain>/api/health` is `ok` with `migrations: current`, `config: ok`
- [ ] First administrator created at `/setup`; `SETUP_TOKEN` removed; `/setup` now answers "not found"
- [ ] Owner signed in by SMS and the owner approval PIN set at setup; cancelling a bill without it, or with a wrong one, is refused
- [ ] Runtime role check as in section 2 of the readiness gate: not superuser, owns nothing, cannot create tables, cannot update `audit_log` or `journals`
- [ ] First encrypted backup taken, copied off the server, and restored into an empty test database; row counts and balances match
- [ ] Restart test: reboot the server (or restart the stack) and confirm health returns without help

Business sign-off (client):
- [ ] Shop profile, GST settings, invoice prefixes and staff roles reviewed
- [ ] Opening stock, opening dues and opening cash entered and checked by the owner
- [ ] Accountant has approved **before** Business Accounts is switched on (permanent)
- [ ] Owner understands: Payments received is gross, refunds are shown separately; only the owner closes the day

Do not give real customers access until every box is ticked.

## Rehearsal status

See `docs/PRODUCTION_READINESS_GATE.md`, section "Client deployment rehearsal". Rehearsed in Prompt 3: PostgreSQL 18 stack, Caddy HTTPS with a local test certificate, crash recovery, compose backup into a persistent volume. Not rehearsed here: a public domain and real certificate, real SMS delivery, WhatsApp, a bare-metal (non-Docker) install, a Linux host (the rehearsal ran on Docker Desktop for Windows with Linux containers), and an upgrade between two releases that both carry the least-privilege role contract (the earlier release used a single `DATABASE_URL`; none exists yet). Treat the upgrade steps as rehearsed for the schema and data path only.

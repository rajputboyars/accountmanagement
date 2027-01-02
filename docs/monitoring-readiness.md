# Monitoring, alerting and operations readiness (dedicated client installation)

**Status: PARTIAL.** The minimum health, status, backup and disk checks exist and were exercised against a live local stack on 2026-12-28 with a local mock receiver. Nothing is connected to a real alert receiver or an external uptime service, and several failure types have no alert (section 2). Evidence below is from a disposable Docker Desktop stack (commit `ac465bc` plus the uncommitted one-message fix in `scripts/ops-check.sh`), **not** a real Linux host.

## 1. What was executed (local, synthetic, no real recipient)
`scripts/ops-check.sh` against the running rehearsal stack, alerts posted to a local mock receiver on `127.0.0.1:3099`:

| Scenario | Result |
|---|---|
| Healthy stack, fresh backup status | `OK`, exit 0, no post |
| Backup status `failed` | Alert text names the failure, exit 1, one POST (plain text, no secret) |
| Same failure again inside the interval | Exit 1, **no second post** (repeat suppression works) |
| Backup status `ok-local-only` | Alert: backups exist only on this server, exit 1, one POST |
| Backup 60 hours old (limit 30) | Alert with age, exit 1, one POST |
| Application container stopped | Alert "Health check is not ok: no answer from <url>", exit 1, one POST |
| Database container stopped, application up | Health is 503 `database: down`; alert shows that body and "Database is not answering.", exit 1, one POST |
| Low disk (threshold forced to 100 %) | **Not exercised**: Git Bash's `df` is unreadable, and the script deliberately skips the check on an unreadable `df`. Must be proven on the real host. |
| Application restarts and database restarts | Application recovered within about 3 s after the database came back, **without restarting the application** (health 503, then ok). |
| Secrets in alert text, logs, responses | None of the six generated secrets appeared in the application log, database log, install log or any HTTP response checked. |

Defect found and fixed during this run (`scripts/ops-check.sh`): when the application answered 503 (database down) the alert said "no answer from <url>", which is wrong and hides the cause. The script now keeps the 503 body (first 200 characters). Existing script tests pass (5/5).

## 2. Coverage: what alerts and what does not

| Failure | Detected by | Alert today? |
|---|---|---|
| Application down or unhealthy | `ops-check.sh` (health) and Docker `HEALTHCHECK` | Yes, only if `ops-check.sh` runs **off the app host's own failure domain** or the host stays up; a dead host sends nothing |
| Database unreachable | health `database: down`, `/api/ops/status` | Yes |
| Migration pending, unknown or ahead | health `migrations` | Yes (`ops-check.sh` requires `current`) |
| Migration failure during deploy | `deploy.sh` stops with `DEPLOY FAILED` and non-zero exit | At the operator's terminal only; not remote |
| Backup failed, stale or local-only | status file read by `ops-check.sh` | Yes |
| Disk nearly full | `ops-check.sh` (`DISK_MIN_FREE_PERCENT`) | Yes on Linux (not proven here) |
| Slow database (> 1 s), stuck reminder queue | `/api/ops/status` | Yes |
| Sign-in configuration invalid | health `config` | Yes |
| **Memory pressure, CPU, container restart loops** | nothing | **No** (Docker `restart: unless-stopped` hides a crash loop) |
| **Authentication anomalies** (many failed codes, lockouts) | log events only (`otp_delivery_failed`, `otp_provider_refused`) | **No alert**; rate limits exist and cap abuse |
| **Application error rate** | log events (`action_unexpected_error`) only | **No alert**, no error tracker |
| **Host or network down** | nothing on the host can report it | **No**: needs an external uptime checker |
| **Certificate expiry** | Caddy renews automatically | No alert if renewal fails |

## 3. Logs
- Structured JSON events; phone numbers are masked, sensitive keys are `[redacted]`, bearer tokens are replaced, free text is cut short (`src/server/log.ts`). Logging can never fail a request.
- Rotation: Docker `json-file` with `max-size 20m` and `max-file 5` (database) / `10` (application) in `deploy/docker-compose.client.yml`. Backups: retention 30 days, never fewer than 7 (`backup-retention.sh`). Host journald and `/var/lib/docker` growth are the client host's responsibility and were not verified.
- Checked here: no generated secret appears in application, database or install logs.

## 4. Client configuration required (nothing is connected yet)
1. A **free** alert receiver the client owns: an ntfy topic, a Slack/Discord/Teams incoming webhook, or the client's mail gateway, set as `ALERT_WEBHOOK_URL` in `deploy/.env.ops` (never committed). Named person who reads it.
2. A timer or cron entry running `scripts/ops-check.sh` every 5 to 15 minutes (`docs/client-deployment.md`).
3. An **external** uptime checker that calls `/api/health` from outside the server (a free tier is enough). Without it a dead host is silent.
4. `BACKUP_DIR`, `BACKUP_OFFSITE_DEST` and who holds the offline passphrase (`docs/backup-recovery.md`).
5. Founder decision before any paid error tracker or uptime plan (none is approved).

## 5. Incident response
Use `docs/operations-runbook.md` section 4 (ordered steps, write down times and actions) and section 5 (restore drill). Quick triage order: health JSON, `scripts/deploy.sh status`, `docker compose ps`, last backup status, disk, then logs. Application rollback is `scripts/deploy.sh rollback` (the database is not reverted); database rollback is a restore into a new empty database (`docs/client-deployment.md` section 9).

## 6. Status
| Item | Status |
|---|---|
| Health, status and backup checks exist and fire (local) | PASS (local only) |
| Alert formatting and repeat suppression with a mock receiver | PASS (local only) |
| Low-disk alert on Linux | NOT RUN (needs the real host) |
| Real alert receiver and external uptime checker | BLOCKED (client choice, no paid service approved) |
| Memory, restart-loop, auth-anomaly and error-rate alerts | NOT IMPLEMENTED (documented gap M-1 to M-4 in the defect register) |
| Incident drill with a named person | NOT RUN |

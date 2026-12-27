# Nexora operations runbook (client production)

For the person who runs a client installation. Commands assume the Compose install (`docs/client-deployment.md`); replace `nexora-<client>` with the project name. Nothing here needs a paid service.

## 1. Demo monitoring is not client monitoring
| | Public demo (Netlify) | Client production |
| --- | --- | --- |
| Purpose | Show the product with synthetic data | Run one real shop's money and stock |
| Data | Synthetic, may be reset; never copied to a client | Real; the database is the only copy, backed up and restore-tested |
| Health | `/api/health` ok; `config` ok in demo mode | Same endpoint, plus `/api/ops/status` and `scripts/ops-check.sh` |
| Alerts | Founder's own checking; no on-call | Alerts reach a named person (`ALERT_WEBHOOK_URL` or the uptime checker) |
| Backups | None (no real data) | Daily encrypted, verified, off-server, with restore drills |
| SMS / WhatsApp | Never real (demo sender, no WhatsApp) | Client's MSG91 and optional WhatsApp |
Never use the demo's health or uptime as evidence for a client install, and never point a client monitor at the demo.

## 2. Monitoring that exists
- **Public health:** `GET /api/health` returns 200 `{"status":"ok","database":"ok","migrations":"current","config":"ok","version":...}` or 503 with the failing part. Wire any free uptime checker to it (alert on non-200 or a body without `"status":"ok"`).
- **Detailed status:** `GET /api/ops/status` with `Authorization: Bearer $CRON_SECRET`: database latency, reminder queue (waiting, oldest wait, stuck, failed), sign-in settings valid, which integrations are on. `status: "attention"` lists plain-language problems. Counts only; no phone numbers or customer data.
- **Scheduled check:** `scripts/ops-check.sh` (cron every 10 min) covers health, detailed status, last backup result and age, and disk space; exits non-zero and prints reasons; optionally POSTs one text message to `ALERT_WEBHOOK_URL` (at most once an hour per ongoing problem).
- **Logs:** JSON lines on stdout (`docker compose -p nexora-<client> logs -f --since 1h app`). Fields: `level`, `event`, `at`, `build`, plus flat facts. Errors carry a `digest` (shown to the user on the error page) and a `requestId` (also in the Caddy log). Search by either. Secrets, phone numbers (masked), customer names and amounts are not logged. Alert on `"level":"error"` lines if you have a log shipper; events to watch: `request_error`, `action_unexpected_error`, `otp_delivery_failed`, `otp_provider_refused`, `health_db_down`, `db_idle_client_error`, and `shutdown_forced` (a stop had to cut a request that outlasted `SHUTDOWN_TIMEOUT_MS`; look at what was running).
- **Application audit trail:** every money, stock and permission change writes an append-only audit row (owner can view in the app). Use it to answer "who changed what".

## 3. Routine checks
| When | Check | How |
| --- | --- | --- |
| Daily (automatic) | Backup ran and verified | `last-backup.status` first word `ok-...`; `ops-check.sh` alerts if failed or older than 30 h |
| Daily (owner) | Day close done, cash difference explained | In the app |
| Weekly | Off-server copy present and recent; disk below 85% | Look at the destination; `df -h` |
| Weekly | **Restore drill** into a scratch database | `RESTORE_DRILL=1` backup run or `scripts/restore-drill.sh`; record the result and date |
| Monthly | Pending OS and image updates (section 6) | Apply in a quiet hour after a backup |
| Quarterly | Rotate scheduler and backup passphrase custody check; review staff list and permissions | In the app and password manager |
| After every deploy | `node scripts/smoke-test.mjs https://<domain>` | Must print SMOKE TEST PASSED |

## 4. Incidents (act in this order; write down times and actions)
1. **Confirm:** `curl -s https://<domain>/api/health`; `scripts/deploy.sh status`; `docker compose -p nexora-<client> ps`.
2. **App down or restarting:** `logs --tail 100 app`. A refused start prints the names of bad variables, never values: fix `deploy/.env`, `up -d app`. Container crashes restart automatically; repeated restarts mean a configuration or database problem.
3. **`database: down`:** `ps db`, `logs --tail 100 db`, disk space (`df -h`; a full disk stops PostgreSQL). Free space (old backups in the volume are pruned by retention; never delete database files), then `up -d db`.
4. **`migrations: pending` / `unknown`:** the code and database differ. After an upgrade run `--profile ops run --rm migrate`. `ahead` after a rollback is expected.
5. **`config: invalid`:** a sign-in or demo-data setting is wrong for production (for example the SMS provider or a demo shop in the database). Fix the setting; never switch the install to demo mode.
6. **Sign-in codes not arriving:** `logs app | grep otp_`; check the MSG91 balance, DLT template and sender id. The app does not resend automatically (to avoid double charges); users can request a new code.
7. **Reminders not sending:** `/api/ops/status` shows the queue. "Waited N minutes" means the scheduler is not calling `/api/jobs/whatsapp`. "Interrupted mid-send" messages are marked failed and never resent (outcome unknown): check with the customer before resending.
8. **Data wrong or lost:** stop writes (stop the app), take a backup of the current state first, then follow `docs/backup-recovery.md` (restore into a new empty database, re-apply grants, verify counts and balances with `scripts/verify-restore.sql`, then switch). Everything entered after the backup is lost: tell the owner the cut-off time.
9. **Suspected credential exposure:** treat as an incident: rotate the exposed secret (new `.env` value, `up -d app`; rotating `OTP_PEPPER` signs everyone out, rotating the backup passphrase means keeping the old one for old backups), review the audit trail and logs, tell the owner.
10. **"Too many incorrect setup tokens" on first setup:** wrong setup tokens are limited per address (5 in 15 minutes) and per server (60 an hour). Wait, then enter the token exactly as in `deploy/.env`; a correct token is never blocked by earlier correct attempts. Do not raise limits: remove `SETUP_TOKEN` once the owner exists.
11. **After any incident:** run the smoke test, write a short note (what, when, cause, fix, prevention).

**Recovery targets (honest):** application restart: minutes. Restore from backup: tens of minutes for a single-shop database; loss up to the age of the last backup (24 h with the daily schedule). There is no replication or point-in-time recovery; increase backup frequency if the client needs less loss.

## 5. Backup verification and restore drills
Every backup run restores into a scratch database and compares counts before it is called `ok` (`scripts/verify-backup.sh`); the status file and exit code say so. A weekly drill additionally restores the newest off-server copy on a different machine with the offline passphrase, proving the passphrase and the copy are usable. Procedure and evidence: `docs/backup-recovery.md`.

## 6. Maintenance
- **Security updates (OS, Docker, Caddy):** monthly, or at once for a critical advisory. Take a backup, `apt upgrade` (or the distribution's equivalent), reboot in a quiet hour, run the smoke test. Compose services restart by policy.
- **Application releases:** `scripts/deploy.sh upgrade` (section 9 of `docs/client-deployment.md`). Read the release notes for migrations that change existing data. Keep the pre-upgrade backup several days.
- **Dependency updates (vendor side):** run `npm audit` and `npm outdated` on the release branch, update, then lint, typecheck, the full test suite on PostgreSQL 16 and 18 and the build; ship as a normal release. Clients do not run `npm` on the server.
- **PostgreSQL minor updates:** pull the new image tag, `up -d db` (about a minute of downtime), smoke test. **Major upgrades (16 to 18):** rehearsed as a fresh install and tested suite on both; for an existing client use dump and restore into a new 18 volume (never in-place): back up, create a new stack on 18, restore, verify, switch the domain, keep the old stack for a week.
- **Certificates:** Caddy renews automatically; the smoke test over the real domain proves the certificate works. Keep ports 80 and 443 open.
- **Secrets:** rotate on staff change or suspicion (section 4.9).
- **Growth:** check database volume and backup volume sizes monthly; add disk before 85%.

## 7. Contacts and ownership (fill in at handover)
Vendor support contact: ______ · Client administrator: ______ · Who receives alerts: ______ · Who holds the backup passphrase (and the offline copy): ______ · Hosting provider support: ______

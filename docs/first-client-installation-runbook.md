# First-client installation runbook, infrastructure checklist and acceptance checklist

**Status: PARTIAL.** Every command below was run on 2026-12-28 against commit `ac465bc` on a disposable Docker Desktop stack (Linux containers on Windows) with generated synthetic secrets. That proves the scripts and images behave as described. It does **not** prove a real Linux host: systemd, a public certificate, a second machine, host file permissions and host log rotation are listed in section 6 as still required. Nothing here authorises a deployment (decision D4 is OPEN) and no paid infrastructure is approved (D11 OPEN).

## 1. Client infrastructure requirements (what must exist before the install day)
| # | Requirement | Why | Verified how |
|---|---|---|---|
| 1 | Linux server (Ubuntu or Debian LTS), 2 vCPU, 4 GB RAM, 40 GB disk, root or sudo | Docker host | `scripts/host-preflight.sh <domain>` must print `HOST PREFLIGHT OK` (it printed the correct FAILs on a machine without Docker: run on the real host) |
| 2 | Docker Engine and Compose v2, `curl`, `node` 22, `sha256sum`, `bash` | the scripts | same preflight |
| 3 | systemd (otherwise cron for the backup timer) | `deploy/nexora-backup.*` | preflight line `systemd` |
| 4 | Domain with an A record to the server, ports 80 and 443 open | Caddy certificate | preflight line `dns-resolves`; HTTPS smoke test |
| 5 | Client's MSG91 account, DLT template and sender | sign-in codes | `docs/integration-readiness.md` section 3 |
| 6 | Off-server backup destination and a named holder of the offline passphrase | recovery after host loss | `scripts/backup-offsite-sync.sh` proof |
| 7 | Alert receiver and an external uptime checker | `docs/monitoring-readiness.md` section 4 | triggered once on purpose |
| 8 | Dedicated database and compose project per client | isolation | `COMPOSE_PROJECT_NAME` unique; no shared volume |

## 2. Installation procedure (commands as rehearsed)
Run on the client's server as a non-root user in the `docker` group, in the release checkout.

1. Check out the release tag; **fresh secrets only** (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` per value; never reuse a historical value).
2. `cp deploy/env.client.example deploy/.env && chmod 600 deploy/.env`; fill every `CHANGE_ME`, `COMPOSE_PROJECT_NAME=nexora-<client>`, `NEXORA_VERSION=<tag>`, `NEXORA_DOMAIN`, `BACKUP_PASSPHRASE_HOST_FILE` (a `chmod 600` file with an offline copy).
3. `node scripts/client-preflight.mjs deploy/.env` must print `PREFLIGHT OK (names and rules only checked; values never printed)`.
4. `scripts/deploy.sh install --env deploy/.env`. Pass: preflight, both images build (`nexora:<tag>` runtime, `nexora-migrate:<tag>`), migrations apply (35 at this commit) and grants verify, then `SMOKE TEST PASSED (10 checks)` and `INSTALL OK`.
5. HTTPS: `docker compose -p <project> -f deploy/docker-compose.client.yml --env-file deploy/.env --profile proxy up -d proxy`, then `SMOKE_INSECURE=0 SETUP_EXPECT=open node scripts/smoke-test.mjs https://<domain>` (not rehearsed: needs a real domain).
6. `/setup` with `SETUP_TOKEN`; the owner chooses the approval PIN (setup is refused without one; D2); remove `SETUP_TOKEN` from `deploy/.env`; restart the app; confirm `SETUP_EXPECT=closed`.
7. Backups and monitoring: `docs/client-deployment.md` section 7 and `docs/monitoring-readiness.md`.

## 3. Rehearsal evidence (2026-12-28, disposable stack, project `nexora-reh`)
| Check | Result |
|---|---|
| Missing env file | `deploy.sh install` stops with a message, exit 2 |
| Placeholder password, console SMS, `APP_ENV=demo`, missing passphrase file, localhost domain | `client-preflight.mjs` prints each rule that failed, exit 1; production mode never falls back to a development default |
| Install | exit 0; 10-check smoke test passed; `status` shows `running: rehearsal-r1` |
| Runtime container | user `node` (uid 1000); no `drizzle-kit`, `typescript` or `tsx` in the image; no `DATABASE_MIGRATION_URL` in its environment; `APP_ENV=production` |
| Secrets | six generated secrets searched in application log, database log, install log and HTTP responses (`/api/health`, `/login`, `/`, `/setup`): none found |
| Database stopped, then started | health 503 `database: down`, then ok about 3 s after the start, application container **not** restarted |
| Application `docker stop` | exit 0 in 1 s; `shutdown_started`, `database_pool_closed`, `shutdown_complete` (forced: false); restart healthy |
| Broken release (`upgrade` with a wrong application database password) | a verified backup was taken first (`ok-local-only`); migration ran; the new container never became healthy; `DEPLOY FAILED`, exit 1, message names `scripts/deploy.sh rollback` |
| `rollback` | exit 0; running version back to the previous one; migrations `current`; database not reverted (as documented) |
| Restore into the same server's PostgreSQL from the encrypted backup of a representative database, then a second application container on it | restore ok, grants applied, `RESTORE CHECK PASSED`, 10-check smoke test passed with setup **closed** (the application saw the restored shop); original database untouched |
| systemd unit and timer files | `systemd-analyze verify` (systemd 257 in a Debian container) found no syntax error; timer `*-*-* 02:30:00`; only warnings: executable bit from the Windows mount and no Docker binary in that container. Not run as a service. |

## 4. Observations (not hidden)
- **A failed upgrade leaves the new, unhealthy container as the running application** (the old one was replaced). The script is loud and tells the operator to roll back, but until `rollback` runs the shop is unavailable. Schedule upgrades outside trading hours; an automatic rollback is not implemented (defect register L-2).
- The runtime container's `/app` is writable by `node` (no read-only root filesystem): low risk, hardening option (L-3).
- `client-preflight.mjs` does not check the mode of `deploy/.env` or of the passphrase file; the docs say `chmod 600` (L-4).
- `deploy.sh` messages: the migration failure message said each migration ran in its own transaction; corrected to "all pending migrations of one run share a single transaction" (verified in the drizzle sources).

## 5. What can be automated and what needs an operator or approval
| Step | Automated | Needs a person |
|---|---|---|
| Preflight, build, migrate, grants, smoke test, backup before upgrade | `deploy.sh` | the operator starts it and reads the result |
| Secret generation | one-line command | the client's holder keeps the passphrase offline |
| Certificate | Caddy | DNS record, open ports |
| First owner and PIN | form | the **owner** chooses the PIN; nobody else sees it |
| Rollback | `deploy.sh rollback` | decision to roll back; database restore only on the founder's decision |
| Production authorisation | none | **D4**, per client and release tag |

## 6. Still required on the real host (cannot be done on this machine)
`host-preflight.sh` on the server; HTTPS with a public certificate; the systemd timer and `ExecStartPost` actually run (`systemctl list-timers`, `journalctl -u nexora-backup`); reboot persistence; file modes of `deploy/.env` and the passphrase; host log and disk behaviour; off-server copy over ssh; an upgrade between two tagged releases (none exists yet).

## 7. Installation acceptance checklist (tick on the client's server; every box is open until then)
- [ ] `HOST PREFLIGHT OK` and `PREFLIGHT OK` recorded with date and operator
- [ ] `INSTALL OK`, `SMOKE TEST PASSED (10 checks)` over **HTTPS** with a trusted certificate
- [ ] Runtime container runs as `node`; `docker exec <app> env` shows no owner database URL
- [ ] `/setup` closed after the owner is created; `SETUP_TOKEN` removed; owner PIN chosen by the owner
- [ ] One real SMS sign-in by the owner's own number (needs the client's MSG91 account)
- [ ] Cancelling a test bill asks for the PIN and refuses a wrong one
- [ ] Backup cycle ran from the timer; status `ok` (not `ok-local-only`); off-server copy verified; restore drill done in front of the client
- [ ] `ops-check.sh` timer running; one alert delivered to the client's receiver; external uptime checker alerts
- [ ] Application stop/start and database stop/start recover without manual repair
- [ ] Handover walk-through signed by the client (`docs/client-handover.md`)
- [ ] D4 authorisation recorded for the exact release tag

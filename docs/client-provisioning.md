# Provisioning a new client installation

One client = one isolated installation: its own server (or at least its own Compose project), database, secrets, domain and backups. **Nothing is shared with the public demo or with any other client**, and nothing client-specific is committed to Git. The demo (`nexora-business-demo.netlify.app`) is a separate Netlify deployment with `APP_ENV=demo`; provisioning a client never touches it, and a client install can never be started in demo mode (the preflight, the startup check and `/api/health` all refuse it).

## 0. What is mandatory, optional and deferred
| | Items |
| --- | --- |
| **Mandatory before the client uses it** | Dedicated server or Compose project and **dedicated database** (never shared with another client or the demo); domain with DNS and a public certificate; all secrets generated fresh and kept out of Git; owner account created through `/setup` with the one-time `SETUP_TOKEN` (then removed); sign-in by SMS working (the client's MSG91 account, DLT template and sender id); **owner approval PIN chosen by the owner at first-run setup (the setup form refuses to continue without it)**; business configuration (shop details, GST, invoice series, financial year, staff and roles); encrypted daily backup **with an off-server copy** and one restore drill recorded; `scripts/ops-check.sh` scheduled with an alert receiver; smoke test passed over the real domain; handover checklist signed. |
| **Mandatory only if the client chooses it** | Business Accounts (needs the accountant's written sign-off first; it cannot be switched off); data migration (below). |
| **Optional integrations** | WhatsApp reminders (Meta approval, token, template; leave empty until approved); managed PostgreSQL instead of the bundled one; ssh or mounted-bucket backup destinations (a second machine or a mounted folder is the minimum). |
| **Deferred (not in the first release; do not promise)** | Payment-provider webhooks (online payment capture); automatic OTP re-send; database replication and point-in-time recovery; any other feature recorded as O2 (deferred) in `docs/PRODUCTION_READINESS_GATE.md`. |

**Optional data migration.** Opening products, prices, stock and dues go through the app's import screens (owner only, previewed before commit) or a reviewed one-off script run by the client's administrator against the client's own database. Never copy the demo's data; never use real client data in the demo; check opening stock, dues and cash against the client's own books before go-live.

**Before the first real client:** go-live is gated by `docs/FINAL_CLIENT_READINESS_REPORT.md` (milestone "ready for client onboarding"), the real-host rehearsal in `docs/linux-host-rehearsal-plan.md`, the accountant review in `docs/accountant-review-package.md` and the founder decisions in `docs/founder-decision-register.md`. Run `scripts/host-preflight.sh <domain>` on the server first.

## 1. What the client (or you, on their behalf) must provide
| Item | Notes |
| --- | --- |
| Linux server, 2 vCPU / 4 GB RAM / 40 GB disk minimum | Docker Engine + Compose v2, `curl`, `node` 22 (for the preflight and smoke scripts), `gpg` is inside the backup image. Ports 80 and 443 open. |
| Domain and DNS | An A record for the client's hostname pointing at the server **before** first HTTPS start. Caddy obtains the certificate itself. |
| PostgreSQL | The bundled `db` container (PostgreSQL 16, or 18 with `NEXORA_PG_IMAGE`), or the client's own managed PostgreSQL 16 or 18 (then skip `db`, create two roles as in `db/docker/init/01-app-role.sh`, and set the connection strings in `.env`). |
| MSG91 account | Auth key, DLT-approved OTP template id and sender id (client's own account and DLT registration). |
| Off-server backup destination | A second machine or storage the client controls, plus who holds the backup passphrase offline. |
| WhatsApp (optional) | Meta Business account, approved template, token, phone number id, app secret, verify token. Leave empty until approved. |
| Alert receiver (optional, free) | An ntfy topic, chat webhook or mail gateway for `scripts/ops-check.sh`. |

## 2. Secrets (never in Git, never in chat, never in `NEXT_PUBLIC_*`)
Generate each with `npm run secret` (or `openssl rand -hex 32`; never `-base64`, see client-deployment.md section 3); every value must differ: `POSTGRES_PASSWORD`, `NEXORA_APP_PASSWORD`, `OTP_PEPPER`, `CRON_SECRET`, `SETUP_TOKEN`, the backup passphrase (a file, `chmod 600`, with an offline copy) and the client's MSG91 and WhatsApp credentials. They live only in `deploy/.env` on the client's server (`chmod 600`; git-ignored) and in the client's password manager. The app container receives only the restricted `nexora_app` connection; the owner connection exists only inside the one-shot `migrate` and `backup` containers.

## 3. Install, step by step
```bash
git clone <release source> nexora && cd nexora && git checkout <release-tag>
cp deploy/env.client.example deploy/.env && chmod 600 deploy/.env
#   edit deploy/.env: every CHANGE_ME, COMPOSE_PROJECT_NAME=nexora-<client>, NEXORA_VERSION=<release-tag>, NEXORA_DOMAIN
scripts/deploy.sh install --env deploy/.env          # preflight, build, db, migrate, start, smoke test
docker compose -p nexora-<client> -f deploy/docker-compose.client.yml --env-file deploy/.env --profile proxy up -d proxy   # HTTPS
SMOKE_INSECURE=0 SETUP_EXPECT=open node scripts/smoke-test.mjs https://<domain>   # through the real domain
```
Then: open `https://<domain>/setup`, create the owner with `SETUP_TOKEN`, **remove `SETUP_TOKEN` from `.env` and restart the app**, sign in by SMS. The owner chose the approval PIN on the setup form (4 to 6 digits, not 1234 or 1111, typed twice; the owner should be present and keep it private). After the first sign-in the owner may change it in Settings (within 10 minutes of a fresh sign-in no old PIN is needed; later the current PIN is). A forgotten PIN: sign in again by SMS and reset it within that window. Re-run the smoke test (now without `SETUP_EXPECT=open`; it must report setup closed).

## 4. Turn on operations (same day)
1. Schedule the backup: `deploy/nexora-backup.timer` (systemd) or a cron line running the compose `backup` service daily; set the off-server destination (`docs/backup-recovery.md`).
2. Schedule `scripts/ops-check.sh` every 10 minutes (`deploy/.env.ops` holds `NEXORA_URL`, `CRON_SECRET`, `BACKUP_DIR`, optional `ALERT_WEBHOOK_URL`).
3. If WhatsApp is used: call `POST /api/jobs/whatsapp` every minute with the bearer `CRON_SECRET`.
4. Run one restore drill (`scripts/restore-drill.sh`) and record the date.
5. Complete `docs/client-handover.md`.

## 5. Isolation rules
- Separate `COMPOSE_PROJECT_NAME`, env file, database volume, backup volume, passphrase and domain per client. Never point two clients at one database.
- The seed data and demo switches (`DEMO_MODE`, `DEMO_SEED`, `SEED_ALLOW`) are refused on a client install; the demo's data is never copied to a client.
- Client data migration (optional) goes through the app's import screens or a reviewed one-off script run by the client's administrator against the client's database only.

## 6. Client acceptance, handover and support
1. **Acceptance:** the client owner and the installer walk `docs/client-handover.md` together on the live system: sign-in by SMS, one bill, one receipt, one purchase, a day close by the owner, a cancelled bill with its refund, a backup and a restore drill, an alert test. The client signs the checklist; a failed item blocks go-live, it is not waived.
2. **Support responsibilities:** vendor: installs, upgrades with a verified pre-upgrade backup, helps restore on request, answers incidents using `docs/operations-runbook.md`; the vendor does **not** hold the client's backup passphrase or off-server credentials. Client: owns the server and domain, the off-server destination, the offline passphrase copy, staff changes, and checks `last-backup.status` weekly. Fill in the contacts in section 7 of the runbook at handover.
3. **No paid infrastructure and no real client deployment** happen without the founder's explicit approval (decision D11 in `docs/founder-decision-register.md`).

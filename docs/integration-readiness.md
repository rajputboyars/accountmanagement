# External integrations: first-client readiness audit

**Status: OPEN for every item that needs a client account.** Read from the code and documents at commit `ac465bc` (2026-12-28). **Nothing here was tested against a real MSG91, Meta/WhatsApp or alert-receiver account, no real message was sent, no credential was used, and no paid service was touched.** "Verified" below means read in code or covered by a named automated test with a mock; it never means real delivery. Related: `docs/client-deployment.md` (sections 8 and 11), `docs/operations-runbook.md`, `docs/client-provisioning.md`.

## 1. Integration readiness matrix

| Integration | What exists (code) | Verified how | Missing before first client | Status |
|---|---|---|---|---|
| **SMS sign-in codes (MSG91)** | `Msg91OtpSender` calls the MSG91 Flow API with an approved template; 10 s timeout; a refusal or network error becomes a generic "couldn't be sent" message; code, key and template never logged (masked number and HTTP status only). Client preflight refuses `console` and `demo` providers. | Mock `fetch` tests: `tests/unit/msg91-safety.test.ts`, `tests/identity/otp.test.ts`; code read | A real MSG91 account, DLT entity, sender ID and approved OTP template; one real delivery check by the client's owner. | **CLIENT ACCOUNT / DLT APPROVAL REQUIRED** |
| **SMS delivery status** | None. Success means MSG91 accepted the request, not that the phone received it. No delivery-report webhook. | Code read | Decide whether the client needs delivery reports; today the only signal is a user saying the code did not arrive. | Gap (documented) |
| **WhatsApp dues reminders** | Optional. Off unless `WHATSAPP_PROVIDER=meta`; otherwise the product offers manual copy/open sharing. Outbox with one reminder per customer per day, consent re-check before sending, retries with backoff up to 5 attempts for temporary failures (network, 429, 5xx), permanent failures alert staff who manage customers. Delivered/read come only from the signed webhook. | Code read; reminder tests in `tests/` | A Meta Business account, a WhatsApp phone number, an approved message template, the app secret and tokens, and a public HTTPS webhook. Not needed for go-live (manual sharing works). | Optional, **CLIENT ACCOUNT REQUIRED** if wanted |
| **WhatsApp webhook** | GET answers Meta's subscription check using `WHATSAPP_VERIFY_TOKEN`; POST requires a valid `X-Hub-Signature-256` HMAC over the raw body with `WHATSAPP_APP_SECRET`; body size bounded; only existing outbox messages can be updated. | Code read; signature verification reused by tests | Real Meta subscription and a signed live callback. | Not exercised live |
| **Scheduler / reminder worker** | `/api/jobs/whatsapp` protected by `CRON_SECRET` (constant-time compare). Something must call it on a schedule. | Code read | A cron or timer entry on the client host that calls it (only if WhatsApp is on). | Operational |
| **Health monitoring** | `/api/health` reports database, migrations, config and version; `scripts/ops-check.sh` adds backup age and result, disk free %, and `/api/ops/status` (reminder queue, database latency). | Code read; `tests/unit/backup-ops-scripts.test.ts` (alert paths) | An external uptime checker and a real alert receiver (see 2.4). | **ALERT RECEIVER REQUIRED** |
| **Error reporting** | Structured JSON logs to stdout with secret masking; unhandled request errors logged via `src/instrumentation.ts`. **No external error tracker is installed.** | `tests/unit/log.test.ts`; `package.json` has no tracker | Decide: log shipping or a tracker (a new dependency needs approval). Until then, errors are found by reading logs. | Gap (documented) |
| **Backup failure alerts** | Backup cycle writes `last-backup.status`; `ops-check.sh` alerts on `failed`, `ok-local-only` (unless accepted), a missing file and an old status (default 30 h). | Tests above; not rehearsed on a real host | A scheduled run on the host and an alert receiver. | Operational |
| **Disk and resource monitoring** | Disk free % only (default alert under 15% free). **No CPU, memory, container-restart or database-size check.** | Code read | Decide if more is needed; the runbook says to watch disk and the database volume. | Partial |
| **Client isolation** | Per client: own `COMPOSE_PROJECT_NAME`, env file, database and backup volumes, passphrase, domain; preflight refuses demo switches and a non-production `APP_ENV`. | Docs and `scripts/client-preflight.mjs` read; compose file read | A fresh client environment built and checked (`docs/linux-host-rehearsal-plan.md`). | Designed, not rehearsed on a host |

## 2. Findings from the audit (internal, unverified by a third party)

### 2.1 SMS
- **Delivery and retries:** one attempt, 10-second timeout, no automatic retry or resend. This is deliberate (avoids double charges, per the runbook): the user requests a new code.
- **Limits:** 30 s between requests per number; 5 requests per number per hour; 20 per caller address per hour; 300 per hour for the whole install; 5 wrong tries per code; codes live 5 minutes. Stored only as keyed hashes. Responses do not reveal whether a number is registered.
- **Cost bound:** the 300/hour install cap limits SMS spend to at most about 7,200 messages a day on the client's account.
- **Availability risk (not a defect, note for the security tester):** because the install-wide cap is shared, an attacker with many source addresses could exhaust it and stop new sign-ins for up to the window; signed-in sessions continue (staff 12 h, owner 30 days). Monitoring should alert on sign-in failures.
- **Provider endpoint is fixed in code** (`control.msg91.com`). There is no environment setting to point a deployed install at a mock or sandbox SMS server; the mock tests inject `fetch`. A safe end-to-end rehearsal therefore uses either the test sender on a **non-client** install or the client's real account with their approval (see 4).
- **DLT/sender:** the application sends only the template id, the number (prefixed 91) and the code variable. The sender ID (header) is attached to the template inside the MSG91 account. If the template variable is not named `otp`, set `MSG91_OTP_VARIABLE`.
- **Logging:** failures log the provider name, HTTP status and a masked number, never the key, template, code or provider text.

### 2.2 WhatsApp
- **Status:** implemented as an optional outbox; off by default. First client can go live without it.
- **Provider setup if wanted:** `WHATSAPP_PROVIDER=meta`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_TEMPLATE_NAME` (an approved template with one body variable; required for business-initiated messages outside the 24-hour window), language settings, API version (default `v21.0`, hard-coded Graph host).
- **Meaning of status:** "sent" means Meta accepted the message. Delivered/read arrive only from the signed webhook. The consent flag is checked at queue time and again at send time.
- **Failure handling:** temporary failures retry with backoff (max 5); permanent failures stop and raise an in-app alert.

### 2.3 Isolation
- Nothing is shared between clients by design: separate project, env file, database, volumes, passphrase and domain. Never point two clients at one database. Generate each client's `OTP_PEPPER`, `CRON_SECRET`, `SETUP_TOKEN` and database passwords fresh (`openssl rand -hex 32`); never reuse another client's or the demo's.
- Running several clients on one server is **not rehearsed**; the supported default is one server per client. If ever shared, each needs its own `NEXORA_APP_PORT`, project name and proxy host rules.

### 2.4 Monitoring gaps to decide
1. No alert receiver exists yet. `ALERT_WEBHOOK_URL` accepts a free receiver (ntfy topic, Slack/Teams/Discord incoming webhook, client mail gateway).
2. `ops-check.sh` runs on the host: if the host or its scheduler dies, nothing alerts. Pair it with an **external uptime checker** that calls `/api/health` from outside.
3. No error tracker, no CPU/memory/container-restart/database-size checks.
4. SMS delivery has no signal other than user reports and the `otp_` log lines.

## 3. Client prerequisites

| # | What the client provides | Who | Needed for |
|---|---|---|---|
| P1 | MSG91 account with an auth key (client-owned, balance topped up) | Client | SMS sign-in (mandatory) |
| P2 | DLT registration: entity, sender ID (header), approved OTP template with one variable for the code | Client, with their telecom operator portal | SMS sign-in (mandatory); takes days |
| P3 | The owner's real mobile number for the go-live delivery check | Client owner | Go-live check |
| P4 | A domain and DNS control; ports 80/443 open | Client / installer | HTTPS |
| P5 | An alert destination (a mobile app topic, chat webhook or mail gateway) and a named person who reads it | Client | Monitoring |
| P6 | An external uptime checker account (free tier is enough) | Client or installer | Monitoring |
| P7 | Off-server backup destination and a named holder of the offline passphrase copy | Client | Backups |
| P8 | Meta Business account, WhatsApp number, approved template, app secret, tokens, public webhook | Client | WhatsApp (optional, deferred is fine) |
| P9 | A decision on log retention or shipping, and whether an error tracker is wanted | Client and founder | Error reporting |

No client credential is ever sent to the developers: the client or their administrator enters values directly into the client's own `deploy/.env`.

## 4. Configuration checklist (names only; never paste values into chat or Git)

Per client `deploy/.env` (copy of `deploy/env.client.example`, mode 600, outside Git):
- [ ] `COMPOSE_PROJECT_NAME=nexora-<client>`; `NEXORA_VERSION=<release tag>`; `NEXORA_DOMAIN=<client domain>`
- [ ] `POSTGRES_PASSWORD`, `NEXORA_APP_PASSWORD`: unique, strong, freshly generated
- [ ] `OTP_PEPPER`, `CRON_SECRET` (32+ characters), `SETUP_TOKEN`: unique per client; remove `SETUP_TOKEN` after setup
- [ ] `SMS_PROVIDER=msg91`, `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID`, `MSG91_OTP_VARIABLE` if not `otp`
- [ ] `WHATSAPP_*` left empty unless P8 is complete (empty means manual sharing only)
- [ ] `TRUSTED_PROXY_HOPS` (1 behind the bundled proxy; 2 with a CDN) or `CLIENT_IP_HEADER`
- [ ] No `DEMO_MODE`, `DEMO_SEED`, `SEED_ALLOW`; `APP_ENV` is fixed to production by Compose
- [ ] `node scripts/client-preflight.mjs deploy/.env` prints `PREFLIGHT OK`
- [ ] `deploy/.env.ops` (mode 600): `NEXORA_URL`, `CRON_SECRET`, `BACKUP_DIR`, `BACKUP_OFFSITE_DEST`, `ALERT_WEBHOOK_URL`, optional `DISK_MIN_FREE_PERCENT`, `BACKUP_MAX_AGE_HOURS`
- [ ] `/api/health` returns `status ok`, `database ok`, `migrations current`, `config ok`
- [ ] Alert receiver, uptime checker and the host timer exist and have been triggered once on purpose

## 5. Safe test procedures

Rules for all of them: synthetic data; a throwaway or non-client installation; never a client's number or account without their approval; no real message sent unless a named client person approves in writing and is the recipient; generate fresh secrets; never print them.

1. **Config validation (no network, safe):** run `node scripts/client-preflight.mjs` on a rehearsal env file. Expected: placeholders, `console`, `demo`, demo switches and short secrets are refused; `PREFLIGHT OK` only when valid.
2. **SMS code path with mocks (safe):** `npx vitest run tests/unit/msg91-safety.test.ts tests/identity/otp.test.ts`. Covers provider refusal, network failure and timeout, masked logging, limits and expiry. Mock only; proves no delivery.
3. **Sign-in flow on a local rehearsal install (safe):** use the development test sender (non-production install only) to prove sign-in, cooldown, hourly caps and lockout; the client install itself refuses test senders.
4. **WhatsApp webhook with a locally generated secret (safe):** on a rehearsal install set a **fresh random** `WHATSAPP_APP_SECRET` and `WHATSAPP_VERIFY_TOKEN`; call GET with the right and wrong verify token; POST a payload signed with the same secret (HMAC-SHA256 of the raw body, header `X-Hub-Signature-256: sha256=<hex>`), then a tampered body, a wrong signature, no signature and an oversized body. Expected: only the correctly signed request is accepted; others are refused; nothing outside the outbox changes. No Meta account needed.
5. **Alert path with a free receiver you own (safe):** point `ALERT_WEBHOOK_URL` at a topic or channel you control; stop the app container, then restore it; expect one plain alert within the minimum interval and a silent recovery. Repeat for a stale `last-backup.status` (use a copy, not the live file).
6. **Backup failure alert (safe):** on a rehearsal install, make the backup fail (wrong passphrase file mode) and confirm `failed` status and an alert (`docs/backup-recovery.md`).
7. **Real SMS delivery (needs approval):** only with the client's own MSG91 account and approved DLT template, one message to the **owner's own** number, sent by the owner during the go-live check. Record pass or fail and the time; do not copy the code or the key anywhere.
8. **Real WhatsApp (needs approval, optional):** only after P8, to a number the client controls, using the approved template; verify one sent, one delivered and one failed callback.
9. **Isolation check (safe):** with two rehearsal projects on a disposable host, confirm distinct containers, volumes, ports and databases, and that one project's `.env` values do not appear in the other's `docker inspect` output.

## 6. Failure and recovery procedures

| Symptom | Likely cause | Check | Recovery |
|---|---|---|---|
| Staff say the code never arrives | MSG91 balance, DLT template or sender, number blocked (DND/operator), provider outage | `docker compose -p nexora-<client> logs app` and search for `otp_`; MSG91 dashboard balance and delivery report (client side) | Fix the account issue; the user requests a new code after the 30 s cooldown; do not raise limits to push through |
| "Too many sign-in attempts" for everyone | Install-wide hourly cap reached (spike or abuse) | `logs app`, `/api/ops/status`, source addresses in the proxy log | Wait for the window; if abusive, block at the proxy or firewall; owner and staff with live sessions keep working |
| `config: invalid` in health | A provider or demo setting wrong for production | Names in the app log | Fix `deploy/.env`, `up -d app`; never switch to demo mode |
| Sign-in shows "SMS service could not be reached" | Host cannot reach MSG91 (DNS, egress, outage) | `curl -sS -m 10 https://control.msg91.com` from the host | Restore egress; no code change |
| WhatsApp reminders stuck | Provider token expired or template unapproved | Failed outbox rows, `/api/ops/status` | Fix the token or template in the client's Meta account; permanent failures need a manual re-queue next day; use manual sharing meanwhile |
| Webhook returns 401/403 | Wrong app secret, or body changed by a proxy | Compare configured secret name and subscription settings; test with procedure 4 | Correct the secret; ensure the proxy passes the raw body |
| No alerts at all | Host timer stopped, wrong `ALERT_WEBHOOK_URL`, receiver muted | `systemctl list-timers`, run `scripts/ops-check.sh` by hand | Restart the timer, test the receiver, rely on the external uptime checker meanwhile |
| Backup status `failed` or stale | Passphrase file mode, disk full, off-site unreachable | `last-backup.status`, `docs/backup-recovery.md` | Fix cause, run the cycle once, confirm `ok`; if the server is lost, follow the recovery steps |

## 7. Not done and not claimed
- No real SMS or WhatsApp message was sent; MSG91 and Meta behaviour is documented from the code and provider contracts as implemented, not observed.
- No alert receiver was configured or tested; `ops-check.sh` alert paths are covered by the mock tests only.
- No error tracker, resource monitor or SMS delivery report exists; these are decisions for the founder and client.
- Multi-client-on-one-server and the real Linux host remain unrehearsed.
- Nothing was committed, merged or deployed.

## Scope check and verification executed on 2026-12-28 (commit `ac465bc`)
| Item | Result |
|---|---|
| O2 boundary: PAY-006 payment-provider webhooks | **Respected.** The smoke test of the installed stack reports `no payment-gateway webhook route exists (O2 only)`; no payment provider code or credential exists to configure. |
| O1 needs that must **not** be deferred: internal events, notifications, approvals, audit | **Implemented and tested** (not deferred): `tests/notifications` (alerts raised from real records, deduplicated across page loads, approval requests), audit rows written in the same transaction as each money write (acceptance and migration/backup business-data tests show audit history preserved), `/api/ops/status` attention list. |
| WhatsApp webhook | Refuses an unsigned call (HTTP 403) on the installed stack; signature code path read; no live Meta call made. |
| MSG91 and OTP | Mock-sender tests pass (`otp`, `msg91-safety`); client preflight refuses console and demo senders on a client install; a fake auth key was used on the rehearsal stack and **no sign-in was attempted, so nothing was sent**. |
| Missing or invalid credentials | Missing `SMS_PROVIDER`, placeholder values and demo switches are refused by `client-preflight.mjs` (exit 1, rule listed, values never printed); invalid-but-well-formed credentials can only be detected by a real send (client account needed). |
| Timeout and retry | One send attempt with a 10 s timeout, no retry, no delivery report (limitation recorded above); a failed send is logged (`otp_delivery_failed`) without the code or number. |
| Duplicate protection | Notifications deduplicate (test); the idempotency key protects money writes; WhatsApp status callbacks are idempotent by construction (`applyWhatsAppStatuses` in `src/modules/reporting/whatsapp.ts`): a status only moves forward by rank, `failed` is final, unknown message ids are ignored, so a replayed or duplicated signed callback changes nothing. This was read in the source, not run against Meta; the independent tester should still probe replay and oversize bodies. |
| What exists at each level | Implemented: MSG91 sender, WhatsApp outbox and webhook, ops status. Mock-tested: all of them. Sandbox-tested: none. Real-account tested: none (needs the client's accounts and approval). |

### Client integration onboarding checklist (after a client is secured)
- [ ] MSG91 account in the client's name; DLT entity, header (sender id) and OTP template approved; auth key and template id placed in `deploy/.env` (never in chat or Git)
- [ ] One real sign-in code to the owner's own number, with the owner present; confirm the code arrives and the message text is the approved template
- [ ] Decide whether SMS cost and failure responsibility sit with the client (recorded in the handover)
- [ ] WhatsApp only if chosen: Meta Business account, approved template, token, phone-number id, app secret, verify token; webhook registered by the client's Meta administrator **after** go-live approval; one test message to the owner's number
- [ ] Alert receiver and external uptime checker named (`docs/monitoring-readiness.md`)
- [ ] No payment-provider integration is configured (O2)

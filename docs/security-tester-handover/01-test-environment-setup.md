# Test environment: disposable, synthetic data only

**Status of these steps:** the install procedure was rehearsed on a disposable Docker Desktop stack (`docs/first-client-installation-runbook.md` section 3) and the same scripts run on Linux CI. It has **not** been run on a real Linux host with a public certificate (EP-02 open). Steps 6 to 8 below (public domain, TLS, host hardening, systemd) apply only if the tester's own Linux host is built for the test; mark cases 33 to 36 "Not tested" otherwise.

## Requirements

- A machine you control (Linux preferred) with Docker and the Compose plugin; free disk 10 GB; a throwaway domain or `localhost` only for application-layer cases.
- Nothing from production, staging or any client. Secrets are generated fresh for this test.
- A rehearsal SMS path you control (a test OTP path or console sender). Do not use a live SMS provider account.

## Steps

1. **Fix the commit.** Clone the repository, check out the commit the release owner names, record `git rev-parse HEAD` and, after building, the image digests (`docker image inspect --format '{{.Id}}'`). Put them in your scope confirmation (evidence item 2).
2. **Generate fresh secrets** (one per value, never reuse): `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
3. **Configure.** `cp deploy/env.client.example deploy/.env && chmod 600 deploy/.env`. Replace every `CHANGE_ME`, set `COMPOSE_PROJECT_NAME=nexora-sectest`, `NEXORA_VERSION=<tag or commit label>`, `NEXORA_DOMAIN`, and `BACKUP_PASSPHRASE_HOST_FILE` (a `chmod 600` file holding a generated test passphrase).
4. **Preflight.** `node scripts/client-preflight.mjs deploy/.env` must print `PREFLIGHT OK`. It rejects placeholders and unsafe values; it never prints values.
5. **Install.** `scripts/deploy.sh install --env deploy/.env`. Expect `SMOKE TEST PASSED (10 checks)` and `INSTALL OK`. If a check fails, record it (it may itself be a finding) and stop; do not edit scripts to make it pass.
6. **First run.** Open `/setup` with `SETUP_TOKEN`, create a **synthetic** shop and an owner with a test PIN, then remove `SETUP_TOKEN` and restart the app. Create two or three staff per role (owner, manager, cashier, inventory) through the staff screens.
7. **Synthetic data.** Enter made-up customers, suppliers, products and a few invoices and payments. Do not import any real file. Use obviously fake names and numbers.
8. **Optional host layer (cases 33 to 36):** HTTPS proxy profile per `docs/client-deployment.md` section 5, host hardening and systemd units per `docs/client-provisioning.md` and `docs/linux-host-rehearsal-plan.md`.
9. **Reset.** To return to a clean state, destroy the Compose project and its volumes for `nexora-sectest` only; never touch any other project or volume.

## Access the tester receives

Source for a white-box pass; the installation above; the accounts you created; this pack. **No** production secrets, **no** customer data, **no** access to the developers' machines, CI secrets or any hosted environment.

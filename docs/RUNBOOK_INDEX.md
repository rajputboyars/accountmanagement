# Operations runbook index: what is tested and what still needs real infrastructure

One page that maps each operational topic to its document and says honestly what has been exercised. "Tested" means executed in this repository's automated tests, in Linux CI, or in a disposable Docker Desktop stack. **No item below has been run on a real Linux host, against a real off-server destination, with a public certificate, or reviewed by an independent party** (EP-02, EP-03, EP-06 are open). Evidence details: `docs/PROJECT_CLOSURE_GUIDE.md`.

| Topic | Where | Tested (how) | Still needs |
|---|---|---|---|
| Server requirements and provisioning | `docs/client-provisioning.md`, `scripts/host-preflight.sh` | Script tests in CI | A real server (D11) |
| Fresh Linux installation | `docs/first-client-installation-runbook.md` section 2, `docs/client-deployment.md` section 3, `scripts/deploy.sh install` | Docker Desktop rehearsal: install, 10-check smoke test; script tests in Linux CI | Host rehearsal EP-02 (`docs/linux-host-rehearsal-plan.md`, all rows open) |
| Environment and secrets | `docs/client-deployment.md` sections 2 and 4, `deploy/env.client.example`, `scripts/client-preflight.mjs` | Preflight rules, file-mode checks, non-root and EACCES cases (unit tests, Linux CI) | Real client values; secrets custodian |
| Database setup and ownership | `docs/client-deployment.md` section 2 (owner role for migrations, app role without DDL), `docs/database.md` | Migration and grant tests on PG16 and PG18 (Testcontainers); image split runtime/migrate | Production database host |
| Start-up and health verification | `scripts/smoke-test.mjs`, `docs/client-deployment.md` section 3, `docs/operations-runbook.md` section 3 | 10-check smoke test (Docker Desktop, CI CSP smoke) | HTTPS check needs a real domain; production-class config with a real SMS provider |
| Upgrade and rollback | `docs/client-deployment.md` sections 9 and 14, `scripts/deploy.sh` | Failed upgrade then rollback on Docker Desktop; rollback tests in CI | Upgrade between two tagged releases on a host (needs two tags) |
| Backup creation | `docs/client-deployment.md` section 7, `docs/backup-recovery.md`, `scripts/backup*.sh` | Encrypted backup, retention, passphrase checks (tests); systemd units `systemd-analyze verify` only | Running systemd timer, real off-server destination over ssh (EP-03), offline passphrase custody |
| Restore and recovery verification | `docs/backup-recovery.md`, `scripts/restore*.sh`, `scripts/verify-*.sh` | Same-machine restore, drill, reset, restore-marker and concurrency races (PG16; PG18 earlier partial runs), Linux CI | Restore drill on a second machine in front of the client (EP-03) |
| Monitoring and alert handling | `docs/monitoring-readiness.md`, `docs/operations-runbook.md`, `scripts/ops-check.sh` | Alert-state, permission and failure paths (tests, Linux container) | A real alert receiver and uptime checker (EP-08) |
| Incident response and recovery | `docs/operations-runbook.md` section 4, `docs/backup-recovery.md` | Procedure text reviewed; recovery paths covered by restore tests | A real drill with the operator and client |
| First-client handover | `docs/client-handover.md`, `docs/pilot-checklist.md`, `docs/client-deployment.md` section 15 | Checklists only | Every box ticked by a named person on the client's server |
| Independent security test | `docs/security-tester-handover/`, `docs/security-test-scope.md` | Handover pack prepared; internal checks only (not independent) | A qualified tester (D5) |

Rules for editing this table: change "Tested" only with a named test, CI run or dated rehearsal; never tick a "Still needs" item without evidence recorded in the closure guide.

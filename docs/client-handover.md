# Client handover checklist

Tick every box with a named person and date before the client uses real data. Evidence for each item is the command output or screenshot, kept with the client's records (never containing secrets).

## A. Infrastructure (vendor with client)
- [ ] Server, domain and DNS provisioned; client owns the accounts (`docs/client-provisioning.md`)
- [ ] `scripts/deploy.sh install` finished with INSTALL OK; version recorded: ______
- [ ] HTTPS works on the real domain; `node scripts/smoke-test.mjs https://<domain>` prints SMOKE TEST PASSED (setup closed)
- [ ] `SETUP_TOKEN` removed and the app restarted; `/setup` redirects to sign-in
- [ ] `deploy/.env` is `chmod 600`, not in Git, and a copy sits in the client's password manager
- [ ] Database runs as separate owner and application roles; the app container has no owner connection

## B. Integrations (client credentials)
- [ ] MSG91 account, sender id, DLT-approved template entered; a real sign-in code was received on the owner's phone
- [ ] WhatsApp: enabled only with an approved template (or left off); scheduler calls the job every minute
- [ ] Demo switches absent: the preflight and `/api/health` show no demo configuration

## C. Operations
- [ ] Daily backup scheduled; first backup `ok`; off-server copy present
- [ ] A restore drill completed on a separate machine using the offline passphrase; date: ______ result: ______
- [ ] `scripts/ops-check.sh` scheduled; a deliberate failure (stop the app for a minute) produced an alert to the named person
- [ ] Uptime checker on `/api/health` configured
- [ ] Runbook (`docs/operations-runbook.md`) section 7 contacts filled in; client administrator trained on sections 2 to 4

## D. Business setup (owner, accountant)
- [ ] Shop details, GSTIN, state, invoice series and financial year checked
- [ ] Products, units, prices, opening stock, opening dues and opening cash entered and checked against the client's own books
- [ ] Staff created with the right roles; the owner knows only the owner can close the day and who may approve discounts and returns
- [ ] Accountant approved **before** Business Accounts is switched on (permanent)
- [ ] Owner understands: Payments received is gross, refunds are shown separately; credit returns reduce dues, cash refunds only return money actually received

## E. Acceptance
- [ ] A test day on real data: sale, part payment, receipt, return, purchase, expense, day close; numbers match the client's expectation
- [ ] Client signs acceptance: name ______ date ______

Do not give real customers access until every box is ticked.

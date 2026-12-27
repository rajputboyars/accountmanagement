# Founder decision register

**Status: every decision below is OPEN unless a dated founder answer is written in the "Decision" column.** Engineering recommendations are marked as such and are **not** decisions. Accountant matters are in `docs/accountant-review-package.md`; the accountant's recommendations never replace a founder decision, and a founder decision never replaces the accountant's sign-off where the accountant must give one.

## Decisions

| # | Decision | Options | Engineering recommendation (not a decision) | Consequence of each | Decision (founder fills in: choice, date) |
|---|---|---|---|---|---|
| D1 | **CSP acceptance** | (a) Accept the current policy: an enforced origin allow-list that still permits inline scripts (`'unsafe-inline'`), plus the strict nonce policy in report-only. (b) Require the strict nonce policy enforced before the first client. | (a) for the first client, with (b) scheduled. The strict policy cannot be enforced today: the app's partial prerendering emits scripts without a nonce (14 of 22 on `/login`), so enforcing it would break pages. | (a) Cross-site scripting protection relies on output escaping (checked by tests) and the allow-list, not on blocking inline scripts. (b) Needs a rendering change (dynamic rendering for nonce pages) and re-testing; delays go-live. | OPEN |
| D2 | **Owner approval PIN: mandatory at activation?** | (a) Optional (current): irreversible actions ask for the PIN only once the owner sets one; the activation checklist requires setting it. (b) Required at first-run setup for new installs (existing owners untouched, prompted in Settings). | (b) for new client installs, because a client without a PIN has no second control on cancellations, reversals and staff changes. Not implemented: it changes onboarding in three languages and needs your approval. | (a) Relies on the checklist being followed; a forgotten step means no step-up. (b) Slightly longer first-run; no lockout risk if existing owners are excluded. | OPEN |
| D3 | **Accept the remaining documented security risks** (list below) | Accept all / accept some / require fixes first | Accept R1-R8 for the first client **only** with the monitoring and handover in place; do not accept R9 (no independent test) silently, decide it explicitly (D5). | See the risk list | OPEN |
| D4 | **Production release authorisation** | Authorise / not yet | Not yet: see "Blockers before production" in `docs/FINAL_CLIENT_READINESS_REPORT.md`. | Authorisation is per client and per release tag, and does not follow from merge, CI or this register. | OPEN |
| D5 | **Independent security test** | (a) Commission one before the first client. (b) Ship the first client without one, with the risk accepted in writing. (c) Run a limited scope test (sign-in, session, shop isolation, upload/import, webhooks). | (c) at minimum, before real money data is entered. No paid service is engaged without your explicit approval. | (a)/(c) cost and time; (b) unknown vulnerabilities remain unknown | OPEN |
| D6 | **May a manager ever close the day?** | Owner-only (approved, current) / allow a named manager per shop | Keep owner-only (approved rule). | Allowing it is a database change per shop, audited by the owner; no screen exists | Approved rule stands: owner-only. Any exception OPEN. |
| D7 | **Refund caps** (customer and supplier refunds only up to money actually received or held) | Accept / change | Accept after the accountant reviews section 1-2 of the accountant package. This is a business-behaviour change introduced in this release. | Rejecting it needs a code change and re-test | OPEN (needs accountant input first) |
| D8 | **Production database 0033 correction, per shop** | Approve shop by shop after the database owner supplies results | Do not approve anything until `docs/migration-0033-day-close-verification.md` results exist. Never a blanket change. | See that document, section 7 | BLOCKED — DATABASE OWNER VERIFICATION |
| D9 | **Required approving reviews on `master`** | Keep 0 (current) / require 1 | Keep 0 while there is a single collaborator (an author cannot approve their own PR; requiring 1 blocks every merge). Require 1 as soon as a second reviewer exists. | | OPEN |
| D10 | **Base image pinning policy** | Moving tag (current) / digest pinned per release | Pin `node:22-slim@sha256:<digest>` at each client release, taken from the registry that day and recorded in the release notes. | A pinned digest stops silent base-image changes but must be refreshed to receive security patches | OPEN |
| D11 | **First client hosting** | Client's own server or a vendor-chosen provider | No paid infrastructure is purchased without your explicit approval. | | OPEN (no paid infrastructure approved) |
| D12 | **Approved business rules that stay fixed** | (not for decision) | Owner-only day close; gross "Payments received" with refunds reported separately; Business Accounts disabled until the accountant signs off; payment-provider webhooks deferred; one dedicated database per client; no real SMS or real client data in the public demo. | | Approved earlier; unchanged |

## Remaining documented security risks (for D3)

| Id | Risk | Why it exists | Mitigation in place | Status |
|---|---|---|---|---|
| R1 | CSP allows inline scripts | See D1 | Allow-list of origins, output escaping, no `dangerouslySetInnerHTML`/`eval` (scanned by a test), report-only strict policy collecting violations | Needs D1 |
| R2 | Owner PIN is optional | See D2 | Checklist step, Settings badge "not set", lockout after 5 wrong tries | Needs D2 |
| R3 | A signed-in owner session less than 10 minutes old can replace the PIN without the old one (the "forgot my PIN" path) | Needed so a locked-out owner can recover | Requires a fresh SMS sign-in; every change is audited | Accepted by design, confirm in D3 |
| R4 | Public-demo protection is a deny-list of owner actions | Demo shares one synthetic owner | `tests/security/demo-policy.test.ts` now fails when a new writer is neither guarded nor classified; synthetic data only; no real SMS; client installs refuse demo mode | Reduced; confirm in D3 |
| R5 | No replication or point-in-time recovery | Single-shop V1 scope | Daily encrypted verified backup, off-server copy, restore drills; recovery loss up to 24 h | Documented limit (client must accept) |
| R6 | Backup passphrase custody | A lost passphrase makes backups unreadable | Offline copy required at handover; checked in the handover checklist | Operational |
| R7 | Dev-tool dependency advisories (11 moderate, development tooling only) | Not shipped in the runtime image | The runtime image now installs production dependencies only; `npm audit --omit=dev` reports 0 | Accepted |
| R8 | Base image is a moving tag | See D10 | Pin at release | Needs D10 |
| R9 | No independent penetration test | None performed | Internal review, behavioural security tests, CI | Needs D5 |
| R11 | An owner sign-in lasts 30 days (managers, cashiers and inventory staff 12 hours) | Owner convenience on the shop counter device | Owner can end other sign-ins from Settings; staff deactivation ends their sessions; step-up PIN for irreversible actions once set | Accepted by design; confirm in D3 |
| R12 | Sign-in and setup limit counters (`otp_requests` rows) are never deleted | The app role has no delete right there; growth is bounded by the limits themselves (300 requests an hour overall) | None needed at one-shop scale; add a reviewed, owner-run retention job if the table ever matters | Accepted; revisit at scale |
| R10 | Rate-limit counters, OTP and setup limits are per application database | Single-shop design | Limits keyed by trusted client address and globally | Accepted |

## Rules for this register

- A decision is recorded only by the founder, in their own words and with a date. Engineering does not fill in the Decision column.
- A decision here never changes an approved business rule (D12) without it being written as a new, dated decision.
- No decision here authorises a merge, a deployment, a purchase or access to any database.

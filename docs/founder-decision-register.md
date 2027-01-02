# Founder decision register

**Status: every decision below is OPEN unless a dated founder answer is written in the "Decision" column.** Engineering recommendations are marked as such and are **not** decisions. Accountant matters are in `docs/accountant-review-package.md`; the accountant's recommendations never replace a founder decision, and a founder decision never replaces the accountant's sign-off where the accountant must give one.

## Decisions

| # | Decision | Options | Engineering recommendation (not a decision) | Consequence of each | Decision (founder fills in: choice, date) |
|---|---|---|---|---|---|
| D1 | **CSP acceptance** | (a) Accept the current policy: an enforced origin allow-list that still permits inline scripts (`'unsafe-inline'`), plus the strict nonce policy in report-only. (b) Require the strict nonce policy enforced before the first client. | (a) for the first client, with (b) scheduled. | See scope below | **APPROVED (a) by the founder, 2026-12-27, for the first-client readiness phase only.** Scope: temporarily accept the current enforced CSP; the strict nonce-based CSP stays in report-only mode; independent security testing (D5) remains mandatory; this does **not** authorise production deployment. Limitations and follow-up: section "D1 scope" below. |
| D2 | **Owner approval PIN: mandatory at activation** | (a) Optional (previous). (b) Required before a NEW installation can become operational; existing installations untouched. | (b) | See scope below | **APPROVED (b) by the founder, 2026-12-27.** Implemented at the activation boundary (first-run `/setup`): see section "D2 scope" below. Existing installations and owners are not changed and not locked out. |
| D3 | **Accept the remaining documented security risks** (list below) | Accept all / accept some / require fixes first | Accept R3-R8 and R10-R12 for the first client **only** with the monitoring and handover in place; do not accept R9 (no independent test) silently, decide it explicitly (D5). | See the risk list | OPEN |
| D4 | **Production release authorisation** | Authorise / not yet | Not yet: see sections 1, 2 and 8 of `docs/FINAL_CLIENT_READINESS_REPORT.md` (milestones, the eight areas, external approvals and prerequisites). | Authorisation is per client and per release tag, and does not follow from merge, CI or this register. | OPEN |
| D5 | **Independent security test** | (a) Commission one before the first client. (b) Ship the first client without one, with the risk accepted in writing. (c) Run a limited scope test (sign-in, session, shop isolation, upload/import, webhooks). | (c) at minimum, before real money data is entered. No paid service is engaged without your explicit approval. | (a)/(c) cost and time; (b) unknown vulnerabilities remain unknown | OPEN |
| D6 | **May a manager ever close the day?** | Owner-only (approved, current) / allow a named manager per shop | Keep owner-only (approved rule). | Allowing it is a database change per shop, audited by the owner; no screen exists | Approved rule stands: owner-only. Any exception OPEN. |
| D7 | **Refund caps** (customer and supplier refunds only up to money actually received or held) | Accept / change | Accept after the accountant reviews section 1-2 of the accountant package. This is a business-behaviour change introduced in this release. | Rejecting it needs a code change and re-test | OPEN (needs accountant input first) |
| D8 | **Production database 0033 correction, per shop** | Approve shop by shop after the database owner supplies results | Do not approve anything until `docs/migration-0033-day-close-verification.md` results exist. Never a blanket change. | See that document, section 7 | BLOCKED — DATABASE OWNER VERIFICATION |
| D9 | **Required approving reviews on `master`** | Keep 0 (current) / require 1 | Keep 0 while there is a single collaborator (an author cannot approve their own PR; requiring 1 blocks every merge). Require 1 as soon as a second reviewer exists. | | OPEN |
| D10 | **Base image pinning policy** | Moving tag (current) / digest pinned per release | Pin `node:22-slim@sha256:<digest>` at each client release, taken from the registry that day and recorded in the release notes. | A pinned digest stops silent base-image changes but must be refreshed to receive security patches | OPEN |
| D11 | **First client hosting** | Client's own server or a vendor-chosen provider | No paid infrastructure is purchased without your explicit approval. | | OPEN (no paid infrastructure approved) |
| D12 | **Approved business rules that stay fixed** | (not for decision) | Owner-only day close; gross "Payments received" with refunds reported separately; Business Accounts disabled until the accountant signs off; payment-provider webhooks deferred; one dedicated database per client; no real SMS or real client data in the public demo. | | Approved earlier; unchanged |

## D1 scope (approved 2026-12-27)

- **Accepted for the first-client readiness phase:** the current enforced CSP (origin allow-list: `default-src 'self'`, restricted `connect-src`, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`, and so on) which still allows inline scripts.
- **Kept:** the strict nonce-based policy in **report-only** mode, so violations keep being collected.
- **Remaining limitation:** because inline scripts are allowed, a cross-site-scripting flaw would not be stopped by CSP; protection relies on output escaping (checked by tests, no `dangerouslySetInnerHTML`/`eval`) and the origin allow-list. The strict policy cannot be enforced today: the application's partial prerendering emits scripts without a nonce.
- **Follow-up requirement (not done, tracked):** enforce the strict nonce policy (dynamic rendering for nonce pages or an equivalent) and re-test, before broad rollout; review report-only violation data first.
- **Not covered by this approval:** production deployment (D4), the independent security test (D5, **mandatory**, still OPEN), and acceptance of other risks (D3, OPEN).

## D2 scope (approved 2026-12-27)

- **Rule:** the owner approval PIN is mandatory before a NEW client installation can exist. First-run setup (`/setup`, one transaction, requires `SETUP_TOKEN`) now requires a 4 to 6 digit PIN that passes the same strength rule as Settings (not 1111 or 1234), typed twice. Argon2id hash only; the PIN is never echoed, logged or audited. The owner row is created with the hash in the same transaction, so a new shop never exists without a PIN and irreversible steps (cancel a bill, reverse a payment, reopen a day, change staff) ask for it from the first minute. Missing or weak PIN: setup is refused and nothing is created.
- **Existing installations:** unchanged. No migration; owners without a PIN are not prompted by force and not locked out; the Settings badge and the activation checklist still ask them to set one (founder may decide a later migration; it is not part of this approval).
- **Recovery preserved:** an owner who forgot the PIN can replace it without the old one only within 10 minutes of a fresh SMS sign-in; otherwise the current PIN is required. Five wrong PIN entries lock approvals for 15 minutes. Setup cannot be re-run to replace the owner or the PIN.
- **Non-owners:** a manager, cashier or inventory user can never set or reset the owner PIN (refused by the service, tested); they can only type the PIN at their own counter to get an approval.
- **Boundary explanation:** the PIN is taken at the owner-creating step rather than by a global check on every request, so no existing install can be affected. Trade-off to note at install time: the person running setup types the PIN with the owner present, and the owner can change it immediately after a fresh sign-in (Settings), which is the recommended handover step.
- **Not changed:** financial permissions, accounting rules, day-close ownership.
- **Tests:** `tests/identity/owner-pin-activation.test.ts` (new installation, missing/weak PIN, hash-only storage, fail-closed steps, wrong PIN, unauthorised set/reset, recovery window, no re-run, existing installation), `tests/settings/setup*.test.ts`, `tests/identity/pin*.test.ts`.

## Remaining documented security risks (for D3)

| Id | Risk | Why it exists | Mitigation in place | Status |
|---|---|---|---|---|
| R1 | CSP allows inline scripts | See D1 | Allow-list of origins, output escaping, no `dangerouslySetInnerHTML`/`eval` (scanned by a test), report-only strict policy collecting violations | **Accepted temporarily (D1, 2026-12-27)** for the first-client readiness phase; follow-up enforcement required |
| R2 | Owner PIN was optional | See D2 | **New installations cannot be created without it (D2, 2026-12-27).** Existing owners without a PIN: checklist step and Settings badge; lockout after 5 wrong tries | Reduced; existing installs remain optional until the founder decides otherwise |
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

## D5 options (recorded 2027-01-02; D5 stays OPEN)

The decision table offers three options for D5: **(a)** commission an independent tester before the first client; **(b)** ship the first client without one, with the risk accepted in writing; **(c)** run a limited-scope independent test (sign-in, session, shop isolation, upload/import, webhooks). The table's recommendation (not a decision) is (c) at minimum before real money data is entered.

**None of the options is approved.** D1 (approved 2026-12-27) states that independent security testing (D5) remains mandatory for the first-client readiness phase. Options (b) and (c) do not satisfy that condition as approved, and must not be treated as approved alternatives. Only an explicit, dated founder decision recorded here that changes the D1 condition or decides D5 can alter this. A limited-scope test (c), if chosen, would also have to state what it leaves untested, because the 37-case scope in `docs/security-test-scope.md` is the full set. No paid service is engaged.

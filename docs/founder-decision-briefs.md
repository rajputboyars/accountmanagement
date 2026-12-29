# Founder decision briefs (prepared 2026-12-28 at commit `ac465bc`)

**Nothing here is a decision.** Recorded statuses stay as in `docs/founder-decision-register.md`: D1 and D2 APPROVED (2026-12-27); D3, D4, D5, D7, D9, D10, D11 OPEN; D8 BLOCKED (database-owner verification); D6 and D12 fixed rules. Each brief gives the evidence, the engineering recommendation (a recommendation, not a decision) and what follows from each choice. A decision is recorded only when you write the choice and date in the register.

## D3. Accept the remaining documented security risks (OPEN, blocks onboarding and production)
- **Means:** whether you accept risks R1 to R12 (register) and the internal items S-01 to S-14 (`docs/security-test-scope.md`) for the first client, instead of fixing them first.
- **Evidence:** 218 security, identity, settings and notification tests pass; 0 production dependency vulnerabilities; no confirmed defect. Main residuals: enforced CSP still allows inline scripts (accepted temporarily under D1); owner sessions last 30 days; a shared 300-per-hour sign-in-code cap can be exhausted to block sign-in; no independent test yet.
- **Recommendation:** accept R3 to R8 and R10 to R12 for the first client only with monitoring and handover in place; do not accept the absence of an independent test silently (that is D5).
- **If accepted:** the risks become your recorded responsibility and the client is told in the handover. **If rejected:** each rejected item needs a fix and retest before onboarding.

## D4. Production release authorisation (OPEN, always blocks production)
- **Means:** your written permission, per client and per release tag, to deploy to that client's production server.
- **Evidence:** merge, green CI and this audit are not authorisation. Unmet conditions are listed in `docs/FINAL_CLIENT_READINESS_REPORT.md` section "Final deployment gate".
- **Recommendation:** not yet. Decide only when every gate condition is ticked.
- **If authorised too early:** a deployment would run with unverified host, backup custody, accountant and security items.

## D5. Independent security test (OPEN, blocks production; mandatory under D1)
- **Means:** whether to commission a qualified independent tester, or ship the first client with the risk accepted in writing.
- **Evidence:** the internal review is not a penetration test. The package for a tester is `docs/security-test-scope.md` (threat model, 37 cases, evidence list, severity format). No paid service has been engaged.
- **Recommendation:** a limited-scope test (sign-in, session, shop isolation, imports, webhooks, billing and refund abuse) at minimum before real money data is entered, funded only on your explicit approval.
- **If commissioned:** cost and time; findings tracked until retested. **If waived:** unknown vulnerabilities stay unknown; the waiver must be written and tied to D3.

## D7. Refund caps (OPEN; needs the accountant first)
- **Means:** whether customer and supplier refunds are limited to money actually received or held (introduced in this release).
- **Evidence:** `tests/sales/returns-refund-cap.test.ts` and the cancellation tests pass; the behaviour is described for review in `docs/accountant-signoff.md` section 3. No accountant has reviewed it.
- **Recommendation:** accept after the accountant answers section 3. **If rejected:** a code change and retest.

## D8. 0033 per-shop correction (BLOCKED, database-owner verification)
- **Means:** whether to withdraw a manager's day-close permission in any shop where the database owner finds it set.
- **Evidence:** none yet from Production or Staging; the request and queries are ready (`docs/migration-0033-owner-request.md`).
- **Recommendation:** approve nothing until the owner's record exists; never a blanket change. **Blocks production** until the record is reviewed.

## D9. Required approving reviews on `master` (OPEN, does not block onboarding)
- **Means:** keep 0 required reviews or require 1. **Evidence:** a single collaborator cannot approve their own PR; requiring 1 would block every merge today. **Recommendation:** keep 0 until a second reviewer exists, then require 1. A human still reviews PR 5 before it is merged.

## D10. Base image pinning (OPEN)
- **Means:** moving `node:22-slim` tag, or a digest pinned per release. **Evidence:** the moving tag can change silently between builds; a pinned digest needs refreshing for patches. **Recommendation:** pin at each client release and record the digest in the release notes. Does not block onboarding; should be done before production.

## D11. First-client hosting (OPEN; no paid infrastructure approved)
- **Means:** whether the client's own server or a vendor-chosen provider hosts the first install. **Evidence:** the real Linux host rehearsal, HTTPS, systemd timers and off-server backup all need a real server that was never available here. **Recommendation:** the client's own server (no cost to you); approve a small disposable server only if the client cannot provide one by the rehearsal date. **Blocks** the host rehearsal and so production.

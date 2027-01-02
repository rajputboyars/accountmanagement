# Independent security test: handover pack for the tester

**Status: prepared, NOT performed.** Nothing in this folder is an assessment result. Decision **D5 (independent security test) is OPEN** and stays open until the tester's signed report is delivered and the founder records the decision (`docs/founder-decision-register.md`). Internal checks in `docs/security-test-scope.md` section 8 were run by the developers and **are not independent assessment**; they carry no assurance value for a client or insurer.

This pack does not authorise a production deployment (D4 is open) and contains no secret, credential or real customer data.

## Contents

| File | Purpose |
|---|---|
| `00-README.md` | This index, objectives, independence statement, scope |
| `01-test-environment-setup.md` | Build a disposable, synthetic-data installation to attack |
| `02-rules-and-evidence.md` | Rules of engagement, prohibited activity, evidence collection |
| `03-test-case-results-sheet.md` | The 37 cases (verbatim from the scope document) with expected evidence and result columns |
| `04-findings-template.md` | Finding format, severity classification, findings register |
| `05-retest-and-closure.md` | Fix, retest, acceptance and how D5 closes |
| `../security-test-scope.md` | Authoritative source: architecture, threat model, the 37 cases, known limitations R1-R12, evidence list |

Read `../security-test-scope.md` sections 1, 2 and 5 first (architecture, threat model, known limitations). If the results sheet and the scope document differ, the scope document wins; tell us.

## Objectives

1. Find vulnerabilities in authentication, owner PIN, authorisation, server actions and APIs, injection, XSS/CSRF/CSP, uploads and downloads, secrets handling, rate limiting, audit/data leakage, backup security, the container and Linux host, and dependencies.
2. Judge the accepted limitations (R1-R12; notably R1 `'unsafe-inline'` in the enforced CSP, R2/R3 owner PIN recovery) and say whether you agree they are acceptable.
3. Judge readiness of the report-only strict nonce CSP for enforcement (case 22). Enforcement is **not** part of the current release scope.
4. Deliver the evidence list in `../security-test-scope.md` section 7 (items 1-9).

## Founder decisions that bound the test (summarised from the register; the register is authoritative; nothing here adds an approval)

- **D1 (approved by the founder 2026-12-27, first-client readiness phase only):** the current enforced allow-list CSP, which still permits inline scripts, is temporarily accepted; the strict nonce-based CSP stays report-only; independent security testing (D5) remains mandatory; this does not authorise production deployment.
- **D2 (approved by the founder 2026-12-27, new installs only):** the owner sets an approval PIN on new installs (setup refuses without one); existing owners are not locked out.
- Provider webhooks (payment) are out of the current product scope (PAY-006/O2); payment-correction permissions and audit rules are as documented.

## Independence statement (tester completes)

The tester or firm must state in writing that it did not author, review for the developers, or have a financial interest in the code under test, and must name the individuals, qualifications and dates. Without this the report does not close D5.

## Commit under test

The founder or release owner fills in the **exact commit hash and image digests** when the environment is built (`01-test-environment-setup.md` step 1). A test against a different commit does not count.

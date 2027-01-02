# Findings template and severity classification

Severity is the **tester's** judgement with the method named (for example CVSS v3.1 or v4.0 vector). Internal ratings in `../security-test-scope.md` are provisional and replaced by yours.

## Severity and required action

| Severity | Meaning (guide) | Required action in this project |
|---|---|---|
| Critical | Remote compromise, cross-shop data access, money or stock integrity bypass, authentication bypass | Fix and retest before any client data; blocks onboarding and D4 |
| High | Serious exploit needing limited conditions (privilege escalation, persistent XSS, PIN bypass) | Fix and retest before first-client go-live; blocks D4 |
| Medium | Exploitable with constraints, or significant hardening gap | Fix, or the founder accepts in writing with a date (recorded in the decision register) |
| Low / Info | Minor or defence-in-depth | Backlog with owner and date |

## One finding (copy per finding)

```
ID:                F-<nn>
Title:
Case(s):           <results-sheet numbers, or "outside the 37 cases">
Area:
Severity:          <Critical|High|Medium|Low|Info>   Scoring method and vector:
Commit / image:    <hash / digest>
Description and impact:
Preconditions (role, account, setup):
Steps to reproduce (exact, repeatable):
Evidence (files under evidence/):
Recommended fix:
Exploitable in the accepted-limitation sense? (R1-R12, state which, or "new")
Tester contact / date found:
```

## Register (tester fills; developers add owner and fix commit; only the tester sets Closed)

| ID | Title | Severity | Case | Status (Open / Fix in progress / Fixed in <commit> / Closed by retest / Risk-accepted by founder) | Owner | Fix commit | Retest date |
|---|---|---|---|---|---|---|---|
| | | | | | | | |

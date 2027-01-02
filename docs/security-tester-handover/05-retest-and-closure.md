# Retest and closure procedure

1. Tester delivers the report (evidence items 1-9, minus retest).
2. Developers triage each finding: confirm, dispute with evidence, or propose a fix. Disputes are answered by the tester in writing.
3. Every fix is a commit with a regression test where the behaviour is testable; the fix commit is recorded in the register. Developers never mark a finding Closed.
4. A new disposable environment is built from the fix commit (`01-test-environment-setup.md`). The tester retests each fixed finding and any related case, then states Closed / Open / Risk-accepted and names the commit retested.
5. **Risk acceptance** for Medium or lower is the founder's written decision with an expiry date, entered in `docs/founder-decision-register.md`. Critical and High cannot be accepted to reach first-client go-live.
6. **D5 closes only when**: the evidence list (items 1-9) is complete, all Critical and High findings are Closed by retest, Medium findings are Closed or founder-accepted, and the founder records the decision in the register. Until then D5 stays OPEN, and the closure guide (`docs/PROJECT_CLOSURE_GUIDE.md`) must not be updated to say otherwise.
7. Closing D5 does not authorise production deployment; D4 needs a separate explicit authorisation.

## If the founder chooses a waiver instead
A waiver is a founder decision, not a tester deliverable. It must be written, dated, tied to D3 (accepted risks R1-R12) and to a named scope (for example a supervised pilot), and must state that no independent assessment took place. It is not drafted or assumed here.

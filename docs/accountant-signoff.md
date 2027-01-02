# Accountant review and financial workflow sign-off

**Status: OPEN. No accountant has reviewed or approved anything in this document.** Accountant approval is an external gate. Engineering cannot complete the sign-off section, and no statement below is an approval, a tax opinion or professional advice.

This sheet is for the client's chartered accountant (or the founder's accountant). It describes what the software **does today**, so you review it as built. It does not propose changes; if you want a change, write it in the findings table and the founder decides (`docs/founder-decision-register.md`). It adds to `docs/accountant-review-package.md` (the detailed questions A1 to F6, which stay valid) and does not replace it.

How each statement was checked, so you can weigh it: **[Code]** read in the source on 2026-12-28 at branch `release/client-readiness-2026-12-25`, commit `ac465bc`; **[Rule]** an approved business rule recorded by the founder; **[Not checked]** engineering did not verify it here, so please look at it on a demo company or ask for a walkthrough. Automated tests exist for these areas under `tests/sales`, `tests/cashbook`, `tests/banking`, `tests/accounting` and `tests/accounts`, and CI passes on this commit, but this sheet does not claim that any test proves a tax position.

## 1. Gross payments received and refunds reported separately
- **Behaviour [Rule]:** "Payments received" is the gross amount that came in. When a bill is cancelled or a payment refunded, the original receipt stays in that gross figure and the refund appears on its own line. Accounting entries are not netted by this display choice. Approved 2026-12-25.
- **[Not checked]:** the exact on-screen wording and totals of the dashboard and reports. Please compare them with a cancelled bill on a demo company.
- **Why it matters:** your totals for a period will show money in and money out separately, not a net figure.
- **Ask:** accept gross-with-separate-refunds for the client's own reporting, or request net (this needs a founder decision and a code change).

## 2. Invoice cancellation and payment reversal
**Behaviour [Code] (`src/modules/sales/invoices.ts`, `cancelInvoice`):**
- Only the **owner** can cancel, only on the **bill's own business day**, and only if the day is not already closed. For an older bill the software tells the user to issue a credit note instead.
- A bill that already has any credit note cannot be cancelled.
- If an owner approval PIN is set, it is required.
- Nothing is deleted or edited except the bill's status (it keeps its number and shows as cancelled, with who, when and why).
- Stock comes back through new "cancellation" stock movements. A bill made from delivered goods (challans) does **not** put stock back; the goods stay delivered and can be billed again.
- Every payment taken on the bill is refunded **by the same method** as new "out" payments. For a registered customer the ledger gets a cancellation credit for the bill total and a debit per refund, so the net effect on dues is zero. A walk-in customer has no ledger entry.
- When Business Accounts is on, the cancellation and each refund are also posted to the books.
- Everything is written in one transaction with an audit row (before, after, reason).
- **Correcting a bill [Code]:** the owner (or a manager with owner approval or PIN) cancels the original and issues a new bill under a **new number** in one transaction, linked to the original.

**Ask:** confirm that same-day owner-only cancellation, with cancelled numbers kept, suits the shop's invoice-control rules and the GST treatment of a cancelled invoice. Confirm that refunding by the original method is acceptable.

## 3. Customer and supplier returns and refunds
**Behaviour (detail in `accountant-review-package.md` sections 1 and 2) [Code/Rule]:** a return posts a credit note (customer) or debit note (supplier). Money can go back only up to money actually received or held; any excess reduces dues. A return above the staff limit needs the owner. A cancelled bill cannot be returned against.
**Ask:** answer A1, A2 and B1 in the package, in particular the credit-note and input-GST reversal timing.

## 4. Day close: owner-only
- **Behaviour [Code]:** `day.close` and `day.reopen` are granted to the **owner role only** in the permission map. Closing locks the day for money writes, takes the counted drawer, requires a reason for any difference, and (when Business Accounts is on) posts a cash-short or cash-extra journal. Reopening needs a reason and is audited. Managers cannot close.
- **Known historical issue [Not checked, BLOCKED]:** migration 0033 as first merged switched manager day-close **on** for existing databases. Whether any real database has managers allowed, or whether a manager ever closed a day, is **unknown** until the database owner runs the read-only check in `docs/migration-0033-day-close-verification.md`. Days closed by a manager are valid records and are never altered.
- **Ask:** confirm owner-only closing for the client's controls (question D1), and review any list of manager-closed days once supplied.

## 5. Cashbook and reconciliation
**Cash drawer maths [Code] (`src/shared/cashbook.ts`):** expected cash = opening cash + cash taken on bills + old dues collected in cash + cash put into the drawer − cash refunds − cash paid to suppliers + cash returned by suppliers − cash expenses − cash taken out (owner withdrawal or bank deposit). Difference = counted − expected; negative is "short", positive is "extra". Only cash counts: UPI, card, bank and cheque never touch the drawer, and a credit sale brings no money in. Cash flow is not profit. Integer paise throughout; the spec example (₹5,000 + ₹11,800 + ₹6,400 − ₹850 − ₹4,000 = ₹18,350, counted ₹18,150 gives −₹200) is the documented reference.
**Bank reconciliation [Code, partly]:** the bank module (`src/modules/banking`) imports statement lines (CSV), matches them to payments and journals, and records reconciliations against the book balance. **[Not checked]:** the matching rules and tolerance, treatment of unmatched items, and how a reconciled item is reversed. Bank features sit alongside Business Accounts, so confirm what is live for the client before relying on them.
**Expense categories [Code]:** Rent, Salary, Transport, Electricity, Tea & snacks, Other (note required).
**Ask:** confirm the drawer formula and category list; confirm who may record cash in and out, and how often the bank is reconciled.

## 6. Business Accounts activation implications
**Behaviour (detail in the package, section 5) [Code/Rule]:** **Business Accounts is OFF and stays off** for every real client until you sign off. Once switched on it **cannot be switched off**. Activation fixes a coverage start date, and nothing earlier is ever posted. Business already recorded on or after the start date blocks activation. Opening balances are entered as at the day before the start; any unexplained difference is held in a clearing balance until confirmed. The input-GST policy defaults to "review" and decides nothing until you choose. Entries are append-only; mistakes are fixed by reversals.
**What you decide per client:** the start date, the opening balances, the input-GST policy, the chart of accounts, and who prepares and who approves. These are questions E1 to E4 in the package.
**Not done by engineering:** activation is not performed, not rehearsed on client data and not recommended before your answers.

## 7. GST and tax treatment requiring professional confirmation
Facts from `src/shared/gst.ts` and `docs/spec-digest.md` [Code]:
| # | Behaviour | Needs your confirmation |
|---|---|---|
| G1 | A shop that is unregistered or under the composition scheme issues a **Bill of Supply** with no tax; composition shops print the required declaration. A regular registered shop issues a **Tax Invoice**. | Correct for the client's registration; wording and title. |
| G2 | Intra-state supplies charge CGST plus SGST (UTGST in the listed union territories) at half the rate each. | State and UT handling. |
| G3 | **Inter-state (IGST) billing is off by default** and available only if the owner turns it on in Settings (handoff item B2 is still open). | Whether the client makes inter-state supplies and whether it should be enabled. |
| G4 | Customer GSTIN is checked for format, state and check digit. | Whether more validation is wanted. |
| G5 | Rounding: half-up per line and per GST rate group; the bill total is rounded to the whole rupee and the round-off is shown. | Presentation and acceptability for GST invoices (F2). |
| G6 | Cost is a weighted average on each receipt; profit is shown only when every sold line has a cost, and is gross profit. | Valuation method (F3). |
| G7 | HSN codes and GST rates in the sample data are typical values, not advice. | The client's actual HSN and rates. |
| G8 | Credit notes and debit notes follow the return rules above; GST credit-note and input-reversal timing. | Treatment and timing. |
| G9 | The readiness documents do **not** state that GST return exports, e-invoicing or e-way bills are supported or required. Nothing is claimed either way. | Whether the client needs any at go-live (F4). |
| G10 | Invoice numbering is gap-free per series and financial year (April start), for example `INV/26-27/00001`. | Prefixes and FY start (F5). |

## 8. Financial reports and outstanding dues
- **Dues [Code, spec]:** a customer's balance always comes from the sum of their ledger entries; the cached balance is rebuilt in the same transaction. Ageing is an explanation only: payments and credits are applied to the **oldest open bill first**; a payment taken on a named bill reduces that bill first; a credit left over is an advance (negative balance) used first on the next bill. A bill is overdue after 30 days.
- **Reports:** the report engine and CSV exports compute amounts with integer paise; CSV cells are made formula-safe. **[Not checked]:** each report's definitions and totals row (sales, GST summary, dues, stock, profit, day summary). Please sample each against the demo company.
- **Ask:** confirm the dues and ageing method, and list any report you need that is missing.

## 9. Known limitations and assumptions
1. This package describes software behaviour. It is not an audit, a tax opinion, or a statement of compliance.
2. Business Accounts is disabled and unrehearsed on real data; its journals are append-only and activation cannot be undone.
3. The state of day-close permissions in any existing database is unknown until the 0033 verification results exist.
4. No GST return filing, e-invoicing or e-way bill capability is claimed.
5. Payment-provider (gateway) webhooks are deferred; reconciliation is by the shop's own records and bank statement import.
6. There is no point-in-time recovery; backups are daily (`docs/backup-recovery.md`), so up to 24 hours of entries can be lost in a disaster and would have to be re-entered.
7. Test data throughout is synthetic. Nothing here was checked against any real client's books.
8. Owner-only actions (day close, bill cancellation) mean the owner must be available; a founder decision (D6) would be needed to change that.
9. Section statements marked [Not checked] are open items for a walkthrough, not assurances.

## 9A. Automated evidence that exists (executed 2026-12-28, synthetic data; it is not an accounting opinion)
| Behaviour | Test file | Result |
|---|---|---|
| Gross payments stay gross after a cancellation or refund, with the refund reported separately: cash, UPI, two methods on one bill, and a partial return refund (the totals reconcile to the payment rows) | `tests/reports/payments-received-gross.test.ts` | 4 cases pass |
| Cancelled cash bill shows the sale and the refund; the drawer is unchanged; day close, reopen with the shortage journal **reversed, not deleted**; journals never rewritten | `tests/cashbook/cashbook.test.ts`, `tests/acceptance/final-reconciliation.test.ts` | pass |
| Every journal balances, party balances equal ledgers, stock equals movements, trial balance balances, book cash equals cashbook after each step | same acceptance test | pass |
| The same business scenario survives a migration and a backup/restore with every table identical and the books still reconciling | `tests/db/migration-0034-business-data.test.ts`, `tests/db/backup-restore-business-data.test.ts` | pass on PostgreSQL 16 and 18 |
| Sales, cashbook, accounts, accounting and acceptance groups together | `tests/sales tests/cashbook tests/accounts tests/accounting tests/acceptance` plus the two report tests above | 24 files, 195 tests pass |

These show the software does what section 1 to 8 describe; they do not show that the treatment is right. The questions in sections 1 to 8 remain open for you.

## 10. Sign-off (to be completed by the accountant; engineering must not fill this in)

| Field | Entry |
|---|---|
| Accountant's name | |
| Firm and registration or membership number | |
| Client / shop reviewed | |
| Software commit and date shown to the accountant | |
| Date of review | |
| Method (walkthrough on demo company / document review / other) | |

| Area | Accept / Reject / Change requested | Findings and conditions |
|---|---|---|
| 1 Gross payments received, refunds separate (C1) | | |
| 2 Invoice cancellation and payment reversal | | |
| 3 Customer and supplier returns (A1, A2, B1) | | |
| 4 Owner-only day close (D1) and manager-closed days review | | |
| 5 Cashbook and reconciliation | | |
| 6 Business Accounts activation (E1 start rule, E2 opening balances, E3 input-GST policy, E4 chart of accounts) | | |
| 7 GST/tax items G1 to G10 (F2, F3, F4, F5) | | |
| 8 Reports and outstanding dues | | |
| 9 Limitations and assumptions acknowledged | | |

Overall conclusion (tick one): [ ] Approved as built   [ ] Approved with conditions below   [ ] Not approved   [ ] Not reviewed

Conditions, required changes and findings:

&nbsp;

&nbsp;

Accountant's signature: ______________________________   Date: ______________

Founder's recorded decision after the accountant's answers (decision register reference): ______________________________

**Until this sheet is completed and signed by the accountant, accountant approval is OPEN, Business Accounts stays off, and engineering will not describe any financial behaviour as approved.**

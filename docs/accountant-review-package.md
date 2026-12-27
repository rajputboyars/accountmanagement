# Accountant review package

**Purpose:** what the client's chartered accountant (or the founder's accountant) is asked to review and sign off before Nexora is used for a real shop's books. **Status: OPEN. No accountant has reviewed any of this, and nothing below is an approval.** Everything here describes behaviour that already exists in the software, so the accountant reviews it as built; none of it is a proposal to change it.

How to read this document: **"Behaviour"** is what the software does today (verified by the tests named). **"Question"** is what the accountant is asked to confirm or reject. **"Recommendation"** is the engineering team's suggestion only, never an approval. The accountant's answers are recorded in the sign-off table at the end; the founder's decisions are in `docs/founder-decision-register.md`, not here.

## 1. Customer returns and refunds

**Behaviour** (`src/modules/sales/returns.ts`, `tests/sales/returns-refund-cap.test.ts`):
- A sales return posts a credit note. It can be settled by **reducing the customer's dues** ("ledger") or by **paying money back** (cash, UPI or bank).
- Money can only go back for money that came in. The most that can be paid back is what the customer has actually paid on that bill (net of refunds already paid on it) or, for a registered customer, the credit they would hold on their account after the credit note. Anything above that is refused with a message telling the user to reduce dues instead.
- Reason: returning a credit sale with a cash settlement would otherwise pay out money the shop never received and leave the dues standing.
- A cancelled bill cannot be returned against. A return above the staff return limit needs the owner's approval.

**Question A1:** Is "refund up to money actually received, the rest reduces dues" acceptable for the shop's books and GST credit-note treatment?
**Question A2:** Are there cases the accountant needs that this blocks (for example a goodwill cash payment on a credit sale)? Today these must be recorded as a separate, owner-approved entry.

## 2. Supplier returns and refunds

**Behaviour** (`src/modules/purchasing/returns.ts`, same test area): a purchase return posts a debit note, settled as "credit" (reduces what the shop owes) or "refund" (supplier pays money back). A refund is only allowed up to the credit the supplier holds with the shop after the debit note. A supplier the shop still owes has nothing to refund, so the return reduces what is owed.

**Question B1:** Is this the right treatment for supplier debit notes, including input-GST reversal timing?

## 3. "Payments received" is gross; refunds are shown separately

**Behaviour:** when a bill is cancelled and its payment refunded, the original receipt stays in the **gross** "Payments received" figure and the refund is reported on its own line, so the dashboard shows both what came in and what went back. Accounting entries are not changed by this display choice. The founder approved this on 2026-12-25 (register: `docs/PRODUCTION_READINESS_GATE.md`). It is a reporting presentation, not a tax position.

**Question C1:** Does the accountant want gross-with-separate-refunds (current), or net of refunds, for the client's own reporting? A change would be a founder decision and a code change.

## 4. Owner-only day closing

**Behaviour:** only the owner can close or reopen a day (`day.close`, `day.reopen`). Closing locks the day for money writes, takes the counted drawer, and, when Business Accounts is on, posts a cash-short or cash-extra journal. Reopening is audited. Managers cannot close the day.

**Historical implication (important):** migration 0033 as originally merged switched manager `day.close` **on** for existing shops. Editing the migration file does not change databases that already ran it. Until the database owner runs the read-only check in `docs/migration-0033-day-close-verification.md`, it is **unknown** whether any existing database has managers allowed, or whether a manager has ever closed a day. Day closings made by a manager are valid records and are not altered by any correction. The accountant is asked to:
- review the list of days closed by a manager (query A5/A6 in the verification package) once the database owner supplies it, and
- confirm whether those days need any review under the shop's own procedures.

**Question D1:** Is owner-only closing right for the client's control environment, or should a trusted manager be allowed to close (a founder decision with a database change, not a screen setting)?

## 5. Business Accounts: activation requirements

**Behaviour** (`src/modules/accounting/service.ts`): Business Accounts is **switched on once and cannot be switched off**. Activation takes a coverage start date (not in the future beyond tomorrow); the books cover that date onward and **nothing earlier is ever posted**. Business already recorded on or after the start date blocks activation. Opening balances are entered next as at the day before the start (any unexplained difference is held in a clearing balance until it is confirmed, `confirmOpeningBalances`); the input-GST policy defaults to "review", which decides nothing until the shop's CA chooses. Entries are append-only; mistakes are fixed by reversals.

**Decision still required before activation, per client:** coverage start date; opening balances as at the day before; input-GST policy; chart of accounts review; who is the preparer and who approves. **Business Accounts stays disabled for every real client until the accountant signs off** (approved rule).

**Question E1-E4:** Approve the coverage start rule, the opening-balance method, the input-GST policy choice and the chart of accounts? (Record one answer each.)

## 6. Other accounting and tax points from the readiness documents

| # | Point | Source | Status |
|---|---|---|---|
| F1 | Profit is shown only when every sold item has a cost price; it is gross profit | `docs/launch-readiness.md` | Informational |
| F2 | Half-up rounding per line and per GST rate group; the bill total is rounded to the rupee | `CLAUDE.md` integrity rules, `docs/spec-digest.md` | Accountant to confirm GST invoice presentation |
| F3 | Cost is a weighted average on each receipt | `docs/spec-digest.md` | Accountant to confirm inventory valuation method |
| F4 | GST return filing exports, e-invoicing and e-way bills: the readiness documents do not say these are supported or required | none | **Open question:** the accountant states whether the client needs any of them at go-live; nothing is claimed either way |
| F5 | Financial-year rollover and invoice numbering by series | `docs/client-deployment.md` (business set-up list) | Accountant to confirm prefixes and FY start |
| F6 | Payment-provider (gateway) webhooks are deferred from the first release | approved rule | Informational |

## 7. Sign-off record (to be completed by the accountant, not by engineering)

| Item | Accountant answer (accept / reject / change requested) | Name, date |
|---|---|---|
| A1, A2 customer refunds | | |
| B1 supplier refunds | | |
| C1 gross payments, separate refunds | | |
| D1 owner-only day closing; review of manager closings | | |
| E1 coverage start rule | | |
| E2 opening balances method | | |
| E3 input-GST policy | | |
| E4 chart of accounts | | |
| F2, F3, F5 | | |

Until this table is completed by the accountant, **accountant approval is OPEN** and Business Accounts remains off.

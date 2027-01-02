# Rules of engagement and evidence collection

## Allowed
Any technique against the disposable installation built in `01-test-environment-setup.md`, including white-box source review, automated scanners, fuzzing at non-network-saturating rates, and exploitation attempts that only affect that installation.

## Prohibited
- Any production, staging or client system, database or data; any real customer or personal data.
- Using historical or real credentials, a live SMS or payment provider account, or real phone numbers you do not own.
- Denial of service at network scale; attacks on the SMS provider, registrar, DNS provider, GitHub or other third parties; social engineering of the founder or client.
- Destructive testing outside the disposable project (no deleting other Docker projects, volumes or host files).
- Publishing, sharing or retaining findings, secrets or artefacts outside the agreed channel; disclosure timing follows the written agreement.

If you find real secrets or real personal data anywhere, **stop, do not use them**, and report it to the contact immediately.

## Agreement before starting (in writing)
Testing window, named contact on each side, commit under test, environment description, and acceptance of this scope. Both sides sign (evidence item 2).

## Evidence you keep for every case
- Exact request and response (method, URL, headers, body, status) or the exact command and output.
- Timestamps and the account/role used.
- Tool names and versions.
- Redact secrets, OTPs, cookies and PINs in anything you store or send; say where you redacted.
- One file per case or finding in an `evidence/` folder, named `case-<nn>-<short>.txt` or `F-<nn>-<short>.*`, referenced from the results sheet.

## Evidence you must deliver
The list in `../security-test-scope.md` section 7 (items 1-9): independence statement, signed scope confirmation, method and standards (for example OWASP ASVS or WSTG), per-case results, findings, retest report, coverage statement, data-handling confirmation, signed final report plus a client summary.

## Data handling
Confirm in the final report that only synthetic data was used and that test artefacts and credentials were destroyed or returned.

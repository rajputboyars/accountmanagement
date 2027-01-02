# Nexora public demo (Netlify Free + Neon Free)

This is our own hosted product demonstration. It is **not** a client installation and **never** holds real data. A client who approves is installed on their own infrastructure with `docs/client-deployment.md`.

| Part | Choice |
| --- | --- |
| App hosting | Netlify Free (`*.netlify.app`), deployed from the release branch. Netlify detects Next.js and installs its own runtime at build time. `netlify.toml` only sets the build command and Node 22 |
| Database | A **separate, new** Neon Free project used only for the demo. Never the staging project, never the historical Production database, never the exposed historical owner credential |
| Not used | Vercel Hobby (personal, non-commercial terms), any custom domain, any paid plan, any SMS provider |

## How visitors get in ("Explore the demo")

- With `DEMO_MODE=true` the sign-in page shows one button, **Explore the demo**, and a plain notice that this is a demonstration with sample data and that no SMS is sent.
- The button takes **no input**. The server resolves one fixed synthetic identity: the active owner with the fictional phone `9000000001` of the shop whose settings carry `demo: true` (written only by the demo seed). A visitor cannot choose a user, shop or role.
- The session lasts **2 hours**, is server-side (only a hash is stored), is audited (`demo.session_started`), and is limited to 6 per caller per hour and 120 per hour overall (counted in the existing `otp_requests` counter table; callers are keyed by a peppered hash of the IP, never stored raw). Signing out ends it.
- Phone-and-code sign-in is switched off on the demo (it would let a visitor pick a sample user). No code is shown, nothing pretends to send an SMS.
- Server-side guards (`src/server/demo-guard.ts`) refuse, whatever the role: adding or changing staff, ending staff access, setting the approval PIN, ending other sign-ins, and switching on Business Accounts (irreversible and shared by all visitors). Every other action goes through the normal permission checks. `day.close` stays owner-only; the demo identity is the owner, so visitors can try it.
- All visitors share one sample shop. Concurrent visitors see each other's changes. That is acceptable for a demo and is stated on the login screen.
- Outside the demo `DEMO_MODE` is not set: `startDemoSession` answers "not found", and the environment check refuses `SMS_PROVIDER=console` in production and `SMS_PROVIDER=demo` without `DEMO_MODE=true`. The client preflight refuses any `DEMO_*` setting.

## Synthetic data

`db/seed/sample-shop.ts` (base) and `db/seed/demo-activity.ts` (history), both refusing to run unless `DEMO_MODE=true` and `DEMO_SEED=true`:

- Fictional shop "Sharma Sanitary & Hardware" (Jaipur), a placeholder GSTIN, fictional people and phone numbers (`90000xxxxx`), 8 building-material products with units, slabs and GST rates, 5 account customers plus walk-in, 3 suppliers, opening stock and opening balances recorded as movements and ledger entries.
- Through the real services (so prices, GST, stock, balances, cashbook and audit come from the product code): 2 goods receipts, cash, UPI, credit and part-paid bills, a customer receipt in cash and UPI, a supplier payment, one cancelled bill, one partial return with a cash refund, a damage adjustment and two expenses.
- `tests/acceptance/public-demo.test.ts` runs both scripts against a disposable database and checks: stock equals movements, party balances equal ledgers, every bill's total equals taxable + CGST + SGST + IGST + round-off and its lines, the marker prevents a second run, the demo access path, rate limits and guards.
- Business Accounts stay **off** in the demo (switching them on is irreversible and needs an accountant's sign-off in a real shop). The accounting screens therefore show their "not switched on" state.

### Seed, reset, reseed

Seeding only ever **adds**; it never deletes or updates. Run it against an empty, freshly migrated demo database:

```bash
# owner connection only for the base seed; the activity script uses the restricted runtime role
DEMO_MODE=true DEMO_SEED=true DATABASE_MIGRATION_URL=<demo owner url> npx tsx db/seed/sample-shop.ts
DEMO_MODE=true DEMO_SEED=true APP_DATABASE_URL=<demo runtime url> OTP_PEPPER=<demo pepper> npx tsx db/seed/demo-activity.ts
```

A second run of the activity script prints "nothing added". If it finds invoices but no marker (a half-finished run) it refuses. **There is no automatic reset.** To reset the demo, create a new Neon branch or project from scratch (never reuse another database), run migrate (`npm run db:migrate`, which also applies the grants) and the two seed commands, then update the two connection-string variables on Netlify and redeploy. Only do this against a database you have confirmed is the demo database.

## Netlify configuration checklist

Set in Netlify, scope "Functions" and "Runtime" (not "Builds": nothing in the build reads them), all marked secret except the plain flags. Nothing is `NEXT_PUBLIC_*`.

| Variable | Secret | Demo value | Notes |
| --- | --- | --- | --- |
| `APP_DATABASE_URL` | yes | Neon **pooled** (`-pooler`) host, user `nexora_app`, `sslmode=require` | The only database variable the running app gets. The app refuses any other role name |
| `DATABASE_POOL_MAX` | no | `3` | Serverless: keep per-instance pools small |
| `OTP_PEPPER` | yes | fresh random 64 hex characters | Also keys the demo's IP counters |
| `SMS_PROVIDER` | no | `demo` | Needs `DEMO_MODE=true`. No SMS is ever sent |
| `DEMO_MODE` | no | `true` | Turns on Explore the demo, the banner and the demo guards |
| `SESSION_COOKIE_NAME` | no | default | Cookie is `__Host-` prefixed in production |
| `SETUP_TOKEN` | - | **not set** | `/setup` stays disabled; the demo shop comes from the seed |
| `CLIENT_IP_HEADER` | yes on Netlify | `x-nf-client-connection-ip` | Edge-set client address; see "Proxy" below |
| `TRUSTED_PROXY_HOPS` | no | `1` | Only used when `CLIENT_IP_HEADER` is not set |

Never set on the demo: `DATABASE_MIGRATION_URL` (owner credential; used only from a trusted machine to migrate and seed), `MSG91_*`, `DEMO_SEED` (a seeding-only flag), any Production value. Health expectations: `/api/health` returns 200 with `database: ok`, `migrations: current`, `config: ok`; it returns 503 `degraded` when the sign-in settings or the database are unusable (without saying which setting).

Proxy: tested on the live Netlify site, Netlify passes a client-supplied `X-Forwarded-For` through unchanged, so counting it from the right let a caller choose its own rate-limit bucket. On Netlify set `CLIENT_IP_HEADER=x-nf-client-connection-ip`; the app then uses that edge-set header first. Re-test with forged `X-Forwarded-For` and forged `x-nf-client-connection-ip` headers after any hosting change. The global limit (120 demo sessions an hour) holds either way.

## Free-tier limits and what happens at the limit

- Netlify Free is credit-based per month; when credits run out, production deploys and functions are paused until the next cycle or an upgrade (check the current limit, usage page and notification settings in the Netlify team's Billing page). Do not enable paid overage.
- Neon Free has monthly compute-hour, storage and egress allowances; compute **suspends after about five minutes of inactivity** and wakes on the next request (first request after idle is slow). When allowances run out, compute is suspended until the allowance resets.
- Treat the demo as disposable: it may be slow after idle, unavailable at the limits, and is recreated from seed rather than repaired.

## Deployment record (no secrets)

- Site: `https://nexora-business-demo.netlify.app`, Netlify Free (300 credits a month; each production deploy costs about 15, so roughly 20 deploys a month). Publishes branch `release/client-readiness-2026-12-25`. Project visibility is set to Public for production; deploy previews stay private.
- Database: standalone Neon Free project `nexora-public-demo` (organisation `nexora-demo`, AWS us-east-2, PostgreSQL 18). Separate from staging and from the historical Production database. The site connects as role `nexora_app` through the pooled host.
- Live acceptance (Chrome, real HTTPS site): cash bill, cancellation with a separate refund, customer receipt, part-paid bill, expense, damage adjustment, goods receipt, supplier payment, reports, session expiry after 2 hours, logout, route protection, fresh-session persistence, staff guard message, and the per-caller limit with forged headers.
- Shared configuration is read-only: business details, GST, invoice settings, staff limits, godowns, staff, owner PIN, other sign-ins, Business Accounts and data import are refused on the server (`assertNotDemo`) and shown disabled with an explanation. Trading (bills, returns, receipts, purchases, payments, expenses, stock adjustments, cashbook) stays open.
- Still editable by any visitor, by design: products, prices and pricing rules, customers and suppliers (names and contact details), and the transactions above. A visitor can therefore make the sample data untidy or run stock down. Reset: there is no automatic reset; follow "Seed, reset, reseed" above (a fresh database, migrate, both seeds, update the two Netlify variables, redeploy). Do this after a busy day or before sharing the link.
- Session end: the app shows a "session has ended" notice and goes to sign-in at the 2-hour mark (and when a failed save finds the session gone); a form submitted without a session gets a 401 `AUTH_EXPIRED` answer instead of a redirect page. Nothing is saved from a refused submission, and retrying a save uses the same idempotency key, so a bill is never saved twice.

## Moving a client to paid infrastructure

1. Do not copy the demo database or its credentials. Create a new client-specific PostgreSQL database and new owner/runtime passwords in the client's own secret store.
2. Follow `docs/client-deployment.md` (server, domain, HTTPS, MSG91 account with credits, sender ID and DLT-approved template, off-server encrypted backups, first administrator through `/setup`, owner PIN).
3. The client's variables never include `DEMO_MODE`, `DEMO_SEED` or `SMS_PROVIDER=demo`; the preflight refuses them.
4. Import the client's real data (opening stock, balances) through the application's own import and opening-balance screens, not by restoring the demo.
5. Business Accounts only after the client's accountant signs off.

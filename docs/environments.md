# Environments and configuration

One codebase, five kinds of installation. Each installation is its own deployment with its own database (a client never shares a database, server or secrets with another client, the demo or staging). The kind is set with `APP_ENV`; the server checks the whole environment when it starts and refuses to run (listing variable names and reasons, never values) if the mix is wrong. `/api/health` reports `config: "invalid"` (HTTP 503) for the sign-in part of the same check.

| | development | test | demo | staging | production (client) |
| --- | --- | --- | --- | --- | --- |
| `APP_ENV` | unset or `development` | set by the test setup | `demo` (unset also works: `DEMO_MODE=true` implies it) | `staging` | `production` (fixed in `deploy/docker-compose.client.yml`; unset on an unlabelled `NODE_ENV=production` server also means production) |
| `NODE_ENV` | `development` | `test` | `production` | `production` | `production` |
| `SMS_PROVIDER` | `console` (codes print in the server terminal) | `console` | `demo` only | `msg91` | `msg91` |
| `DEMO_MODE` | optional (for a local demo rehearsal) | no | `true` | **refused** | **refused** |
| `SEED_ALLOW`, `DEMO_SEED` | local sample shop only | n/a | demo seed only (run from a trusted machine, never in the app) | **refused** | **refused** |
| Data | sample | synthetic | synthetic, public | synthetic | the client's real data |
| Database | local Docker | disposable Testcontainers | dedicated demo database | dedicated staging database | dedicated client database |
| Template | `.env.example` | n/a | `deploy/env.demo.example` | `deploy/env.staging.example` | `deploy/env.client.example` |

## Rules the server enforces (src/server/env.ts)
- `DEMO_MODE=true` needs `SMS_PROVIDER=demo`; `SMS_PROVIDER=demo` needs `DEMO_MODE=true`; a demo can never use a real SMS provider.
- `staging` and `production` need `SMS_PROVIDER=msg91` (with key and DLT template), refuse `DEMO_MODE`, `SEED_ALLOW` and `DEMO_SEED`, and the console provider is refused whenever `NODE_ENV=production`.
- `isDemoMode()` is false for staging and production even if `DEMO_MODE=true` leaks into their environment, so demo sign-in ("Explore the demo") cannot start there; the demo sign-in also needs a shop flagged `demo` by the demo seed.
- The runtime database role must be the restricted `nexora_app` role (owner, admin, postgres and superuser names are refused) and must differ from the migration role; the app never reads `DATABASE_URL`.
- `OTP_PEPPER`, `SETUP_TOKEN` and `CRON_SECRET` (when set) need 32+ characters; an empty `SETUP_TOKEN` disables first-run setup.
- Validation runs once at server start (`src/instrumentation.ts`, production only, not during `next build`) and again on first use of each group.

## Per-client configuration without code changes
Everything client-specific is environment or data: domain (`NEXORA_DOMAIN`), SMS account and template, secrets, backup passphrase file, proxy hops (`TRUSTED_PROXY_HOPS` or `CLIENT_IP_HEADER`), shop name, GST, invoice series, staff and permissions (set in the app after `/setup`). See `docs/client-deployment.md` (variable table, install, backup, upgrade) and run `node scripts/client-preflight.mjs deploy/.env` before installing.

## Staying separate
- Never reuse a secret, database or Netlify/Vercel project between two kinds above.
- The public demo database holds only synthetic data and is reset by a fresh database (see `docs/public-demo.md`), never by pointing the demo at real data.
- Secrets live only in the host's environment settings or the client's server-side `deploy/.env` (mode 600). No `NEXT_PUBLIC_*` variable exists; a test fails if one is added or a client component reads the environment.

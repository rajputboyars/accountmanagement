#!/usr/bin/env bash
# CI gate for the strict (report-only) CSP. Builds the application, serves it against a THROWAWAY PostgreSQL container with
# SYNTHETIC settings, and runs the real page checks (scripts/csp-live-check.mjs) plus the production smoke test against it.
# If a Next.js upgrade or a layout change alters the inline scripts of the static shell, the allowed hash (src/server/csp.ts
# NEXT_TIMING_SCRIPT_HASH) no longer matches and this fails here, in CI, instead of at a client's install.
# Safe by construction: every secret is generated on the spot and never printed; no SMS is sent (a sign-in is never requested);
# no external service, production or staging database is contacted; the container and the server are removed on exit.
# Needs Docker, openssl, curl, node and an installed project (npm ci). Usage: scripts/ci-csp-smoke.sh
set -euo pipefail
cd "$(dirname "$0")/.."
# Next.js and drizzle-kit load .env files by themselves; a developer's real values must never reach this synthetic run.
for f in .env .env.local .env.production .env.production.local .env.development .env.development.local; do
  if [ -e "$f" ] && [ "${CSP_SMOKE_ALLOW_ENV_FILES:-}" != "1" ]; then echo "refused: $f exists and would be loaded by the build. Run this in a clean checkout (as CI does)." >&2; exit 2; fi
done
name="nexora-csp-smoke-$$"; work="$(mktemp -d)"; app_pid=""
cleanup() { [ -z "$app_pid" ] || kill "$app_pid" 2>/dev/null || true; docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT
rand() { openssl rand -hex "${1:-16}"; }
owner_pw="$(rand)"; app_pw="$(rand)"

echo "[csp-smoke] starting a throwaway PostgreSQL..."
export MSYS_NO_PATHCONV=1 # Git Bash on Windows would rewrite container paths; no effect elsewhere
# The role-creating init script is copied in (not bind-mounted), so this works the same on Linux, macOS and Windows.
docker create --name "$name" -e POSTGRES_DB=nexora -e POSTGRES_USER=nexora_owner -e POSTGRES_PASSWORD="$owner_pw" -e NEXORA_APP_PASSWORD="$app_pw" \
  -p 127.0.0.1::5432 "${PG_IMAGE:-postgres:16-alpine}" >/dev/null
docker cp db/docker/init/. "$name:/docker-entrypoint-initdb.d/"
docker start "$name" >/dev/null
db_port="$(docker port "$name" 5432/tcp | head -1 | sed 's/.*://')"
for _ in $(seq 1 60); do docker exec "$name" pg_isready -h 127.0.0.1 -U nexora_owner -d nexora >/dev/null 2>&1 && break; sleep 2; done
docker exec "$name" pg_isready -h 127.0.0.1 -U nexora_owner -d nexora >/dev/null || { echo "[csp-smoke] the database did not start" >&2; exit 1; }

echo "[csp-smoke] migrating (as the schema owner, which exists only for this step)..."
DATABASE_MIGRATION_URL="postgres://nexora_owner:$owner_pw@127.0.0.1:$db_port/nexora" npm run db:migrate >"$work/migrate.log" 2>&1 || { tail -20 "$work/migrate.log" >&2; echo "[csp-smoke] migration failed" >&2; exit 1; }

# The runtime configuration of a client install, with generated placeholders (the validator checks presence and length only).
export APP_ENV=production APP_DATABASE_URL="postgres://nexora_app:$app_pw@127.0.0.1:$db_port/nexora" \
  OTP_PEPPER="$(rand 32)" CRON_SECRET="$(rand 32)" SETUP_TOKEN="$(rand 32)" \
  SMS_PROVIDER=msg91 MSG91_AUTH_KEY="ci-synthetic-$(rand 12)" MSG91_TEMPLATE_ID="ci-synthetic-template"
unset DATABASE_MIGRATION_URL DATABASE_URL DATABASE_URL_UNPOOLED DEMO_MODE DEMO_SEED SEED_ALLOW
echo "[csp-smoke] building..."
npm run build >"$work/build.log" 2>&1 || { tail -40 "$work/build.log" >&2; echo "[csp-smoke] build failed" >&2; exit 1; }

port=$((20000 + RANDOM % 20000)); base="http://127.0.0.1:$port"
echo "[csp-smoke] serving on $base ..."
PORT="$port" HOSTNAME=127.0.0.1 NODE_ENV=production node scripts/serve.mjs >"$work/app.log" 2>&1 &
app_pid=$!
ok=0; for _ in $(seq 1 60); do curl -fsS -m 3 "$base/api/health" >/dev/null 2>&1 && { ok=1; break; }; kill -0 "$app_pid" 2>/dev/null || break; sleep 2; done
[ "$ok" = 1 ] || { tail -30 "$work/app.log" >&2; echo "[csp-smoke] the application did not become healthy" >&2; exit 1; }

node scripts/csp-live-check.mjs "$base" /login,/setup || { echo "[csp-smoke] FAILED: the strict CSP no longer fits the generated pages. See docs/csp-investigation.md section 7 (re-measure NEXT_TIMING_SCRIPT_HASH)." >&2; exit 1; }
SETUP_EXPECT=open node scripts/smoke-test.mjs "$base" || { echo "[csp-smoke] FAILED: smoke test" >&2; exit 1; }
echo "[csp-smoke] OK"

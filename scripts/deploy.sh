#!/usr/bin/env bash
# Repeatable deployment for ONE isolated client installation (Docker Compose, one server).
#   scripts/deploy.sh install   [--env deploy/.env]            first install: preflight, build, database, migrate, start, smoke test
#   scripts/deploy.sh upgrade   [--env deploy/.env] [--force]  verified backup, build, migrate, start, smoke test; stops loudly on any failure
#   scripts/deploy.sh rollback  [--env deploy/.env]            put the PREVIOUS release's image back (application only; see the guide for database rollback)
#   scripts/deploy.sh status    [--env deploy/.env]            running version, health, last deploy result
# Isolation: every client has its own env file, its own Compose project (COMPOSE_PROJECT_NAME), so its own containers, database volume and backups.
# Nothing here reads or prints secret values. The result of the last run is written to deploy/.deploy-state (not committed).
set -euo pipefail
cd "$(dirname "$0")/.."
cmd="${1:-}"; shift || true
envfile="deploy/.env"; force=0
while [ $# -gt 0 ]; do case "$1" in --env) envfile="$2"; shift 2;; --force) force=1; shift;; *) echo "unknown option $1" >&2; exit 2;; esac; done
[ -f "$envfile" ] || { echo "No env file at $envfile. Copy deploy/env.client.example, fill it in, keep it out of Git." >&2; exit 2; }
state="deploy/.deploy-state"
dc() { docker compose -p "${COMPOSE_PROJECT_NAME:-nexora}" -f deploy/docker-compose.client.yml --env-file "$envfile" "$@"; }
# Read with the same parser as the preflight (scripts/lib/env-file.mjs), so this script, the preflight and Docker Compose see the same values.
getvar() { node scripts/lib/env-get.mjs "$envfile" "$1" 2>/dev/null || true; }
node scripts/lib/env-get.mjs "$envfile" --check || { echo "Fix $envfile (the lines above), then run again. Nothing was changed." >&2; exit 2; }
COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-$(getvar COMPOSE_PROJECT_NAME)}"; COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-nexora}"
port="$(getvar NEXORA_APP_PORT)"; port="${port:-3000}"
version="${NEXORA_VERSION:-$(getvar NEXORA_VERSION)}"; export NEXORA_VERSION="${version:-local}"
local_url="http://127.0.0.1:$port"
note() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >> "$state"; }
die() { echo "" >&2; echo "DEPLOY FAILED: $1" >&2; note "FAILED $cmd $NEXORA_VERSION: $1"; exit 1; }

wait_health() { # up to $1 seconds for database ok + migrations current + config ok
  local deadline=$((SECONDS + $1)) body=""
  while [ $SECONDS -lt $deadline ]; do
    body="$(curl -fsS -m 5 "$local_url/api/health" 2>/dev/null || true)"
    case "$body" in *'"status":"ok"'*) return 0;; esac; sleep 3
  done
  echo "last health answer: ${body:-none}" >&2; return 1
}
smoke() { SETUP_EXPECT="$1" CRON_SECRET="$(getvar CRON_SECRET)" EXPECT_VERSION="$NEXORA_VERSION" node scripts/smoke-test.mjs "$local_url"; }
current_version() { dc ps --format '{{.Image}}' app 2>/dev/null | head -1 | sed 's/.*://' || true; }
# The image the RUNNING container was created from (its id), which stays the same even after a rebuild moves the tag.
running_image_id() { local c; c="$(dc ps -q app 2>/dev/null | head -1)"; [ -n "$c" ] || return 0; docker inspect --format '{{.Image}}' "$c" 2>/dev/null | sed 's/^sha256://' || true; }
# Keep the running release under an IMMUTABLE tag (its image id is part of the name) before anything is built: a rebuild of the same
# release tag (upgrade --force) would otherwise overwrite the only image a rollback can return to. Prints the retained tag.
retain_image() {
  local id; id="$(running_image_id)"
  [ -n "$id" ] || id="$(docker image inspect "nexora:$1" --format '{{.Id}}' 2>/dev/null | sed 's/^sha256://')"
  [ -n "$id" ] || return 1
  local name="${1%-img*}-img${id:0:12}"
  docker tag "$id" "nexora:$name" >/dev/null 2>&1 || return 1
  printf '%s' "$name"
}
preflight() { node scripts/client-preflight.mjs "$envfile" --require-local-files || die "preflight refused this configuration (names and rules are listed above)"; }
migrate() {
  dc up -d db; echo "waiting for the database..."; dc up -d --wait db >/dev/null || die "the database did not become healthy"
  dc --profile ops run --rm migrate || die "migration failed. The application was NOT started or changed. All pending migrations of one run share a single transaction, so a failure rolls the whole batch back and the database stays at the previous release's schema: read the error, fix the cause, run again (it is re-runnable). If you cannot fix it, restore the pre-upgrade backup (docs/backup-recovery.md)."
}

# One deployment at a time per installation: a second run (or a forgotten one) would race on containers, migrations and state files.
case "$cmd" in install|upgrade|rollback)
  lock="deploy/.deploy-lock-$COMPOSE_PROJECT_NAME"
  mkdir "$lock" 2>/dev/null || { echo "DEPLOY REFUSED: another deploy for project $COMPOSE_PROJECT_NAME is running (or a crashed one left $lock: check, then remove that folder)." >&2; exit 1; }
  trap 'rmdir "$lock" 2>/dev/null || true' EXIT;;
esac

# Rollback health: the old code may see a NEWER database ("ahead", status degraded, HTTP 503) and still serve: that is expected here.
wait_serving() {
  local deadline=$((SECONDS + $1)) body=""
  while [ $SECONDS -lt $deadline ]; do
    body="$(curl -sS -m 5 "$local_url/api/health" 2>/dev/null || true)"
    case "$body" in *'"database":"ok"'*'"config":"ok"'*) case "$body" in *'"migrations":"current"'*|*'"migrations":"ahead"'*) return 0;; esac;; esac; sleep 3
  done
  echo "last health answer: ${body:-none}" >&2; return 1
}

case "$cmd" in
  install)
    preflight
    dc build app migrate || die "image build failed"
    migrate
    dc up -d app || die "the application container did not start"
    wait_health 120 || die "the application did not become healthy within 2 minutes. Inspect: docker compose -p $COMPOSE_PROJECT_NAME logs app"
    smoke open || die "smoke test failed (above). Do not hand over."
    note "OK install $NEXORA_VERSION"
    echo; echo "INSTALL OK ($NEXORA_VERSION). Next: HTTPS proxy (docker compose --profile proxy up -d proxy), then open /setup with the SETUP_TOKEN, create the owner, remove SETUP_TOKEN, restart the app."
    ;;
  upgrade)
    preflight
    prev="$(current_version)"; [ -n "$prev" ] || die "no running installation found for project $COMPOSE_PROJECT_NAME: use install"
    [ "$prev" != "$NEXORA_VERSION" ] || [ "$force" = 1 ] || die "NEXORA_VERSION is already $prev: set a new release tag in $envfile (or --force to rebuild the same tag; the running image is kept under an immutable tag for rollback)"
    echo "Taking and verifying a backup before changing anything..."
    dc --profile ops run --rm backup || die "the pre-upgrade backup failed or did not verify. Nothing was changed."
    kept="$(retain_image "$prev")" || die "the running release image ($prev) could not be preserved for rollback. Nothing was changed."
    dc build app migrate || die "image build failed. The running version ($prev) was not touched."
    migrate
    printf '%s\n' "$kept" > deploy/.previous-version
    dc up -d app || die "the new container did not start. Roll back with: scripts/deploy.sh rollback"
    wait_health 120 || die "version $NEXORA_VERSION is not healthy. Roll back the application with: scripts/deploy.sh rollback (the database stays migrated; see docs/client-deployment.md section 9)"
    smoke closed || die "smoke test failed after upgrade. Roll back with: scripts/deploy.sh rollback"
    note "OK upgrade $prev -> $NEXORA_VERSION"; echo; echo "UPGRADE OK: $prev -> $NEXORA_VERSION. Keep the pre-upgrade backup for several days."
    ;;
  rollback)
    prev="$(cat deploy/.previous-version 2>/dev/null || true)"; [ -n "$prev" ] || die "no previous version recorded (deploy/.previous-version): pass NEXORA_VERSION=<tag> in the environment to choose one"
    docker image inspect "nexora:$prev" >/dev/null 2>&1 || die "image nexora:$prev no longer exists on this server: rebuild it from its release tag, or restore the database backup"
    target_id="$(docker image inspect "nexora:$prev" --format '{{.Id}}' 2>/dev/null | sed 's/^sha256://')"; now_id="$(running_image_id)"
    [ -z "$now_id" ] || [ "$now_id" != "$target_id" ] || die "the previous release image is identical to the one already running, so a rollback would change nothing (a rebuild of the same code, or the rollback was already done). Fix the cause in the data or configuration, or rebuild an older release from its Git tag and set NEXORA_VERSION to it. Nothing was changed."
    NEXORA_VERSION="$prev" dc up -d app || die "the previous image did not start"
    NEXORA_VERSION="$prev" wait_serving 120 || die "the previous version $prev is not serving (database or configuration check failed above). Inspect: docker compose -p $COMPOSE_PROJECT_NAME logs app; if the database must go back too, restore the pre-upgrade backup (docs/backup-recovery.md)"
    note "ROLLED BACK application to $prev"; echo "Application is running $prev. The database was NOT reverted. If data must also go back, restore the pre-upgrade backup (docs/backup-recovery.md)."
    ;;
  status)
    echo "project: $COMPOSE_PROJECT_NAME   configured version: $NEXORA_VERSION   running: $(current_version)"
    curl -fsS -m 5 "$local_url/api/health" 2>/dev/null || echo "health: no answer"; echo
    tail -5 "$state" 2>/dev/null || echo "no deploy history yet"
    ;;
  *) echo "usage: scripts/deploy.sh <install|upgrade|rollback|status> [--env FILE] [--force]" >&2; exit 2 ;;
esac

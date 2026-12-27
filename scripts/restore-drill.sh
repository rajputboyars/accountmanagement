#!/usr/bin/env bash
# Proves a backup restores: restores it into a NEW scratch database on a server you point it at, runs the reconciliation
# (scripts/verify-restore.sql), then drops the scratch database. Never touches the live database: the scratch name is always
# nexora_drill_<timestamp>, and the script refuses to drop anything else. Needs the schema OWNER connection of a server where
# the roles already exist (the live server is fine: the drill is a separate database; a different server is better).
# Usage: BACKUP_PASSPHRASE_FILE=... DATABASE_MIGRATION_URL=<owner url of any database on the server> scripts/restore-drill.sh <backup.dump.gpg> [--keep]
# Prints PASS or FAIL and the reason, never row contents or credentials.
set -euo pipefail
: "${DATABASE_MIGRATION_URL:?set DATABASE_MIGRATION_URL (owner connection)}"
: "${BACKUP_PASSPHRASE_FILE:?set BACKUP_PASSPHRASE_FILE}"
file="${1:?usage: restore-drill.sh <backup.dump.gpg> [--keep]}"; keep="${2:-}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
scratch="nexora_drill_$(date -u +%Y%m%d%H%M%S)_$RANDOM"
# Same server, same credentials, other database name (a URL with the path replaced; query string kept).
base="${DATABASE_MIGRATION_URL%%\?*}"; query=""; [[ "$DATABASE_MIGRATION_URL" == *\?* ]] && query="?${DATABASE_MIGRATION_URL#*\?}"
admin_url="${base%/*}/postgres$query"; target_url="${base%/*}/$scratch$query"
cleanup() { if [ "$keep" != "--keep" ] && [[ "$scratch" == nexora_drill_* ]]; then psql "$admin_url" -Atqc "drop database if exists \"$scratch\"" >/dev/null 2>&1 || echo "WARNING: could not drop scratch database $scratch; drop it by hand" >&2; fi; }
trap cleanup EXIT
fail() { echo "DRILL FAIL: $1" >&2; exit 1; }
"$here/verify-backup.sh" "$file" >/dev/null || fail "the backup file is not intact or the passphrase is wrong"
psql "$admin_url" -Atqc "create database \"$scratch\"" >/dev/null || fail "cannot create the scratch database (the owner role needs CREATEDB)"
DATABASE_MIGRATION_URL="$target_url" "$here/restore.sh" "$file" >/dev/null || fail "pg_restore failed"
result=$(psql "$target_url" -v ON_ERROR_STOP=1 -q -f "$here/verify-restore.sql" 2>&1) || { echo "$result" | grep -E "RESTORE CHECK FAILED" >&2 || true; fail "the restored books do not reconcile"; }
echo "$result" | grep -E "restore check" | sed 's/^psql:[^ ]* //; s/^NOTICE:  //'
echo "DRILL PASS: $(basename "$file") restored into a clean database and reconciled"

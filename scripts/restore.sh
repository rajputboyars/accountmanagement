#!/usr/bin/env bash
# Restore an encrypted backup into an EMPTY database (never over live data). Roles must already exist
# (see docs/client-deployment.md); grants are re-applied afterwards with `npm run db:grants`.
# Usage: BACKUP_PASSPHRASE_FILE=... DATABASE_MIGRATION_URL=<empty target, owner> scripts/restore.sh <backup.dump.gpg>
# If a restore stops partway (disk full, killed, lost connection) the target keeps a marker and is NOT reused automatically: the next
# run refuses, and scripts/restore-reset-partial.sh (explicit, guarded, same backup, named database) is the only way to empty it again.
set -euo pipefail
: "${DATABASE_MIGRATION_URL:?set DATABASE_MIGRATION_URL (owner of the EMPTY target database)}"
: "${BACKUP_PASSPHRASE_FILE:?set BACKUP_PASSPHRASE_FILE}"
file="${1:?usage: restore.sh <backup.dump.gpg>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/restore-marker.sh
. "$here/lib/restore-marker.sh"
[ -f "$file.sha256" ] || { echo "restore refused: $file.sha256 is missing" >&2; exit 1; }
( cd "$(dirname "$file")" && sha256sum -c "$(basename "$file").sha256" >/dev/null ) || { echo "restore refused: checksum does not match (file damaged or altered)" >&2; exit 1; }
sha=$(awk '{print $1; exit}' "$file.sha256")
[[ "$sha" =~ ^[0-9a-f]{64}$ ]] || { echo "restore refused: $file.sha256 does not hold a sha256 digest" >&2; exit 1; }
# One restore or reset at a time per database: the lock is taken BEFORE the emptiness check and kept until this script ends.
rc=0; lock_acquire || rc=$?
[ "$rc" != "1" ] || { echo "restore refused: another restore or reset is running on this database (it holds the restore lock). Nothing was changed." >&2; exit 1; }
[ "$rc" = "0" ] || { echo "restore refused: cannot take the restore lock on the target (cannot connect as its owner?)" >&2; exit 1; }
n=$(psql "$DATABASE_MIGRATION_URL" -Atc "select count(*) from pg_tables where schemaname='public'")
# Empty means no user object of any kind (not only no tables in public): other schemas, functions and types would be written over too.
objects=$(user_objects)
if [ "$n" != "0" ] || [ "$objects" != "0" ]; then
  if [ -n "$(marker_get)" ]; then
    echo "restore refused: target database is not empty ($n tables, $objects objects) and carries the marker of a restore that stopped partway." >&2
    echo "  It is NOT usable. To empty it again, only if it is a disposable restore target: scripts/restore-reset-partial.sh (see docs/client-deployment.md section 7)." >&2
  else
    echo "restore refused: target database is not empty ($n tables, $objects objects)" >&2
  fi
  exit 1
fi
others=$(other_sessions)
[ "$others" = "0" ] || { echo "restore refused: $others other connection(s) to the target database (an earlier restore may still be running). Nothing was changed." >&2; exit 1; }
started=0 finished=0
on_exit() {
  local rc=$?
  { [ "$started" = 1 ] && [ "$finished" = 0 ]; } || return $rc
  local left
  left=$(user_objects 2>/dev/null) || left=unknown
  if [ "$left" = 0 ]; then
    marker_clear 2>/dev/null || true
    echo "restore failed; nothing was written, the target is still empty and can be used again" >&2
  else
    echo "restore STOPPED PARTWAY: the target now holds a partial restore ($left objects) and is marked. Do not use it." >&2
    echo "  Nothing was dropped. If it is a disposable restore target, empty it with: scripts/restore-reset-partial.sh $file (docs/client-deployment.md section 7)." >&2
  fi
  return $rc
}
trap on_exit EXIT
oid=$(db_oid) || { echo "restore refused: cannot read the target database id" >&2; exit 1; }
marker="in-progress db=$oid sha256=$sha at=$(date -u +%Y%m%dT%H%M%SZ)"
marker_set "$marker" || { echo "restore refused: cannot record the restore marker on the target (it needs to be the database owner)" >&2; exit 1; }
started=1
gpg --batch --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --decrypt "$file" 2>/dev/null \
  | pg_restore --no-owner --no-privileges --exit-on-error --dbname "$DATABASE_MIGRATION_URL"
# The file that was verified must be the file that was restored: a swap or an edit during the run leaves the target marked, never "finished".
actual=$(sha256sum "$file" | awk '{print $1}')
[ "$actual" = "$sha" ] || { echo "restore NOT accepted: the backup file changed while it was being restored (it no longer matches its .sha256). Treat the target as unverified; use a new empty database." >&2; exit 1; }
finished=1
marker_clear_if "$marker" || { echo "restore finished, but this attempt's restore marker could not be removed (or was changed by someone else). Verify the data, then clear it by hand; do NOT run restore-reset-partial.sh on this database." >&2; exit 1; }
echo "restored; now run: npm run db:grants   and   verify counts and reconciliation (docs/client-deployment.md)"

#!/usr/bin/env bash
# Deletes old backups from ONE folder (the local backup folder, or the offsite folder). Dry run unless --apply is given.
# Keeps every backup newer than BACKUP_RETENTION_DAYS (default 30) AND always keeps the newest BACKUP_KEEP_MIN (default 7)
# backups whatever their age, so a stopped backup job never lets retention delete the last good copies.
# Only files named nexora-YYYYMMDDTHHMMSSZ.dump.gpg (and their .sha256) are ever touched; the age comes from the name, not the file time.
# Leftover *.partial files from a crashed run are removed once they are over a day old.
# Usage: scripts/backup-retention.sh <folder> [--apply]
set -euo pipefail
dir="${1:?usage: backup-retention.sh <folder> [--apply]}"; apply="${2:-}"
days="${BACKUP_RETENTION_DAYS:-30}"; keep="${BACKUP_KEEP_MIN:-7}"
[ -d "$dir" ] || { echo "retention refused: $dir is not a folder" >&2; exit 1; }
case "$days$keep" in *[!0-9]*|"") echo "retention refused: BACKUP_RETENTION_DAYS and BACKUP_KEEP_MIN must be whole numbers" >&2; exit 1;; esac
[ "$keep" -ge 1 ] || { echo "retention refused: BACKUP_KEEP_MIN must be at least 1" >&2; exit 1; }
cutoff=$(date -u -d "-${days} days" +%Y%m%dT%H%M%SZ)
mapfile -t files < <(cd "$dir" && ls -1 2>/dev/null | grep -E '^nexora-[0-9]{8}T[0-9]{6}Z\.dump\.gpg$' | sort -r || true)
removed=0; i=0
for f in "${files[@]}"; do
  i=$((i + 1)); stamp="${f#nexora-}"; stamp="${stamp%.dump.gpg}"
  if [ "$i" -gt "$keep" ] && [[ "$stamp" < "$cutoff" ]]; then
    if [ "$apply" = "--apply" ]; then rm -f "${dir:?}/${f:?}" "${dir:?}/${f:?}.sha256"; echo "removed $f"; else echo "would remove $f"; fi
    removed=$((removed + 1))
  fi
done
if [ "$apply" = "--apply" ]; then find "$dir" -maxdepth 1 -name 'nexora-*.partial' -mmin +1440 -delete; fi
echo "retention: ${#files[@]} backups, $removed past ${days} days beyond the newest ${keep}$( [ "$apply" = "--apply" ] || echo ' (dry run: add --apply)' )"

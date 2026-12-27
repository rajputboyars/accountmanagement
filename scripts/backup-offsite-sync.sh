#!/usr/bin/env bash
# Run ON THE HOST after the Compose `backup` service (the service runs inside a tools container that has no ssh client and cannot see an
# off-server destination). Takes the newest backup in the backup folder, copies the .gpg/.sha256 pair to BACKUP_OFFSITE_DEST with
# scripts/backup-offsite.sh (which verifies the copy there), applies retention to a folder destination, and then updates
# last-backup.status: `ok-local-only` becomes `ok` only after the off-server copy was verified; a failed copy records `failed`.
# Usage: BACKUP_OFFSITE_DEST=... scripts/backup-offsite-sync.sh <backup folder on the host>
#   The folder of the Compose volume: docker volume inspect -f '{{.Mountpoint}}' <project>_nexora-backups   (needs root)
set -uo pipefail
dir="${1:?usage: backup-offsite-sync.sh <backup folder>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${BACKUP_OFFSITE_DEST:?set BACKUP_OFFSITE_DEST (folder or user@host:/folder)}"
statusfile="$dir/last-backup.status"
status() { printf '%s %s %s\n' "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${2:-}" > "$statusfile"; }
die() { local why="$1"; [[ "$why" == offsite* ]] || why="offsite $why"; echo "offsite sync FAILED: $1" >&2; status "failed" "${why// /_}"; exit 1; }
[ -d "$dir" ] || die "backup folder missing"
read -r state _ reason < "$statusfile" 2>/dev/null || { state=""; reason=""; }
# A failure of the BACKUP itself is not retried here; a failed earlier off-server copy (reason offsite_*) is, so a fixed destination recovers.
if [ "$state" = "failed" ] && [[ "$reason" != offsite_* ]]; then echo "offsite sync skipped: the backup itself failed" >&2; exit 1; fi
newest=$(cd "$dir" && ls -1 2>/dev/null | grep -E '^nexora-[0-9]{8}T[0-9]{6}Z\.dump\.gpg$' | sort | tail -1)
[ -n "$newest" ] || die "no backup found"
"$here/backup-offsite.sh" "$dir/$newest" >/dev/null || die "offsite copy step"
if [ -d "${BACKUP_OFFSITE_DEST}" ]; then "$here/backup-retention.sh" "$BACKUP_OFFSITE_DEST" --apply >/dev/null || die "offsite retention step"; fi
status "ok" "$newest"
echo "offsite sync ok: $newest"

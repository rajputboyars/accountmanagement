#!/usr/bin/env bash
# One scheduled backup run: back up, verify, copy off the server, apply retention, record the result.
# Schedule it daily (see docs/client-deployment.md section 7: cron or a systemd timer). Exit code 0 only when EVERY step worked.
# Writes <backup folder>/last-backup.status (one line: status, UTC time, file name): monitor its age and its first word.
# Env: DATABASE_MIGRATION_URL, BACKUP_PASSPHRASE_FILE (required); BACKUP_OFFSITE_DEST (strongly recommended: without it the
# backups share the fate of this server and the run reports "ok-local-only"); BACKUP_RETENTION_DAYS, BACKUP_KEEP_MIN;
# RESTORE_DRILL=1 also restores the new backup into a scratch database and reconciles it (weekly is a good rhythm).
set -uo pipefail
dir="${1:?usage: backup-cycle.sh <backup folder>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$dir"; umask 077
status() { printf '%s %s %s\n' "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${2:-}" > "$dir/last-backup.status"; }
die() { echo "backup cycle FAILED: $1" >&2; status "failed" "${1// /_}"; exit 1; }
out=$("$here/backup.sh" "$dir") || die "backup step"
file=$(printf '%s\n' "$out" | sed -n 's/^backup: //p')
[ -f "$file" ] || die "backup step produced no file"
"$here/verify-backup.sh" "$file" >/dev/null || die "verification step"
mode="ok"
if [ -n "${BACKUP_OFFSITE_DEST:-}" ]; then "$here/backup-offsite.sh" "$file" >/dev/null || die "offsite copy step"; else mode="ok-local-only"; fi
if [ "${RESTORE_DRILL:-}" = "1" ]; then "$here/restore-drill.sh" "$file" >/dev/null || die "restore drill step"; fi
"$here/backup-retention.sh" "$dir" --apply >/dev/null || die "retention step"
if [ -n "${BACKUP_OFFSITE_DEST:-}" ] && [ -d "${BACKUP_OFFSITE_DEST}" ]; then "$here/backup-retention.sh" "$BACKUP_OFFSITE_DEST" --apply >/dev/null || die "offsite retention step"; fi
status "$mode" "$(basename "$file")"
echo "backup cycle $mode: $(basename "$file")"

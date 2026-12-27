#!/usr/bin/env bash
# Copies a backup (the .gpg and its .sha256) to a place OUTSIDE this server and verifies the copy there.
# Destination (BACKUP_OFFSITE_DEST): a folder on a mounted remote disk or NAS, or user@host:/folder (needs ssh keys, no password prompt).
# Cloud buckets: mount them (rclone mount, s3fs) or use the provider's own sync; the files are already encrypted.
# Usage: BACKUP_OFFSITE_DEST=... scripts/backup-offsite.sh <backup.dump.gpg>
set -euo pipefail
: "${BACKUP_OFFSITE_DEST:?set BACKUP_OFFSITE_DEST (folder or user@host:/folder)}"
file="${1:?usage: backup-offsite.sh <backup.dump.gpg>}"
[ -f "$file" ] && [ -f "$file.sha256" ] || { echo "offsite refused: the .gpg and .sha256 pair is required" >&2; exit 1; }
base=$(basename "$file")
if [[ "$BACKUP_OFFSITE_DEST" == *:* && "$BACKUP_OFFSITE_DEST" != /* ]]; then
  host="${BACKUP_OFFSITE_DEST%%:*}"; dir="${BACKUP_OFFSITE_DEST#*:}"
  ssh -o BatchMode=yes "$host" "umask 077; mkdir -p '$dir'"
  scp -o BatchMode=yes -q "$file" "$file.sha256" "$host:$dir/"
  ssh -o BatchMode=yes "$host" "cd '$dir' && sha256sum -c '$base.sha256' >/dev/null" || { echo "offsite failed: the copy on $host does not match its checksum" >&2; exit 1; }
else
  dest="${BACKUP_OFFSITE_DEST%/}"
  [ -d "$dest" ] || { echo "offsite failed: $dest is not a folder (is the remote disk mounted?)" >&2; exit 1; }
  ( umask 077; cp "$file" "$dest/$base.partial" && cp "$file.sha256" "$dest/$base.sha256" && mv "$dest/$base.partial" "$dest/$base" ) || { echo "offsite failed: could not write to $dest" >&2; exit 1; }
  ( cd "$dest" && sha256sum -c "$base.sha256" >/dev/null ) || { echo "offsite failed: the copy does not match its checksum" >&2; rm -f "${dest:?}/${base:?}" "${dest:?}/${base:?}.sha256"; exit 1; }
fi
echo "offsite: $base copied and verified"

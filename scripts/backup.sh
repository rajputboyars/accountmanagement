#!/usr/bin/env bash
# Encrypted PostgreSQL backup for a Linux server (needs bash, pg_dump of the same major version as the server, gpg).
# The dump is piped straight into gpg: no plaintext file is ever written. A failure anywhere leaves NO output file.
# Usage: BACKUP_PASSPHRASE_FILE=/root/.nexora-backup-pass DATABASE_MIGRATION_URL=... scripts/backup.sh /var/backups/nexora
# Prints the output path and the start of its SHA-256, never a credential.
set -euo pipefail
: "${DATABASE_MIGRATION_URL:?set DATABASE_MIGRATION_URL (schema owner)}"
: "${BACKUP_PASSPHRASE_FILE:?set BACKUP_PASSPHRASE_FILE (a file readable only by you)}"
dir="${1:?usage: backup.sh <directory>}"
[ -s "$BACKUP_PASSPHRASE_FILE" ] || { echo "backup refused: passphrase file is missing or empty" >&2; exit 1; }
perm=$(stat -c '%a' "$BACKUP_PASSPHRASE_FILE" 2>/dev/null || echo 600)
case "$perm" in *00) ;; *) echo "backup refused: passphrase file must not be readable by group or others (chmod 600)" >&2; exit 1;; esac
mkdir -p "$dir"; umask 077
out="$dir/nexora-$(date -u +%Y%m%dT%H%M%SZ).dump.gpg"
tmp="$out.partial"
trap 'rm -f "$tmp"' EXIT
pg_dump --format=custom --no-owner --no-privileges "$DATABASE_MIGRATION_URL" \
  | gpg --batch --yes --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --symmetric --cipher-algo AES256 -o "$tmp"
# Integrity: decrypt in memory and let pg_restore read the archive table of contents (nothing is written to disk).
gpg --batch --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --decrypt "$tmp" 2>/dev/null | pg_restore --list >/dev/null
mv "$tmp" "$out"
# The checksum file names the file WITHOUT its folder, so it still verifies after the pair is copied elsewhere.
( cd "$dir" && sha256sum "$(basename "$out")" > "$(basename "$out").sha256" )
echo "backup: $out"; cut -c1-16 "$out.sha256"

#!/usr/bin/env bash
# Verifies one backup WITHOUT writing anything: the checksum matches, the passphrase decrypts it, and pg_restore can read
# its table of contents. Works on a copy in any folder or on any machine (the .sha256 file names the file without a path).
# Usage: BACKUP_PASSPHRASE_FILE=... scripts/verify-backup.sh <backup.dump.gpg>
# A passing check proves the file is intact and readable. Only a restore into a clean database (scripts/restore-drill.sh) proves it restores.
set -euo pipefail
: "${BACKUP_PASSPHRASE_FILE:?set BACKUP_PASSPHRASE_FILE}"
file="${1:?usage: verify-backup.sh <backup.dump.gpg>}"
[ -f "$file" ] || { echo "verify failed: $file not found" >&2; exit 1; }
[ -f "$file.sha256" ] || { echo "verify failed: $file.sha256 is missing" >&2; exit 1; }
( cd "$(dirname "$file")" && sha256sum -c "$(basename "$file").sha256" >/dev/null 2>&1 ) || { echo "verify failed: checksum does not match (file damaged or altered)" >&2; exit 1; }
decrypt() { gpg --batch --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --decrypt "$file" 2>/dev/null; }
# pg_restore stops reading after the table of contents: drain the rest so gpg never meets a closed pipe on a large dump.
entries=$(decrypt | { n=$(pg_restore --list 2>/dev/null | grep -vc '^;' || true); cat >/dev/null; echo "${n:-0}"; }) || entries=0
[ "${entries:-0}" -gt 0 ] || { echo "verify failed: cannot decrypt or read the archive (wrong passphrase or damaged file)" >&2; exit 1; }
# Read the whole file once more: a truncated or damaged stream fails gpg's own integrity check even when the table of contents is fine.
decrypt | cat >/dev/null || { echo "verify failed: the file is truncated or damaged (decryption did not finish)" >&2; exit 1; }
echo "verified: $(basename "$file") ($entries archive entries)"

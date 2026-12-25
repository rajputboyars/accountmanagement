#!/usr/bin/env bash
# Restore an encrypted backup into an EMPTY database (never over live data). Roles must already exist
# (see docs/client-deployment.md); grants are re-applied afterwards with `npm run db:grants`.
# Usage: BACKUP_PASSPHRASE_FILE=... DATABASE_MIGRATION_URL=<empty target, owner> scripts/restore.sh <backup.dump.gpg>
set -euo pipefail
: "${DATABASE_MIGRATION_URL:?set DATABASE_MIGRATION_URL (owner of the EMPTY target database)}"
: "${BACKUP_PASSPHRASE_FILE:?set BACKUP_PASSPHRASE_FILE}"
file="${1:?usage: restore.sh <backup.dump.gpg>}"
[ -f "$file.sha256" ] || { echo "restore refused: $file.sha256 is missing" >&2; exit 1; }
( cd "$(dirname "$file")" && sha256sum -c "$(basename "$file").sha256" >/dev/null ) || { echo "restore refused: checksum does not match (file damaged or altered)" >&2; exit 1; }
n=$(psql "$DATABASE_MIGRATION_URL" -Atc "select count(*) from pg_tables where schemaname='public'")
[ "$n" = "0" ] || { echo "restore refused: target database is not empty ($n tables)" >&2; exit 1; }
gpg --batch --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --decrypt "$file" 2>/dev/null \
  | pg_restore --no-owner --no-privileges --exit-on-error --dbname "$DATABASE_MIGRATION_URL"
echo "restored; now run: npm run db:grants   and   verify counts and reconciliation (docs/client-deployment.md)"

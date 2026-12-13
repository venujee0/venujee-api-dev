#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?Set DATABASE_URL to the EMPTY target Neon database/branch connection string}"
: "${BACKUP_FILE:?Set BACKUP_FILE to the .dump file to restore}"
MANIFEST="$BACKUP_FILE.sha256"

command -v pg_restore >/dev/null 2>&1 || { echo "pg_restore is required." >&2; exit 1; }
[ -f "$BACKUP_FILE" ] || { echo "Backup file not found." >&2; exit 1; }
[ -f "$MANIFEST" ] || { echo "SHA-256 manifest not found." >&2; exit 1; }

sha256sum --check "$MANIFEST"
echo "Restore target must be an EMPTY Neon database or isolated branch."
if [ "${RESTORE_CONFIRM:-}" != "I_UNDERSTAND" ]; then
  echo "Set RESTORE_CONFIRM=I_UNDERSTAND only after verifying the target is empty." >&2
  exit 1
fi

# Deliberately no --clean or --if-exists: never drop existing target objects.
pg_restore --no-owner --no-acl --exit-on-error --single-transaction --dbname="$DATABASE_URL" "$BACKUP_FILE"
echo "Restore completed. Run the schema and application verification checks before use."

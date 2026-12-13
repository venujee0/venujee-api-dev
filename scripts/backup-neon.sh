#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?Set DATABASE_URL to the Neon PostgreSQL connection string}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="$BACKUP_DIR/venujee-neon-$STAMP.dump"

command -v pg_dump >/dev/null 2>&1 || { echo "pg_dump is required." >&2; exit 1; }
pg_dump --format=custom --no-owner --no-acl --verbose --file="$FILE" "$DATABASE_URL"
chmod 600 "$FILE"
sha256sum "$FILE" > "$FILE.sha256"
chmod 600 "$FILE.sha256"

echo "Backup created: $FILE"
echo "SHA-256 manifest: $FILE.sha256"
echo "This file contains private account and learning data. Store it securely."

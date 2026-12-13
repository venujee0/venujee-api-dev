# Neon PostgreSQL backup and restore

The backup files contain private user emails, profiles, sessions, attempts, support messages and admin audit data. Never commit them to GitHub or upload them to a public folder.

## Backup

Install PostgreSQL client tools (`pg_dump`), then set the Neon connection string only in the local shell:

```bash
export DATABASE_URL='YOUR_NEON_CONNECTION_STRING'
bash scripts/backup-neon.sh
```

The script creates a custom-format dump and a SHA-256 manifest. The directory and files are restricted to the current local user.

## Restore

Restore only into a newly created, empty Neon database or isolated branch. Do not point it at the live production database.

```bash
export DATABASE_URL='EMPTY_TARGET_NEON_CONNECTION_STRING'
export BACKUP_FILE='./backups/venujee-neon-TIMESTAMP.dump'
export RESTORE_CONFIRM='I_UNDERSTAND'
bash scripts/restore-neon.sh
```

The restore script verifies the SHA-256 manifest and deliberately does not use `pg_restore --clean`; it will not drop existing target objects. If the target is not empty, stop and create a fresh branch/database instead.

## Operational notes

- Keep at least one backup outside the device that hosts the website.
- Test restoration periodically into a separate Neon branch.
- Never put `DATABASE_URL`, database passwords, dump files or manifests in Git.
- This repository does not yet have an automated scheduled backup because no dedicated encrypted backup destination and credentials have been configured.

# VenuJEE PostgreSQL schema inventory

Database: confirmed final Neon PostgreSQL database `venujee-postgres-direct`, connected through Cloudflare Hyperdrive.

Migrations:
- `0001`: initial application schema.
- `0002`: question bank and legacy ID mapping foundation.

Both migrations are additive and idempotent. They use `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, and migration-version records. They do not drop, truncate, or rewrite existing application rows.

## Tables

| Table | Purpose |
|---|---|
| `schema_migrations` | Applied schema migration versions |
| `users` | Student/admin accounts and profile |
| `auth_sessions` | Hashed bearer sessions, expiry and revocation |
| `email_verification_tokens` | One-time email verification token storage |
| `password_reset_tokens` | One-time password reset token storage |
| `user_activity` | Account activity timeline |
| `mock_tests` | Test definitions and publishing state |
| `mock_test_questions` | Test-specific question snapshots and answer keys |
| `test_attempts` | Mock/class/practice attempt records and results |
| `pyq_attempts` | PYQ and practice question attempts |
| `feedback` | Student feedback and moderation status |
| `help_requests` | Support requests and resolution |
| `reports` | Content/user issue reports and review |
| `notifications` | Global and user-targeted notifications |
| `content_overrides` | Admin-managed content overrides |
| `app_settings` | Structured application settings |
| `audit_logs` | Append-only administrative action history |
| `error_logs` | API/application error records |
| `api_rate_limits` | Hashed-IP and scoped request counters |
| `question_bank_import_batches` | Question bank import batch accounting |
| `question_bank_items` | Searchable question bank and PYQ records |
| `legacy_id_map` | Mapping from legacy source IDs to PostgreSQL UUIDs |

## Verification evidence

The latest successful schema verification at the time of the inventory check reported:
- 22 public application tables.
- 22 foreign-key constraints.
- Neon connectivity HTTP 200.
- VenuJEE API health HTTP 200.
- Unauthenticated `/api/v1/auth/me` correctly returned HTTP 401.
- CI applied migrations through `0002` and re-ran them without creating duplicate objects.

## Data status

The protected row-count audit found **22 tables and 2 total rows**, both migration ledger records. The live counts were `users=0`, `question_bank_items=0`, and `mock_tests=0`; all application data tables were empty at the time of that check. The schema is present, but tables are not proof that all historical Firebase users, sessions, test attempts, feedback, or the existing 30,000-question corpus have been imported. Those records must be exported, reconciled, imported in controlled batches, and verified before the old Firebase data can be retired.

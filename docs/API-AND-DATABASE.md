# VenuJEE Worker API and PostgreSQL

## Production architecture
- Frontend: Cloudflare Pages / GitHub repository `venujee0/Venujee`.
- API: Cloudflare Worker `venujee-api-dev` (development Worker).
- Database: the confirmed Neon PostgreSQL database through Cloudflare Hyperdrive.
- Firebase is a legacy integration during the migration period. It is not the target system.

## Database migrations
Migrations live in `src/migrations`. The initial migration is additive and idempotent:
- creates the application tables and indexes only when absent;
- records version `0001` in `schema_migrations`;
- does not drop, truncate, or rewrite existing application records.

The protected `POST /_dev/migrate` endpoint is enabled only in preview deployments through the preview-only `DB_CHECK_TOKEN` binding. GitHub Actions creates a fresh temporary token for each run, deploys a preview, applies the migration, and checks the resulting schema. Production does not receive this preview token.

## Current v1 API
Base path: `/api/v1`

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | API and database health |
| POST | `/auth/register` | Email/password registration |
| POST | `/auth/login` | Email/password login |
| POST | `/auth/logout` | Revoke current bearer session |
| POST | `/auth/change-password` | Change password and revoke other sessions |
| GET | `/auth/sessions` | List own sessions |
| DELETE | `/auth/sessions/:id` | Revoke one own session |
| GET | `/auth/me` | Current account |
| POST | `/activity` | Record an allow-listed activity event |
| POST | `/feedback` | Submit feedback |
| POST | `/help-requests` | Create a help request |
| POST | `/reports` | Create a report |
| GET | `/profile` | Read own profile |
| PATCH | `/profile` | Update own name/class |
| GET | `/my/attempts` | Read own mock-test and PYQ history |
| GET | `/question-bank` | Search/filter question bank without answer keys |
| GET | `/question-bank/:id` | Read one question without its answer key |
| POST | `/question-bank/:id/answer` | Check an answer and record a PYQ/practice attempt |
| POST | `/admin/question-bank/import` | Import up to 500 question records per batch |
| GET | `/admin/question-bank/imports` | Read import batch history |
| GET | `/tests` | List published tests (authenticated) |
| GET | `/tests/:id` | Read test questions without answer keys |
| POST | `/tests/:id/start` | Start a mock-test attempt |
| POST | `/tests/:id/submit` | Submit and server-score an attempt |
| POST | `/pyq/attempts` | Record a PYQ attempt |
| POST | `/admin/tests` | Admin creates a draft test |
| POST | `/admin/tests/:id/questions` | Admin imports up to 500 questions |
| POST | `/admin/tests/publish` | Admin publishes a non-empty test |
| GET | `/admin/users` | Admin user list |
| GET | `/admin/users/:id` | Admin user inspector |
| PATCH | `/admin/users/:id/status` | Suspend/reactivate a student |
| GET | `/admin/queues` | Admin feedback/help/report queues |
| PATCH | `/admin/feedback/:id` | Admin moderates feedback |
| PATCH | `/admin/help-requests/:id` | Admin updates help request |
| PATCH | `/admin/reports/:id` | Admin reviews a report |
| POST | `/admin/notifications` | Admin sends a notification |
| GET | `/notifications` | Read public and own notifications |
| PATCH | `/notifications/:id/read` | Mark a notification read |
| GET | `/my/requests` | Read own feedback, help and report history |
| GET | `/admin/overview` | Admin-only aggregate dashboard counts |

Authentication returns a random bearer token once. Only its SHA-256 hash is stored in PostgreSQL. Passwords are stored as PBKDF2-HMAC-SHA256 hashes with per-account random salts. Registration and login have database-backed IP rate limits. API JSON payloads are limited to 16 KiB.

## Current API coverage

The Worker now includes password registration/login/logout, password change, session listing/revocation, profile updates, activity tracking, feedback/help/report submissions, own history, notifications, mock-test authoring/publishing, server-side mock-test scoring, PYQ attempt capture, admin user inspection/status/role management, admin moderation queues, and aggregate admin metrics.

The preview CI verifies the live Neon connection, applies migrations idempotently, checks the v1 API health response, confirms unauthenticated account requests receive HTTP 401, inspects PostgreSQL tables and foreign keys, and counts rows without reading application records. The protected read-only `GET /_dev/data-check` endpoint is for preview verification only.

## Important remaining work before production cutover
- Add email verification and password reset delivery (requires a configured email provider). The current email/password login is active but does not yet enforce verified-email status.
- Add Google Identity Services token verification and connect the existing Google sign-in button. The Google OAuth client ID is not present in the current frontend repository.
- Import and reconcile the existing VenuJEE question banks and legacy Firebase records. The schema and batch importer are ready, but the source export has not yet been supplied.
- Provision the first admin through a controlled, one-time operator process. Public registration never creates an admin.
- Complete class-test-specific lifecycle/scoring, test expiry handling, advanced result analytics, email delivery, automated backups, and any extra admin workflows beyond the current v1 routes.
- Connect the frontend to these APIs and run browser/device acceptance tests.
- Migrate existing Firebase Auth/Firestore accounts and records only after an explicit export/reconciliation and cutover plan. Do not delete the legacy data before verification.
- Configure production Worker secrets and a production deployment only after preview checks and frontend integration pass.

## Security notes
- The current API allows the production Pages origin and localhost development origin only.
- Guest browsing remains frontend-only; account-required endpoints require a registered bearer session.
- No passwords, bearer tokens, or secret values are written to logs.
- Do not put database connection strings or service credentials in frontend files.

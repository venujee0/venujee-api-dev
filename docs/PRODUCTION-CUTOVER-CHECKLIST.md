# VenuJEE production cutover checklist

The development Worker and Neon schema are ready for the next integration phase. Production cutover is intentionally not performed by this repository workflow.

## Before production

- [ ] Register the first VenuJEE account and promote the intended owner account using the controlled SQL in `ADMIN-BOOTSTRAP.md`.
- [ ] Configure email delivery, then implement and test email verification and password reset.
- [ ] Obtain/configure the Google OAuth client ID and implement Google ID-token verification.
- [ ] Finish class-test lifecycle, duration enforcement, and result analytics.
- [ ] Connect the frontend login/profile/session/activity flows to the Worker API.
- [ ] Replace Firebase Firestore reads/writes with the PostgreSQL API for user records, admin telemetry, feedback, help, reports, notifications, and attempts.
- [ ] Export existing Firebase records and import them through a reviewed, idempotent migration. Preserve Firebase until record counts and sample records reconcile.
- [ ] Import the existing question-bank corpus in batches. Reconcile total records, duplicate IDs, answer keys, explanations, subject/chapter/topic mapping, and import failures.
- [ ] Configure production Worker secrets and the production Hyperdrive binding.
- [ ] Run the API against a preview branch and test registration, login, logout, session revocation, role checks, feedback, reports, tests, PYQ answers, and admin queues end-to-end.
- [ ] Configure an encrypted backup destination and scheduled backups. Test restore into a separate Neon branch.
- [ ] Run Android browser acceptance tests and security checks.
- [ ] Only after all checks pass, deploy the production Worker and connect the Pages frontend.

## Current deployment boundary

The GitHub Actions workflow deploys preview versions only. It does not deploy the production Worker or alter the live Pages site. The preview migration runner is protected by a per-run temporary token and is not enabled in production.

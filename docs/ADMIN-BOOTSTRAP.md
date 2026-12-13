# First VenuJEE administrator bootstrap

Public registration always creates a `student`. It never accepts a client-supplied role.

After the first administrator has registered through `POST /api/v1/auth/register`, promote exactly that account once in the Neon SQL Editor. Replace the placeholder with the exact email address used for registration, then run:

```sql
BEGIN;

UPDATE users
SET role = 'admin', updated_at = now()
WHERE email_normalized = lower(trim('REPLACE_WITH_ADMIN_EMAIL'))
  AND role = 'student'
RETURNING id, email, role;

COMMIT;
```

Verify that exactly one row was returned and that its role is `admin`. Then sign out and sign in again so the API reads the updated role. Keep the Neon SQL Editor and database credentials private.

Do not promote an account based only on a display name. Do not expose an admin-promotion endpoint to public users. Additional administrators should be created only by an existing trusted operator through a controlled database operation or a future audited admin-management workflow.

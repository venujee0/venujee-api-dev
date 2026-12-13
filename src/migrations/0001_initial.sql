-- VenuJEE PostgreSQL baseline schema.
-- Additive and idempotent. Never drops or truncates existing objects.
BEGIN;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  name text NOT NULL,
  checksum text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  email_normalized text GENERATED ALWAYS AS (lower(trim(email))) STORED,
  display_name text NOT NULL,
  class_level smallint CHECK (class_level IN (11, 12) OR class_level IS NULL),
  role text NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'admin')),
  auth_provider text NOT NULL DEFAULT 'password' CHECK (auth_provider IN ('password', 'google')),
  password_hash text,
  email_verified_at timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deleted')),
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_normalized_unique UNIQUE (email_normalized),
  CONSTRAINT users_password_provider_check CHECK (
    (auth_provider = 'password' AND password_hash IS NOT NULL) OR
    (auth_provider = 'google' AND password_hash IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  ip_hash text,
  user_agent text,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS email_verification_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_activity (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mock_tests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  description text,
  class_level smallint CHECK (class_level IN (11, 12) OR class_level IS NULL),
  subject text,
  duration_seconds integer NOT NULL CHECK (duration_seconds > 0),
  total_marks numeric(8,2) NOT NULL DEFAULT 0,
  negative_marks numeric(6,2) NOT NULL DEFAULT 0,
  question_count integer NOT NULL DEFAULT 0 CHECK (question_count >= 0),
  language text NOT NULL DEFAULT 'bilingual' CHECK (language IN ('hi', 'en', 'bilingual')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mock_test_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  test_id uuid NOT NULL REFERENCES mock_tests(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position > 0),
  question_type text NOT NULL CHECK (question_type IN ('single_choice', 'multiple_choice', 'numerical', 'integer')),
  subject text NOT NULL,
  chapter_id text,
  topic_id text,
  question jsonb NOT NULL,
  options jsonb,
  answer_key jsonb,
  explanation jsonb,
  marks numeric(6,2) NOT NULL DEFAULT 4,
  negative_marks numeric(6,2) NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (test_id, position)
);

CREATE TABLE IF NOT EXISTS test_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  test_id uuid REFERENCES mock_tests(id) ON DELETE SET NULL,
  attempt_type text NOT NULL CHECK (attempt_type IN ('mock', 'class_test', 'practice')),
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'submitted', 'expired', 'evaluated')),
  started_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  time_taken_seconds integer CHECK (time_taken_seconds >= 0),
  score numeric(9,2),
  max_score numeric(9,2),
  correct_count integer,
  incorrect_count integer,
  unanswered_count integer,
  answers jsonb NOT NULL DEFAULT '{}'::jsonb,
  result_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pyq_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exam text NOT NULL DEFAULT 'JEE Main',
  exam_year smallint,
  session_label text,
  subject text NOT NULL,
  chapter_id text,
  question_id text NOT NULL,
  selected_answer jsonb,
  is_correct boolean,
  time_taken_seconds integer CHECK (time_taken_seconds >= 0),
  attempted_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  category text NOT NULL,
  message text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'rejected')),
  admin_response text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS help_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  subject text NOT NULL,
  message text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  assigned_admin_id uuid REFERENCES users(id) ON DELETE SET NULL,
  resolution text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  report_type text NOT NULL,
  target_type text,
  target_id text,
  details text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed')),
  reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL,
  body text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS content_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  content_key text NOT NULL UNIQUE,
  content jsonb NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_settings (
  setting_key text PRIMARY KEY,
  setting_value jsonb NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id bigserial PRIMARY KEY,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS error_logs (
  id bigserial PRIMARY KEY,
  request_id text,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  error_code text NOT NULL,
  message text NOT NULL,
  path text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_rate_limits (
  rate_key text PRIMARY KEY,
  window_started_at timestamptz NOT NULL,
  request_count integer NOT NULL CHECK (request_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS auth_sessions_user_active_idx ON auth_sessions(user_id, expires_at) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS email_verification_user_idx ON email_verification_tokens(user_id, expires_at);
CREATE INDEX IF NOT EXISTS password_reset_user_idx ON password_reset_tokens(user_id, expires_at);
CREATE INDEX IF NOT EXISTS user_activity_user_time_idx ON user_activity(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS mock_test_questions_test_idx ON mock_test_questions(test_id, position);
CREATE INDEX IF NOT EXISTS test_attempts_user_time_idx ON test_attempts(user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS test_attempts_test_idx ON test_attempts(test_id, status);
CREATE INDEX IF NOT EXISTS pyq_attempts_user_time_idx ON pyq_attempts(user_id, attempted_at DESC);
CREATE INDEX IF NOT EXISTS feedback_status_time_idx ON feedback(status, created_at DESC);
CREATE INDEX IF NOT EXISTS help_requests_status_time_idx ON help_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS reports_status_time_idx ON reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_user_time_idx ON notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_actor_time_idx ON audit_logs(actor_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS error_logs_time_idx ON error_logs(created_at DESC);

INSERT INTO schema_migrations(version, name, checksum)
VALUES ('0001', 'initial_venujee_schema', 'venujee-initial-schema-v1')
ON CONFLICT (version) DO NOTHING;

COMMIT;

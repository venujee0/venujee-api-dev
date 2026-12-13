-- VenuJEE question bank and legacy import foundation.
-- Additive and idempotent. Existing rows and tables are preserved.
BEGIN;

CREATE TABLE IF NOT EXISTS question_bank_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_system text NOT NULL,
  source_file text,
  total_records integer NOT NULL DEFAULT 0 CHECK (total_records >= 0),
  imported_records integer NOT NULL DEFAULT 0 CHECK (imported_records >= 0),
  skipped_records integer NOT NULL DEFAULT 0 CHECK (skipped_records >= 0),
  failed_records integer NOT NULL DEFAULT 0 CHECK (failed_records >= 0),
  status text NOT NULL DEFAULT 'started' CHECK (status IN ('started', 'completed', 'completed_with_errors', 'failed')),
  started_by uuid REFERENCES users(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE TABLE IF NOT EXISTS question_bank_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  external_id text NOT NULL UNIQUE,
  class_level smallint CHECK (class_level IN (11, 12) OR class_level IS NULL),
  subject text NOT NULL,
  chapter_id text,
  topic_id text,
  exam text,
  exam_year smallint,
  session_label text,
  question_type text NOT NULL CHECK (question_type IN ('single_choice', 'multiple_choice', 'numerical', 'integer', 'assertion_reason', 'comprehension')),
  question jsonb NOT NULL,
  options jsonb,
  answer_key jsonb,
  explanation jsonb,
  difficulty text CHECK (difficulty IN ('foundation', 'easy', 'moderate', 'hard', 'advanced', 'olympiad') OR difficulty IS NULL),
  source text,
  is_pyq boolean NOT NULL DEFAULT false,
  marks numeric(6,2) NOT NULL DEFAULT 4,
  negative_marks numeric(6,2) NOT NULL DEFAULT 1,
  import_batch_id uuid REFERENCES question_bank_import_batches(id) ON DELETE SET NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS legacy_id_map (
  source_system text NOT NULL,
  source_collection text NOT NULL,
  source_id text NOT NULL,
  target_table text NOT NULL,
  target_id uuid NOT NULL,
  payload_hash text,
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_system, source_collection, source_id)
);

CREATE INDEX IF NOT EXISTS question_bank_subject_idx ON question_bank_items(subject, class_level);
CREATE INDEX IF NOT EXISTS question_bank_chapter_idx ON question_bank_items(subject, chapter_id, topic_id);
CREATE INDEX IF NOT EXISTS question_bank_exam_idx ON question_bank_items(exam, exam_year, session_label) WHERE is_pyq = true;
CREATE INDEX IF NOT EXISTS question_bank_difficulty_idx ON question_bank_items(difficulty);
CREATE INDEX IF NOT EXISTS question_bank_import_idx ON question_bank_items(import_batch_id);
CREATE INDEX IF NOT EXISTS legacy_id_map_target_idx ON legacy_id_map(target_table, target_id);

INSERT INTO schema_migrations(version, name, checksum)
VALUES ('0002', 'question_bank_and_legacy_import', 'venujee-question-bank-v2')
ON CONFLICT (version) DO NOTHING;

COMMIT;

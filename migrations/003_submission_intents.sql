BEGIN;

CREATE TABLE IF NOT EXISTS canopy.provider_submission_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id uuid NOT NULL REFERENCES canopy.generation_candidates(id) ON DELETE CASCADE,
  stage canopy.provider_stage NOT NULL,
  attempt smallint NOT NULL CHECK (attempt > 0),
  status text NOT NULL DEFAULT 'preparing' CHECK (status IN ('preparing', 'submitted', 'ambiguous', 'failed')),
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  external_task_id text,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (candidate_id, stage, attempt)
);

CREATE INDEX IF NOT EXISTS submission_intents_candidate_idx
  ON canopy.provider_submission_intents(candidate_id, stage, attempt DESC);

DO $$ BEGIN
  CREATE TRIGGER submission_intents_touch_updated_at
    BEFORE UPDATE ON canopy.provider_submission_intents
    FOR EACH ROW EXECUTE FUNCTION canopy.touch_updated_at();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMIT;

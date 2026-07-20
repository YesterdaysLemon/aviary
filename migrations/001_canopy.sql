BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA IF NOT EXISTS canopy;

DO $$ BEGIN
  CREATE TYPE canopy.run_status AS ENUM (
    'queued', 'running', 'review_required', 'published', 'failed', 'cancelled'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE canopy.candidate_status AS ENUM (
    'queued', 'reference_pending', 'multiview_pending', 'model_pending',
    'downloading', 'quarantined', 'validating', 'optimizing',
    'approved', 'published', 'rejected', 'review_required'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE canopy.provider_stage AS ENUM ('reference', 'multiview', 'model');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE canopy.provider_task_status AS ENUM (
    'queued', 'running', 'success', 'failed', 'banned', 'expired', 'cancelled', 'unknown'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE canopy.asset_namespace AS ENUM ('quarantine', 'public');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS canopy.species (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  species_code text NOT NULL UNIQUE,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  common_name text NOT NULL,
  scientific_name text NOT NULL,
  family text,
  habitat text,
  description text,
  conservation_status text,
  region_codes text[] NOT NULL DEFAULT '{}',
  prompt_hints text[] NOT NULL DEFAULT '{}',
  queue_rank integer NOT NULL DEFAULT 1000,
  personality text NOT NULL DEFAULT 'curious' CHECK (personality IN ('calm', 'curious', 'lively')),
  display_scale double precision NOT NULL DEFAULT 1 CHECK (display_scale > 0 AND display_scale <= 4),
  source text NOT NULL DEFAULT 'curated' CHECK (source IN ('curated', 'ebird')),
  source_metadata jsonb NOT NULL DEFAULT '{}',
  enabled boolean NOT NULL DEFAULT true,
  selection_count integer NOT NULL DEFAULT 0 CHECK (selection_count >= 0),
  last_selected_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS canopy.generation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE,
  scheduled_for timestamptz NOT NULL,
  status canopy.run_status NOT NULL DEFAULT 'queued',
  species_id uuid NOT NULL REFERENCES canopy.species(id),
  requested_by text NOT NULL,
  candidates_expected smallint NOT NULL DEFAULT 2 CHECK (candidates_expected BETWEEN 1 AND 2),
  auto_publish boolean NOT NULL DEFAULT true,
  failure_reason text,
  metadata jsonb NOT NULL DEFAULT '{}',
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS canopy.generation_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES canopy.generation_runs(id) ON DELETE CASCADE,
  species_id uuid NOT NULL REFERENCES canopy.species(id),
  ordinal smallint NOT NULL CHECK (ordinal BETWEEN 1 AND 2),
  status canopy.candidate_status NOT NULL DEFAULT 'queued',
  seed bigint NOT NULL,
  prompt text NOT NULL,
  prompt_summary text NOT NULL,
  negative_prompt text NOT NULL,
  provider text NOT NULL,
  model_version text NOT NULL,
  technical_score double precision,
  silhouette_score double precision,
  validation_report jsonb NOT NULL DEFAULT '{}',
  rejection_reason text,
  generated_at timestamptz,
  approved_at timestamptz,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, ordinal)
);

CREATE TABLE IF NOT EXISTS canopy.provider_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id uuid NOT NULL REFERENCES canopy.generation_candidates(id) ON DELETE CASCADE,
  stage canopy.provider_stage NOT NULL,
  attempt smallint NOT NULL DEFAULT 1 CHECK (attempt > 0),
  provider text NOT NULL,
  external_task_id text NOT NULL,
  status canopy.provider_task_status NOT NULL DEFAULT 'queued',
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  model_version text NOT NULL,
  sanitized_input jsonb NOT NULL DEFAULT '{}',
  sanitized_output jsonb NOT NULL DEFAULT '{}',
  consumed_credits integer NOT NULL DEFAULT 0 CHECK (consumed_credits >= 0),
  progress smallint CHECK (progress BETWEEN 0 AND 100),
  last_error text,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, external_task_id),
  UNIQUE (candidate_id, stage, attempt)
);

CREATE TABLE IF NOT EXISTS canopy.credit_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  candidate_id uuid NOT NULL REFERENCES canopy.generation_candidates(id) ON DELETE CASCADE,
  month_start date NOT NULL,
  reserved_credits integer NOT NULL CHECK (reserved_credits > 0),
  consumed_credits integer NOT NULL DEFAULT 0 CHECK (consumed_credits >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'settled', 'released', 'expired')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS canopy.credit_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  provider_task_id uuid NOT NULL REFERENCES canopy.provider_tasks(id),
  external_task_id text NOT NULL,
  candidate_id uuid NOT NULL REFERENCES canopy.generation_candidates(id),
  credits integer NOT NULL CHECK (credits >= 0),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  month_start date GENERATED ALWAYS AS ((date_trunc('month', occurred_at AT TIME ZONE 'UTC'))::date) STORED,
  UNIQUE (provider, external_task_id)
);

CREATE TABLE IF NOT EXISTS canopy.asset_objects (
  sha256 char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  namespace canopy.asset_namespace NOT NULL,
  storage_key text NOT NULL UNIQUE,
  filename text NOT NULL,
  media_type text NOT NULL,
  kind text NOT NULL,
  bytes bigint NOT NULL CHECK (bytes > 0),
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (namespace, sha256)
);

CREATE TABLE IF NOT EXISTS canopy.candidate_assets (
  candidate_id uuid NOT NULL REFERENCES canopy.generation_candidates(id) ON DELETE CASCADE,
  asset_namespace canopy.asset_namespace NOT NULL,
  asset_sha256 char(64) NOT NULL,
  role text NOT NULL,
  lod smallint CHECK (lod BETWEEN 0 AND 2),
  triangles integer CHECK (triangles >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (candidate_id, role, asset_namespace, asset_sha256),
  UNIQUE NULLS NOT DISTINCT (candidate_id, role, lod),
  FOREIGN KEY (asset_namespace, asset_sha256)
    REFERENCES canopy.asset_objects(namespace, sha256)
);

CREATE TABLE IF NOT EXISTS canopy.publications (
  candidate_id uuid PRIMARY KEY REFERENCES canopy.generation_candidates(id),
  visible boolean NOT NULL DEFAULT true,
  featured boolean NOT NULL DEFAULT false,
  published_at timestamptz NOT NULL DEFAULT now(),
  hidden_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS canopy.catalog_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN ('active', 'superseded', 'rolled_back')),
  previous_release_id uuid REFERENCES canopy.catalog_releases(id),
  manifest_sha256 char(64) NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  manifest jsonb NOT NULL,
  reason text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS catalog_one_active_release
  ON canopy.catalog_releases ((status))
  WHERE status = 'active';

CREATE TABLE IF NOT EXISTS canopy.audit_events (
  id bigserial PRIMARY KEY,
  actor text NOT NULL,
  action text NOT NULL,
  subject_type text NOT NULL,
  subject_id text NOT NULL,
  before_state jsonb,
  after_state jsonb,
  metadata jsonb NOT NULL DEFAULT '{}',
  request_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS generation_runs_status_idx ON canopy.generation_runs(status, scheduled_for);
CREATE INDEX IF NOT EXISTS generation_candidates_run_idx ON canopy.generation_candidates(run_id, status);
CREATE INDEX IF NOT EXISTS provider_tasks_candidate_idx ON canopy.provider_tasks(candidate_id, stage, attempt DESC);
CREATE INDEX IF NOT EXISTS credit_ledger_month_idx ON canopy.credit_ledger(provider, month_start);
CREATE UNIQUE INDEX IF NOT EXISTS credit_reservations_one_active_candidate
  ON canopy.credit_reservations(provider, candidate_id)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS asset_objects_namespace_idx ON canopy.asset_objects(namespace, created_at);
CREATE INDEX IF NOT EXISTS audit_events_subject_idx ON canopy.audit_events(subject_type, subject_id, created_at DESC);

CREATE OR REPLACE FUNCTION canopy.touch_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DO $$ BEGIN
  CREATE TRIGGER species_touch_updated_at BEFORE UPDATE ON canopy.species
    FOR EACH ROW EXECUTE FUNCTION canopy.touch_updated_at();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TRIGGER generation_runs_touch_updated_at BEFORE UPDATE ON canopy.generation_runs
    FOR EACH ROW EXECUTE FUNCTION canopy.touch_updated_at();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TRIGGER candidates_touch_updated_at BEFORE UPDATE ON canopy.generation_candidates
    FOR EACH ROW EXECUTE FUNCTION canopy.touch_updated_at();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TRIGGER provider_tasks_touch_updated_at BEFORE UPDATE ON canopy.provider_tasks
    FOR EACH ROW EXECUTE FUNCTION canopy.touch_updated_at();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TRIGGER reservations_touch_updated_at BEFORE UPDATE ON canopy.credit_reservations
    FOR EACH ROW EXECUTE FUNCTION canopy.touch_updated_at();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TRIGGER publications_touch_updated_at BEFORE UPDATE ON canopy.publications
    FOR EACH ROW EXECUTE FUNCTION canopy.touch_updated_at();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE OR REPLACE FUNCTION canopy.reserve_monthly_credits(
  p_provider text,
  p_candidate_id uuid,
  p_credits integer,
  p_limit integer DEFAULT 1000
) RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  v_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  v_used bigint;
  v_reserved bigint;
  v_existing canopy.credit_reservations%ROWTYPE;
  v_id uuid;
BEGIN
  IF p_credits <= 0 OR p_limit > 1000 OR p_limit <= 0 THEN
    RAISE EXCEPTION 'Invalid credit reservation.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('canopy-credit:' || p_provider || ':' || v_month::text));

  UPDATE canopy.credit_reservations
    SET status = 'expired'
    WHERE provider = p_provider AND status = 'active' AND expires_at <= now();

  SELECT * INTO v_existing
    FROM canopy.credit_reservations
    WHERE provider = p_provider
      AND candidate_id = p_candidate_id
      AND status = 'active'
    FOR UPDATE;

  IF FOUND THEN
    RETURN v_existing.id;
  END IF;

  SELECT COALESCE(sum(credits), 0) INTO v_used
    FROM canopy.credit_ledger
    WHERE provider = p_provider AND month_start = v_month;

  SELECT COALESCE(sum(reserved_credits - consumed_credits), 0) INTO v_reserved
    FROM canopy.credit_reservations
    WHERE provider = p_provider AND month_start = v_month AND status = 'active';

  IF v_used + v_reserved + p_credits > p_limit THEN
    RAISE EXCEPTION 'Monthly provider credit ceiling reached (% used/reserved + % requested > % limit).',
      v_used + v_reserved, p_credits, p_limit
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO canopy.credit_reservations (
    provider, candidate_id, month_start, reserved_credits, expires_at
  ) VALUES (
    p_provider, p_candidate_id, v_month, p_credits, now() + interval '48 hours'
  ) RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION canopy.settle_provider_credits(
  p_reservation_id uuid,
  p_provider_task_id uuid,
  p_external_task_id text,
  p_actual_credits integer
) RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_reservation canopy.credit_reservations%ROWTYPE;
BEGIN
  IF p_actual_credits < 0 THEN
    RAISE EXCEPTION 'Actual credits cannot be negative.';
  END IF;

  SELECT * INTO v_reservation
    FROM canopy.credit_reservations
    WHERE id = p_reservation_id
    FOR UPDATE;

  IF NOT FOUND OR v_reservation.status <> 'active' THEN
    RAISE EXCEPTION 'No active reservation found.';
  END IF;

  IF v_reservation.consumed_credits + p_actual_credits > v_reservation.reserved_credits THEN
    RAISE EXCEPTION 'Provider charged more than the reserved pipeline budget; generation is halted.';
  END IF;

  INSERT INTO canopy.credit_ledger (
    provider, provider_task_id, external_task_id, candidate_id, credits
  ) VALUES (
    v_reservation.provider, p_provider_task_id, p_external_task_id,
    v_reservation.candidate_id, p_actual_credits
  ) ON CONFLICT (provider, external_task_id) DO NOTHING;

  IF FOUND THEN
    UPDATE canopy.credit_reservations
      SET consumed_credits = consumed_credits + p_actual_credits
      WHERE id = p_reservation_id;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION canopy.close_credit_reservation(
  p_candidate_id uuid,
  p_status text
) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_status NOT IN ('settled', 'released') THEN
    RAISE EXCEPTION 'Credit reservation can only be settled or released.';
  END IF;
  UPDATE canopy.credit_reservations
    SET status = p_status
    WHERE candidate_id = p_candidate_id AND status = 'active';
END;
$$;

COMMIT;

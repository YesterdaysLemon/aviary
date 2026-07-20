BEGIN;

-- Provider debits that predate the durable task ledger (for example, the
-- initial six-candidate bootstrap) are append-only accounting facts. Their
-- occurred_at timestamp, rather than import time, determines the UTC month.
CREATE TABLE IF NOT EXISTS canopy.credit_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  idempotency_key text NOT NULL,
  credits integer NOT NULL CHECK (credits > 0),
  occurred_at timestamptz NOT NULL,
  month_start date GENERATED ALWAYS AS (
    (date_trunc('month', occurred_at AT TIME ZONE 'UTC'))::date
  ) STORED,
  reason text NOT NULL,
  source_sha256 char(64) NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, idempotency_key),
  UNIQUE (provider, source_sha256)
);

CREATE INDEX IF NOT EXISTS credit_adjustments_month_idx
  ON canopy.credit_adjustments(provider, month_start);

-- An open row is a durable, provider-wide stop on new paid work. Breaker
-- history remains available after an operator reconciles the provider bill
-- and explicitly clears the row.
CREATE TABLE IF NOT EXISTS canopy.provider_credit_circuit_breakers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  reservation_id uuid NOT NULL REFERENCES canopy.credit_reservations(id),
  candidate_id uuid NOT NULL REFERENCES canopy.generation_candidates(id),
  reserved_credits integer NOT NULL CHECK (reserved_credits > 0),
  reported_credits integer NOT NULL CHECK (reported_credits > reserved_credits),
  reason text NOT NULL,
  tripped_at timestamptz NOT NULL DEFAULT now(),
  cleared_at timestamptz,
  clearance_note text,
  CHECK (
    (cleared_at IS NULL AND clearance_note IS NULL)
    OR (
      cleared_at IS NOT NULL
      AND clearance_note IS NOT NULL
      AND length(btrim(clearance_note)) >= 12
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS provider_credit_one_open_breaker
  ON canopy.provider_credit_circuit_breakers(provider)
  WHERE cleared_at IS NULL;

CREATE INDEX IF NOT EXISTS provider_credit_breaker_history_idx
  ON canopy.provider_credit_circuit_breakers(provider, tripped_at DESC);

CREATE OR REPLACE FUNCTION canopy.reject_credit_adjustment_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Credit adjustments are immutable accounting records.';
END;
$$;

DO $$ BEGIN
  CREATE TRIGGER credit_adjustments_immutable
    BEFORE UPDATE OR DELETE ON canopy.credit_adjustments
    FOR EACH ROW EXECUTE FUNCTION canopy.reject_credit_adjustment_mutation();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Every mutation that can change provider budget availability uses the same
-- provider-wide lock. This prevents a reservation from observing the ledger
-- before a concurrent settlement while observing the reservation afterward.
CREATE OR REPLACE FUNCTION canopy.lock_provider_credit_insert()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('canopy-credit:' || NEW.provider));
  RETURN NEW;
END;
$$;

DO $$ BEGIN
  CREATE TRIGGER credit_adjustments_provider_lock
    BEFORE INSERT ON canopy.credit_adjustments
    FOR EACH ROW EXECUTE FUNCTION canopy.lock_provider_credit_insert();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TRIGGER credit_ledger_provider_lock
    BEFORE INSERT ON canopy.credit_ledger
    FOR EACH ROW EXECUTE FUNCTION canopy.lock_provider_credit_insert();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A preparing intent is the boundary before the external POST. Serialize that
-- boundary with expiry and require a still-active reservation after acquiring
-- the provider lock. If expiry wins the race, the provider call is refused; if
-- submission wins, its intent makes the reservation ineligible for expiry.
CREATE OR REPLACE FUNCTION canopy.protect_submission_credit_reservation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_provider text;
BEGIN
  SELECT reservation.provider INTO v_provider
    FROM canopy.credit_reservations reservation
    JOIN canopy.generation_candidates candidate
      ON candidate.id = reservation.candidate_id
     AND candidate.provider = reservation.provider
    WHERE reservation.candidate_id = NEW.candidate_id
      AND reservation.status = 'active'
    ORDER BY reservation.provider
    LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Provider submission requires an active credit reservation.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('canopy-credit:' || v_provider));

  PERFORM 1
    FROM canopy.credit_reservations
    WHERE provider = v_provider
      AND candidate_id = NEW.candidate_id
      AND status = 'active'
    FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Provider submission requires an active credit reservation.';
  END IF;

  RETURN NEW;
END;
$$;

DO $$ BEGIN
  CREATE TRIGGER submission_intents_protect_credit
    BEFORE INSERT ON canopy.provider_submission_intents
    FOR EACH ROW EXECUTE FUNCTION canopy.protect_submission_credit_reservation();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE OR REPLACE FUNCTION canopy.protect_provider_task_credit_reservation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('canopy-credit:' || NEW.provider));

  PERFORM 1
    FROM canopy.credit_reservations
    WHERE provider = NEW.provider
      AND candidate_id = NEW.candidate_id
      AND status = 'active'
    FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Provider task requires an active credit reservation.';
  END IF;

  RETURN NEW;
END;
$$;

DO $$ BEGIN
  CREATE TRIGGER provider_tasks_protect_credit
    BEFORE INSERT ON canopy.provider_tasks
    FOR EACH ROW EXECUTE FUNCTION canopy.protect_provider_task_credit_reservation();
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
  v_adjusted bigint;
  v_reserved bigint;
  v_existing canopy.credit_reservations%ROWTYPE;
  v_id uuid;
BEGIN
  IF p_credits <= 0 OR p_limit > 1000 OR p_limit <= 0 THEN
    RAISE EXCEPTION 'Invalid credit reservation.';
  END IF;

  -- A provider-wide lock is deliberately broader than a month-specific lock:
  -- transactions straddling midnight UTC must still serialize.
  PERFORM pg_advisory_xact_lock(hashtext('canopy-credit:' || p_provider));

  IF EXISTS (
    SELECT 1
    FROM canopy.provider_credit_circuit_breakers
    WHERE provider = p_provider AND cleared_at IS NULL
  ) THEN
    RAISE EXCEPTION
      'Provider credit circuit breaker is open; reconcile billing before reserving more credits.'
      USING ERRCODE = 'P0001';
  END IF;

  -- Expiry is only safe when every durable fact proves that no provider call
  -- could have been accepted or billed. A preparing, submitted, or ambiguous
  -- intent may represent an in-flight request, while any task or ledger row is
  -- definitive provider-side evidence. Those reservations remain committed
  -- until an operator explicitly reconciles them.
  UPDATE canopy.credit_reservations AS reservation
    SET status = 'expired'
    WHERE reservation.provider = p_provider
      AND reservation.status = 'active'
      AND reservation.expires_at <= now()
      AND reservation.consumed_credits = 0
      AND NOT EXISTS (
        SELECT 1
        FROM canopy.provider_submission_intents intent
        WHERE intent.candidate_id = reservation.candidate_id
          AND intent.status IN ('preparing', 'submitted', 'ambiguous')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM canopy.provider_tasks task
        WHERE task.provider = reservation.provider
          AND task.candidate_id = reservation.candidate_id
      )
      AND NOT EXISTS (
        SELECT 1
        FROM canopy.credit_ledger ledger
        WHERE ledger.provider = reservation.provider
          AND ledger.candidate_id = reservation.candidate_id
      );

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

  SELECT COALESCE(sum(credits), 0) INTO v_adjusted
    FROM canopy.credit_adjustments
    WHERE provider = p_provider AND month_start = v_month;

  -- Count every active remainder, including reservations created before the
  -- current UTC month. Settling one after midnight moves the same commitment
  -- from this remainder into the current month's provider ledger.
  SELECT COALESCE(
           sum(GREATEST(reserved_credits - consumed_credits, 0)),
           0
         ) INTO v_reserved
    FROM canopy.credit_reservations
    WHERE provider = p_provider AND status = 'active';

  IF v_used + v_adjusted + v_reserved + p_credits > p_limit THEN
    RAISE EXCEPTION
      'Monthly provider credit ceiling reached (% used/adjusted/reserved + % requested > % limit).',
      v_used + v_adjusted + v_reserved, p_credits, p_limit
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
  v_provider text;
  v_inserted integer;
  v_reported bigint;
  v_reservation canopy.credit_reservations%ROWTYPE;
BEGIN
  IF p_actual_credits < 0 THEN
    RAISE EXCEPTION 'Actual credits cannot be negative.';
  END IF;

  SELECT provider INTO v_provider
    FROM canopy.credit_reservations
    WHERE id = p_reservation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No active reservation found.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('canopy-credit:' || v_provider));

  SELECT * INTO v_reservation
    FROM canopy.credit_reservations
    WHERE id = p_reservation_id
    FOR UPDATE;

  IF NOT FOUND OR v_reservation.status <> 'active' THEN
    RAISE EXCEPTION 'No active reservation found.';
  END IF;

  -- Record the provider-reported debit before evaluating the estimate. Raising
  -- first would roll the transaction back and undercount real paid spend.
  INSERT INTO canopy.credit_ledger (
    provider, provider_task_id, external_task_id, candidate_id, credits
  ) VALUES (
    v_reservation.provider, p_provider_task_id, p_external_task_id,
    v_reservation.candidate_id, p_actual_credits
  ) ON CONFLICT (provider, external_task_id) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted > 0 THEN
    UPDATE canopy.credit_reservations
      SET consumed_credits = consumed_credits + p_actual_credits
      WHERE id = p_reservation_id
      RETURNING consumed_credits INTO v_reported;

    IF v_reported > v_reservation.reserved_credits THEN
      UPDATE canopy.provider_credit_circuit_breakers
        SET reservation_id = v_reservation.id,
            candidate_id = v_reservation.candidate_id,
            reserved_credits = v_reservation.reserved_credits,
            reported_credits = GREATEST(reported_credits, v_reported),
            reason = format(
              'Provider reported %s credits against a %s-credit reservation.',
              v_reported,
              v_reservation.reserved_credits
            )
        WHERE provider = v_reservation.provider AND cleared_at IS NULL;

      IF NOT FOUND THEN
        INSERT INTO canopy.provider_credit_circuit_breakers (
          provider, reservation_id, candidate_id, reserved_credits,
          reported_credits, reason
        ) VALUES (
          v_reservation.provider,
          v_reservation.id,
          v_reservation.candidate_id,
          v_reservation.reserved_credits,
          v_reported,
          format(
            'Provider reported %s credits against a %s-credit reservation.',
            v_reported,
            v_reservation.reserved_credits
          )
        );
      END IF;
    END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION canopy.clear_provider_credit_circuit_breaker(
  p_provider text,
  p_clearance_note text
) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF length(btrim(COALESCE(p_clearance_note, ''))) < 12 THEN
    RAISE EXCEPTION 'Circuit-breaker clearance requires a reconciliation note.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('canopy-credit:' || p_provider));

  UPDATE canopy.provider_credit_circuit_breakers
    SET cleared_at = now(), clearance_note = btrim(p_clearance_note)
    WHERE provider = p_provider AND cleared_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No open provider credit circuit breaker was found.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION canopy.close_credit_reservation(
  p_candidate_id uuid,
  p_status text
) RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_provider text;
BEGIN
  IF p_status NOT IN ('settled', 'released') THEN
    RAISE EXCEPTION 'Credit reservation can only be settled or released.';
  END IF;

  -- Usually there is one active provider reservation. The loop also makes the
  -- function safe if an operator-created record introduced more than one.
  FOR v_provider IN
    SELECT DISTINCT provider
    FROM canopy.credit_reservations
    WHERE candidate_id = p_candidate_id AND status = 'active'
    ORDER BY provider
  LOOP
    PERFORM pg_advisory_xact_lock(hashtext('canopy-credit:' || v_provider));
  END LOOP;

  UPDATE canopy.credit_reservations
    SET status = p_status
    WHERE candidate_id = p_candidate_id AND status = 'active';
END;
$$;

COMMIT;

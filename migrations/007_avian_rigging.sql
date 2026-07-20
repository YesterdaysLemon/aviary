BEGIN;

-- Static candidate admission remains separate from the selected winner's
-- provider rig. These states make the free check, paid rig, and quarantined
-- rig validation individually resumable and observable.
ALTER TYPE canopy.candidate_status
  ADD VALUE IF NOT EXISTS 'rigcheck_pending' BEFORE 'approved';
ALTER TYPE canopy.candidate_status
  ADD VALUE IF NOT EXISTS 'rigging_pending' BEFORE 'approved';
ALTER TYPE canopy.candidate_status
  ADD VALUE IF NOT EXISTS 'rigged_validating' BEFORE 'approved';

ALTER TYPE canopy.provider_stage
  ADD VALUE IF NOT EXISTS 'rig' AFTER 'model';
ALTER TYPE canopy.provider_stage
  ADD VALUE IF NOT EXISTS 'rigcheck' AFTER 'model';

-- Earlier seed imports included the manifest hash in the run key. Adding a
-- rigged asset legitimately changes that manifest, but must enrich the
-- existing published candidate rather than create a duplicate bird. Normalize
-- those historical keys before the upgraded importer runs. Old installations
-- could have imported more than one manifest fingerprint for a species, so
-- promote only the most recent visible publication (or newest run) to the
-- stable key and leave older history addressable by its original key.
WITH ranked_legacy_seed_runs AS (
  SELECT
    run.id,
    species.slug,
    row_number() OVER (
      PARTITION BY species.id
      ORDER BY
        EXISTS (
          SELECT 1
          FROM canopy.generation_candidates AS candidate
          JOIN canopy.publications AS publication
            ON publication.candidate_id = candidate.id
          WHERE candidate.run_id = run.id
            AND publication.visible = true
        ) DESC,
        run.created_at DESC,
        run.id DESC
    ) AS preference
  FROM canopy.generation_runs AS run
  JOIN canopy.species AS species ON species.id = run.species_id
  WHERE run.requested_by = 'seed-import'
    AND run.metadata ->> 'initialSeed' = 'true'
    AND run.idempotency_key LIKE 'seed:' || species.slug || ':%'
)
UPDATE canopy.generation_runs AS run
SET idempotency_key = 'seed:' || ranked.slug
FROM ranked_legacy_seed_runs AS ranked
WHERE run.id = ranked.id
  AND ranked.preference = 1
  AND NOT EXISTS (
    SELECT 1
    FROM canopy.generation_runs AS stable
    WHERE stable.idempotency_key = 'seed:' || ranked.slug
  );

-- The first three published birds were rigged before the durable winner-only
-- pipeline shipped. Preserve their provider debit as one append-only
-- accounting fact tied to the reviewed source manifest. The existing
-- credit_adjustments_immutable trigger rejects UPDATE and DELETE.
INSERT INTO canopy.credit_adjustments (
  provider,
  idempotency_key,
  credits,
  occurred_at,
  reason,
  source_sha256,
  metadata
) VALUES (
  'tripo',
  'initial-rigging:tripo:2026-07-20:v2.5-20260210',
  75,
  '2026-07-20T06:30:00.000Z'::timestamptz,
  'Initial three-bird Tripo v2.5 avian rigging',
  'd39e8592229cd9e30e9a42d6d97766287eb3d3866b22627ba350d35dc57026ad',
  jsonb_build_object(
    'sourceFile', 'seed-assets/rigging-run.json',
    'taskCount', 3,
    'creditsPerTask', 25,
    'operation', 'animate_rig',
    'modelVersion', 'v2.5-20260210',
    'rigType', 'avian',
    'taskIds', jsonb_build_array(
      '607c6269-97c2-4670-90a6-607885c964fa',
      'f511df53-269e-4583-8862-6f42935e5ec3',
      'fbdc177f-ebca-4634-bb67-00bf62dd4025'
    )
  )
)
ON CONFLICT (provider, idempotency_key) DO NOTHING;

-- ON CONFLICT may also have been triggered by the independent source hash
-- constraint. Never treat a conflicting accounting fact as successful
-- idempotency: compare every immutable value and abort the migration if any
-- existing row differs.
DO $$
DECLARE
  adjustment canopy.credit_adjustments%ROWTYPE;
  expected_metadata jsonb := jsonb_build_object(
    'sourceFile', 'seed-assets/rigging-run.json',
    'taskCount', 3,
    'creditsPerTask', 25,
    'operation', 'animate_rig',
    'modelVersion', 'v2.5-20260210',
    'rigType', 'avian',
    'taskIds', jsonb_build_array(
      '607c6269-97c2-4670-90a6-607885c964fa',
      'f511df53-269e-4583-8862-6f42935e5ec3',
      'fbdc177f-ebca-4634-bb67-00bf62dd4025'
    )
  );
BEGIN
  SELECT *
  INTO adjustment
  FROM canopy.credit_adjustments
  WHERE provider = 'tripo'
    AND idempotency_key = 'initial-rigging:tripo:2026-07-20:v2.5-20260210';

  IF NOT FOUND
    OR adjustment.credits IS DISTINCT FROM 75
    OR adjustment.occurred_at IS DISTINCT FROM
      '2026-07-20T06:30:00.000Z'::timestamptz
    OR adjustment.reason IS DISTINCT FROM
      'Initial three-bird Tripo v2.5 avian rigging'
    OR adjustment.source_sha256 IS DISTINCT FROM
      'd39e8592229cd9e30e9a42d6d97766287eb3d3866b22627ba350d35dc57026ad'
    OR adjustment.metadata IS DISTINCT FROM expected_metadata
  THEN
    RAISE EXCEPTION
      'Historical rigging credit adjustment conflicts with immutable accounting.';
  END IF;
END
$$;

COMMIT;

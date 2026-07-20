import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readBackendConfig } from "@canopy/config";
import type { InitialBirdSeedManifest } from "@canopy/contracts";
import { CanopyRepository, Database, type AssetObjectRecord } from "@canopy/db";
import { LocalContentAddressedStorage } from "@canopy/storage";
import { buildApi } from "../src/app.js";
import { MemoryGenerationJobQueue } from "../src/job-queue.js";

const databaseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const assetRoot = process.env.TEST_ASSET_ROOT ?? process.env.ASSET_ROOT;

test(
  "seeded Postgres catalog, immutable assets, and hidden publication state work end to end",
  { skip: !databaseUrl || !assetRoot },
  async () => {
    assert.ok(databaseUrl);
    assert.ok(assetRoot);
    const token = "integration-admin-token-with-enough-entropy";
    const config = readBackendConfig(
      {
        ...process.env,
        DATABASE_URL: databaseUrl,
        ASSET_ROOT: assetRoot,
        PUBLIC_BASE_URL: "http://canopy.test",
        NODE_ENV: "test",
        MODEL_PROVIDER: "mock",
        GENERATION_ENABLED: "false",
        ADMIN_TOKEN: token,
      },
      { requireAdminToken: true },
    );
    const database = new Database(config.databaseUrl);
    const repository = new CanopyRepository(database, config.publicBaseUrl);
    const storage = new LocalContentAddressedStorage(config.assetRoot);
    const queue = new MemoryGenerationJobQueue();
    const app = await buildApi({ config, repository, storage, queue });

    try {
      const ready = await app.inject({ method: "GET", url: "/health/ready" });
      assert.equal(ready.statusCode, 200);

      const catalogResponse = await app.inject({
        method: "GET",
        url: "/v1/catalog",
      });
      assert.equal(catalogResponse.statusCode, 200);
      const catalog = catalogResponse.json<{
        version: string;
        birds: Array<{
          id: string;
          assets: {
            model: { url: string; bytes: number };
            riggedModel?: { url: string; bytes: number };
          };
          animation: {
            capabilities?: string[];
            rig?: {
              type: string;
              skinCount: number;
              boneCount: number;
            };
          };
        }>;
      }>();
      assert.equal(catalog.birds.length, 3);
      assert.ok(
        catalog.birds.every(
          (bird) =>
            bird.assets.riggedModel &&
            bird.animation.rig?.type === "avian" &&
            bird.animation.rig.skinCount >= 1 &&
            bird.animation.rig.boneCount >= 1 &&
            bird.animation.capabilities?.includes("perch"),
        ),
      );
      assert.equal(catalogResponse.headers.etag, `"${catalog.version}"`);

      const seedCandidate = await database.query<{
        candidate_id: string;
        validation_report: Record<string, unknown>;
      }>(
        `SELECT candidate.id AS candidate_id, candidate.validation_report
         FROM canopy.generation_candidates candidate
         JOIN canopy.species species ON species.id = candidate.species_id
         WHERE species.slug = 'gouldian-finch'
           AND candidate.status = 'published'
         LIMIT 1`,
      );
      assert.equal(seedCandidate.rows.length, 1);
      const seedAssets = await database.query<{
        role: string;
        lod: 0 | 1 | 2 | null;
        triangles: number | null;
        sha256: string;
        namespace: "quarantine" | "public";
        storage_key: string;
        filename: string;
        media_type: string;
        kind: string;
        bytes: string;
        metadata: Record<string, unknown>;
      }>(
        `SELECT
           link.role,
           link.lod,
           link.triangles,
           object.sha256::text AS sha256,
           object.namespace::text AS namespace,
           object.storage_key,
           object.filename,
           object.media_type,
           object.kind,
           object.bytes::text AS bytes,
           object.metadata
         FROM canopy.candidate_assets link
         JOIN canopy.asset_objects object
           ON object.namespace = link.asset_namespace
          AND object.sha256 = link.asset_sha256
         WHERE link.candidate_id = $1`,
        [seedCandidate.rows[0]!.candidate_id],
      );
      const seedManifest = JSON.parse(
        await readFile(
          new URL(
            "../../../seed-assets/initial/gouldian-finch/manifest.json",
            import.meta.url,
          ),
          "utf8",
        ),
      ) as InitialBirdSeedManifest;
      const changedFingerprint = "f".repeat(64);
      const seedImportInput = {
        manifest: seedManifest,
        fingerprint: changedFingerprint,
        validationReport: seedCandidate.rows[0]!.validation_report,
        assets: seedAssets.rows.map((row) => ({
          asset: {
            sha256: row.sha256,
            namespace: row.namespace,
            storageKey: row.storage_key,
            filename: row.filename,
            mediaType: row.media_type,
            kind: row.kind,
            bytes: Number(row.bytes),
            metadata: row.metadata,
          } satisfies AssetObjectRecord,
          role: row.role,
          lod: row.lod ?? undefined,
          triangles: row.triangles ?? undefined,
        })),
      };
      const changedSeed =
        await repository.importApprovedSeedCandidate(seedImportInput);
      assert.equal(changedSeed.alreadyPublished, true);
      assert.equal(changedSeed.catalogNeedsRefresh, true);
      const repeatedSeed =
        await repository.importApprovedSeedCandidate(seedImportInput);
      assert.equal(repeatedSeed.catalogNeedsRefresh, false);

      const bootstrapAccounting = await database.query<{
        credits: number;
        month_start: string;
        occurred_at: Date;
        source_sha256: string;
      }>(
        `SELECT credits, month_start::text AS month_start, occurred_at, source_sha256
         FROM canopy.credit_adjustments
         WHERE provider = 'tripo'
           AND idempotency_key = 'initial-bootstrap:tripo:2026-07-20:P1-20260311'`,
      );
      assert.equal(bootstrapAccounting.rows.length, 1);
      assert.equal(Number(bootstrapAccounting.rows[0]!.credits), 390);
      assert.equal(bootstrapAccounting.rows[0]!.month_start, "2026-07-01");
      assert.equal(
        new Date(bootstrapAccounting.rows[0]!.occurred_at).toISOString(),
        "2026-07-20T03:44:17.769Z",
      );
      assert.match(
        bootstrapAccounting.rows[0]!.source_sha256,
        /^[a-f0-9]{64}$/,
      );
      const riggingAccounting = await database.query<{
        credits: number;
        month_start: string;
        source_sha256: string;
        task_count: number;
      }>(
        `SELECT
           credits,
           month_start::text AS month_start,
           source_sha256,
           (metadata ->> 'taskCount')::integer AS task_count
         FROM canopy.credit_adjustments
         WHERE provider = 'tripo'
           AND idempotency_key = 'initial-rigging:tripo:2026-07-20:v2.5-20260210'`,
      );
      assert.equal(riggingAccounting.rows.length, 1);
      assert.equal(Number(riggingAccounting.rows[0]!.credits), 75);
      assert.equal(riggingAccounting.rows[0]!.month_start, "2026-07-01");
      assert.equal(Number(riggingAccounting.rows[0]!.task_count), 3);
      assert.equal(
        riggingAccounting.rows[0]!.source_sha256,
        "d39e8592229cd9e30e9a42d6d97766287eb3d3866b22627ba350d35dc57026ad",
      );

      const seedSelection = await database.query<{
        species_code: string;
        selection_count: number;
        last_selected_at: Date;
      }>(
        `SELECT species_code, selection_count, last_selected_at
         FROM canopy.species
         WHERE species_code = ANY($1::text[])
         ORDER BY species_code`,
        [["gouldian-finch", "keel-billed-toucan", "lilac-breasted-roller"]],
      );
      assert.equal(seedSelection.rows.length, 3);
      assert.ok(
        seedSelection.rows.every(
          (species) =>
            Number(species.selection_count) >= 1 &&
            new Date(species.last_selected_at)
              .toISOString()
              .startsWith("2026-07-20"),
        ),
      );

      const queueHorizon = await database.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM canopy.species species
         WHERE species.enabled = true
           AND NOT EXISTS (
             SELECT 1
             FROM canopy.publications publication
             JOIN canopy.generation_candidates candidate
               ON candidate.id = publication.candidate_id
             WHERE candidate.species_id = species.id
           )`,
      );
      assert.ok(
        Number(queueHorizon.rows[0]!.count) >= 52,
        "the seeded catalog must retain at least 52 selectable weekly species",
      );
      const offlineSelectionSql = `
        SELECT species.species_code
        FROM canopy.species species
        WHERE species.enabled = true
          AND NOT EXISTS (
            SELECT 1
            FROM canopy.publications publication
            JOIN canopy.generation_candidates candidate
              ON candidate.id = publication.candidate_id
            WHERE candidate.species_id = species.id
          )
        ORDER BY
          species.selection_count ASC,
          species.last_selected_at ASC NULLS FIRST,
          species.queue_rank ASC,
          md5(species.species_code || 'weekly:fixture')
        LIMIT 12`;
      const firstOfflineOrder = await database.query<{ species_code: string }>(
        offlineSelectionSql,
      );
      const repeatedOfflineOrder = await database.query<{
        species_code: string;
      }>(offlineSelectionSql);
      assert.deepEqual(repeatedOfflineOrder.rows, firstOfflineOrder.rows);
      assert.equal(firstOfflineOrder.rows[0]!.species_code, "amerob");

      const cached = await app.inject({
        method: "GET",
        url: "/v1/catalog",
        headers: { "if-none-match": `"${catalog.version}"` },
      });
      assert.equal(cached.statusCode, 304);

      const immutableAsset = catalog.birds[0]!.assets.model;
      const assetResponse = await app.inject({
        method: "GET",
        url: new URL(immutableAsset.url).pathname,
      });
      assert.equal(assetResponse.statusCode, 200);
      assert.equal(
        Number(assetResponse.headers["content-length"]),
        immutableAsset.bytes,
      );
      assert.match(String(assetResponse.headers["cache-control"]), /immutable/);

      const unauthorized = await app.inject({
        method: "GET",
        url: "/v1/admin/publications",
      });
      assert.equal(unauthorized.statusCode, 401);

      const auth = { authorization: `Bearer ${token}` };
      const alertsResponse = await app.inject({
        method: "GET",
        url: "/v1/admin/alerts",
        headers: auth,
      });
      assert.equal(alertsResponse.statusCode, 200);
      assert.ok(
        Array.isArray(alertsResponse.json<{ alerts: unknown[] }>().alerts),
      );
      const publicationsResponse = await app.inject({
        method: "GET",
        url: "/v1/admin/publications",
        headers: auth,
      });
      assert.equal(publicationsResponse.statusCode, 200);
      const publications = publicationsResponse.json<{
        publications: Array<{ id: string; visible: boolean }>;
      }>().publications;
      assert.equal(publications.length, 3);
      assert.ok(publications.every((publication) => publication.visible));

      const target = publications[0]!;
      const hidden = await app.inject({
        method: "POST",
        url: `/v1/admin/birds/${target.id}/hide`,
        headers: auth,
        payload: { reason: "Integration test visibility round trip" },
      });
      assert.equal(hidden.statusCode, 200);
      const hiddenList = await app.inject({
        method: "GET",
        url: "/v1/admin/publications",
        headers: auth,
      });
      assert.equal(
        hiddenList
          .json<{ publications: Array<{ id: string; visible: boolean }> }>()
          .publications.find((publication) => publication.id === target.id)
          ?.visible,
        false,
      );

      const restored = await app.inject({
        method: "POST",
        url: `/v1/admin/birds/${target.id}/restore`,
        headers: auth,
        payload: { reason: "Integration test visibility round trip complete" },
      });
      assert.equal(restored.statusCode, 200);
      const restoredCatalog = await app.inject({
        method: "GET",
        url: "/v1/catalog",
      });
      assert.equal(
        restoredCatalog.json<{ birds: unknown[] }>().birds.length,
        3,
      );

      const releaseRows = await database.query<{
        id: string;
        status: string;
        bird_count: number;
      }>(
        `SELECT id, status, jsonb_array_length(manifest -> 'birds') AS bird_count
         FROM canopy.catalog_releases
         ORDER BY created_at`,
      );
      const originalActive = releaseRows.rows.find(
        (release) => release.status === "active",
      );
      const earlierRelease = releaseRows.rows.find(
        (release) => Number(release.bird_count) < 3,
      );
      assert.ok(originalActive);
      assert.ok(earlierRelease);
      const rollback = await app.inject({
        method: "POST",
        url: "/v1/admin/catalog/rollback",
        headers: auth,
        payload: {
          releaseId: earlierRelease.id,
          reason: "Integration test last-good rollback",
        },
      });
      assert.equal(rollback.statusCode, 200);
      assert.equal(
        (await app.inject({ method: "GET", url: "/v1/catalog" })).json<{
          birds: unknown[];
        }>().birds.length,
        Number(earlierRelease.bird_count),
      );
      const restoreRelease = await app.inject({
        method: "POST",
        url: "/v1/admin/catalog/rollback",
        headers: auth,
        payload: {
          releaseId: originalActive.id,
          reason: "Integration test restore latest known-good catalog",
        },
      });
      assert.equal(restoreRelease.statusCode, 200);
      assert.equal(
        (await app.inject({ method: "GET", url: "/v1/catalog" })).json<{
          birds: unknown[];
        }>().birds.length,
        3,
      );

      const queueSuffix = randomUUID().replaceAll("-", "").slice(0, 12);
      const queueSpecies = await database.query<{
        id: string;
        species_code: string;
        slug: string;
      }>(
        `INSERT INTO canopy.species (
           species_code, slug, common_name, scientific_name,
           queue_rank, selection_count, source
         ) VALUES
           ($1, $2, 'Active queue fixture', 'Avis activa', -300, 0, 'curated'),
           ($3, $4, 'Published queue fixture', 'Avis publicata', -400, 0, 'curated'),
           ($5, $6, 'Available queue fixture', 'Avis libera', -200, 0, 'curated')
         RETURNING id, species_code, slug`,
        [
          `active-${queueSuffix}`,
          `active-${queueSuffix}`,
          `published-${queueSuffix}`,
          `published-${queueSuffix}`,
          `available-${queueSuffix}`,
          `available-${queueSuffix}`,
        ],
      );
      const activeSpecies = queueSpecies.rows.find((species) =>
        species.species_code.startsWith("active-"),
      )!;
      const publishedSpecies = queueSpecies.rows.find((species) =>
        species.species_code.startsWith("published-"),
      )!;
      const availableSpecies = queueSpecies.rows.find((species) =>
        species.species_code.startsWith("available-"),
      )!;
      await database.query(
        `INSERT INTO canopy.generation_runs (
           idempotency_key, scheduled_for, status, species_id, requested_by,
           candidates_expected, auto_publish
         ) VALUES ($1, now(), 'review_required', $2, 'integration-test', 1, false)`,
        [`integration-active:${randomUUID()}`, activeSpecies.id],
      );
      await database.query(
        `WITH published_run AS (
           INSERT INTO canopy.generation_runs (
             idempotency_key, scheduled_for, status, species_id, requested_by,
             candidates_expected, auto_publish
           ) VALUES ($1, now(), 'published', $2, 'integration-test', 1, false)
           RETURNING id, species_id
         ), published_candidate AS (
           INSERT INTO canopy.generation_candidates (
             run_id, species_id, ordinal, status, seed, prompt, prompt_summary,
             negative_prompt, provider, model_version, generated_at, published_at
           )
           SELECT id, species_id, 1, 'published', 99, 'fixture prompt',
                  'fixture summary', '', 'mock', 'fixture-v1', now(), now()
           FROM published_run
           RETURNING id
         )
         INSERT INTO canopy.publications (candidate_id, visible)
         SELECT id, false FROM published_candidate`,
        [`integration-published:${randomUUID()}`, publishedSpecies.id],
      );

      const firstSelectionKey = `integration-selection:${randomUUID()}:first`;
      const firstSelection = await repository.createGenerationRun({
        idempotencyKey: firstSelectionKey,
        scheduledFor: new Date(),
        requestedBy: "integration-test",
        preferredSpeciesCodes: [
          activeSpecies.species_code,
          publishedSpecies.species_code,
        ],
        candidatesExpected: 1,
        autoPublish: false,
      });
      assert.equal(
        firstSelection.run.speciesId,
        availableSpecies.id,
        "automatic selection must skip both active and hidden-published species",
      );
      const idempotentSelection = await repository.createGenerationRun({
        idempotencyKey: firstSelectionKey,
        scheduledFor: new Date(),
        requestedBy: "integration-test",
        preferredSpeciesCodes: [activeSpecies.species_code],
        candidatesExpected: 1,
        autoPublish: false,
      });
      assert.equal(idempotentSelection.created, false);
      assert.equal(idempotentSelection.run.id, firstSelection.run.id);
      const secondSelection = await repository.createGenerationRun({
        idempotencyKey: `integration-selection:${randomUUID()}:second`,
        scheduledFor: new Date(),
        requestedBy: "integration-test",
        preferredSpeciesCodes: [availableSpecies.species_code],
        candidatesExpected: 1,
        autoPublish: false,
      });
      assert.ok(
        ![activeSpecies.id, publishedSpecies.id, availableSpecies.id].includes(
          secondSelection.run.speciesId,
        ),
        "an automatically queued species must remain excluded while its run is pending",
      );
      const explicitOverride = await repository.createGenerationRun({
        idempotencyKey: `integration-selection:${randomUUID()}:override`,
        scheduledFor: new Date(),
        requestedBy: "admin",
        preferredSpeciesId: publishedSpecies.id,
        candidatesExpected: 1,
        autoPublish: false,
      });
      assert.equal(
        explicitOverride.run.speciesId,
        publishedSpecies.id,
        "an explicit curator species id remains an intentional override",
      );

      const retryFixture = await database.query<{ id: string }>(
        `WITH selected_species AS (
           SELECT id FROM canopy.species ORDER BY id LIMIT 1
         ), inserted_run AS (
           INSERT INTO canopy.generation_runs (
             idempotency_key, scheduled_for, status, species_id, requested_by,
             candidates_expected, auto_publish
           )
           SELECT $1, now(), 'review_required', id, 'integration-test', 1, false
           FROM selected_species
           RETURNING id, species_id
         )
         INSERT INTO canopy.generation_candidates (
           run_id, species_id, ordinal, status, seed, prompt, prompt_summary,
           negative_prompt, provider, model_version
         )
         SELECT id, species_id, 1, 'review_required', 42, 'fixture prompt',
                'fixture summary', '', 'mock', 'fixture-v1'
         FROM inserted_run
         RETURNING id`,
        [`integration-retry:${randomUUID()}`],
      );
      const retryCandidateId = retryFixture.rows[0]!.id;
      await repository.reservePipelineCredits(
        retryCandidateId,
        "mock",
        65,
        1000,
      );
      const terminalTaskId = `mock-model-${randomUUID()}`;
      await database.query(
        `INSERT INTO canopy.provider_submission_intents (
           candidate_id, stage, attempt, status, request_fingerprint, external_task_id
         ) VALUES ($1, 'model', 1, 'submitted', $2, $3)
        `,
        [retryCandidateId, "a".repeat(64), terminalTaskId],
      );
      await database.query(
        `INSERT INTO canopy.provider_tasks (
           candidate_id, stage, attempt, provider, external_task_id, status,
           request_hash, model_version
         ) VALUES ($1, 'model', 1, 'mock', $2, 'success', $3, 'fixture-v1')`,
        [retryCandidateId, terminalTaskId, "b".repeat(64)],
      );
      const retryWithoutSpendConfirmation = await app.inject({
        method: "POST",
        url: `/v1/admin/candidates/${retryCandidateId}/retry`,
        headers: auth,
        payload: { fromStage: "model" },
      });
      assert.equal(retryWithoutSpendConfirmation.statusCode, 400);
      const retryResponse = await app.inject({
        method: "POST",
        url: `/v1/admin/candidates/${retryCandidateId}/retry`,
        headers: auth,
        payload: { fromStage: "model", confirmSpend: true },
      });
      assert.equal(retryResponse.statusCode, 202);
      assert.equal(
        retryResponse.json<{ maximumCredits: number }>().maximumCredits,
        75,
      );
      assert.equal(queue.jobs.at(-1)?.task, "poll_provider_task");
      assert.deepEqual(queue.jobs.at(-1)?.payload, {
        candidateId: retryCandidateId,
        stage: "model",
        resubmit: true,
      });
      const retryAuthorization = await database.query<{
        authorization_id: string;
        from_stage: string;
      }>(
        `SELECT
           validation_report #>> '{retryAuthorization,id}' AS authorization_id,
           validation_report #>> '{retryAuthorization,fromStage}' AS from_stage
         FROM canopy.generation_candidates
         WHERE id = $1`,
        [retryCandidateId],
      );
      assert.match(
        retryAuthorization.rows[0]!.authorization_id,
        /^[0-9a-f-]{36}$/,
      );
      assert.equal(retryAuthorization.rows[0]!.from_stage, "model");
      const retryReservations = await database.query<{
        status: string;
        reserved_credits: number;
      }>(
        `SELECT status, reserved_credits
         FROM canopy.credit_reservations
         WHERE candidate_id = $1
         ORDER BY created_at`,
        [retryCandidateId],
      );
      assert.deepEqual(
        retryReservations.rows.map((row) => [
          row.status,
          Number(row.reserved_credits),
        ]),
        [
          ["released", 65],
          ["active", 75],
        ],
      );
      const secondIntent = await repository.beginSubmissionIntent({
        candidateId: retryCandidateId,
        stage: "model",
        requestFingerprint: "c".repeat(64),
        allowRetry: true,
      });
      assert.equal(secondIntent.created, true);
      assert.equal(secondIntent.attempt, 2);
      const secondTask = await repository.completeProviderSubmission(
        secondIntent.id,
        {
          candidateId: retryCandidateId,
          stage: "model",
          provider: "mock",
          externalTaskId: `mock-model-retry-${randomUUID()}`,
          requestHash: "d".repeat(64),
          modelVersion: "fixture-v1",
          sanitizedInput: {},
        },
      );
      await repository.updateProviderTask({
        id: secondTask.id,
        status: "success",
      });
      const replayedLineage = await repository.beginSubmissionIntent({
        candidateId: retryCandidateId,
        stage: "model",
        requestFingerprint: "c".repeat(64),
        allowRetry: true,
      });
      assert.equal(replayedLineage.created, false);
      assert.equal(replayedLineage.attempt, 2);

      const ambiguousRetryFixture = await database.query<{ id: string }>(
        `WITH selected_species AS (
           SELECT id FROM canopy.species ORDER BY id LIMIT 1
         ), inserted_run AS (
           INSERT INTO canopy.generation_runs (
             idempotency_key, scheduled_for, status, species_id, requested_by,
             candidates_expected, auto_publish
           )
           SELECT $1, now(), 'review_required', id, 'integration-test', 1, false
           FROM selected_species
           RETURNING id, species_id
         )
         INSERT INTO canopy.generation_candidates (
           run_id, species_id, ordinal, status, seed, prompt, prompt_summary,
           negative_prompt, provider, model_version
         )
         SELECT id, species_id, 1, 'review_required', 43, 'ambiguous fixture',
                'ambiguous fixture', '', 'mock', 'fixture-v1'
         FROM inserted_run
         RETURNING id`,
        [`integration-ambiguous-retry:${randomUUID()}`],
      );
      const ambiguousRetryCandidateId = ambiguousRetryFixture.rows[0]!.id;
      await repository.reservePipelineCredits(
        ambiguousRetryCandidateId,
        "mock",
        90,
        1000,
      );
      await database.query(
        `INSERT INTO canopy.provider_submission_intents (
           candidate_id, stage, attempt, status, request_fingerprint, last_error
         ) VALUES ($1, 'reference', 1, 'ambiguous', $2, $3)`,
        [
          ambiguousRetryCandidateId,
          "d".repeat(64),
          "Provider response was lost after submission.",
        ],
      );

      const ambiguousRetryResponse = await app.inject({
        method: "POST",
        url: `/v1/admin/candidates/${ambiguousRetryCandidateId}/retry`,
        headers: auth,
        payload: { fromStage: "reference", confirmSpend: true },
      });
      assert.equal(ambiguousRetryResponse.statusCode, 202);
      assert.equal(
        ambiguousRetryResponse.json<{ maximumCredits: number }>()
          .maximumCredits,
        90,
      );
      const ambiguousReservations = await database.query<{
        status: string;
        reserved_credits: number;
      }>(
        `SELECT status, reserved_credits
         FROM canopy.credit_reservations
         WHERE candidate_id = $1
         ORDER BY created_at`,
        [ambiguousRetryCandidateId],
      );
      assert.deepEqual(
        ambiguousReservations.rows.map((row) => [
          row.status,
          Number(row.reserved_credits),
        ]),
        [
          ["released", 90],
          ["active", 90],
        ],
      );
      const blockedAmbiguousRetry = await repository.beginSubmissionIntent({
        candidateId: ambiguousRetryCandidateId,
        stage: "reference",
        requestFingerprint: "e".repeat(64),
        allowRetry: true,
      });
      assert.equal(blockedAmbiguousRetry.created, false);
      assert.equal(blockedAmbiguousRetry.status, "ambiguous");
      assert.equal(blockedAmbiguousRetry.attempt, 1);
    } finally {
      await app.close();
      await queue.close();
      await database.close();
    }
  },
);

test(
  "credit adjustments and cross-month active reservations enforce the hard cap",
  { skip: !databaseUrl },
  async () => {
    assert.ok(databaseUrl);
    const database = new Database(databaseUrl);
    const repository = new CanopyRepository(database, "http://canopy.test");
    try {
      const suffix = randomUUID().replaceAll("-", "");

      const currentProvider = `current-adjustment-${suffix}`;
      const currentCandidates = await createBudgetCandidatePair(
        database,
        `current-${suffix}`,
      );
      const currentAdjustment = await database.query<{ id: string }>(
        `INSERT INTO canopy.credit_adjustments (
           provider, idempotency_key, credits, occurred_at,
           reason, source_sha256, metadata
         ) VALUES ($1, $2, 390, now(), 'integration current-month fact', $3, '{}')
         RETURNING id`,
        [currentProvider, `current-${suffix}`, "d".repeat(64)],
      );
      await assert.rejects(
        database.query(
          "UPDATE canopy.credit_adjustments SET credits = 1 WHERE id = $1",
          [currentAdjustment.rows[0]!.id],
        ),
        /immutable accounting records/,
      );
      await assert.rejects(
        repository.reservePipelineCredits(
          currentCandidates[0]!,
          currentProvider,
          611,
          1000,
        ),
        /Monthly provider credit ceiling reached/,
      );
      await repository.reservePipelineCredits(
        currentCandidates[0]!,
        currentProvider,
        610,
        1000,
      );

      const historicalProvider = `past-adjustment-${suffix}`;
      const historicalCandidates = await createBudgetCandidatePair(
        database,
        `historical-${suffix}`,
      );
      await database.query(
        `INSERT INTO canopy.credit_adjustments (
           provider, idempotency_key, credits, occurred_at,
           reason, source_sha256, metadata
         ) VALUES (
           $1, $2, 390, now() - interval '40 days',
           'integration past-month fact', $3, '{}'
         )`,
        [historicalProvider, `past-${suffix}`, "e".repeat(64)],
      );
      await repository.reservePipelineCredits(
        historicalCandidates[0]!,
        historicalProvider,
        1000,
        1000,
      );

      const crossMonthProvider = `cross-month-${suffix}`;
      const crossMonthCandidates = await createBudgetCandidatePair(
        database,
        `cross-month-${suffix}`,
      );
      await database.query(
        `INSERT INTO canopy.credit_reservations (
           provider, candidate_id, month_start, reserved_credits,
           consumed_credits, status, expires_at
         ) VALUES (
           $1, $2,
           (date_trunc('month', now() AT TIME ZONE 'UTC') - interval '1 month')::date,
           900, 0, 'active', now() + interval '1 day'
         )`,
        [crossMonthProvider, crossMonthCandidates[0]],
      );
      await assert.rejects(
        repository.reservePipelineCredits(
          crossMonthCandidates[1]!,
          crossMonthProvider,
          101,
          1000,
        ),
        /Monthly provider credit ceiling reached/,
      );
      await repository.reservePipelineCredits(
        crossMonthCandidates[1]!,
        crossMonthProvider,
        100,
        1000,
      );
    } finally {
      await database.close();
    }
  },
);

test(
  "stale reservations release only when durable evidence proves no submission occurred",
  { skip: !databaseUrl },
  async () => {
    assert.ok(databaseUrl);
    const database = new Database(databaseUrl);
    const repository = new CanopyRepository(database, "http://canopy.test");
    try {
      const suffix = randomUUID().replaceAll("-", "");
      for (const evidence of ["none", "failed"] as const) {
        const provider = `stale-${evidence}-${suffix}`;
        const candidates = await createBudgetCandidatePair(
          database,
          `${evidence}-${suffix}`,
          provider,
        );
        const reservationId = await insertStaleReservationEvidence(
          database,
          candidates[0]!,
          provider,
          evidence,
        );

        await repository.reservePipelineCredits(
          candidates[1]!,
          provider,
          101,
          1000,
        );
        const released = await database.query<{ status: string }>(
          "SELECT status FROM canopy.credit_reservations WHERE id = $1",
          [reservationId],
        );
        assert.equal(released.rows[0]!.status, "expired");
      }

      for (const evidence of [
        "preparing",
        "submitted",
        "ambiguous",
        "billed",
      ] as const) {
        const provider = `protected-${evidence}-${suffix}`;
        const candidates = await createBudgetCandidatePair(
          database,
          `${evidence}-${suffix}`,
          provider,
        );
        const reservationId = await insertStaleReservationEvidence(
          database,
          candidates[0]!,
          provider,
          evidence,
        );

        await assert.rejects(
          repository.reservePipelineCredits(
            candidates[1]!,
            provider,
            101,
            1000,
          ),
          /Monthly provider credit ceiling reached/,
        );
        const protectedReservation = await database.query<{ status: string }>(
          "SELECT status FROM canopy.credit_reservations WHERE id = $1",
          [reservationId],
        );
        assert.equal(protectedReservation.rows[0]!.status, "active");
      }
    } finally {
      await database.close();
    }
  },
);

test(
  "over-estimate provider debits are fully recorded and open the hard-cap circuit breaker",
  { skip: !databaseUrl },
  async () => {
    assert.ok(databaseUrl);
    const database = new Database(databaseUrl);
    const repository = new CanopyRepository(database, "http://canopy.test");
    try {
      const suffix = randomUUID().replaceAll("-", "");
      const provider = `over-estimate-${suffix}`;
      const candidates = await createBudgetCandidatePair(
        database,
        `over-estimate-${suffix}`,
        provider,
      );
      const reservationId = await repository.reservePipelineCredits(
        candidates[0]!,
        provider,
        65,
        1000,
      );
      const referenceTask = await insertTerminalProviderTask(
        database,
        candidates[0]!,
        provider,
        "reference",
        15,
      );
      assert.equal(
        await repository.settleProviderCredits(
          reservationId,
          (await repository.getProviderTask(referenceTask))!,
        ),
        false,
      );

      const modelTask = await insertTerminalProviderTask(
        database,
        candidates[0]!,
        provider,
        "model",
        60,
      );
      assert.equal(
        await repository.settleProviderCredits(
          reservationId,
          (await repository.getProviderTask(modelTask))!,
        ),
        true,
      );

      const accounting = await database.query<{
        ledger_credits: number;
        consumed_credits: number;
        reserved_credits: number;
      }>(
        `SELECT
           (SELECT sum(credits) FROM canopy.credit_ledger WHERE provider = $1)
             AS ledger_credits,
           consumed_credits,
           reserved_credits
         FROM canopy.credit_reservations
         WHERE id = $2`,
        [provider, reservationId],
      );
      assert.deepEqual(
        [
          Number(accounting.rows[0]!.ledger_credits),
          Number(accounting.rows[0]!.consumed_credits),
          Number(accounting.rows[0]!.reserved_credits),
        ],
        [75, 75, 65],
      );

      const breaker = await database.query<{
        reported_credits: number;
        reserved_credits: number;
        cleared_at: Date | null;
      }>(
        `SELECT reported_credits, reserved_credits, cleared_at
         FROM canopy.provider_credit_circuit_breakers
         WHERE provider = $1`,
        [provider],
      );
      assert.equal(breaker.rows.length, 1);
      assert.equal(Number(breaker.rows[0]!.reported_credits), 75);
      assert.equal(Number(breaker.rows[0]!.reserved_credits), 65);
      assert.equal(breaker.rows[0]!.cleared_at, null);

      await assert.rejects(
        repository.reservePipelineCredits(candidates[1]!, provider, 1, 1000),
        /Provider credit circuit breaker is open/,
      );

      await database.query(
        "SELECT canopy.clear_provider_credit_circuit_breaker($1, $2)",
        [provider, "Provider invoice reconciled by integration test."],
      );
      await assert.rejects(
        repository.reservePipelineCredits(candidates[1]!, provider, 926, 1000),
        /Monthly provider credit ceiling reached/,
      );
      await repository.reservePipelineCredits(
        candidates[1]!,
        provider,
        925,
        1000,
      );
    } finally {
      await database.close();
    }
  },
);

async function createBudgetCandidatePair(
  database: Database,
  label: string,
  provider = "fixture",
): Promise<string[]> {
  const result = await database.query<{ id: string; ordinal: number }>(
    `WITH selected_species AS (
       SELECT id FROM canopy.species ORDER BY id LIMIT 1
     ), inserted_run AS (
       INSERT INTO canopy.generation_runs (
         idempotency_key, scheduled_for, status, species_id, requested_by,
         candidates_expected, auto_publish
       )
       SELECT $1, now(), 'review_required', id, 'integration-budget', 2, false
       FROM selected_species
       RETURNING id, species_id
     )
     INSERT INTO canopy.generation_candidates (
       run_id, species_id, ordinal, status, seed, prompt, prompt_summary,
       negative_prompt, provider, model_version
     )
     SELECT inserted_run.id, inserted_run.species_id, ordinal, 'review_required',
            100 + ordinal, 'budget fixture', 'budget fixture', '',
            $2, 'fixture-v1'
     FROM inserted_run
     CROSS JOIN generate_series(1, 2) AS ordinal
     RETURNING id, ordinal`,
    [`integration-budget:${label}:${randomUUID()}`, provider],
  );
  return result.rows
    .sort((left, right) => Number(left.ordinal) - Number(right.ordinal))
    .map((row) => row.id);
}

type StaleReservationEvidence =
  "none" | "failed" | "preparing" | "submitted" | "ambiguous" | "billed";

async function insertStaleReservationEvidence(
  database: Database,
  candidateId: string,
  provider: string,
  evidence: StaleReservationEvidence,
): Promise<string> {
  const reservation = await database.query<{ id: string }>(
    `INSERT INTO canopy.credit_reservations (
       provider, candidate_id, month_start, reserved_credits,
       consumed_credits, status, expires_at
     ) VALUES (
       $1, $2, date_trunc('month', now() AT TIME ZONE 'UTC')::date,
       900, 0, 'active', now() - interval '1 day'
     )
     RETURNING id`,
    [provider, candidateId],
  );
  if (evidence === "none") return reservation.rows[0]!.id;

  const intentStatus =
    evidence === "billed" || evidence === "submitted" ? "submitted" : evidence;
  const externalTaskId =
    evidence === "billed" || evidence === "submitted"
      ? `${provider}-${randomUUID()}`
      : null;
  await database.query(
    `INSERT INTO canopy.provider_submission_intents (
       candidate_id, stage, attempt, status, request_fingerprint,
       external_task_id
     ) VALUES ($1, 'reference', 1, $2, $3, $4)`,
    [candidateId, intentStatus, "f".repeat(64), externalTaskId],
  );

  if (evidence === "billed" || evidence === "submitted") {
    const task = await database.query<{ id: string }>(
      `INSERT INTO canopy.provider_tasks (
         candidate_id, stage, attempt, provider, external_task_id, status,
         request_hash, model_version, consumed_credits
       ) VALUES (
         $1, 'reference', 1, $2, $3,
         $4::canopy.provider_task_status, $5, 'fixture-v1', $6
       )
       RETURNING id`,
      [
        candidateId,
        provider,
        externalTaskId,
        evidence === "billed" ? "success" : "running",
        "a".repeat(64),
        evidence === "billed" ? 10 : 0,
      ],
    );
    if (evidence === "billed") {
      await database.query(
        "SELECT canopy.settle_provider_credits($1, $2, $3, 10)",
        [reservation.rows[0]!.id, task.rows[0]!.id, externalTaskId],
      );
    }
  }

  return reservation.rows[0]!.id;
}

async function insertTerminalProviderTask(
  database: Database,
  candidateId: string,
  provider: string,
  stage: "reference" | "multiview" | "model",
  consumedCredits: number,
): Promise<string> {
  const externalTaskId = `${provider}-${stage}-${randomUUID()}`;
  await database.query(
    `INSERT INTO canopy.provider_submission_intents (
       candidate_id, stage, attempt, status, request_fingerprint,
       external_task_id
     ) VALUES ($1, $2::canopy.provider_stage, 1, 'submitted', $3, $4)`,
    [candidateId, stage, "e".repeat(64), externalTaskId],
  );
  const task = await database.query<{ id: string }>(
    `INSERT INTO canopy.provider_tasks (
       candidate_id, stage, attempt, provider, external_task_id, status,
       request_hash, model_version, consumed_credits
     ) VALUES (
       $1, $2::canopy.provider_stage, 1, $3, $4, 'success',
       $5, 'fixture-v1', $6
     )
     RETURNING id`,
    [
      candidateId,
      stage,
      provider,
      externalTaskId,
      "d".repeat(64),
      consumedCredits,
    ],
  );
  return task.rows[0]!.id;
}

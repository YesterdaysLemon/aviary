import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  AdminPublicationItem,
  BirdRigCapability,
  BirdRigChannels,
  BirdRigPlacement,
  BirdCatalogItem,
  CandidateInspection,
  CandidateStatus,
  CatalogResponse,
  GenerationRunStatus,
  GenerationStage,
  ProviderTaskStatus,
  SpeciesRecord,
} from "@canopy/contracts";
import type { InitialBirdSeedManifest } from "@canopy/contracts";
import { assertCandidateTransition, assertRunTransition } from "@canopy/domain";
import type { PoolClient, QueryResultRow } from "pg";
import type { Database, Queryable } from "./database.js";
import type {
  AssetObjectRecord,
  AuditActor,
  CandidateContext,
  GenerationCandidateRecord,
  GenerationRunRecord,
  ProviderTaskRecord,
} from "./types.js";

type SpeciesRow = QueryResultRow & {
  id: string;
  species_code: string;
  slug: string;
  common_name: string;
  scientific_name: string;
  family: string | null;
  habitat: string | null;
  description: string | null;
  conservation_status: string | null;
  region_codes: string[];
  prompt_hints: string[];
  source: "curated" | "ebird";
  personality: "calm" | "curious" | "lively";
  display_scale: number;
};

type RunRow = QueryResultRow & {
  id: string;
  idempotency_key: string;
  scheduled_for: Date;
  status: GenerationRunStatus;
  species_id: string;
  requested_by: string;
  candidates_expected: number;
  auto_publish: boolean;
  failure_reason: string | null;
  metadata: Record<string, unknown>;
  started_at: Date | null;
  completed_at: Date | null;
  created_at: Date;
};

type CandidateRow = QueryResultRow & {
  id: string;
  run_id: string;
  species_id: string;
  ordinal: number;
  status: CandidateStatus;
  seed: string | number;
  prompt: string;
  prompt_summary: string;
  negative_prompt: string;
  provider: string;
  model_version: string;
  technical_score: number | null;
  silhouette_score: number | null;
  validation_report: Record<string, unknown>;
  rejection_reason: string | null;
  generated_at: Date | null;
  approved_at: Date | null;
  published_at: Date | null;
  created_at: Date;
};

type ProviderTaskRow = QueryResultRow & {
  id: string;
  candidate_id: string;
  stage: GenerationStage;
  attempt: number;
  provider: string;
  external_task_id: string;
  status: ProviderTaskStatus;
  request_hash: string;
  model_version: string;
  sanitized_input: Record<string, unknown>;
  sanitized_output: Record<string, unknown>;
  consumed_credits: number;
  progress: number | null;
  last_error: string | null;
  submitted_at: Date;
  completed_at: Date | null;
};

type CatalogRow = QueryResultRow & {
  candidate_id: string;
  slug: string;
  common_name: string;
  scientific_name: string;
  description: string | null;
  conservation_status: string | null;
  habitat: string | null;
  region: string | null;
  generated_at: Date;
  published_at: Date;
  featured: boolean;
  provider: string;
  model_version: string;
  prompt_summary: string;
  personality: "calm" | "curious" | "lively";
  display_scale: number;
  validation_report: Record<string, unknown>;
  assets: Array<{
    role: string;
    lod: number | null;
    triangles: number | null;
    sha256: string;
    filename: string;
    mediaType: string;
    bytes: number;
    metadata: Record<string, unknown>;
  }>;
};

type PublicationRow = QueryResultRow & {
  id: string;
  slug: string;
  common_name: string;
  scientific_name: string;
  visible: boolean;
  featured: boolean;
  published_at: Date | string;
  hidden_at: Date | string | null;
  candidate_status: CandidateStatus;
};

type CreditAdjustmentRow = QueryResultRow & {
  id: string;
  provider: string;
  idempotency_key: string;
  credits: number;
  occurred_at: Date | string;
  month_start: string;
  reason: string;
  source_sha256: string;
  metadata: Record<string, unknown>;
};

type SeedAssetStateRow = QueryResultRow & {
  role: string;
  lod: number | null;
  asset_namespace: "quarantine" | "public";
  asset_sha256: string;
  triangles: number | null;
  metadata: Record<string, unknown>;
};

type OperatorAlertRow = QueryResultRow & {
  alert_key: string;
  kind: string;
  severity: "warning" | "critical";
  status: "open" | "resolved";
  summary: string;
  details: Record<string, unknown>;
  occurrences: number;
  first_seen_at: Date;
  last_seen_at: Date;
  resolved_at: Date | null;
};

export type OperatorAlert = {
  key: string;
  kind: string;
  severity: "warning" | "critical";
  status: "open" | "resolved";
  summary: string;
  details: Record<string, unknown>;
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt?: string;
};

export class SpeciesQueueExhaustedError extends Error {
  readonly code = "SPECIES_QUEUE_EXHAUSTED";

  constructor(readonly runKey: string) {
    super(
      "No enabled, unpublished species are available for automatic generation.",
    );
    this.name = "SpeciesQueueExhaustedError";
  }
}

const CATALOG_ROWS_SQL = `
  SELECT
    c.id AS candidate_id,
    s.slug,
    s.common_name,
    s.scientific_name,
    s.description,
    s.conservation_status,
    s.habitat,
    s.region_codes[1] AS region,
    COALESCE(c.generated_at, c.created_at) AS generated_at,
    p.published_at,
    p.featured,
    c.provider,
    c.model_version,
    c.prompt_summary,
    c.validation_report,
    s.personality,
    s.display_scale,
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'role', ca.role,
          'lod', ca.lod,
          'triangles', ca.triangles,
          'sha256', ao.sha256,
          'filename', ao.filename,
          'mediaType', ao.media_type,
          'bytes', ao.bytes,
          'metadata', ao.metadata
        ) ORDER BY ca.role, ca.lod
      ) FILTER (WHERE ao.sha256 IS NOT NULL),
      '[]'::jsonb
    ) AS assets
  FROM canopy.publications p
  JOIN canopy.generation_candidates c ON c.id = p.candidate_id
  JOIN canopy.species s ON s.id = c.species_id
  LEFT JOIN canopy.candidate_assets ca ON ca.candidate_id = c.id
  LEFT JOIN canopy.asset_objects ao
    ON ao.namespace = ca.asset_namespace
   AND ao.sha256 = ca.asset_sha256
   AND ao.namespace = 'public'
  WHERE p.visible = true
  GROUP BY c.id, s.id, p.published_at, p.featured
  ORDER BY p.featured DESC, p.published_at DESC, s.common_name
`;

export class CanopyRepository {
  constructor(
    private readonly database: Database,
    private readonly publicBaseUrl: string,
  ) {}

  async healthcheck(): Promise<void> {
    await this.database.healthcheck();
  }

  async listOpenOperatorAlerts(): Promise<OperatorAlert[]> {
    const result = await this.database.query<OperatorAlertRow>(
      `SELECT *
       FROM canopy.operator_alerts
       WHERE status = 'open'
       ORDER BY
         CASE severity WHEN 'critical' THEN 0 ELSE 1 END,
         last_seen_at DESC`,
    );
    return result.rows.map(mapOperatorAlert);
  }

  async recordSpeciesQueueExhaustion(input: {
    runKey: string;
    scheduledFor: Date;
    requestedBy: string;
    preferredSpeciesCodes: number;
  }): Promise<void> {
    await this.database.query(
      `INSERT INTO canopy.operator_alerts (
         alert_key, kind, severity, status, summary, details
       ) VALUES (
         'species-queue-exhausted',
         'species_queue_exhausted',
         'critical',
         'open',
         'Automatic bird generation has no selectable species.',
         jsonb_build_object(
           'runKey', $1::text,
           'scheduledFor', $2::timestamptz,
           'requestedBy', $3::text,
           'eBirdMatches', $4::integer,
           'recovery', 'Add an enabled curated species in a new migration, apply it, then queue generation again.'
         )
       )
       ON CONFLICT (alert_key) DO UPDATE SET
         kind = EXCLUDED.kind,
         severity = EXCLUDED.severity,
         status = 'open',
         summary = EXCLUDED.summary,
         details = EXCLUDED.details,
         occurrences = canopy.operator_alerts.occurrences + 1,
         last_seen_at = now(),
         resolved_at = NULL`,
      [
        input.runKey,
        input.scheduledFor,
        input.requestedBy,
        input.preferredSpeciesCodes,
      ],
    );
  }

  async getActiveCatalog(): Promise<CatalogResponse> {
    const result = await this.database.query<{
      version: string;
      created_at: Date;
      manifest: CatalogResponse;
    }>(
      `SELECT version, created_at, manifest
       FROM canopy.catalog_releases
       WHERE status = 'active'
       ORDER BY created_at DESC
       LIMIT 1`,
    );
    if (result.rows[0]) return result.rows[0].manifest;

    const birds = await this.catalogBirds(this.database.pool);
    return { version: "empty", generatedAt: new Date(0).toISOString(), birds };
  }

  async getCatalogBird(slug: string): Promise<BirdCatalogItem | undefined> {
    const catalog = await this.getActiveCatalog();
    return catalog.birds.find((bird) => bird.slug === slug);
  }

  async createGenerationRun(input: {
    idempotencyKey: string;
    scheduledFor: Date;
    requestedBy: string;
    preferredSpeciesId?: string;
    preferredSpeciesCodes?: string[];
    candidatesExpected?: 1 | 2;
    autoPublish?: boolean;
    metadata?: Record<string, unknown>;
  }): Promise<{ run: GenerationRunRecord; created: boolean }> {
    return this.database.transaction(async (client) => {
      const existing = await client.query<RunRow>(
        "SELECT * FROM canopy.generation_runs WHERE idempotency_key = $1",
        [input.idempotencyKey],
      );
      if (existing.rows[0])
        return { run: mapRun(existing.rows[0]), created: false };

      const species = input.preferredSpeciesId
        ? await client.query<SpeciesRow>(
            "SELECT * FROM canopy.species WHERE id = $1 AND enabled = true FOR UPDATE",
            [input.preferredSpeciesId],
          )
        : await client.query<SpeciesRow>(
            `SELECT s.*
             FROM canopy.species s
             WHERE s.enabled = true
               AND NOT EXISTS (
                 SELECT 1
                 FROM canopy.publications p
                 JOIN canopy.generation_candidates published
                   ON published.id = p.candidate_id
                 WHERE published.species_id = s.id
               )
               AND NOT EXISTS (
                 SELECT 1
                 FROM canopy.generation_runs active_run
                 WHERE active_run.species_id = s.id
                   AND active_run.status IN ('queued', 'running', 'review_required')
               )
               AND NOT EXISTS (
                 SELECT 1
                 FROM canopy.generation_candidates active_candidate
                 WHERE active_candidate.species_id = s.id
                   AND active_candidate.status IN (
                     'queued', 'reference_pending', 'multiview_pending',
                     'model_pending', 'downloading', 'quarantined',
                     'validating', 'optimizing', 'approved',
                     'published', 'review_required'
                   )
               )
             ORDER BY
                      s.selection_count ASC,
                      s.last_selected_at ASC NULLS FIRST,
                      CASE WHEN s.species_code = ANY($2::text[]) THEN 0 ELSE 1 END,
                      s.queue_rank ASC,
                      md5(s.species_code || $1)
             LIMIT 1
             FOR UPDATE OF s SKIP LOCKED`,
            [input.idempotencyKey, input.preferredSpeciesCodes ?? []],
          );
      const selected = species.rows[0];
      if (!selected && input.preferredSpeciesId)
        throw new Error(
          `Preferred species ${input.preferredSpeciesId} is not enabled or does not exist.`,
        );
      if (!selected) throw new SpeciesQueueExhaustedError(input.idempotencyKey);

      if (!input.preferredSpeciesId) {
        await client.query(
          `UPDATE canopy.operator_alerts
           SET
             status = 'resolved',
             details = details || jsonb_build_object(
               'resolvedByRunKey', $1::text,
               'resolvedSpeciesCode', $2::text
             ),
             resolved_at = now()
           WHERE alert_key = 'species-queue-exhausted'
             AND status = 'open'`,
          [input.idempotencyKey, selected.species_code],
        );
      }

      const inserted = await client.query<RunRow>(
        `INSERT INTO canopy.generation_runs (
           idempotency_key, scheduled_for, species_id, requested_by,
           candidates_expected, auto_publish, metadata
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING *`,
        [
          input.idempotencyKey,
          input.scheduledFor,
          selected.id,
          input.requestedBy,
          input.candidatesExpected ?? 2,
          input.autoPublish ?? true,
          input.metadata ?? {},
        ],
      );
      if (!inserted.rows[0]) {
        const raced = await client.query<RunRow>(
          "SELECT * FROM canopy.generation_runs WHERE idempotency_key = $1",
          [input.idempotencyKey],
        );
        return { run: mapRun(raced.rows[0]!), created: false };
      }

      await client.query(
        `UPDATE canopy.species
         SET selection_count = selection_count + 1, last_selected_at = $2
         WHERE id = $1`,
        [selected.id, input.scheduledFor],
      );
      await this.audit(
        client,
        { actor: input.requestedBy },
        "generation_run.created",
        "generation_run",
        inserted.rows[0].id,
        null,
        inserted.rows[0],
        { idempotencyKey: input.idempotencyKey },
      );
      return { run: mapRun(inserted.rows[0]), created: true };
    });
  }

  async listRuns(limit = 50): Promise<GenerationRunRecord[]> {
    const result = await this.database.query<RunRow>(
      "SELECT * FROM canopy.generation_runs ORDER BY created_at DESC LIMIT $1",
      [Math.max(1, Math.min(limit, 100))],
    );
    return result.rows.map(mapRun);
  }

  async getSpecies(id: string): Promise<
    | (SpeciesRecord & {
        personality: "calm" | "curious" | "lively";
        displayScale: number;
      })
    | undefined
  > {
    const result = await this.database.query<SpeciesRow>(
      "SELECT * FROM canopy.species WHERE id = $1",
      [id],
    );
    const row = result.rows[0];
    return row
      ? {
          ...mapSpecies(row),
          personality: row.personality,
          displayScale: row.display_scale,
        }
      : undefined;
  }

  async enrichSpecies(
    id: string,
    enrichment: {
      description?: string;
      sourceMetadata: Record<string, unknown>;
    },
  ): Promise<void> {
    await this.database.query(
      `UPDATE canopy.species
       SET description = COALESCE(NULLIF(description, ''), $2),
           source_metadata = source_metadata || $3
       WHERE id = $1`,
      [id, enrichment.description ?? null, enrichment.sourceMetadata],
    );
  }

  async recordHistoricalCreditAdjustment(input: {
    provider: string;
    idempotencyKey: string;
    credits: number;
    occurredAt: Date;
    reason: string;
    sourceSha256: string;
    metadata: Record<string, unknown>;
  }): Promise<{ id: string; created: boolean; monthStart: string }> {
    if (!/^[a-z0-9_-]{2,50}$/.test(input.provider)) {
      throw new Error("Historical credit adjustment provider is invalid.");
    }
    if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 200) {
      throw new Error(
        "Historical credit adjustment idempotency key is invalid.",
      );
    }
    if (!Number.isInteger(input.credits) || input.credits <= 0) {
      throw new Error(
        "Historical credit adjustment credits must be a positive integer.",
      );
    }
    if (Number.isNaN(input.occurredAt.getTime())) {
      throw new Error("Historical credit adjustment occurredAt is invalid.");
    }
    if (!/^[a-f0-9]{64}$/.test(input.sourceSha256)) {
      throw new Error("Historical credit adjustment source hash is invalid.");
    }

    return this.database.transaction(async (client) => {
      const inserted = await client.query<CreditAdjustmentRow>(
        `INSERT INTO canopy.credit_adjustments (
         provider, idempotency_key, credits, occurred_at,
           reason, source_sha256, metadata
         ) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT DO NOTHING
         RETURNING id, provider, idempotency_key, credits, occurred_at,
                   month_start::text AS month_start, reason, source_sha256,
                   metadata`,
        [
          input.provider,
          input.idempotencyKey,
          input.credits,
          input.occurredAt,
          input.reason,
          input.sourceSha256,
          input.metadata,
        ],
      );
      const result = inserted.rows[0]
        ? inserted
        : await client.query<CreditAdjustmentRow>(
            `SELECT id, provider, idempotency_key, credits, occurred_at,
                    month_start::text AS month_start, reason, source_sha256,
                    metadata
             FROM canopy.credit_adjustments
             WHERE provider = $1
               AND (idempotency_key = $2 OR source_sha256 = $3)
             LIMIT 1`,
            [input.provider, input.idempotencyKey, input.sourceSha256],
          );
      const row = result.rows[0];
      if (!row) {
        throw new Error(
          "Historical credit adjustment conflicted with an unknown record.",
        );
      }
      if (
        row.idempotency_key !== input.idempotencyKey ||
        Number(row.credits) !== input.credits ||
        asDate(row.occurred_at).getTime() !== input.occurredAt.getTime() ||
        row.reason !== input.reason ||
        row.source_sha256 !== input.sourceSha256
      ) {
        throw new Error(
          "Historical credit adjustment conflicts with the immutable recorded accounting fact.",
        );
      }
      const created = Boolean(inserted.rows[0]);
      if (created) {
        await this.audit(
          client,
          { actor: "seed-import" },
          "credit_adjustment.recorded",
          "credit_adjustment",
          row.id,
          null,
          row,
          {
            provider: input.provider,
            idempotencyKey: input.idempotencyKey,
            sourceSha256: input.sourceSha256,
          },
        );
      }
      return { id: row.id, created, monthStart: row.month_start };
    });
  }

  async importApprovedSeedCandidate(input: {
    manifest: InitialBirdSeedManifest;
    fingerprint: string;
    validationReport: Record<string, unknown>;
    assets: Array<{
      asset: AssetObjectRecord;
      role: string;
      lod?: 0 | 1 | 2;
      triangles?: number;
    }>;
  }): Promise<{
    runId: string;
    candidateId: string;
    alreadyPublished: boolean;
    catalogNeedsRefresh: boolean;
  }> {
    return this.database.transaction(async (client) => {
      const speciesResult = await client.query<{ id: string }>(
        `INSERT INTO canopy.species (
           species_code, slug, common_name, scientific_name, family, habitat,
           description, conservation_status, region_codes, prompt_hints,
           personality, display_scale, source, selection_count, last_selected_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'curated',1,$13)
         ON CONFLICT (species_code) DO UPDATE SET
           slug = EXCLUDED.slug,
           common_name = EXCLUDED.common_name,
           scientific_name = EXCLUDED.scientific_name,
           family = COALESCE(EXCLUDED.family, canopy.species.family),
           habitat = COALESCE(EXCLUDED.habitat, canopy.species.habitat),
           description = COALESCE(EXCLUDED.description, canopy.species.description),
           conservation_status = COALESCE(EXCLUDED.conservation_status, canopy.species.conservation_status),
           region_codes = CASE WHEN cardinality(EXCLUDED.region_codes) > 0 THEN EXCLUDED.region_codes ELSE canopy.species.region_codes END,
           prompt_hints = CASE WHEN cardinality(EXCLUDED.prompt_hints) > 0 THEN EXCLUDED.prompt_hints ELSE canopy.species.prompt_hints END,
           personality = EXCLUDED.personality,
           display_scale = EXCLUDED.display_scale,
           selection_count = GREATEST(canopy.species.selection_count, 1),
           last_selected_at = GREATEST(canopy.species.last_selected_at, EXCLUDED.last_selected_at)
         RETURNING id`,
        [
          input.manifest.species.speciesCode,
          input.manifest.species.slug,
          input.manifest.species.commonName,
          input.manifest.species.scientificName,
          input.manifest.species.family ?? null,
          input.manifest.species.habitat ?? null,
          input.manifest.species.description ?? null,
          input.manifest.species.conservationStatus ?? null,
          input.manifest.species.regionCodes ?? [],
          input.manifest.species.promptHints ?? [],
          input.manifest.species.personality ?? "curious",
          input.manifest.species.displayScale ?? 1,
          new Date(input.manifest.generation.generatedAt),
        ],
      );
      const speciesId = speciesResult.rows[0]!.id;
      const idempotencyKey = `seed:${input.manifest.species.slug}`;
      const previousRun = await client.query<{
        metadata: Record<string, unknown>;
      }>(
        "SELECT metadata FROM canopy.generation_runs WHERE idempotency_key = $1",
        [idempotencyKey],
      );
      const previousFingerprint = previousRun.rows[0]?.metadata.seedFingerprint;
      const runResult = await client.query<RunRow>(
        `INSERT INTO canopy.generation_runs (
           idempotency_key, scheduled_for, status, species_id, requested_by,
           candidates_expected, auto_publish, started_at, metadata
         ) VALUES ($1,$2,'running',$3,'seed-import',1,true,now(),$4)
         ON CONFLICT (idempotency_key) DO UPDATE SET
           metadata = canopy.generation_runs.metadata || EXCLUDED.metadata,
           updated_at = now()
         RETURNING *`,
        [
          idempotencyKey,
          new Date(input.manifest.generation.generatedAt),
          speciesId,
          {
            initialSeed: true,
            providerTaskIds: input.manifest.generation.providerTaskIds ?? [],
            consumedCredits: input.manifest.generation.consumedCredits ?? 0,
            seedFingerprint: input.fingerprint,
          },
        ],
      );
      const run = runResult.rows[0]!;
      const candidateResult = await client.query<CandidateRow>(
        `INSERT INTO canopy.generation_candidates (
           run_id, species_id, ordinal, status, seed, prompt, prompt_summary,
           negative_prompt, provider, model_version, technical_score,
           silhouette_score, validation_report, generated_at, approved_at
         ) VALUES ($1,$2,1,'approved',$3,$4,$5,$6,$7,$8,1,1,$9,$10,now())
         ON CONFLICT (run_id, ordinal) DO UPDATE SET
           validation_report =
             canopy.generation_candidates.validation_report
             || EXCLUDED.validation_report,
           updated_at = now()
         RETURNING *`,
        [
          run.id,
          speciesId,
          input.manifest.generation.seed,
          input.manifest.generation.prompt,
          input.manifest.generation.promptSummary,
          input.manifest.generation.negativePrompt ?? "",
          input.manifest.generation.provider,
          input.manifest.generation.modelVersion,
          input.validationReport,
          new Date(input.manifest.generation.generatedAt),
        ],
      );
      const candidate = candidateResult.rows[0]!;
      const previousAssets = await client.query<SeedAssetStateRow>(
        `SELECT
           ca.role,
           ca.lod,
           ca.asset_namespace,
           ca.asset_sha256,
           ca.triangles,
           ao.metadata
         FROM canopy.candidate_assets ca
         JOIN canopy.asset_objects ao
           ON ao.namespace = ca.asset_namespace
          AND ao.sha256 = ca.asset_sha256
         WHERE ca.candidate_id = $1
         ORDER BY ca.role, ca.lod NULLS FIRST`,
        [candidate.id],
      );
      for (const item of input.assets) {
        await client.query(
          `INSERT INTO canopy.asset_objects (
             sha256, namespace, storage_key, filename, media_type, kind, bytes, metadata
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (namespace, sha256) DO UPDATE SET
             metadata = canopy.asset_objects.metadata || EXCLUDED.metadata`,
          [
            item.asset.sha256,
            item.asset.namespace,
            item.asset.storageKey,
            item.asset.filename,
            item.asset.mediaType,
            item.asset.kind,
            item.asset.bytes,
            item.asset.metadata,
          ],
        );
        await client.query(
          `INSERT INTO canopy.candidate_assets (
             candidate_id, asset_namespace, asset_sha256, role, lod, triangles
           ) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (candidate_id, role, lod) DO UPDATE SET
             asset_namespace = EXCLUDED.asset_namespace,
             asset_sha256 = EXCLUDED.asset_sha256,
             triangles = EXCLUDED.triangles`,
          [
            candidate.id,
            item.asset.namespace,
            item.asset.sha256,
            item.role,
            item.lod ?? null,
            item.triangles ?? null,
          ],
        );
      }
      const currentAssets = await client.query<SeedAssetStateRow>(
        `SELECT
           ca.role,
           ca.lod,
           ca.asset_namespace,
           ca.asset_sha256,
           ca.triangles,
           ao.metadata
         FROM canopy.candidate_assets ca
         JOIN canopy.asset_objects ao
           ON ao.namespace = ca.asset_namespace
          AND ao.sha256 = ca.asset_sha256
         WHERE ca.candidate_id = $1
         ORDER BY ca.role, ca.lod NULLS FIRST`,
        [candidate.id],
      );
      const publication = await client.query(
        "SELECT 1 FROM canopy.publications WHERE candidate_id = $1 AND visible = true",
        [candidate.id],
      );
      await this.audit(
        client,
        { actor: "seed-import" },
        "candidate.seed_imported",
        "candidate",
        candidate.id,
        null,
        { status: candidate.status },
        { fingerprint: input.fingerprint },
      );
      return {
        runId: run.id,
        candidateId: candidate.id,
        alreadyPublished: Boolean(publication.rows[0]),
        catalogNeedsRefresh:
          Boolean(publication.rows[0]) &&
          (previousFingerprint !== input.fingerprint ||
            !isDeepStrictEqual(previousAssets.rows, currentAssets.rows)),
      };
    });
  }

  async getRun(id: string): Promise<GenerationRunRecord | undefined> {
    const result = await this.database.query<RunRow>(
      "SELECT * FROM canopy.generation_runs WHERE id = $1",
      [id],
    );
    return result.rows[0] ? mapRun(result.rows[0]) : undefined;
  }

  async transitionRun(
    id: string,
    to: GenerationRunStatus,
    actor: AuditActor,
    reason?: string,
  ): Promise<GenerationRunRecord> {
    return this.database.transaction(async (client) => {
      const current = await client.query<RunRow>(
        "SELECT * FROM canopy.generation_runs WHERE id = $1 FOR UPDATE",
        [id],
      );
      const row = current.rows[0];
      if (!row) throw new Error(`Generation run ${id} was not found.`);
      assertRunTransition(row.status, to);
      const result = await client.query<RunRow>(
        `UPDATE canopy.generation_runs
         SET status = $2::canopy.run_status,
             started_at = CASE WHEN $2::canopy.run_status = 'running' THEN COALESCE(started_at, now()) ELSE started_at END,
             completed_at = CASE WHEN $2::canopy.run_status IN ('published','failed','cancelled') THEN now() ELSE completed_at END,
             failure_reason = CASE WHEN $2::canopy.run_status = 'failed' THEN $3 ELSE failure_reason END
         WHERE id = $1
         RETURNING *`,
        [id, to, reason ?? null],
      );
      await this.audit(
        client,
        actor,
        "generation_run.transitioned",
        "generation_run",
        id,
        row,
        result.rows[0],
        {
          reason,
        },
      );
      return mapRun(result.rows[0]!);
    });
  }

  async createCandidate(input: {
    runId: string;
    speciesId: string;
    ordinal: 1 | 2;
    seed: number;
    prompt: string;
    promptSummary: string;
    negativePrompt: string;
    provider: string;
    modelVersion: string;
  }): Promise<{ candidate: GenerationCandidateRecord; created: boolean }> {
    const result = await this.database.query<CandidateRow>(
      `INSERT INTO canopy.generation_candidates (
         run_id, species_id, ordinal, seed, prompt, prompt_summary, negative_prompt, provider, model_version
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (run_id, ordinal) DO NOTHING
       RETURNING *`,
      [
        input.runId,
        input.speciesId,
        input.ordinal,
        input.seed,
        input.prompt,
        input.promptSummary,
        input.negativePrompt,
        input.provider,
        input.modelVersion,
      ],
    );
    if (result.rows[0])
      return { candidate: mapCandidate(result.rows[0]), created: true };
    const existing = await this.database.query<CandidateRow>(
      "SELECT * FROM canopy.generation_candidates WHERE run_id = $1 AND ordinal = $2",
      [input.runId, input.ordinal],
    );
    return { candidate: mapCandidate(existing.rows[0]!), created: false };
  }

  async listRunCandidates(runId: string): Promise<GenerationCandidateRecord[]> {
    const result = await this.database.query<CandidateRow>(
      "SELECT * FROM canopy.generation_candidates WHERE run_id = $1 ORDER BY ordinal",
      [runId],
    );
    return result.rows.map(mapCandidate);
  }

  async getCandidateContext(
    candidateId: string,
  ): Promise<CandidateContext | undefined> {
    const result = await this.database.query<
      QueryResultRow & {
        candidate: CandidateRow;
        run: RunRow;
        species: SpeciesRow;
        reservation_id: string | null;
      }
    >(
      `SELECT
         to_jsonb(c) AS candidate,
         to_jsonb(r) AS run,
         to_jsonb(s) AS species,
         cr.id AS reservation_id
       FROM canopy.generation_candidates c
       JOIN canopy.generation_runs r ON r.id = c.run_id
       JOIN canopy.species s ON s.id = c.species_id
       LEFT JOIN canopy.credit_reservations cr
         ON cr.candidate_id = c.id AND cr.status = 'active'
       WHERE c.id = $1`,
      [candidateId],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    return {
      candidate: mapCandidate(row.candidate),
      run: mapRun(row.run),
      species: {
        ...mapSpecies(row.species),
        personality: row.species.personality,
        displayScale: row.species.display_scale,
      },
      reservationId: row.reservation_id ?? undefined,
    };
  }

  async transitionCandidate(
    id: string,
    to: CandidateStatus,
    actor: AuditActor,
    patch: {
      technicalScore?: number;
      silhouetteScore?: number;
      validationReport?: Record<string, unknown>;
      rejectionReason?: string;
      generatedAt?: Date;
    } = {},
  ): Promise<GenerationCandidateRecord> {
    return this.database.transaction(async (client) => {
      const current = await client.query<CandidateRow>(
        "SELECT * FROM canopy.generation_candidates WHERE id = $1 FOR UPDATE",
        [id],
      );
      const row = current.rows[0];
      if (!row) throw new Error(`Generation candidate ${id} was not found.`);
      assertCandidateTransition(row.status, to);
      const result = await client.query<CandidateRow>(
        `UPDATE canopy.generation_candidates
         SET status = $2::canopy.candidate_status,
             technical_score = COALESCE($3, technical_score),
             silhouette_score = COALESCE($4, silhouette_score),
             validation_report = COALESCE($5, validation_report),
             rejection_reason = COALESCE($6, rejection_reason),
             generated_at = COALESCE($7, generated_at),
             approved_at = CASE WHEN $2::canopy.candidate_status = 'approved' THEN now() ELSE approved_at END,
             published_at = CASE WHEN $2::canopy.candidate_status = 'published' THEN now() ELSE published_at END
         WHERE id = $1
         RETURNING *`,
        [
          id,
          to,
          patch.technicalScore ?? null,
          patch.silhouetteScore ?? null,
          patch.validationReport ?? null,
          patch.rejectionReason ?? null,
          patch.generatedAt ?? null,
        ],
      );
      await this.audit(
        client,
        actor,
        "candidate.transitioned",
        "candidate",
        id,
        row,
        result.rows[0],
        {},
      );
      return mapCandidate(result.rows[0]!);
    });
  }

  async resetCandidateForRetry(
    id: string,
    fromStage: GenerationStage | "validation",
    actor: AuditActor,
    creditReservation?: {
      provider: string;
      credits: number;
      monthlyLimit: number;
    },
  ): Promise<GenerationCandidateRecord> {
    const retryAuthorizationId = randomUUID();
    const target: CandidateStatus =
      fromStage === "validation"
        ? "validating"
        : fromStage === "reference"
          ? "reference_pending"
          : fromStage === "multiview"
            ? "multiview_pending"
            : fromStage === "model"
              ? "model_pending"
              : fromStage === "rigcheck"
                ? "rigcheck_pending"
                : "rigging_pending";
    return this.database.transaction(async (client) => {
      const current = await client.query<CandidateRow>(
        "SELECT * FROM canopy.generation_candidates WHERE id = $1 FOR UPDATE",
        [id],
      );
      const row = current.rows[0];
      if (!row) throw new Error(`Generation candidate ${id} was not found.`);
      assertCandidateTransition(row.status, target);
      const validationReport =
        row.validation_report &&
        typeof row.validation_report === "object" &&
        !Array.isArray(row.validation_report)
          ? row.validation_report
          : {};
      const nextValidationReport = {
        ...validationReport,
        retryAuthorization: {
          id: retryAuthorizationId,
          fromStage,
        },
      };
      if (creditReservation) {
        await client.query(
          "SELECT canopy.close_credit_reservation($1, 'released')",
          [id],
        );
        await client.query(
          "SELECT canopy.reserve_monthly_credits($1, $2, $3, $4)",
          [
            creditReservation.provider,
            id,
            creditReservation.credits,
            Math.max(1, Math.min(creditReservation.monthlyLimit, 1000)),
          ],
        );
      }
      const result = await client.query<CandidateRow>(
        `UPDATE canopy.generation_candidates
          SET status = $2::canopy.candidate_status,
              rejection_reason = NULL,
              validation_report = $3
          WHERE id = $1
          RETURNING *`,
        [id, target, nextValidationReport],
      );
      await this.audit(
        client,
        actor,
        "candidate.retry_requested",
        "candidate",
        id,
        row,
        result.rows[0],
        {
          fromStage,
          retryAuthorizationId,
          reservedCredits: creditReservation?.credits ?? 0,
        },
      );
      return mapCandidate(result.rows[0]!);
    });
  }

  async reservePipelineCredits(
    candidateId: string,
    provider: string,
    credits = 90,
    monthlyLimit = 1000,
  ): Promise<string> {
    const result = await this.database.query<{ id: string }>(
      "SELECT canopy.reserve_monthly_credits($1, $2, $3, $4) AS id",
      [
        provider,
        candidateId,
        credits,
        Math.max(1, Math.min(monthlyLimit, 1000)),
      ],
    );
    return result.rows[0]!.id;
  }

  async closeCreditReservation(
    candidateId: string,
    status: "settled" | "released",
  ): Promise<void> {
    await this.database.query(
      "SELECT canopy.close_credit_reservation($1, $2)",
      [candidateId, status],
    );
  }

  async recordProviderTask(input: {
    candidateId: string;
    stage: GenerationStage;
    provider: string;
    externalTaskId: string;
    requestHash: string;
    modelVersion: string;
    sanitizedInput: Record<string, unknown>;
  }): Promise<ProviderTaskRecord> {
    return this.database.transaction(async (client) => {
      const attemptResult = await client.query<{ attempt: number }>(
        `SELECT COALESCE(max(attempt), 0) + 1 AS attempt
         FROM canopy.provider_tasks
         WHERE candidate_id = $1 AND stage = $2`,
        [input.candidateId, input.stage],
      );
      const attempt = Number(attemptResult.rows[0]!.attempt);
      const result = await client.query<ProviderTaskRow>(
        `INSERT INTO canopy.provider_tasks (
           candidate_id, stage, attempt, provider, external_task_id,
           request_hash, model_version, sanitized_input
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (provider, external_task_id) DO UPDATE
           SET updated_at = now()
         RETURNING *`,
        [
          input.candidateId,
          input.stage,
          attempt,
          input.provider,
          input.externalTaskId,
          input.requestHash,
          input.modelVersion,
          input.sanitizedInput,
        ],
      );
      return mapProviderTask(result.rows[0]!);
    });
  }

  async beginSubmissionIntent(input: {
    candidateId: string;
    stage: GenerationStage;
    requestFingerprint: string;
    allowRetry: boolean;
  }): Promise<{
    id: string;
    attempt: number;
    status: "preparing" | "submitted" | "ambiguous" | "failed";
    externalTaskId?: string;
    created: boolean;
  }> {
    return this.database.transaction(async (client) => {
      await client.query(
        "SELECT id FROM canopy.generation_candidates WHERE id = $1 FOR UPDATE",
        [input.candidateId],
      );
      const latest = await client.query<
        QueryResultRow & {
          id: string;
          attempt: number;
          status: "preparing" | "submitted" | "ambiguous" | "failed";
          external_task_id: string | null;
          request_fingerprint: string;
          provider_task_status: ProviderTaskStatus | null;
        }
      >(
        `SELECT
           intent.id,
           intent.attempt,
           intent.status,
           intent.external_task_id,
           intent.request_fingerprint,
           task.status AS provider_task_status
         FROM canopy.provider_submission_intents intent
         LEFT JOIN canopy.provider_tasks task
           ON task.candidate_id = intent.candidate_id
          AND task.stage = intent.stage
          AND task.attempt = intent.attempt
         WHERE intent.candidate_id = $1 AND intent.stage = $2
         ORDER BY intent.attempt DESC
         LIMIT 1`,
        [input.candidateId, input.stage],
      );
      const previous = latest.rows[0];
      const terminalProviderTask =
        previous?.status === "submitted" &&
        previous.provider_task_status !== null &&
        [
          "success",
          "failed",
          "banned",
          "expired",
          "cancelled",
          "unknown",
        ].includes(previous.provider_task_status);
      if (
        previous &&
        (previous.request_fingerprint === input.requestFingerprint ||
          !input.allowRetry ||
          (previous.status !== "failed" && !terminalProviderTask))
      ) {
        return {
          id: previous.id,
          attempt: Number(previous.attempt),
          status: previous.status,
          externalTaskId: previous.external_task_id ?? undefined,
          created: false,
        };
      }
      const attempt = previous ? Number(previous.attempt) + 1 : 1;
      const inserted = await client.query<
        QueryResultRow & {
          id: string;
          attempt: number;
          status: "preparing";
        }
      >(
        `INSERT INTO canopy.provider_submission_intents (
           candidate_id, stage, attempt, request_fingerprint
         ) VALUES ($1,$2,$3,$4)
         RETURNING id, attempt, status`,
        [input.candidateId, input.stage, attempt, input.requestFingerprint],
      );
      return {
        ...inserted.rows[0]!,
        attempt: Number(inserted.rows[0]!.attempt),
        created: true,
      };
    });
  }

  async markSubmissionIntent(
    id: string,
    status: "ambiguous" | "failed",
    error: string,
  ): Promise<void> {
    await this.database.query(
      `UPDATE canopy.provider_submission_intents
       SET status = $2, last_error = $3
       WHERE id = $1`,
      [id, status, error.slice(0, 500)],
    );
  }

  async completeProviderSubmission(
    intentId: string,
    input: {
      candidateId: string;
      stage: GenerationStage;
      provider: string;
      externalTaskId: string;
      requestHash: string;
      modelVersion: string;
      sanitizedInput: Record<string, unknown>;
    },
  ): Promise<ProviderTaskRecord> {
    return this.database.transaction(async (client) => {
      const intent = await client.query<{ attempt: number; status: string }>(
        `SELECT attempt, status
         FROM canopy.provider_submission_intents
         WHERE id = $1
         FOR UPDATE`,
        [intentId],
      );
      if (!intent.rows[0] || intent.rows[0].status !== "preparing") {
        throw new Error(
          "Provider submission intent is not in a completable state.",
        );
      }
      const result = await client.query<ProviderTaskRow>(
        `INSERT INTO canopy.provider_tasks (
           candidate_id, stage, attempt, provider, external_task_id,
           request_hash, model_version, sanitized_input
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (provider, external_task_id) DO UPDATE SET updated_at = now()
         RETURNING *`,
        [
          input.candidateId,
          input.stage,
          intent.rows[0].attempt,
          input.provider,
          input.externalTaskId,
          input.requestHash,
          input.modelVersion,
          input.sanitizedInput,
        ],
      );
      await client.query(
        `UPDATE canopy.provider_submission_intents
         SET status = 'submitted', external_task_id = $2
         WHERE id = $1`,
        [intentId, input.externalTaskId],
      );
      return mapProviderTask(result.rows[0]!);
    });
  }

  async getProviderTask(id: string): Promise<ProviderTaskRecord | undefined> {
    const result = await this.database.query<ProviderTaskRow>(
      "SELECT * FROM canopy.provider_tasks WHERE id = $1",
      [id],
    );
    return result.rows[0] ? mapProviderTask(result.rows[0]) : undefined;
  }

  async getLatestProviderTask(
    candidateId: string,
    stage: GenerationStage,
  ): Promise<ProviderTaskRecord | undefined> {
    const result = await this.database.query<ProviderTaskRow>(
      `SELECT * FROM canopy.provider_tasks
       WHERE candidate_id = $1 AND stage = $2
       ORDER BY attempt DESC
       LIMIT 1`,
      [candidateId, stage],
    );
    return result.rows[0] ? mapProviderTask(result.rows[0]) : undefined;
  }

  async updateProviderTask(input: {
    id: string;
    status: ProviderTaskStatus;
    sanitizedOutput?: Record<string, unknown>;
    consumedCredits?: number;
    progress?: number;
    lastError?: string;
  }): Promise<ProviderTaskRecord> {
    const result = await this.database.query<ProviderTaskRow>(
      `UPDATE canopy.provider_tasks
       SET status = $2::canopy.provider_task_status,
           sanitized_output = COALESCE($3, sanitized_output),
           consumed_credits = COALESCE($4, consumed_credits),
           progress = COALESCE($5, progress),
           last_error = COALESCE($6, last_error),
           completed_at = CASE WHEN $2::canopy.provider_task_status IN ('success','failed','banned','expired','cancelled','unknown')
                               THEN now() ELSE completed_at END
       WHERE id = $1
       RETURNING *`,
      [
        input.id,
        input.status,
        input.sanitizedOutput ?? null,
        input.consumedCredits ?? null,
        input.progress ?? null,
        input.lastError ?? null,
      ],
    );
    if (!result.rows[0])
      throw new Error(`Provider task ${input.id} was not found.`);
    return mapProviderTask(result.rows[0]);
  }

  async settleProviderCredits(
    reservationId: string,
    providerTask: ProviderTaskRecord,
  ): Promise<boolean> {
    return this.database.transaction(async (client) => {
      await client.query(
        "SELECT canopy.settle_provider_credits($1, $2, $3, $4)",
        [
          reservationId,
          providerTask.id,
          providerTask.externalTaskId,
          providerTask.consumedCredits,
        ],
      );
      const result = await client.query<{ open: boolean }>(
        `SELECT EXISTS (
           SELECT 1
           FROM canopy.provider_credit_circuit_breakers
           WHERE provider = $1 AND cleared_at IS NULL
         ) AS open`,
        [providerTask.provider],
      );
      return result.rows[0]?.open === true;
    });
  }

  async recordAsset(asset: AssetObjectRecord): Promise<void> {
    await this.database.query(
      `INSERT INTO canopy.asset_objects (
         sha256, namespace, storage_key, filename, media_type, kind, bytes, metadata
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (namespace, sha256) DO UPDATE SET
         metadata = canopy.asset_objects.metadata || EXCLUDED.metadata`,
      [
        asset.sha256,
        asset.namespace,
        asset.storageKey,
        asset.filename,
        asset.mediaType,
        asset.kind,
        asset.bytes,
        asset.metadata,
      ],
    );
  }

  async getCandidateAsset(
    candidateId: string,
    role: string,
    lod?: 0 | 1 | 2,
  ): Promise<AssetObjectRecord | undefined> {
    const result = await this.database.query<
      QueryResultRow & {
        sha256: string;
        namespace: "quarantine" | "public";
        storage_key: string;
        filename: string;
        media_type: string;
        kind: string;
        bytes: string | number;
        metadata: Record<string, unknown>;
      }
    >(
      `SELECT ao.*
       FROM canopy.candidate_assets ca
       JOIN canopy.asset_objects ao
         ON ao.namespace = ca.asset_namespace
        AND ao.sha256 = ca.asset_sha256
       WHERE ca.candidate_id = $1 AND ca.role = $2
         AND ca.lod IS NOT DISTINCT FROM $3::smallint
       LIMIT 1`,
      [candidateId, role, lod ?? null],
    );
    const row = result.rows[0];
    return row
      ? {
          sha256: row.sha256,
          namespace: row.namespace,
          storageKey: row.storage_key,
          filename: row.filename,
          mediaType: row.media_type,
          kind: row.kind,
          bytes: Number(row.bytes),
          metadata: row.metadata,
        }
      : undefined;
  }

  async recordCandidateAssetsBatch(
    candidateId: string,
    assets: Array<{
      asset: AssetObjectRecord;
      role: string;
      lod?: 0 | 1 | 2;
      triangles?: number;
    }>,
  ): Promise<void> {
    await this.database.transaction(async (client) => {
      for (const item of assets) {
        await client.query(
          `INSERT INTO canopy.asset_objects (
             sha256, namespace, storage_key, filename, media_type, kind, bytes, metadata
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (namespace, sha256) DO UPDATE SET
             metadata = canopy.asset_objects.metadata || EXCLUDED.metadata`,
          [
            item.asset.sha256,
            item.asset.namespace,
            item.asset.storageKey,
            item.asset.filename,
            item.asset.mediaType,
            item.asset.kind,
            item.asset.bytes,
            item.asset.metadata,
          ],
        );
        await client.query(
          `INSERT INTO canopy.candidate_assets (
             candidate_id, asset_namespace, asset_sha256, role, lod, triangles
           ) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (candidate_id, role, lod) DO UPDATE SET
             asset_namespace = EXCLUDED.asset_namespace,
             asset_sha256 = EXCLUDED.asset_sha256,
             triangles = EXCLUDED.triangles`,
          [
            candidateId,
            item.asset.namespace,
            item.asset.sha256,
            item.role,
            item.lod ?? null,
            item.triangles ?? null,
          ],
        );
      }
    });
  }

  async attachAsset(input: {
    candidateId: string;
    namespace: "quarantine" | "public";
    sha256: string;
    role: string;
    lod?: 0 | 1 | 2;
    triangles?: number;
  }): Promise<void> {
    await this.database.query(
      `INSERT INTO canopy.candidate_assets (
         candidate_id, asset_namespace, asset_sha256, role, lod, triangles
       ) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (candidate_id, role, lod) DO UPDATE SET
         asset_namespace = EXCLUDED.asset_namespace,
         asset_sha256 = EXCLUDED.asset_sha256,
         triangles = EXCLUDED.triangles`,
      [
        input.candidateId,
        input.namespace,
        input.sha256,
        input.role,
        input.lod ?? null,
        input.triangles ?? null,
      ],
    );
  }

  async getAsset(
    sha256: string,
    filename: string,
  ): Promise<AssetObjectRecord | undefined> {
    const result = await this.database.query<
      QueryResultRow & {
        sha256: string;
        namespace: "quarantine" | "public";
        storage_key: string;
        filename: string;
        media_type: string;
        kind: string;
        bytes: string | number;
        metadata: Record<string, unknown>;
      }
    >(
      `SELECT * FROM canopy.asset_objects
       WHERE sha256 = $1 AND filename = $2 AND namespace = 'public'`,
      [sha256, filename],
    );
    const row = result.rows[0];
    return row
      ? {
          sha256: row.sha256,
          namespace: row.namespace,
          storageKey: row.storage_key,
          filename: row.filename,
          mediaType: row.media_type,
          kind: row.kind,
          bytes: Number(row.bytes),
          metadata: row.metadata,
        }
      : undefined;
  }

  async inspectCandidate(
    candidateId: string,
  ): Promise<CandidateInspection | undefined> {
    const candidate = await this.getCandidateContext(candidateId);
    if (!candidate) return undefined;
    const assets = await this.database.query<
      QueryResultRow & {
        role: string;
        lod: number | null;
        triangles: number | null;
        sha256: string;
        bytes: number;
        namespace: "quarantine" | "public";
        filename: string;
        media_type: string;
        metadata: Record<string, unknown>;
      }
    >(
      `SELECT ca.role, ca.lod, ca.triangles, ao.sha256, ao.bytes, ao.namespace,
              ao.filename, ao.media_type, ao.metadata
       FROM canopy.candidate_assets ca
       JOIN canopy.asset_objects ao
         ON ao.namespace = ca.asset_namespace
        AND ao.sha256 = ca.asset_sha256
       WHERE ca.candidate_id = $1
       ORDER BY ao.namespace, ca.role, ca.lod`,
      [candidateId],
    );
    const report = candidate.candidate.validationReport as {
      technicalPassed?: boolean;
      silhouettePassed?: boolean;
      gates?: CandidateInspection["gates"];
      rigging?: {
        passed?: boolean;
        runtimeChannelsPassed?: boolean;
        jointNames?: string[];
        channels?: BirdRigChannels;
        calibratedChannels?: BirdRigChannels;
        bones?: number;
        gates?: CandidateInspection["gates"];
        curatorReview?: {
          required?: boolean;
          reasons?: string[];
        };
      };
    };
    const riggedAsset = assets.rows.find(
      (asset) =>
        asset.namespace === "public" &&
        asset.role === "rigged_model" &&
        asset.lod === null,
    );
    const riggingMetadata = riggedAsset
      ? parseCatalogRigging(riggedAsset.metadata)
      : undefined;
    const calibratedPlacement = parseCandidateRigPlacement(
      candidate.candidate.validationReport,
    );
    const inspectedJointNames = parseCandidateRigJointNames(
      candidate.candidate.validationReport,
      Number(report.rigging?.bones ?? riggingMetadata?.boneCount ?? 0),
    );
    const inspectedChannels = parseCandidateRigChannels(
      candidate.candidate.validationReport,
      Number(report.rigging?.bones ?? riggingMetadata?.boneCount ?? 0),
      false,
    );
    return {
      candidateId,
      status: candidate.candidate.status,
      species: {
        slug: candidate.species.slug,
        commonName: candidate.species.commonName,
        personality: candidate.species.personality,
        displayScale: candidate.species.displayScale,
      },
      technicalPassed: report.technicalPassed === true,
      silhouettePassed: report.silhouettePassed === true,
      gates: [...(report.gates ?? []), ...(report.rigging?.gates ?? [])],
      rigging: report.rigging
        ? {
            passed: report.rigging.passed === true,
            runtimeChannelsPassed:
              report.rigging.runtimeChannelsPassed === true,
            jointNames: inspectedJointNames ?? [],
            channels: inspectedChannels,
            placement:
              calibratedPlacement ??
              (riggingMetadata
                ? {
                    restYaw: riggingMetadata.restYaw,
                    perchAnchor: riggingMetadata.perchAnchor,
                    perchOffset: riggingMetadata.perchOffset,
                    gripRadius: riggingMetadata.gripRadius,
                  }
                : undefined),
            curatorReviewRequired:
              report.rigging.curatorReview?.required === true,
            curatorReviewReasons: Array.isArray(
              report.rigging.curatorReview?.reasons,
            )
              ? report.rigging.curatorReview.reasons.filter(
                  (reason): reason is string => typeof reason === "string",
                )
              : [],
          }
        : undefined,
      rawAssets: assets.rows
        .filter((asset) => asset.namespace === "quarantine")
        .map((asset) => ({
          role: asset.role,
          sha256: asset.sha256,
          bytes: Number(asset.bytes),
          quarantined: true,
        })),
      derivatives: assets.rows
        .filter((asset) => asset.namespace === "public")
        .map((asset) => ({
          role: asset.role,
          lod: asset.lod ?? undefined,
          sha256: asset.sha256,
          bytes: Number(asset.bytes),
          triangles: asset.triangles ?? undefined,
          filename: asset.filename,
          mediaType: asset.media_type,
        })),
    };
  }

  async approveCandidate(
    id: string,
    actor: AuditActor,
    featured = false,
  ): Promise<GenerationCandidateRecord> {
    const candidate = await this.transitionCandidate(id, "approved", actor);
    if (featured) {
      await this.database.query(
        `INSERT INTO canopy.publications (candidate_id, visible, featured)
         VALUES ($1, false, true)
         ON CONFLICT (candidate_id) DO UPDATE SET featured = true`,
        [id],
      );
    }
    return candidate;
  }

  async updateRigPlacement(
    id: string,
    placement: BirdRigPlacement,
    actor: AuditActor,
    channels?: BirdRigChannels,
  ): Promise<void> {
    assertRigPlacement(placement);
    await this.database.transaction(async (client) => {
      const candidate = await client.query<{
        status: CandidateStatus;
        validation_report: Record<string, unknown>;
      }>(
        "SELECT status, validation_report FROM canopy.generation_candidates WHERE id = $1 FOR UPDATE",
        [id],
      );
      if (!candidate.rows[0]) {
        throw new Error(`Generation candidate ${id} was not found.`);
      }
      if (candidate.rows[0].status !== "review_required") {
        throw new Error(
          "Rig placement may only be calibrated while curator review is required.",
        );
      }
      const asset = await client.query<{
        sha256: string;
        metadata: Record<string, unknown>;
      }>(
        `SELECT ao.sha256, ao.metadata
         FROM canopy.candidate_assets ca
         JOIN canopy.asset_objects ao
           ON ao.namespace = ca.asset_namespace
          AND ao.sha256 = ca.asset_sha256
         WHERE ca.candidate_id = $1
           AND ca.role = 'rigged_model'
           AND ca.lod IS NULL
           AND ao.namespace = 'public'
         LIMIT 1`,
        [id],
      );
      const current = asset.rows[0];
      const assetRigging = current
        ? parseCatalogRigging(current.metadata)
        : undefined;
      if (!current || !assetRigging) {
        throw new Error(
          "Candidate does not have a validated public rig profile to calibrate.",
        );
      }
      const report = candidate.rows[0].validation_report;
      const existingRigging =
        report.rigging &&
        typeof report.rigging === "object" &&
        !Array.isArray(report.rigging)
          ? (report.rigging as Record<string, unknown>)
          : undefined;
      const inspectedJointNames = parseCandidateRigJointNames(
        report,
        assetRigging.boneCount,
      );
      if (
        !existingRigging ||
        existingRigging.structuralPassed !== true ||
        existingRigging.rigType !== "avian" ||
        Number(existingRigging.skins ?? 0) < 1 ||
        Number(existingRigging.bones ?? 0) !== assetRigging.boneCount ||
        existingRigging.unnamedJoints !== 0 ||
        !isEmptyStringArray(existingRigging.duplicateJointNames) ||
        !isEmptyStringArray(existingRigging.runtimeJointNameCollisions) ||
        !inspectedJointNames ||
        !assetRigging.jointNames ||
        !stringArraysEqual(inspectedJointNames, assetRigging.jointNames)
      ) {
        throw new Error(
          "Candidate does not have a structurally valid, unambiguous inspected rig to calibrate.",
        );
      }
      const calibratedChannels = channels
        ? parseRigChannels(channels, assetRigging.boneCount, {
            requireRuntimeChannels: true,
            allowedNames: inspectedJointNames,
          })
        : existingRigging.runtimeChannelsPassed === true
          ? parseRigChannels(
              existingRigging.calibratedChannels ?? existingRigging.channels,
              assetRigging.boneCount,
              {
                requireRuntimeChannels: true,
                allowedNames: inspectedJointNames,
              },
            )
          : undefined;
      if (!calibratedChannels) {
        throw new Error(
          "Rig channel calibration must assign unique inspected joints to at least one head and one spine channel.",
        );
      }
      const previousPlacement = parseCandidateRigPlacement(report);
      const previousChannels = parseCandidateRigChannels(
        report,
        assetRigging.boneCount,
        false,
      );
      const nextReport = {
        ...report,
        rigging: {
          ...existingRigging,
          calibratedPlacement: placement,
          calibratedChannels,
          runtimeChannelsPassed: true,
          passed: true,
        },
      };
      await client.query(
        `UPDATE canopy.generation_candidates
         SET validation_report = $2
         WHERE id = $1`,
        [id, nextReport],
      );
      await this.audit(
        client,
        actor,
        "candidate.rig-calibrated",
        "candidate",
        id,
        { placement: previousPlacement, channels: previousChannels },
        { placement, channels: calibratedChannels },
        { riggedAssetSha256: current.sha256, rigReviewConfirmed: true },
      );
    });
  }

  async rejectCandidate(
    id: string,
    reason: string,
    actor: AuditActor,
  ): Promise<GenerationCandidateRecord> {
    const candidate = await this.transitionCandidate(id, "rejected", actor, {
      rejectionReason: reason,
    });
    await this.closeCreditReservation(id, "released");
    return candidate;
  }

  async publishCandidate(
    id: string,
    actor: AuditActor,
    reason: string,
    featured = false,
  ): Promise<CatalogResponse> {
    return this.database.transaction(async (client) => {
      const current = await client.query<CandidateRow>(
        "SELECT * FROM canopy.generation_candidates WHERE id = $1 FOR UPDATE",
        [id],
      );
      const candidate = current.rows[0];
      if (!candidate)
        throw new Error(`Generation candidate ${id} was not found.`);
      if (candidate.status !== "approved" && candidate.status !== "published") {
        throw new Error("Only approved candidates may be published.");
      }
      const report = candidate.validation_report as {
        technicalPassed?: boolean;
        silhouettePassed?: boolean;
        rigging?: {
          passed?: boolean;
          structuralPassed?: boolean;
          runtimeChannelsPassed?: boolean;
          rigType?: string;
          skins?: number;
          bones?: number;
        };
      };
      if (report.technicalPassed !== true || report.silhouettePassed !== true) {
        throw new Error(
          "Candidate has not passed every technical and silhouette gate.",
        );
      }
      const models = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM canopy.candidate_assets ca
         JOIN canopy.asset_objects ao
           ON ao.namespace = ca.asset_namespace
          AND ao.sha256 = ca.asset_sha256
         WHERE ca.candidate_id = $1 AND ca.role = 'model' AND ao.namespace = 'public'`,
        [id],
      );
      if (Number(models.rows[0]!.count) < 3) {
        throw new Error("Candidate is missing one or more public model LODs.");
      }
      const run = await client.query<{ metadata: Record<string, unknown> }>(
        "SELECT metadata FROM canopy.generation_runs WHERE id = $1",
        [candidate.run_id],
      );
      const isInitialSeed = run.rows[0]?.metadata.initialSeed === true;
      if (!isInitialSeed) {
        const rigged = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count
           FROM canopy.candidate_assets ca
           JOIN canopy.asset_objects ao
             ON ao.namespace = ca.asset_namespace
            AND ao.sha256 = ca.asset_sha256
           WHERE ca.candidate_id = $1
             AND ca.role = 'rigged_model'
             AND ca.lod IS NULL
             AND ao.namespace = 'public'`,
          [id],
        );
        if (
          Number(rigged.rows[0]!.count) !== 1 ||
          report.rigging?.passed !== true ||
          report.rigging.structuralPassed !== true ||
          report.rigging.runtimeChannelsPassed !== true ||
          report.rigging.rigType !== "avian" ||
          Number(report.rigging.skins ?? 0) < 1 ||
          Number(report.rigging.bones ?? 0) < 1 ||
          !parseCandidateRigPlacement(candidate.validation_report) ||
          !parseCandidateRigChannels(
            candidate.validation_report,
            Number(report.rigging.bones ?? 0),
            true,
          )
        ) {
          throw new Error(
            "Candidate is missing its validated public avian rigged model.",
          );
        }
      }

      await client.query(
        `INSERT INTO canopy.publications (candidate_id, visible, featured)
         VALUES ($1, true, $2)
         ON CONFLICT (candidate_id) DO UPDATE SET
           visible = true,
           featured = EXCLUDED.featured OR canopy.publications.featured,
           hidden_at = NULL`,
        [id, featured],
      );
      if (candidate.status !== "published") {
        assertCandidateTransition(candidate.status, "published");
        await client.query(
          "UPDATE canopy.generation_candidates SET status = 'published', published_at = now() WHERE id = $1",
          [id],
        );
      }
      const catalog = await this.createCatalogRelease(client, actor, reason);
      await this.audit(
        client,
        actor,
        "candidate.published",
        "candidate",
        id,
        candidate,
        { status: "published" },
        {
          catalogVersion: catalog.version,
        },
      );
      return catalog;
    });
  }

  async setPublicationVisibility(
    candidateId: string,
    visible: boolean,
    actor: AuditActor,
    reason: string,
  ): Promise<CatalogResponse> {
    return this.database.transaction(async (client) => {
      const result = await client.query(
        `UPDATE canopy.publications
         SET visible = $2, hidden_at = CASE WHEN $2 THEN NULL ELSE now() END
         WHERE candidate_id = $1
         RETURNING *`,
        [candidateId, visible],
      );
      if (!result.rows[0])
        throw new Error(`Published bird ${candidateId} was not found.`);
      const catalog = await this.createCatalogRelease(client, actor, reason);
      await this.audit(
        client,
        actor,
        visible ? "publication.restored" : "publication.hidden",
        "candidate",
        candidateId,
        { visible: !visible },
        { visible },
        { catalogVersion: catalog.version, reason },
      );
      return catalog;
    });
  }

  async rollbackCatalog(
    releaseId: string,
    actor: AuditActor,
    reason: string,
  ): Promise<CatalogResponse> {
    return this.database.transaction(async (client) => {
      const target = await client.query<{
        id: string;
        manifest: CatalogResponse;
      }>(
        "SELECT id, manifest FROM canopy.catalog_releases WHERE id = $1 FOR UPDATE",
        [releaseId],
      );
      if (!target.rows[0])
        throw new Error(`Catalog release ${releaseId} was not found.`);
      const birdIds = target.rows[0].manifest.birds.map((bird) => bird.id);
      await client.query(
        `UPDATE canopy.publications
         SET visible = candidate_id = ANY($1::uuid[]),
             hidden_at = CASE WHEN candidate_id = ANY($1::uuid[]) THEN NULL ELSE now() END`,
        [birdIds],
      );
      const catalog = await this.createCatalogRelease(
        client,
        actor,
        `Rollback: ${reason}`,
        target.rows[0].manifest,
      );
      await this.audit(
        client,
        actor,
        "catalog.rolled_back",
        "catalog_release",
        releaseId,
        null,
        catalog,
        { reason },
      );
      return catalog;
    });
  }

  async listCatalogReleases(
    limit = 20,
  ): Promise<
    Array<{ id: string; version: string; status: string; createdAt: Date }>
  > {
    const result = await this.database.query<
      QueryResultRow & {
        id: string;
        version: string;
        status: string;
        created_at: Date;
      }
    >(
      `SELECT id, version, status, created_at
       FROM canopy.catalog_releases
       ORDER BY created_at DESC
       LIMIT $1`,
      [Math.max(1, Math.min(limit, 100))],
    );
    return result.rows.map((row) => ({
      id: row.id,
      version: row.version,
      status: row.status,
      createdAt: asDate(row.created_at),
    }));
  }

  async listPublications(): Promise<AdminPublicationItem[]> {
    const result = await this.database.query<PublicationRow>(
      `SELECT
         p.candidate_id AS id,
         s.slug,
         s.common_name,
         s.scientific_name,
         p.visible,
         p.featured,
         p.published_at,
         p.hidden_at,
         c.status AS candidate_status
       FROM canopy.publications p
       JOIN canopy.generation_candidates c ON c.id = p.candidate_id
       JOIN canopy.species s ON s.id = c.species_id
       ORDER BY p.visible DESC, p.featured DESC, p.published_at DESC, s.common_name`,
    );
    return result.rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      commonName: row.common_name,
      scientificName: row.scientific_name,
      visible: row.visible,
      featured: row.featured,
      publishedAt: asDate(row.published_at).toISOString(),
      hiddenAt: row.hidden_at ? asDate(row.hidden_at).toISOString() : undefined,
      candidateStatus: row.candidate_status,
    }));
  }

  private async createCatalogRelease(
    client: PoolClient,
    actor: AuditActor,
    reason: string,
    manifestOverride?: CatalogResponse,
  ): Promise<CatalogResponse> {
    const current = await client.query<{ id: string }>(
      "SELECT id FROM canopy.catalog_releases WHERE status = 'active' FOR UPDATE",
    );
    const now = new Date();
    const birds = manifestOverride
      ? manifestOverride.birds
      : await this.catalogBirds(client);
    const content = { generatedAt: now.toISOString(), birds };
    const hash = createHash("sha256")
      .update(JSON.stringify(content))
      .digest("hex");
    const version = `${now.toISOString().replace(/\D/g, "")}-${hash.slice(0, 12)}`;
    const manifest: CatalogResponse = { version, ...content };
    await client.query(
      "UPDATE canopy.catalog_releases SET status = 'superseded' WHERE status = 'active'",
    );
    await client.query(
      `INSERT INTO canopy.catalog_releases (
         version, status, previous_release_id, manifest_sha256, manifest, reason, created_by
       ) VALUES ($1, 'active', $2, $3, $4, $5, $6)`,
      [
        version,
        current.rows[0]?.id ?? null,
        hash,
        manifest,
        reason,
        actor.actor,
      ],
    );
    return manifest;
  }

  private async catalogBirds(queryable: Queryable): Promise<BirdCatalogItem[]> {
    const rows = await queryable.query<CatalogRow>(CATALOG_ROWS_SQL);
    return rows.rows.map((row) => mapCatalogRow(row, this.publicBaseUrl));
  }

  private async audit(
    client: Queryable,
    actor: AuditActor,
    action: string,
    subjectType: string,
    subjectId: string,
    beforeState: unknown,
    afterState: unknown,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await client.query(
      `INSERT INTO canopy.audit_events (
         actor, action, subject_type, subject_id, before_state, after_state, metadata, request_id
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        actor.actor,
        action,
        subjectType,
        subjectId,
        beforeState,
        afterState,
        metadata,
        actor.requestId ?? null,
      ],
    );
  }
}

function mapOperatorAlert(row: OperatorAlertRow): OperatorAlert {
  return {
    key: row.alert_key,
    kind: row.kind,
    severity: row.severity,
    status: row.status,
    summary: row.summary,
    details: row.details,
    occurrences: Number(row.occurrences),
    firstSeenAt: asDate(row.first_seen_at).toISOString(),
    lastSeenAt: asDate(row.last_seen_at).toISOString(),
    resolvedAt: row.resolved_at
      ? asDate(row.resolved_at).toISOString()
      : undefined,
  };
}

function mapSpecies(row: SpeciesRow): SpeciesRecord {
  return {
    id: row.id,
    speciesCode: row.species_code,
    slug: row.slug,
    commonName: row.common_name,
    scientificName: row.scientific_name,
    family: row.family ?? undefined,
    habitat: row.habitat ?? undefined,
    regionCodes: row.region_codes,
    description: row.description ?? undefined,
    conservationStatus: row.conservation_status ?? undefined,
    promptHints: row.prompt_hints,
    source: row.source,
  };
}

function mapRun(row: RunRow): GenerationRunRecord {
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    scheduledFor: asDate(row.scheduled_for),
    status: row.status,
    speciesId: row.species_id,
    requestedBy: row.requested_by,
    candidatesExpected: Number(row.candidates_expected),
    autoPublish: row.auto_publish,
    failureReason: row.failure_reason ?? undefined,
    metadata: row.metadata,
    startedAt: row.started_at ? asDate(row.started_at) : undefined,
    completedAt: row.completed_at ? asDate(row.completed_at) : undefined,
    createdAt: asDate(row.created_at),
  };
}

function mapCandidate(row: CandidateRow): GenerationCandidateRecord {
  return {
    id: row.id,
    runId: row.run_id,
    speciesId: row.species_id,
    ordinal: Number(row.ordinal),
    status: row.status,
    seed: Number(row.seed),
    prompt: row.prompt,
    promptSummary: row.prompt_summary,
    negativePrompt: row.negative_prompt,
    provider: row.provider,
    modelVersion: row.model_version,
    technicalScore: row.technical_score ?? undefined,
    silhouetteScore: row.silhouette_score ?? undefined,
    validationReport: row.validation_report,
    rejectionReason: row.rejection_reason ?? undefined,
    generatedAt: row.generated_at ? asDate(row.generated_at) : undefined,
    approvedAt: row.approved_at ? asDate(row.approved_at) : undefined,
    publishedAt: row.published_at ? asDate(row.published_at) : undefined,
    createdAt: asDate(row.created_at),
  };
}

function mapProviderTask(row: ProviderTaskRow): ProviderTaskRecord {
  return {
    id: row.id,
    candidateId: row.candidate_id,
    stage: row.stage,
    attempt: Number(row.attempt),
    provider: row.provider,
    externalTaskId: row.external_task_id,
    status: row.status,
    requestHash: row.request_hash,
    modelVersion: row.model_version,
    sanitizedInput: row.sanitized_input,
    sanitizedOutput: row.sanitized_output,
    consumedCredits: Number(row.consumed_credits),
    progress: row.progress ?? undefined,
    lastError: row.last_error ?? undefined,
    submittedAt: asDate(row.submitted_at),
    completedAt: row.completed_at ? asDate(row.completed_at) : undefined,
  };
}

function asDate(value: Date | string): Date {
  if (value instanceof Date) return value;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()))
    throw new Error(`Invalid database timestamp: ${value}`);
  return parsed;
}

function mapCatalogRow(
  row: CatalogRow,
  publicBaseUrl: string,
): BirdCatalogItem {
  const assets = Array.isArray(row.assets) ? row.assets : [];
  const models = assets
    .filter((asset) => asset.role === "model" && asset.lod !== null)
    .sort((a, b) => Number(a.lod) - Number(b.lod));
  const model = models[0];
  if (!model)
    throw new Error(
      `Published candidate ${row.candidate_id} has no public model.`,
    );
  const toAsset = (asset: (typeof assets)[number]) => ({
    url: `${publicBaseUrl}/assets/${asset.sha256}/${encodeURIComponent(asset.filename)}`,
    sha256: asset.sha256,
    bytes: Number(asset.bytes),
    mediaType: asset.mediaType,
  });
  const preview = assets.find((asset) => asset.role === "preview");
  const reference = assets.find((asset) => asset.role === "reference");
  const riggedModel = assets.find(
    (asset) => asset.role === "rigged_model" && asset.lod === null,
  );
  const rigging = riggedModel
    ? parseCatalogRigging(riggedModel.metadata)
    : undefined;
  const calibratedPlacement = parseCandidateRigPlacement(
    row.validation_report ?? {},
  );
  const calibratedChannels = rigging
    ? parseCandidateRigChannels(
        row.validation_report ?? {},
        rigging.boneCount,
        false,
      )
    : undefined;
  return {
    id: row.candidate_id,
    slug: row.slug,
    commonName: row.common_name,
    scientificName: row.scientific_name,
    description: row.description ?? undefined,
    conservationStatus: row.conservation_status ?? undefined,
    habitat: row.habitat ?? undefined,
    region: row.region ?? undefined,
    generatedAt: row.generated_at.toISOString(),
    publishedAt: row.published_at.toISOString(),
    status: "published",
    featured: row.featured,
    provenance: {
      provider: row.provider,
      modelVersion: row.model_version,
      promptSummary: row.prompt_summary,
      generatedAt: row.generated_at.toISOString(),
    },
    assets: {
      model: toAsset(model),
      lods: models.map((asset) => ({
        ...toAsset(asset),
        level: asset.lod as 0 | 1 | 2,
        triangles: Number(asset.triangles ?? 0),
      })),
      riggedModel: riggedModel ? toAsset(riggedModel) : undefined,
      preview: preview ? toAsset(preview) : undefined,
      reference: reference ? toAsset(reference) : undefined,
    },
    animation: {
      personality: row.personality,
      scale: row.display_scale,
      capabilities: rigging?.capabilities,
      rig: rigging
        ? {
            provider: rigging.provider,
            version: rigging.modelVersion,
            type: "avian",
            skinCount: rigging.skinCount,
            boneCount: rigging.boneCount,
            restYaw: calibratedPlacement?.restYaw ?? rigging.restYaw,
            perchAnchor:
              calibratedPlacement?.perchAnchor ?? rigging.perchAnchor,
            perchOffset:
              calibratedPlacement?.perchOffset ?? rigging.perchOffset,
            gripRadius: calibratedPlacement?.gripRadius ?? rigging.gripRadius,
            channels: calibratedChannels ?? rigging.channels,
            providerTaskId: rigging.providerTaskId,
            rigCheckTaskId: rigging.rigCheckTaskId,
          }
        : undefined,
    },
  };
}

function parseCatalogRigging(metadata: Record<string, unknown>):
  | {
      provider: string;
      providerTaskId?: string;
      rigCheckTaskId?: string;
      modelVersion: string;
      skinCount: number;
      boneCount: number;
      capabilities: BirdRigCapability[];
      restYaw: number;
      perchAnchor: number;
      perchOffset: [number, number, number];
      gripRadius: number;
      jointNames?: string[];
      channels: BirdRigChannels;
    }
  | undefined {
  const value =
    metadata.rigging &&
    typeof metadata.rigging === "object" &&
    !Array.isArray(metadata.rigging)
      ? (metadata.rigging as Record<string, unknown>)
      : undefined;
  if (
    !value ||
    value.rigType !== "avian" ||
    typeof value.modelVersion !== "string" ||
    !Number.isInteger(value.skinCount) ||
    Number(value.skinCount) < 1 ||
    !Number.isInteger(value.boneCount) ||
    Number(value.boneCount) < 1 ||
    !Array.isArray(value.capabilities) ||
    typeof value.restYaw !== "number" ||
    !Number.isFinite(value.restYaw) ||
    typeof value.perchAnchor !== "number" ||
    !Number.isFinite(value.perchAnchor) ||
    value.perchAnchor < -0.5 ||
    value.perchAnchor > 1 ||
    !Array.isArray(value.perchOffset) ||
    value.perchOffset.length !== 3 ||
    value.perchOffset.some(
      (component) =>
        typeof component !== "number" ||
        !Number.isFinite(component) ||
        Math.abs(component) > 1,
    ) ||
    typeof value.gripRadius !== "number" ||
    !Number.isFinite(value.gripRadius) ||
    value.gripRadius < 0.03 ||
    value.gripRadius > 0.15
  ) {
    return undefined;
  }
  const capabilities = value.capabilities.filter(
    (capability): capability is BirdRigCapability =>
      capability === "perch" || capability === "hop" || capability === "flight",
  );
  if (
    capabilities.length === 0 ||
    capabilities.length !== value.capabilities.length ||
    new Set(capabilities).size !== capabilities.length
  ) {
    return undefined;
  }
  const jointNames =
    value.jointNames === undefined
      ? undefined
      : parseJointNames(value.jointNames, Number(value.boneCount));
  if (value.jointNames !== undefined && !jointNames) return undefined;
  const channels = parseRigChannels(value.channels, Number(value.boneCount), {
    allowedNames: jointNames,
  });
  if (!channels) return undefined;
  return {
    provider:
      typeof metadata.provider === "string" ? metadata.provider : "unknown",
    providerTaskId:
      typeof value.providerTaskId === "string"
        ? value.providerTaskId
        : undefined,
    rigCheckTaskId:
      typeof value.rigCheckTaskId === "string"
        ? value.rigCheckTaskId
        : undefined,
    modelVersion: value.modelVersion,
    skinCount: Number(value.skinCount),
    boneCount: Number(value.boneCount),
    capabilities,
    restYaw: Number(value.restYaw),
    perchAnchor: Number(value.perchAnchor),
    perchOffset: [
      Number(value.perchOffset[0]),
      Number(value.perchOffset[1]),
      Number(value.perchOffset[2]),
    ],
    gripRadius: Number(value.gripRadius),
    jointNames,
    channels,
  };
}

function parseRigChannels(
  value: unknown,
  boneCount: number,
  options: {
    requireRuntimeChannels?: boolean;
    allowedNames?: readonly string[];
  } = {},
): BirdRigChannels | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const read = (key: keyof BirdRigChannels): string[] | undefined => {
    const channel = record[key];
    if (
      !Array.isArray(channel) ||
      channel.some((name) => typeof name !== "string" || name.length === 0)
    ) {
      return undefined;
    }
    return channel as string[];
  };
  const channels = {
    head: read("head"),
    spine: read("spine"),
    leftLimb: read("leftLimb"),
    rightLimb: read("rightLimb"),
  };
  if (
    !channels.head ||
    !channels.spine ||
    !channels.leftLimb ||
    !channels.rightLimb
  ) {
    return undefined;
  }
  if (
    options.requireRuntimeChannels === true &&
    (channels.head.length === 0 || channels.spine.length === 0)
  ) {
    return undefined;
  }
  const names = [
    ...channels.head,
    ...channels.spine,
    ...channels.leftLimb,
    ...channels.rightLimb,
  ];
  if (names.length > boneCount || new Set(names).size !== names.length) {
    return undefined;
  }
  if (
    options.allowedNames &&
    names.some((name) => !new Set(options.allowedNames).has(name))
  ) {
    return undefined;
  }
  return channels as BirdRigChannels;
}

function parseJointNames(
  value: unknown,
  boneCount: number,
): string[] | undefined {
  if (
    !Number.isInteger(boneCount) ||
    boneCount < 1 ||
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > boneCount ||
    value.some((name) => typeof name !== "string" || name.length === 0)
  ) {
    return undefined;
  }
  const names = value as string[];
  return new Set(names).size === names.length ? names : undefined;
}

function parseCandidateRigJointNames(
  report: Record<string, unknown>,
  boneCount: number,
): string[] | undefined {
  const rigging = candidateRiggingReport(report);
  return rigging ? parseJointNames(rigging.jointNames, boneCount) : undefined;
}

function parseCandidateRigChannels(
  report: Record<string, unknown>,
  boneCount: number,
  requireRuntimeChannels: boolean,
): BirdRigChannels | undefined {
  const rigging = candidateRiggingReport(report);
  if (!rigging) return undefined;
  const jointNames = parseJointNames(rigging.jointNames, boneCount);
  if (rigging.jointNames !== undefined && !jointNames) return undefined;
  if (requireRuntimeChannels && !jointNames) return undefined;
  const value =
    rigging.calibratedChannels === undefined
      ? rigging.channels
      : rigging.calibratedChannels;
  return parseRigChannels(value, boneCount, {
    requireRuntimeChannels,
    allowedNames: jointNames,
  });
}

function candidateRiggingReport(
  report: Record<string, unknown>,
): Record<string, unknown> | undefined {
  return report.rigging &&
    typeof report.rigging === "object" &&
    !Array.isArray(report.rigging)
    ? (report.rigging as Record<string, unknown>)
    : undefined;
}

function isEmptyStringArray(value: unknown): boolean {
  return Array.isArray(value) && value.length === 0;
}

function stringArraysEqual(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function assertRigPlacement(
  placement: BirdRigPlacement,
): asserts placement is BirdRigPlacement {
  if (!isRigPlacement(placement)) {
    throw new Error("Rig placement calibration is outside supported bounds.");
  }
}

function parseCandidateRigPlacement(
  report: Record<string, unknown>,
): BirdRigPlacement | undefined {
  const rigging =
    report.rigging &&
    typeof report.rigging === "object" &&
    !Array.isArray(report.rigging)
      ? (report.rigging as Record<string, unknown>)
      : undefined;
  const placement = rigging?.calibratedPlacement;
  return isRigPlacement(placement) ? placement : undefined;
}

function isRigPlacement(value: unknown): value is BirdRigPlacement {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const placement = value as Record<string, unknown>;
  return (
    typeof placement.restYaw === "number" &&
    Number.isFinite(placement.restYaw) &&
    placement.restYaw >= -Math.PI &&
    placement.restYaw <= Math.PI &&
    typeof placement.perchAnchor === "number" &&
    Number.isFinite(placement.perchAnchor) &&
    placement.perchAnchor >= -0.5 &&
    placement.perchAnchor <= 1 &&
    Array.isArray(placement.perchOffset) &&
    placement.perchOffset.length === 3 &&
    placement.perchOffset.every(
      (component) =>
        typeof component === "number" &&
        Number.isFinite(component) &&
        Math.abs(component) <= 1,
    ) &&
    typeof placement.gripRadius === "number" &&
    Number.isFinite(placement.gripRadius) &&
    placement.gripRadius >= 0.03 &&
    placement.gripRadius <= 0.15
  );
}

import type { AssetObjectRecord } from "@canopy/db";
import type { WorkerContext } from "../context.js";
import {
  optimizeInIsolation,
  prepareImageInIsolation,
  validateInIsolation,
} from "../asset-isolation.js";
import { validateDerivedLods } from "../derived-validation.js";
import {
  requireObjectPayload,
  requireUuid,
  type ContextTask,
  type WorkerHelpers,
} from "./types.js";
import { preserveRetryAuthorization } from "./retry-authorization.js";

export function createValidateCandidateTask(
  context: WorkerContext,
): ContextTask {
  return async (rawPayload, helpers) => {
    const payload = requireObjectPayload(rawPayload);
    const candidateId = requireUuid(payload.candidateId, "candidateId");
    let candidate = await context.repository.getCandidateContext(candidateId);
    if (!candidate) throw new Error(`Candidate ${candidateId} was not found.`);
    if (candidate.candidate.status === "approved") {
      // Close the transition -> enqueue crash window. The static validator
      // committed every derivative and gate before entering approved, so a
      // retried job only needs to restore the durable run finalizer.
      await queueFinalization(candidate.run.id, helpers);
      return;
    }
    const previousValidationReport = candidate.candidate.validationReport;
    if (
      !["quarantined", "validating", "optimizing"].includes(
        candidate.candidate.status,
      )
    )
      return;
    const rawModel = await context.repository.getCandidateAsset(
      candidateId,
      "raw_model",
    );
    const rawPreview = await context.repository.getCandidateAsset(
      candidateId,
      "raw_preview",
    );
    if (!rawModel || !rawPreview)
      throw new Error("Candidate is missing its quarantined model or preview.");
    const [model, preview] = await Promise.all([
      context.storage.read(
        rawModel.storageKey,
        context.config.downloadMaxBytes,
      ),
      context.storage.read(rawPreview.storageKey, 8 * 1024 * 1024),
    ]);

    if (candidate.candidate.status === "quarantined") {
      await context.repository.transitionCandidate(candidateId, "validating", {
        actor: "worker",
      });
    }
    const report = await validateInIsolation(
      model,
      preview,
      context.config.assetValidationTimeoutMs,
    );
    if (!report.technicalPassed || !report.silhouettePassed) {
      await context.repository.transitionCandidate(
        candidateId,
        "rejected",
        { actor: "worker" },
        {
          technicalScore: report.score,
          silhouetteScore: report.silhouette?.score ?? 0,
          validationReport: preserveRetryAuthorization(
            previousValidationReport,
            report,
          ),
          rejectionReason:
            "Candidate failed one or more automatic admission gates.",
        },
      );
      await context.repository.closeCreditReservation(candidateId, "released");
      await queueFinalization(candidate.run.id, helpers);
      return;
    }

    candidate = (await context.repository.getCandidateContext(candidateId))!;
    if (candidate.candidate.status === "validating") {
      await context.repository.transitionCandidate(
        candidateId,
        "optimizing",
        { actor: "worker" },
        {
          technicalScore: report.score,
          silhouetteScore: report.silhouette?.score ?? 0,
          validationReport: preserveRetryAuthorization(
            previousValidationReport,
            report,
          ),
        },
      );
    }

    let lods;
    let publicPreview: Buffer;
    let publicReference: Buffer | undefined;
    let derivativeValidation;
    try {
      const rawReference = await context.repository.getCandidateAsset(
        candidateId,
        "raw_reference",
      );
      const reference = rawReference
        ? await context.storage.read(rawReference.storageKey, 20 * 1024 * 1024)
        : undefined;
      [lods, publicPreview, publicReference] = await Promise.all([
        optimizeInIsolation(model, context.config.assetOptimizationTimeoutMs),
        prepareImageInIsolation(
          preview,
          1_280,
          context.config.assetValidationTimeoutMs,
        ),
        reference
          ? prepareImageInIsolation(
              reference,
              1_280,
              context.config.assetValidationTimeoutMs,
            )
          : Promise.resolve(undefined),
      ]);
      derivativeValidation = await validateDerivedLods(
        lods,
        preview,
        context.config.assetValidationTimeoutMs,
      );
      if (!derivativeValidation.passed) {
        throw new Error(
          derivativeValidation.monotonicTriangles
            ? "One or more optimized LODs failed validation."
            : "Optimized LOD triangle counts are not monotonic.",
        );
      }
    } catch (error) {
      await context.repository.transitionCandidate(
        candidateId,
        "review_required",
        { actor: "worker" },
        {
          validationReport: preserveRetryAuthorization(
            previousValidationReport,
            report,
          ),
          rejectionReason: `Optimization failed safely before publication: ${
            error instanceof Error ? error.message : "unknown error"
          }`,
        },
      );
      await context.repository.closeCreditReservation(candidateId, "settled");
      await queueFinalization(candidate.run.id, helpers);
      return;
    }

    // All derived bytes exist before the first public write. Public files are
    // unservable until the following single DB transaction records the full set.
    const storedModels = await Promise.all(
      lods.map((lod) =>
        context.storage.put(lod.data, {
          namespace: "public",
          filename: `bird-lod${lod.level}.glb`,
          mediaType: "model/gltf-binary",
          kind: `optimized_model_lod${lod.level}`,
        }),
      ),
    );
    const storedPreview = await context.storage.put(publicPreview, {
      namespace: "public",
      filename: "preview.webp",
      mediaType: "image/webp",
      kind: "public_preview",
    });
    const storedReference = publicReference
      ? await context.storage.put(publicReference, {
          namespace: "public",
          filename: "reference.webp",
          mediaType: "image/webp",
          kind: "public_reference",
        })
      : undefined;
    const records: Array<{
      asset: AssetObjectRecord;
      role: string;
      lod?: 0 | 1 | 2;
      triangles?: number;
    }> = storedModels.map((stored, index) => ({
      asset: {
        ...stored,
        metadata: {
          optimizer: "gltf-transform",
          meshCompression: "meshopt",
          validation: derivativeValidation!.reports[index]!.report,
        },
      },
      role: "model",
      lod: lods[index]!.level,
      triangles: lods[index]!.triangles,
    }));
    records.push({
      asset: { ...storedPreview, metadata: { normalized: true } },
      role: "preview",
    });
    if (storedReference) {
      records.push({
        asset: { ...storedReference, metadata: { normalized: true } },
        role: "reference",
      });
    }
    await context.repository.recordCandidateAssetsBatch(candidateId, records);
    const combinedReport = preserveRetryAuthorization(
      previousValidationReport,
      {
        ...report,
        technicalPassed: true,
        silhouettePassed: true,
        derivativeLods: derivativeValidation.reports,
        monotonicTriangles: derivativeValidation.monotonicTriangles,
      },
    );
    const derivedAverage =
      derivativeValidation.reports.reduce(
        (total, entry) => total + entry.report.score,
        0,
      ) / derivativeValidation.reports.length;
    await context.repository.transitionCandidate(
      candidateId,
      "approved",
      { actor: "worker" },
      {
        technicalScore: Number(
          ((report.score + derivedAverage) / 2).toFixed(4),
        ),
        silhouetteScore: report.silhouette?.score ?? 0,
        validationReport: combinedReport,
      },
    );
    await queueFinalization(candidate.run.id, helpers);
  };
}

async function queueFinalization(
  runId: string,
  helpers: WorkerHelpers,
): Promise<void> {
  await helpers.addJob(
    "finalize_generation_run",
    { runId },
    {
      jobKey: `run:${runId}:finalize`,
      jobKeyMode: "preserve_run_at",
      queueName: `run:${runId}`,
      maxAttempts: 10,
      runAt: new Date(Date.now() + 2_000),
    },
  );
}

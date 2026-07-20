import {
  classifyAvianRuntimeChannels,
  compareRestGeometry,
  inspectGlb,
} from "@canopy/asset-pipeline";
import type { AssetObjectRecord } from "@canopy/db";
import type { WorkerContext } from "../context.js";
import { validateInIsolation } from "../asset-isolation.js";
import {
  requireObjectPayload,
  requireUuid,
  type ContextTask,
  type WorkerHelpers,
} from "./types.js";

const CANONICAL_PROVIDER_REST_YAW = -Math.PI / 2;

export function createValidateRiggedCandidateTask(
  context: WorkerContext,
): ContextTask {
  return async (rawPayload, helpers) => {
    const payload = requireObjectPayload(rawPayload);
    const candidateId = requireUuid(payload.candidateId, "candidateId");
    const candidate = await context.repository.getCandidateContext(candidateId);
    if (!candidate) throw new Error(`Candidate ${candidateId} was not found.`);
    if (
      candidate.candidate.status === "approved" ||
      candidate.candidate.status === "review_required"
    ) {
      // Close the transition -> enqueue crash window. A retried validator is
      // responsible for restoring the durable finalizer job.
      if (candidate.candidate.status === "review_required") {
        await context.repository.closeCreditReservation(candidateId, "settled");
      }
      await queueFinalization(candidate.run.id, helpers);
      return;
    }
    if (candidate.candidate.status !== "rigged_validating") return;

    const sourceRawModel = await context.repository.getCandidateAsset(
      candidateId,
      "raw_model",
    );
    const rawRiggedModel = await context.repository.getCandidateAsset(
      candidateId,
      "raw_rigged_model",
    );
    const rawPreview = await context.repository.getCandidateAsset(
      candidateId,
      "raw_preview",
    );
    if (!sourceRawModel || !rawRiggedModel || !rawPreview) {
      throw new Error(
        "Selected candidate is missing its source model, quarantined rigged model, or preview.",
      );
    }
    const rigTask = await context.repository.getLatestProviderTask(
      candidateId,
      "rig",
    );
    if (!rigTask || rigTask.status !== "success") {
      throw new Error(
        "Selected candidate has no successful durable rig provider task.",
      );
    }
    const rigCheckTask = await context.repository.getLatestProviderTask(
      candidateId,
      "rigcheck",
    );
    if (!rigCheckTask || rigCheckTask.status !== "success") {
      throw new Error(
        "Selected candidate has no successful durable pre-rig-check task.",
      );
    }
    const [sourceModel, model, preview] = await Promise.all([
      context.storage.read(
        sourceRawModel.storageKey,
        context.config.downloadMaxBytes,
      ),
      context.storage.read(
        rawRiggedModel.storageKey,
        context.config.downloadMaxBytes,
      ),
      context.storage.read(rawPreview.storageKey, 8 * 1024 * 1024),
    ]);
    const report = await validateInIsolation(
      model,
      preview,
      context.config.assetValidationTimeoutMs,
    );
    const sourceInspection = inspectGlb(sourceModel);
    const riggedInspection = report.inspection;
    const skins = report.inspection?.skins ?? 0;
    const bones = report.inspection?.joints ?? 0;
    const skinning = riggedInspection?.skinning;
    const restGeometry = riggedInspection
      ? compareRestGeometry(sourceInspection, riggedInspection)
      : undefined;
    const restGeometryPassed = restGeometry?.passed === true;
    const sourcePreviewSilhouettePassed = report.silhouettePassed;
    const channelClassification = classifyAvianRuntimeChannels(
      riggedInspection?.jointNames ?? [],
    );
    const structuralPassed =
      report.technicalPassed &&
      sourcePreviewSilhouettePassed &&
      skins >= 1 &&
      bones >= 1 &&
      skinning?.valid === true &&
      skinning.usedSkins >= 1 &&
      skinning.nonZeroWeightedVertices > 0 &&
      restGeometryPassed;
    const {
      runtimeChannelsPassed,
      structuralCachePassed,
      machineAdmissionPassed,
    } = evaluateRigAdmission({
      structuralPassed,
      semanticChannelsReady: channelClassification.ready,
      unnamedJoints: riggedInspection?.unnamedJoints,
      duplicateJointNames: riggedInspection?.duplicateJointNames,
      runtimeJointNameCollisions: riggedInspection?.runtimeJointNameCollisions,
    });
    const perchProfile = estimatePerchProfile(riggedInspection?.bounds?.size);
    const riggingMetadata = {
      providerTaskId: rigTask.externalTaskId,
      rigCheckTaskId: rigCheckTask.externalTaskId,
      modelVersion: rigTask.modelVersion,
      rigType: "avian" as const,
      skinCount: skins,
      boneCount: bones,
      capabilities: ["perch", "hop"] as const,
      // The standardized prompt and provider bounds supply only a first-pass
      // placement. It is never auto-published: the curator preview calibrates
      // the exact yaw/contact profile into candidate-specific validation
      // metadata while the immutable GLB remains content-addressed.
      restYaw: CANONICAL_PROVIDER_REST_YAW,
      perchAnchor: perchProfile.anchor,
      perchOffset: perchProfile.offset,
      gripRadius: perchProfile.radius,
      placementProfile: "tripo-avian-bounds-v1",
      jointNames: riggedInspection?.jointNames ?? [],
      channels: {
        head: channelClassification.head,
        spine: channelClassification.spine,
        leftLimb: channelClassification.leftLimb,
        rightLimb: channelClassification.rightLimb,
      },
    };
    const riggingReport = {
      passed: machineAdmissionPassed,
      structuralPassed,
      runtimeChannelsPassed,
      rigType: "avian",
      modelVersion: rigTask.modelVersion,
      skins,
      bones,
      animations: report.inspection?.animations ?? 0,
      sourcePreviewSilhouettePassed,
      restGeometryPassed,
      restGeometry,
      skinning,
      jointNames: riggingMetadata.jointNames,
      channels: riggingMetadata.channels,
      unnamedJoints: riggedInspection?.unnamedJoints,
      duplicateJointNames: riggedInspection?.duplicateJointNames,
      runtimeJointNameCollisions: riggedInspection?.runtimeJointNameCollisions,
      curatorReview: {
        required: true,
        reasons: [
          "Confirm the generated bird's forward axis and foot-to-perch contact.",
          "Preview the bind pose and conservative procedural head/spine motion for implausible deformation.",
          ...(!runtimeChannelsPassed
            ? [
                "Assign at least one inspected joint to both the head and spine animation channels.",
              ]
            : []),
        ],
      },
      validator: report.validator,
      gates: [
        ...report.gates,
        {
          name: "skinned-avian-rig",
          passed: skins >= 1,
          measured: skins,
          limit: 1,
          message:
            skins >= 1
              ? undefined
              : "A rigged publication must contain at least one glTF skin.",
        },
        {
          name: "avian-rig-joints",
          passed: bones >= 1,
          measured: bones,
          limit: 1,
          message:
            bones >= 1
              ? undefined
              : "A rigged publication must contain at least one skin joint.",
        },
        {
          name: "avian-skin-node-use",
          passed:
            skinning !== undefined &&
            skinning.usedSkins === skins &&
            skinning.skinnedNodes >= 1 &&
            skinning.skinnedPrimitives >= 1,
          measured: skinning?.usedSkins ?? 0,
          limit: skins,
          message:
            skinning && skinning.usedSkins === skins
              ? undefined
              : "Every declared skin must be attached to a mesh node.",
        },
        {
          name: "avian-skin-accessors",
          passed: skinning?.valid === true,
          measured: skinning?.issues.length ?? "inspection unavailable",
          limit: 0,
          message: skinning?.issues.join(" "),
        },
        {
          name: "avian-weighted-vertices",
          passed: (skinning?.nonZeroWeightedVertices ?? 0) > 0,
          measured: skinning?.nonZeroWeightedVertices ?? 0,
          limit: 1,
          message:
            (skinning?.nonZeroWeightedVertices ?? 0) > 0
              ? undefined
              : "The rig has no vertex with a nonzero normalized weight.",
        },
        {
          name: "avian-runtime-channel-profile",
          passed: runtimeChannelsPassed,
          measured:
            channelClassification.head.length +
            channelClassification.spine.length +
            channelClassification.leftLimb.length +
            channelClassification.rightLimb.length,
          limit:
            "at least one exact head and spine channel; no unnamed, duplicate, or runtime-colliding joints",
          message: runtimeChannelsPassed
            ? undefined
            : "The provider rig does not expose a complete, unambiguous runtime channel profile.",
        },
        {
          name: "rest-geometry-triangles",
          passed: restGeometry?.trianglesExact === true,
          measured:
            restGeometry?.candidateTriangles ?? "inspection unavailable",
          limit: restGeometry?.sourceTriangles ?? "source unavailable",
          message:
            restGeometry?.trianglesExact === true
              ? undefined
              : "The rigged bind pose must preserve the source triangle count exactly.",
        },
        {
          name: "rest-geometry-vertex-coverage",
          passed: restGeometry?.vertexCoveragePassed === true,
          measured:
            restGeometry?.vertexCoverageRatio ?? "inspection unavailable",
          limit: restGeometry
            ? `1 +/- ${restGeometry.tolerances.vertexCoverage}`
            : "source unavailable",
          message:
            restGeometry?.vertexCoveragePassed === true
              ? undefined
              : "The rigged bind pose changed source vertex coverage beyond the allowed seam-split tolerance.",
        },
        {
          name: "rest-geometry-normalized-bounds",
          passed: restGeometry?.normalizedBoundsPassed === true,
          measured:
            restGeometry?.normalizedBoundsDelta ?? "inspection unavailable",
          limit:
            restGeometry?.tolerances.normalizedBounds ?? "source unavailable",
          message:
            restGeometry?.normalizedBoundsPassed === true
              ? undefined
              : "The scale-independent bind-pose bounds no longer correspond to the source model.",
        },
      ],
    };
    const combinedValidation = {
      ...candidate.candidate.validationReport,
      rigging: riggingReport,
    };

    if (!structuralCachePassed) {
      await context.repository.transitionCandidate(
        candidateId,
        "review_required",
        { actor: "worker" },
        {
          validationReport: combinedValidation,
          rejectionReason:
            "Rigged model failed structural, skin-weight, rest-geometry, or joint-name admission; the last-good catalog is unchanged.",
        },
      );
      await context.repository.closeCreditReservation(candidateId, "settled");
      await queueFinalization(candidate.run.id, helpers);
      return;
    }

    // Tripo documents that remeshing after rigging strips skeleton and skin
    // data. The already validated provider GLB is therefore stored without
    // another optimizer pass.
    const stored = await context.storage.put(model, {
      namespace: "public",
      filename: "bird-rigged.glb",
      mediaType: "model/gltf-binary",
      kind: "rigged_model",
    });
    const record: AssetObjectRecord = {
      ...stored,
      metadata: {
        provider: rigTask.provider,
        operation: "animate_rig",
        modelVersion: rigTask.modelVersion,
        rigType: "avian",
        optimizedAfterRigging: false,
        rigging: riggingMetadata,
        validation: riggingReport,
      },
    };
    await context.repository.recordCandidateAssetsBatch(candidateId, [
      { asset: record, role: "rigged_model" },
    ]);
    await context.repository.transitionCandidate(
      candidateId,
      "review_required",
      { actor: "worker" },
      {
        validationReport: combinedValidation,
        rejectionReason: machineAdmissionPassed
          ? "Rig is machine-valid and cached, but forward-axis, perch contact, and posed deformation require curator preview before publication."
          : "Rig is structurally valid and cached, but its provider joint names require curator channel assignment before publication.",
      },
    );
    await context.repository.closeCreditReservation(candidateId, "settled");
    await queueFinalization(candidate.run.id, helpers);
  };
}

export function evaluateRigAdmission(input: {
  structuralPassed: boolean;
  semanticChannelsReady: boolean;
  unnamedJoints: number | undefined;
  duplicateJointNames: readonly string[] | undefined;
  runtimeJointNameCollisions: readonly string[] | undefined;
}): {
  runtimeJointNamesPassed: boolean;
  runtimeChannelsPassed: boolean;
  structuralCachePassed: boolean;
  machineAdmissionPassed: boolean;
} {
  const runtimeJointNamesPassed =
    input.unnamedJoints === 0 &&
    input.duplicateJointNames?.length === 0 &&
    input.runtimeJointNameCollisions?.length === 0;
  const runtimeChannelsPassed =
    input.semanticChannelsReady && runtimeJointNamesPassed;
  return {
    runtimeJointNamesPassed,
    runtimeChannelsPassed,
    structuralCachePassed: input.structuralPassed && runtimeJointNamesPassed,
    machineAdmissionPassed: input.structuralPassed && runtimeChannelsPassed,
  };
}

function estimatePerchProfile(size: [number, number, number] | undefined): {
  anchor: number;
  offset: [number, number, number];
  radius: number;
} {
  if (
    !size ||
    !size.every((value) => Number.isFinite(value) && value > 0) ||
    size[1] <= 0
  ) {
    return { anchor: 0.03, offset: [0, 0, 0], radius: 0.075 };
  }
  const lateralCompactness = Math.max(size[0], size[2]) / size[1];
  if (lateralCompactness < 0.65) {
    return { anchor: 0.13, offset: [0, 0, 0], radius: 0.075 };
  }
  if (lateralCompactness > 0.92) {
    return { anchor: 0.01, offset: [0, 0, 0], radius: 0.06 };
  }
  return { anchor: 0.04, offset: [0, 0, 0], radius: 0.095 };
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

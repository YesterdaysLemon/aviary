import { createHash } from "node:crypto";
import type { CandidateStatus, GenerationStage } from "@canopy/contracts";
import type { CandidateContext, ProviderTaskRecord } from "@canopy/db";
import {
  ProviderApiError,
  type ModelGenerator,
  type ProviderOutputs,
  type ProviderSubmission,
} from "@canopy/providers";
import { downloadEphemeralAsset, type DownloadedAsset } from "@canopy/storage";
import type { WorkerContext } from "../context.js";
import {
  generationAvailable,
  requireObjectPayload,
  requireString,
  requireUuid,
  type ContextTask,
  type WorkerHelpers,
} from "./types.js";
import { retryAuthorizationForStage } from "./retry-authorization.js";

export function createGenerateReferenceTask(
  context: WorkerContext,
): ContextTask {
  return async (rawPayload, helpers) => {
    if (!generationAvailable(context, helpers)) return;
    const payload = requireObjectPayload(rawPayload);
    const candidateId = requireUuid(payload.candidateId, "candidateId");
    const candidate = await requireCandidate(context, candidateId);
    if (
      candidate.candidate.status !== "queued" &&
      candidate.candidate.status !== "reference_pending"
    )
      return;
    await context.repository.reservePipelineCredits(
      candidateId,
      context.generator.name,
      context.generator.pipelineCredits,
      context.config.monthlyCreditLimit,
    );
    if (candidate.candidate.status === "queued") {
      await context.repository.transitionCandidate(
        candidateId,
        "reference_pending",
        { actor: "worker" },
      );
    }
    await submitStage(
      context,
      candidate,
      "reference",
      () =>
        context.generator!.submitReference({
          prompt: candidate.candidate.prompt,
          negativePrompt: candidate.candidate.negativePrompt,
          seed: candidate.candidate.seed,
        }),
      helpers,
      false,
    );
  };
}

export function createRigSelectedCandidateTask(
  context: WorkerContext,
): ContextTask {
  return async (rawPayload, helpers) => {
    if (!generationAvailable(context, helpers)) return;
    const payload = requireObjectPayload(rawPayload);
    const candidateId = requireUuid(payload.candidateId, "candidateId");
    const candidate = await requireCandidate(context, candidateId);
    if (candidate.candidate.status !== "rigcheck_pending") return;
    const model = await requireSuccessfulTask(context, candidateId, "model");
    await submitStage(
      context,
      candidate,
      "rigcheck",
      () =>
        context.generator!.submitRigCheck({
          originalModelTaskId: model.externalTaskId,
        }),
      helpers,
      false,
    );
  };
}

export function createPollProviderTask(context: WorkerContext): ContextTask {
  return async (rawPayload, helpers) => {
    if (!generationAvailable(context, helpers)) return;
    const payload = requireObjectPayload(rawPayload);
    const candidateId = requireUuid(payload.candidateId, "candidateId");
    if (payload.resubmit === true) {
      const stage = requireStage(payload.stage);
      await resubmitStage(context, candidateId, stage, helpers);
      return;
    }
    const providerTaskId = requireUuid(
      payload.providerTaskId,
      "providerTaskId",
    );
    const providerTask =
      await context.repository.getProviderTask(providerTaskId);
    if (!providerTask || providerTask.candidateId !== candidateId) {
      throw new Error(
        "Provider task does not belong to the requested candidate.",
      );
    }
    const result = await context.generator.getTask(providerTask.externalTaskId);
    const updated = await context.repository.updateProviderTask({
      id: providerTask.id,
      status: result.status,
      consumedCredits: result.consumedCredits,
      progress: result.progress,
      sanitizedOutput: summarizeOutputs(result.outputs),
      lastError: result.error?.message,
    });
    if (result.status === "queued" || result.status === "running") {
      await schedulePoll(updated, candidateId, helpers, 10_000);
      return;
    }

    const candidate = await requireCandidate(context, candidateId);
    if (candidate.reservationId) {
      const creditCircuitOpen = await context.repository.settleProviderCredits(
        candidate.reservationId,
        updated,
      );
      if (creditCircuitOpen) {
        await moveToReview(
          context,
          candidate,
          `Provider ${providerTask.stage} reported spend beyond the reserved estimate; paid generation is paused for billing reconciliation.`,
          helpers,
        );
        return;
      }
    }
    if (result.status !== "success") {
      await context.repository.closeCreditReservation(
        candidate.candidate.id,
        "settled",
      );
      await moveToReview(
        context,
        candidate,
        `Provider ${providerTask.stage} task ended as ${result.status}.`,
        helpers,
      );
      return;
    }

    if (providerTask.stage === "rigcheck") {
      if (result.outputs.riggable !== true) {
        await context.repository.closeCreditReservation(
          candidate.candidate.id,
          "settled",
        );
        await moveToReview(
          context,
          candidate,
          `Free rig check did not positively classify the selected model as riggable geometry (riggable=${String(result.outputs.riggable)}, recommendedRigType=${result.outputs.rigType ?? "unknown"}); the paid rig was not submitted.`,
          helpers,
        );
        return;
      }
      const model = await requireSuccessfulTask(context, candidateId, "model");
      await ensureStatus(context, candidateId, "rigging_pending");
      await submitStage(
        context,
        candidate,
        "rig",
        () =>
          context.generator!.submitRig({
            originalModelTaskId: model.externalTaskId,
            rigType: "avian",
          }),
        helpers,
        false,
      );
      return;
    }

    if (providerTask.stage === "rig") {
      await ensureStatus(context, candidateId, "rigged_validating");
      const riggedModelUrl =
        result.outputs.riggedModelUrl ?? result.outputs.modelUrl;
      if (!riggedModelUrl) {
        throw new Error("Successful rig task omitted its rigged GLB model.");
      }
      const riggedModel = await downloadOutput(
        context,
        providerTask,
        riggedModelUrl,
        (outputs) => outputs.riggedModelUrl ?? outputs.modelUrl,
      );
      await storeQuarantined(
        context,
        candidateId,
        "raw_rigged_model",
        "rigged-master.glb",
        "raw_rigged_model",
        riggedModel,
      );
      await helpers.addJob(
        "validate_rigged_candidate",
        { candidateId },
        {
          jobKey: `candidate:${candidateId}:rigged-validation`,
          jobKeyMode: "preserve_run_at",
          queueName: `candidate:${candidateId}`,
          maxAttempts: 3,
        },
      );
      return;
    }

    if (providerTask.stage === "reference") {
      const url = requireOutput(
        result.outputs.referenceImageUrl,
        "reference image",
      );
      const downloaded = await downloadOutput(
        context,
        providerTask,
        url,
        (outputs) => outputs.referenceImageUrl,
      );
      await storeQuarantined(
        context,
        candidateId,
        "raw_reference",
        "reference.png",
        "reference_image",
        downloaded,
      );
      await ensureStatus(context, candidateId, "multiview_pending");
      await submitStage(
        context,
        candidate,
        "multiview",
        () =>
          context.generator!.submitMultiview({
            referenceTaskId: providerTask.externalTaskId,
            referenceImageUrl: downloaded.sourceUrl,
          }),
        helpers,
        false,
      );
      return;
    }

    if (providerTask.stage === "multiview") {
      const multiview = result.outputs.multiview;
      if (!multiview)
        throw new Error("Successful multiview task did not return four views.");
      const views = await Promise.all(
        (["front", "left", "back", "right"] as const).map(async (view) => ({
          view,
          asset: await downloadOutput(
            context,
            providerTask,
            multiview[view],
            (outputs) => outputs.multiview?.[view],
          ),
        })),
      );
      for (const { view, asset } of views) {
        await storeQuarantined(
          context,
          candidateId,
          `raw_multiview_${view}`,
          `${view}.png`,
          "multiview_image",
          asset,
        );
      }
      await ensureStatus(context, candidateId, "model_pending");
      await submitStage(
        context,
        candidate,
        "model",
        () =>
          context.generator!.submitModel({
            multiviewTaskId: providerTask.externalTaskId,
            seed: candidate.candidate.seed,
            faceLimit: 7_000,
          }),
        helpers,
        false,
      );
      return;
    }

    await ensureStatus(context, candidateId, "downloading");
    const modelUrl = result.outputs.pbrModelUrl ?? result.outputs.modelUrl;
    const previewUrl = result.outputs.previewUrl;
    if (!modelUrl || !previewUrl)
      throw new Error(
        "Successful model task omitted its PBR model or preview.",
      );
    const [model, preview] = await Promise.all([
      downloadOutput(
        context,
        providerTask,
        modelUrl,
        (outputs) => outputs.pbrModelUrl ?? outputs.modelUrl,
      ),
      downloadOutput(
        context,
        providerTask,
        previewUrl,
        (outputs) => outputs.previewUrl,
      ),
    ]);
    await storeQuarantined(
      context,
      candidateId,
      "raw_model",
      "master.glb",
      "raw_model",
      model,
    );
    await storeQuarantined(
      context,
      candidateId,
      "raw_preview",
      "preview.webp",
      "rendered_preview",
      preview,
    );
    await context.repository.transitionCandidate(
      candidateId,
      "quarantined",
      { actor: "worker" },
      { generatedAt: new Date() },
    );
    await helpers.addJob(
      "validate_candidate",
      { candidateId },
      {
        jobKey: `candidate:${candidateId}:validation`,
        jobKeyMode: "preserve_run_at",
        queueName: `candidate:${candidateId}`,
        maxAttempts: 3,
      },
    );
  };
}

async function resubmitStage(
  context: WorkerContext & { generator: ModelGenerator },
  candidateId: string,
  stage: GenerationStage,
  helpers: WorkerHelpers,
): Promise<void> {
  const candidate = await requireCandidate(context, candidateId);
  if (stage === "reference") {
    await submitStage(
      context,
      candidate,
      stage,
      () =>
        context.generator.submitReference({
          prompt: candidate.candidate.prompt,
          negativePrompt: candidate.candidate.negativePrompt,
          seed: candidate.candidate.seed,
        }),
      helpers,
      true,
    );
    return;
  }
  if (stage === "multiview") {
    const reference = await requireSuccessfulTask(
      context,
      candidateId,
      "reference",
    );
    const result = await context.generator.getTask(reference.externalTaskId);
    const url = requireOutput(
      result.outputs.referenceImageUrl,
      "reference image",
    );
    await submitStage(
      context,
      candidate,
      stage,
      () =>
        context.generator.submitMultiview({
          referenceTaskId: reference.externalTaskId,
          referenceImageUrl: url,
        }),
      helpers,
      true,
    );
    return;
  }
  if (stage === "rigcheck" || stage === "rig") {
    const model = await requireSuccessfulTask(context, candidateId, "model");
    await submitStage(
      context,
      candidate,
      stage,
      () =>
        stage === "rigcheck"
          ? context.generator.submitRigCheck({
              originalModelTaskId: model.externalTaskId,
            })
          : context.generator.submitRig({
              originalModelTaskId: model.externalTaskId,
              rigType: "avian",
            }),
      helpers,
      true,
    );
    return;
  }
  const multiview = await requireSuccessfulTask(
    context,
    candidateId,
    "multiview",
  );
  await submitStage(
    context,
    candidate,
    stage,
    () =>
      context.generator.submitModel({
        multiviewTaskId: multiview.externalTaskId,
        seed: candidate.candidate.seed,
        faceLimit: 7_000,
      }),
    helpers,
    true,
  );
}

async function submitStage(
  context: WorkerContext & { generator: ModelGenerator },
  candidate: CandidateContext,
  stage: GenerationStage,
  submit: () => Promise<ProviderSubmission>,
  helpers: WorkerHelpers,
  allowRetry: boolean,
): Promise<void> {
  const retryAuthorization = retryAuthorizationForStage(
    candidate.candidate.validationReport,
    stage,
  );
  const fingerprintSource = `${candidate.candidate.id}:${stage}:${candidate.candidate.seed}:${candidate.candidate.prompt}`;
  const fingerprint = createHash("sha256")
    .update(
      retryAuthorization
        ? `${fingerprintSource}:retry:${retryAuthorization.id}`
        : fingerprintSource,
    )
    .digest("hex");
  const intent = await context.repository.beginSubmissionIntent({
    candidateId: candidate.candidate.id,
    stage,
    requestFingerprint: fingerprint,
    allowRetry: allowRetry || retryAuthorization !== undefined,
  });
  if (!intent.created) {
    if (intent.status === "submitted") {
      const existing = await context.repository.getLatestProviderTask(
        candidate.candidate.id,
        stage,
      );
      if (existing) {
        await schedulePoll(existing, candidate.candidate.id, helpers, 1_000);
        return;
      }
    }
    if (intent.status === "failed") {
      await context.repository.closeCreditReservation(
        candidate.candidate.id,
        "settled",
      );
    }
    await moveToReview(
      context,
      candidate,
      `Submission ${stage}/${intent.attempt} is ${intent.status}; refusing an automatic duplicate charge.`,
      helpers,
    );
    return;
  }

  let submission: ProviderSubmission;
  try {
    submission = await submit();
  } catch (error) {
    // Only the provider adapter can prove that a rejected request never
    // reached paid execution. Unknown exceptions remain ambiguous so their
    // reservation cannot later auto-expire.
    const failureStatus = classifySubmissionFailure(error);
    await context.repository.markSubmissionIntent(
      intent.id,
      failureStatus,
      error instanceof Error ? error.message : "Provider submission failed.",
    );
    if (failureStatus === "failed") {
      await context.repository.closeCreditReservation(
        candidate.candidate.id,
        "settled",
      );
    }
    await moveToReview(
      context,
      candidate,
      failureStatus === "ambiguous"
        ? `Provider ${stage} submission had an ambiguous outcome; manual inspection is required to avoid duplicate spend.`
        : `Provider ${stage} submission failed before a task id was returned.`,
      helpers,
    );
    return;
  }
  const task = await context.repository.completeProviderSubmission(intent.id, {
    candidateId: candidate.candidate.id,
    stage,
    provider: submission.provider,
    externalTaskId: submission.taskId,
    requestHash: submission.requestHash,
    modelVersion: submission.modelVersion,
    sanitizedInput: submission.sanitizedInput,
  });
  await schedulePoll(task, candidate.candidate.id, helpers, 5_000);
}

async function downloadOutput(
  context: WorkerContext & { generator: ModelGenerator },
  providerTask: ProviderTaskRecord,
  url: string,
  select: (outputs: ProviderOutputs) => string | undefined,
): Promise<DownloadedAsset> {
  if (context.generator.readFixtureAsset && url.startsWith("mock://")) {
    const fixture = await context.generator.readFixtureAsset(url);
    if (fixture.data.byteLength > context.config.downloadMaxBytes)
      throw new Error("Mock asset exceeds the byte limit.");
    return { ...fixture, sourceUrl: url, attempts: 1 };
  }
  return downloadEphemeralAsset({
    url,
    allowedHosts: context.config.assetDownloadHosts,
    maxBytes: context.config.downloadMaxBytes,
    timeoutMs: context.config.downloadTimeoutMs,
    refreshUrl: async () => {
      const refreshed = await context.generator!.getTask(
        providerTask.externalTaskId,
      );
      return requireOutput(
        select(refreshed.outputs),
        "refreshed provider output",
      );
    },
  });
}

async function storeQuarantined(
  context: WorkerContext,
  candidateId: string,
  role: string,
  filename: string,
  kind: string,
  downloaded: DownloadedAsset,
): Promise<void> {
  const stored = await context.storage.put(downloaded.data, {
    namespace: "quarantine",
    filename,
    mediaType: downloaded.mediaType,
    kind,
  });
  await context.repository.recordAsset({
    ...stored,
    metadata: { downloadAttempts: downloaded.attempts },
  });
  await context.repository.attachAsset({
    candidateId,
    namespace: stored.namespace,
    sha256: stored.sha256,
    role,
  });
}

async function requireCandidate(
  context: WorkerContext,
  candidateId: string,
): Promise<CandidateContext> {
  const candidate = await context.repository.getCandidateContext(candidateId);
  if (!candidate) throw new Error(`Candidate ${candidateId} was not found.`);
  return candidate;
}

async function requireSuccessfulTask(
  context: WorkerContext,
  candidateId: string,
  stage: GenerationStage,
): Promise<ProviderTaskRecord> {
  const task = await context.repository.getLatestProviderTask(
    candidateId,
    stage,
  );
  if (!task || task.status !== "success")
    throw new Error(`No successful ${stage} provider task is available.`);
  return task;
}

async function schedulePoll(
  task: ProviderTaskRecord,
  candidateId: string,
  helpers: WorkerHelpers,
  delayMs: number,
): Promise<void> {
  await helpers.addJob(
    "poll_provider_task",
    { candidateId, providerTaskId: task.id },
    {
      jobKey: `provider-task:${task.id}:poll`,
      jobKeyMode: "preserve_run_at",
      queueName: `candidate:${candidateId}`,
      maxAttempts: 20,
      runAt: new Date(Date.now() + delayMs),
    },
  );
}

async function ensureStatus(
  context: WorkerContext,
  candidateId: string,
  status: CandidateStatus,
): Promise<void> {
  const current = await context.repository.getCandidateContext(candidateId);
  if (!current) throw new Error(`Candidate ${candidateId} was not found.`);
  if (current.candidate.status !== status) {
    await context.repository.transitionCandidate(candidateId, status, {
      actor: "worker",
    });
  }
}

async function moveToReview(
  context: WorkerContext,
  candidate: CandidateContext,
  reason: string,
  helpers: WorkerHelpers,
): Promise<void> {
  const current = await context.repository.getCandidateContext(
    candidate.candidate.id,
  );
  if (!current) return;
  if (current.candidate.status !== "review_required") {
    await context.repository.transitionCandidate(
      current.candidate.id,
      "review_required",
      { actor: "worker" },
      { rejectionReason: reason },
    );
  }
  await helpers.addJob(
    "finalize_generation_run",
    { runId: current.run.id },
    {
      jobKey: `run:${current.run.id}:finalize`,
      jobKeyMode: "preserve_run_at",
      queueName: `run:${current.run.id}`,
      maxAttempts: 5,
    },
  );
}

function requireOutput(value: string | undefined, name: string): string {
  return requireString(value, name, 4_096);
}

function requireStage(value: unknown): GenerationStage {
  if (
    value !== "reference" &&
    value !== "multiview" &&
    value !== "model" &&
    value !== "rigcheck" &&
    value !== "rig"
  )
    throw new Error("Invalid generation stage.");
  return value;
}

function summarizeOutputs(outputs: ProviderOutputs): Record<string, unknown> {
  return {
    referenceImage: Boolean(outputs.referenceImageUrl),
    multiviewViews: outputs.multiview ? Object.keys(outputs.multiview) : [],
    model: Boolean(outputs.modelUrl),
    baseModel: Boolean(outputs.baseModelUrl),
    pbrModel: Boolean(outputs.pbrModelUrl),
    riggedModel: Boolean(outputs.riggedModelUrl),
    preview: Boolean(outputs.previewUrl),
    riggable: outputs.riggable,
    rigType: outputs.rigType,
  };
}

export function classifySubmissionFailure(
  error: unknown,
): "ambiguous" | "failed" {
  return error instanceof ProviderApiError && !error.submissionMayHaveSucceeded
    ? "failed"
    : "ambiguous";
}

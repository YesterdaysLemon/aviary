import type { WorkerContext } from "../context.js";
import {
  requireObjectPayload,
  requireUuid,
  type ContextTask,
} from "./types.js";

const ACTIVE_STATUSES = new Set([
  "queued",
  "reference_pending",
  "multiview_pending",
  "model_pending",
  "downloading",
  "quarantined",
  "validating",
  "optimizing",
  "rigcheck_pending",
  "rigging_pending",
  "rigged_validating",
]);

export function createFinalizeRunTask(context: WorkerContext): ContextTask {
  return async (rawPayload, helpers) => {
    const payload = requireObjectPayload(rawPayload);
    const runId = requireUuid(payload.runId, "runId");
    const run = await context.repository.getRun(runId);
    if (!run || run.status === "published" || run.status === "cancelled")
      return;
    const candidates = await context.repository.listRunCandidates(runId);
    if (
      candidates.length < run.candidatesExpected ||
      candidates.some((candidate) => ACTIVE_STATUSES.has(candidate.status))
    ) {
      for (const candidate of candidates.filter(
        (item) => item.status === "rigcheck_pending",
      )) {
        await helpers.addJob(
          "rig_selected_candidate",
          { candidateId: candidate.id },
          {
            jobKey: `candidate:${candidate.id}:rigcheck`,
            jobKeyMode: "preserve_run_at",
            queueName: `candidate:${candidate.id}`,
            maxAttempts: 5,
          },
        );
      }
      await helpers.addJob(
        "finalize_generation_run",
        { runId },
        {
          jobKey: `run:${runId}:finalize`,
          jobKeyMode: "preserve_run_at",
          queueName: `run:${runId}`,
          maxAttempts: 10,
          runAt: new Date(Date.now() + 30_000),
        },
      );
      return;
    }
    const alreadyPublished = candidates
      .filter((candidate) => candidate.status === "published")
      .sort((left, right) => left.ordinal - right.ordinal);
    if (alreadyPublished.length > 0) {
      for (const candidate of alreadyPublished) {
        await context.repository.closeCreditReservation(
          candidate.id,
          "settled",
        );
      }
      for (const candidate of candidates.filter(
        (item) => item.status === "approved",
      )) {
        await context.repository.rejectCandidate(
          candidate.id,
          `Candidate ${alreadyPublished[0]!.ordinal} was already durably published.`,
          { actor: "worker" },
        );
      }
      await markRunPublished(context, runId);
      helpers.logger.info(
        `Recovered generation run ${runId} after its winning candidate was already published.`,
      );
      return;
    }
    const approved = candidates
      .filter((candidate) => candidate.status === "approved")
      .sort((left, right) => {
        const score = (right.technicalScore ?? 0) - (left.technicalScore ?? 0);
        return score !== 0 ? score : left.ordinal - right.ordinal;
      });
    const winner = approved[0];
    if (!winner) {
      // Each definitive candidate terminal path closes its own reservation.
      // Any reservation still active here is deliberately held because the
      // provider outcome was ambiguous or its billing circuit is open.
      if (run.status !== "review_required") {
        await context.repository.transitionRun(runId, "review_required", {
          actor: "worker",
        });
      }
      helpers.logger.warn(
        `Generation run ${runId} has no admissible candidate; the last-good catalog is unchanged.`,
      );
      return;
    }

    const rigging = winner.validationReport.rigging as
      | {
          passed?: boolean;
          rigType?: string;
          skins?: number;
          bones?: number;
        }
      | undefined;
    if (
      rigging?.passed !== true ||
      rigging.rigType !== "avian" ||
      Number(rigging.skins ?? 0) < 1 ||
      Number(rigging.bones ?? 0) < 1
    ) {
      for (const candidate of approved.slice(1)) {
        await context.repository.rejectCandidate(
          candidate.id,
          `Candidate ${winner.ordinal} received the higher static admission score.`,
          { actor: "worker" },
        );
      }
      await context.repository.transitionCandidate(
        winner.id,
        "rigcheck_pending",
        { actor: "worker" },
      );
      await helpers.addJob(
        "rig_selected_candidate",
        { candidateId: winner.id },
        {
          jobKey: `candidate:${winner.id}:rigcheck`,
          jobKeyMode: "preserve_run_at",
          queueName: `candidate:${winner.id}`,
          maxAttempts: 5,
        },
      );
      helpers.logger.info(
        `Selected candidate ${winner.id}; queued the free avian rig check before any 25-credit rig request.`,
      );
      return;
    }

    await context.repository.publishCandidate(
      winner.id,
      { actor: "worker" },
      `Automatic selection from ${candidates.length} weekly candidates`,
    );
    await context.repository.closeCreditReservation(winner.id, "settled");
    for (const candidate of approved.slice(1)) {
      await context.repository.rejectCandidate(
        candidate.id,
        `Candidate ${winner.ordinal} received the higher admission score and completed avian rig validation.`,
        { actor: "worker" },
      );
    }
    await markRunPublished(context, runId);
    helpers.logger.info(
      `Published candidate ${winner.id} from generation run ${runId}.`,
    );
  };
}

async function markRunPublished(
  context: WorkerContext,
  runId: string,
): Promise<void> {
  const latestRun = await context.repository.getRun(runId);
  if (!latestRun || latestRun.status === "published") return;
  if (
    latestRun.status !== "running" &&
    latestRun.status !== "review_required"
  ) {
    await context.repository.transitionRun(runId, "running", {
      actor: "worker",
    });
  }
  await context.repository.transitionRun(runId, "published", {
    actor: "worker",
  });
}

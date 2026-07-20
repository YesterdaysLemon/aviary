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
    const approved = candidates
      .filter((candidate) => candidate.status === "approved")
      .sort((left, right) => {
        const score = (right.technicalScore ?? 0) - (left.technicalScore ?? 0);
        return score !== 0 ? score : left.ordinal - right.ordinal;
      });
    const winner = approved[0];
    if (!winner) {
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

    await context.repository.publishCandidate(
      winner.id,
      { actor: "worker" },
      `Automatic selection from ${candidates.length} weekly candidates`,
    );
    await context.repository.closeCreditReservation(winner.id, "settled");
    for (const candidate of approved.slice(1)) {
      await context.repository.rejectCandidate(
        candidate.id,
        `Candidate ${winner.ordinal} received the higher admission score.`,
        { actor: "worker" },
      );
    }
    const latestRun = await context.repository.getRun(runId);
    if (latestRun && latestRun.status !== "running") {
      await context.repository.transitionRun(runId, "running", {
        actor: "worker",
      });
    }
    await context.repository.transitionRun(runId, "published", {
      actor: "worker",
    });
    helpers.logger.info(
      `Published candidate ${winner.id} from generation run ${runId}.`,
    );
  };
}

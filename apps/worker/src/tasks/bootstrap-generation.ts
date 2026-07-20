import type { WorkerContext } from "../context.js";
import {
  generationAvailable,
  requireObjectPayload,
  type ContextTask,
} from "./types.js";

export function createBootstrapGenerationTask(
  context: WorkerContext,
): ContextTask {
  return async (rawPayload, helpers) => {
    if (!generationAvailable(context, helpers)) return;
    const payload = requireObjectPayload(rawPayload);
    const count = Number(payload.speciesCount);
    if (!Number.isInteger(count) || count < 1 || count > 3) {
      throw new Error("Bootstrap speciesCount must be between 1 and 3.");
    }
    const nonce = typeof payload.nonce === "string" ? payload.nonce : "initial";
    const requestedAt =
      typeof payload.requestedAt === "string"
        ? payload.requestedAt
        : new Date().toISOString();
    for (let index = 0; index < count; index += 1) {
      await helpers.addJob(
        "weekly_generation",
        {
          source: "admin",
          requestedAt,
          nonce: `bootstrap:${nonce}:${index + 1}`,
          requestId: payload.requestId,
        },
        {
          jobKey: `bootstrap:${nonce}:species:${index + 1}`,
          jobKeyMode: "preserve_run_at",
          queueName: "generation",
          maxAttempts: 5,
          runAt: new Date(Date.now() + index * 2_000),
        },
      );
    }
    helpers.logger.info(
      `Queued ${count} distinct bootstrap species runs (maximum ${count * 180} reserved credits).`,
    );
  };
}

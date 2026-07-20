import { createHash } from "node:crypto";
import { SpeciesQueueExhaustedError } from "@canopy/db";
import { createBirdPrompt, isoWeekKey } from "@canopy/domain";
import type { WorkerContext } from "../context.js";
import {
  generationAvailable,
  requireObjectPayload,
  type ContextTask,
} from "./types.js";

export function createWeeklyGenerationTask(
  context: WorkerContext,
): ContextTask {
  return async (rawPayload, helpers) => {
    if (!generationAvailable(context, helpers)) return;
    const payload = requireObjectPayload(rawPayload);
    const cron =
      payload._cron && typeof payload._cron === "object"
        ? (payload._cron as Record<string, unknown>)
        : undefined;
    const scheduledFor =
      safeDate(cron?.ts ?? payload.requestedAt) ?? new Date();
    const source =
      payload.source === "admin" ? "admin" : cron ? "cron" : "manual";
    const nonce = typeof payload.nonce === "string" ? payload.nonce : undefined;
    const idempotencyKey =
      source === "cron"
        ? `weekly:${isoWeekKey(scheduledFor)}`
        : `manual:${nonce ?? createHash("sha256").update(scheduledFor.toISOString()).digest("hex").slice(0, 20)}`;
    const preferredSpeciesId =
      typeof payload.preferredSpeciesId === "string"
        ? payload.preferredSpeciesId
        : undefined;

    let recentCodes: string[] = [];
    if (!preferredSpeciesId) {
      try {
        recentCodes = (
          await context.discovery.recentSpecies(context.config.ebirdRegion)
        ).map((observation) => observation.speciesCode);
      } catch (error) {
        helpers.logger.warn(
          `Optional eBird discovery failed; using deterministic curated queue: ${
            error instanceof Error ? error.message : "unknown error"
          }`,
        );
      }
    }

    let generationRun;
    try {
      generationRun = await context.repository.createGenerationRun({
        idempotencyKey,
        scheduledFor,
        requestedBy: source,
        preferredSpeciesId,
        preferredSpeciesCodes: recentCodes,
        candidatesExpected: 2,
        autoPublish: true,
        metadata: {
          source,
          requestId:
            typeof payload.requestId === "string"
              ? payload.requestId
              : undefined,
          eBirdRegion: context.config.ebirdRegion,
          eBirdCandidates: recentCodes.length,
        },
      });
    } catch (error) {
      if (!(error instanceof SpeciesQueueExhaustedError)) throw error;
      await context.repository.recordSpeciesQueueExhaustion({
        runKey: idempotencyKey,
        scheduledFor,
        requestedBy: source,
        preferredSpeciesCodes: recentCodes.length,
      });
      helpers.logger.error(
        "OPERATOR ACTION REQUIRED: the automatic species queue is exhausted. Add an enabled curated species in a new migration, apply it, then queue generation again. No provider work was submitted.",
      );
      return;
    }
    const { run, created } = generationRun;
    const species = await context.repository.getSpecies(run.speciesId);
    if (!species)
      throw new Error(`Selected species ${run.speciesId} disappeared.`);

    if (created) {
      await context.repository.transitionRun(run.id, "running", {
        actor: "worker",
      });
      try {
        const wikipedia = await context.wikipedia.summary(
          species.scientificName,
        );
        if (wikipedia) {
          await context.repository.enrichSpecies(species.id, {
            description: wikipedia.extract,
            sourceMetadata: {
              wikipedia: {
                title: wikipedia.title,
                pageUrl: wikipedia.pageUrl,
                imageUrl: wikipedia.imageUrl,
                fetchedAt: new Date().toISOString(),
              },
            },
          });
        }
      } catch (error) {
        helpers.logger.warn(
          `Optional Wikipedia enrichment failed: ${error instanceof Error ? error.message : "unknown error"}`,
        );
      }
    }

    for (const ordinal of [1, 2] as const) {
      const prompt = createBirdPrompt(species, ordinal, idempotencyKey);
      const { candidate } = await context.repository.createCandidate({
        runId: run.id,
        speciesId: species.id,
        ordinal,
        seed: prompt.seed,
        prompt: prompt.prompt,
        promptSummary: prompt.promptSummary,
        negativePrompt: prompt.negativePrompt,
        provider: context.generator.name,
        modelVersion: context.generator.modelVersion,
      });
      if (candidate.status === "queued") {
        await helpers.addJob(
          "generate_reference",
          { candidateId: candidate.id },
          {
            jobKey: `candidate:${candidate.id}:reference`,
            jobKeyMode: "preserve_run_at",
            queueName: `candidate:${candidate.id}`,
            maxAttempts: 5,
          },
        );
      }
    }
    helpers.logger.info(
      `${created ? "Created" : "Resumed"} generation run ${run.id} for ${species.commonName}.`,
    );
  };
}

function safeDate(value: unknown): Date | undefined {
  if (typeof value !== "string") return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

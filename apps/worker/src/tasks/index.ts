import type { TaskList } from "graphile-worker";
import type { WorkerContext } from "../context.js";
import { createBootstrapGenerationTask } from "./bootstrap-generation.js";
import { createFinalizeRunTask } from "./finalize-run.js";
import {
  createGenerateReferenceTask,
  createPollProviderTask,
} from "./provider-pipeline.js";
import { createValidateCandidateTask } from "./validate-candidate.js";
import { createWeeklyGenerationTask } from "./weekly-generation.js";

export function createTaskList(context: WorkerContext): TaskList {
  return {
    weekly_generation: createWeeklyGenerationTask(context),
    bootstrap_generation: createBootstrapGenerationTask(context),
    generate_reference: createGenerateReferenceTask(context),
    poll_provider_task: createPollProviderTask(context),
    validate_candidate: createValidateCandidateTask(context),
    finalize_generation_run: createFinalizeRunTask(context),
  };
}

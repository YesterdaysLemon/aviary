import type { TaskList } from "graphile-worker";
import type { WorkerContext } from "../context.js";
import { createBootstrapGenerationTask } from "./bootstrap-generation.js";
import { createFinalizeRunTask } from "./finalize-run.js";
import {
  createGenerateReferenceTask,
  createPollProviderTask,
  createRigSelectedCandidateTask,
} from "./provider-pipeline.js";
import { createValidateCandidateTask } from "./validate-candidate.js";
import { createValidateRiggedCandidateTask } from "./validate-rigged-candidate.js";
import { createWeeklyGenerationTask } from "./weekly-generation.js";

export function createTaskList(context: WorkerContext): TaskList {
  return {
    weekly_generation: createWeeklyGenerationTask(context),
    bootstrap_generation: createBootstrapGenerationTask(context),
    generate_reference: createGenerateReferenceTask(context),
    rig_selected_candidate: createRigSelectedCandidateTask(context),
    poll_provider_task: createPollProviderTask(context),
    validate_candidate: createValidateCandidateTask(context),
    validate_rigged_candidate: createValidateRiggedCandidateTask(context),
    finalize_generation_run: createFinalizeRunTask(context),
  };
}

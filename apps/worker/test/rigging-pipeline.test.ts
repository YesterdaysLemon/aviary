import assert from "node:assert/strict";
import test from "node:test";
import type { CandidateContext, ProviderTaskRecord } from "@canopy/db";
import type { WorkerContext } from "../src/context.js";
import {
  createPollProviderTask,
  createRigSelectedCandidateTask,
} from "../src/tasks/provider-pipeline.js";
import {
  createValidateRiggedCandidateTask,
  evaluateRigAdmission,
} from "../src/tasks/validate-rigged-candidate.js";
import type { WorkerHelpers } from "../src/tasks/types.js";

const candidateId = "10000000-0000-4000-8000-000000000001";
const runId = "20000000-0000-4000-8000-000000000001";
const providerTaskId = "30000000-0000-4000-8000-000000000001";
const intentId = "40000000-0000-4000-8000-000000000001";

function candidateContext(
  status: CandidateContext["candidate"]["status"],
  validationReport: Record<string, unknown> = {},
) {
  return {
    run: {
      id: runId,
      idempotencyKey: "fixture",
      scheduledFor: new Date(),
      status: "running",
      speciesId: "50000000-0000-4000-8000-000000000001",
      requestedBy: "test",
      candidatesExpected: 2,
      autoPublish: true,
      metadata: {},
      createdAt: new Date(),
    },
    candidate: {
      id: candidateId,
      runId,
      speciesId: "50000000-0000-4000-8000-000000000001",
      ordinal: 1,
      status,
      seed: 42,
      prompt: "avian fixture",
      promptSummary: "fixture",
      negativePrompt: "",
      provider: "mock",
      modelVersion: "fixture-v1",
      validationReport,
      createdAt: new Date(),
    },
    species: {
      id: "50000000-0000-4000-8000-000000000001",
      speciesCode: "fixture",
      slug: "fixture",
      commonName: "Fixture Bird",
      scientificName: "Avis fixture",
      regionCodes: [],
      promptHints: [],
      source: "curated",
      personality: "curious",
      displayScale: 1,
    },
    reservationId: "60000000-0000-4000-8000-000000000001",
  } satisfies CandidateContext;
}

function task(
  stage: ProviderTaskRecord["stage"],
  status: ProviderTaskRecord["status"],
): ProviderTaskRecord {
  return {
    id: providerTaskId,
    candidateId,
    stage,
    attempt: 1,
    provider: "mock",
    externalTaskId: `mock-${stage}-task`,
    status,
    requestHash: "a".repeat(64),
    modelVersion: "fixture-v1",
    sanitizedInput: {},
    sanitizedOutput: {},
    consumedCredits: 0,
    submittedAt: new Date(),
  };
}

function workerHelpers(jobs: Array<{ name: string; payload: unknown }>) {
  return {
    logger: { info() {}, warn() {}, error() {} },
    async addJob(name: string, payload: unknown) {
      jobs.push({ name, payload });
    },
  } as unknown as WorkerHelpers;
}

test("winner rig-check submission is intent-backed and polls the durable task", async () => {
  const jobs: Array<{ name: string; payload: unknown }> = [];
  const submittedInputs: unknown[] = [];
  const completed: unknown[] = [];
  const modelTask = {
    ...task("model", "success"),
    externalTaskId: "mock-model-task",
  };
  const context = {
    config: { generationEnabled: true },
    generator: {
      name: "mock",
      modelVersion: "fixture-v1",
      pipelineCredits: 90,
      async submitRigCheck(input: unknown) {
        submittedInputs.push(input);
        return {
          provider: "mock",
          taskId: "mock-rigcheck-task",
          stage: "rigcheck",
          modelVersion: "fixture-rig-v1",
          estimatedCredits: 0,
          requestHash: "b".repeat(64),
          sanitizedInput: { originalModelTaskId: "mock-model-task" },
        };
      },
    },
    repository: {
      async getCandidateContext() {
        return candidateContext("rigcheck_pending");
      },
      async getLatestProviderTask(
        _id: string,
        stage: ProviderTaskRecord["stage"],
      ) {
        return stage === "model" ? modelTask : undefined;
      },
      async beginSubmissionIntent() {
        return {
          id: intentId,
          attempt: 1,
          status: "preparing",
          created: true,
        };
      },
      async completeProviderSubmission(_id: string, input: unknown) {
        completed.push(input);
        return {
          ...task("rigcheck", "queued"),
          externalTaskId: "mock-rigcheck-task",
        };
      },
    },
  } as unknown as WorkerContext;

  await createRigSelectedCandidateTask(context)(
    { candidateId },
    workerHelpers(jobs),
  );

  assert.deepEqual(submittedInputs, [
    { originalModelTaskId: "mock-model-task" },
  ]);
  assert.equal(completed.length, 1);
  assert.equal((completed[0] as { stage: string }).stage, "rigcheck");
  assert.deepEqual(jobs, [
    {
      name: "poll_provider_task",
      payload: { candidateId, providerTaskId },
    },
  ]);
});

test("a negative free avian rig check moves to review without a paid rig", async () => {
  const jobs: Array<{ name: string; payload: unknown }> = [];
  const transitions: string[] = [];
  const closedReservations: Array<{ id: string; status: string }> = [];
  let rigSubmissions = 0;
  const rigcheckTask = task("rigcheck", "running");
  const context = {
    config: { generationEnabled: true },
    generator: {
      name: "mock",
      modelVersion: "fixture-v1",
      pipelineCredits: 90,
      async getTask() {
        return {
          provider: "mock",
          taskId: rigcheckTask.externalTaskId,
          status: "success",
          progress: 100,
          consumedCredits: 0,
          outputs: { riggable: false, rigType: "quadruped" },
        };
      },
      async submitRig() {
        rigSubmissions += 1;
        throw new Error("paid rig must not be submitted");
      },
    },
    repository: {
      async getProviderTask() {
        return rigcheckTask;
      },
      async updateProviderTask() {
        return { ...rigcheckTask, status: "success" };
      },
      async getCandidateContext() {
        return candidateContext("rigcheck_pending");
      },
      async settleProviderCredits() {
        return false;
      },
      async transitionCandidate(_id: string, status: string) {
        transitions.push(status);
      },
      async closeCreditReservation(id: string, status: string) {
        closedReservations.push({ id, status });
      },
    },
  } as unknown as WorkerContext;

  await createPollProviderTask(context)(
    { candidateId, providerTaskId },
    workerHelpers(jobs),
  );

  assert.equal(rigSubmissions, 0);
  assert.deepEqual(transitions, ["review_required"]);
  assert.deepEqual(closedReservations, [
    { id: candidateId, status: "settled" },
  ]);
  assert.deepEqual(jobs, [
    { name: "finalize_generation_run", payload: { runId } },
  ]);
});

test("a definitive terminal provider failure settles the remaining reservation", async () => {
  const jobs: Array<{ name: string; payload: unknown }> = [];
  const transitions: string[] = [];
  const closedReservations: Array<{ id: string; status: string }> = [];
  const rigTask = task("rig", "running");
  const context = {
    config: { generationEnabled: true },
    generator: {
      async getTask() {
        return {
          provider: "mock",
          taskId: rigTask.externalTaskId,
          status: "failed",
          progress: 100,
          consumedCredits: 25,
          outputs: {},
          error: { message: "Fixture provider rejection" },
        };
      },
    },
    repository: {
      async getProviderTask() {
        return rigTask;
      },
      async updateProviderTask() {
        return { ...rigTask, status: "failed", consumedCredits: 25 };
      },
      async getCandidateContext() {
        return candidateContext("rigging_pending");
      },
      async settleProviderCredits() {
        return false;
      },
      async closeCreditReservation(id: string, status: string) {
        closedReservations.push({ id, status });
      },
      async transitionCandidate(_id: string, status: string) {
        transitions.push(status);
      },
    },
  } as unknown as WorkerContext;

  await createPollProviderTask(context)(
    { candidateId, providerTaskId },
    workerHelpers(jobs),
  );

  assert.deepEqual(closedReservations, [
    { id: candidateId, status: "settled" },
  ]);
  assert.deepEqual(transitions, ["review_required"]);
  assert.deepEqual(jobs, [
    { name: "finalize_generation_run", payload: { runId } },
  ]);
});

test("a riggable bird is submitted with explicit avian type even when the check recommends another skeleton", async () => {
  const jobs: Array<{ name: string; payload: unknown }> = [];
  const rigInputs: unknown[] = [];
  const transitions: string[] = [];
  const rigcheckTask = task("rigcheck", "running");
  const modelTask = {
    ...task("model", "success"),
    externalTaskId: "mock-model-task",
  };
  const context = {
    config: { generationEnabled: true },
    generator: {
      name: "mock",
      modelVersion: "fixture-v1",
      pipelineCredits: 90,
      async getTask() {
        return {
          provider: "mock",
          taskId: rigcheckTask.externalTaskId,
          status: "success",
          progress: 100,
          consumedCredits: 0,
          outputs: { riggable: true, rigType: "quadruped" },
        };
      },
      async submitRig(input: unknown) {
        rigInputs.push(input);
        return {
          provider: "mock",
          taskId: "mock-rig-task",
          stage: "rig",
          modelVersion: "fixture-rig-v1",
          estimatedCredits: 25,
          requestHash: "c".repeat(64),
          sanitizedInput: input as Record<string, unknown>,
        };
      },
    },
    repository: {
      async getProviderTask() {
        return rigcheckTask;
      },
      async updateProviderTask() {
        return { ...rigcheckTask, status: "success" };
      },
      async getCandidateContext() {
        return candidateContext("rigcheck_pending");
      },
      async settleProviderCredits() {
        return false;
      },
      async transitionCandidate(_id: string, status: string) {
        transitions.push(status);
      },
      async getLatestProviderTask(
        _id: string,
        stage: ProviderTaskRecord["stage"],
      ) {
        return stage === "model" ? modelTask : undefined;
      },
      async beginSubmissionIntent() {
        return {
          id: intentId,
          attempt: 1,
          status: "preparing",
          created: true,
        };
      },
      async completeProviderSubmission() {
        return {
          ...task("rig", "queued"),
          externalTaskId: "mock-rig-task",
        };
      },
    },
  } as unknown as WorkerContext;

  await createPollProviderTask(context)(
    { candidateId, providerTaskId },
    workerHelpers(jobs),
  );

  assert.deepEqual(transitions, ["rigging_pending"]);
  assert.deepEqual(rigInputs, [
    { originalModelTaskId: "mock-model-task", rigType: "avian" },
  ]);
  assert.equal(jobs.at(-1)?.name, "poll_provider_task");
});

test("an authorized model retry creates fresh downstream rig-check and rig intents", async () => {
  const jobs: Array<{ name: string; payload: unknown }> = [];
  const intentInputs: Array<{
    stage: string;
    allowRetry: boolean;
    requestFingerprint: string;
  }> = [];
  const retryReport = {
    retryAuthorization: {
      id: "70000000-0000-4000-8000-000000000001",
      fromStage: "model",
    },
  };
  const modelTask = {
    ...task("model", "success"),
    externalTaskId: "mock-model-retry-task",
  };
  const rigcheckTask = {
    ...task("rigcheck", "running"),
    externalTaskId: "mock-rigcheck-retry-task",
  };
  let status: CandidateContext["candidate"]["status"] = "rigcheck_pending";
  const context = {
    config: { generationEnabled: true },
    generator: {
      name: "mock",
      modelVersion: "fixture-v1",
      pipelineCredits: 90,
      async submitRigCheck() {
        return {
          provider: "mock",
          taskId: rigcheckTask.externalTaskId,
          stage: "rigcheck",
          modelVersion: "fixture-rig-v1",
          estimatedCredits: 0,
          requestHash: "d".repeat(64),
          sanitizedInput: {},
        };
      },
      async getTask() {
        return {
          provider: "mock",
          taskId: rigcheckTask.externalTaskId,
          status: "success",
          progress: 100,
          consumedCredits: 0,
          outputs: { riggable: true, rigType: "avian" },
        };
      },
      async submitRig() {
        return {
          provider: "mock",
          taskId: "mock-rig-retry-task",
          stage: "rig",
          modelVersion: "fixture-rig-v1",
          estimatedCredits: 25,
          requestHash: "e".repeat(64),
          sanitizedInput: {},
        };
      },
    },
    repository: {
      async getCandidateContext() {
        return candidateContext(status, retryReport);
      },
      async getLatestProviderTask(
        _id: string,
        stage: ProviderTaskRecord["stage"],
      ) {
        return stage === "model" ? modelTask : undefined;
      },
      async getProviderTask() {
        return rigcheckTask;
      },
      async updateProviderTask() {
        return { ...rigcheckTask, status: "success" };
      },
      async settleProviderCredits() {
        return false;
      },
      async transitionCandidate(_id: string, nextStatus: typeof status) {
        status = nextStatus;
      },
      async beginSubmissionIntent(input: (typeof intentInputs)[number]) {
        intentInputs.push(input);
        return {
          id: intentId,
          attempt: 2,
          status: "preparing",
          created: true,
        };
      },
      async completeProviderSubmission(
        _id: string,
        input: { stage: ProviderTaskRecord["stage"] },
      ) {
        return input.stage === "rigcheck"
          ? rigcheckTask
          : {
              ...task("rig", "queued"),
              externalTaskId: "mock-rig-retry-task",
            };
      },
    },
  } as unknown as WorkerContext;

  await createRigSelectedCandidateTask(context)(
    { candidateId },
    workerHelpers(jobs),
  );
  await createPollProviderTask(context)(
    { candidateId, providerTaskId },
    workerHelpers(jobs),
  );

  assert.deepEqual(
    intentInputs.map(({ stage, allowRetry }) => ({ stage, allowRetry })),
    [
      { stage: "rigcheck", allowRetry: true },
      { stage: "rig", allowRetry: true },
    ],
  );
  assert.notEqual(
    intentInputs[0]!.requestFingerprint,
    intentInputs[1]!.requestFingerprint,
  );
});

test("an ambiguous submission intent blocks retry without releasing its reservation", async () => {
  const jobs: Array<{ name: string; payload: unknown }> = [];
  const transitions: Array<{ status: string; reason?: string }> = [];
  const closedReservations: Array<{ id: string; status: string }> = [];
  const submissionIntents: unknown[] = [];
  let referenceSubmissions = 0;
  const context = {
    config: { generationEnabled: true },
    generator: {
      name: "mock",
      modelVersion: "fixture-v1",
      pipelineCredits: 90,
      async submitReference() {
        referenceSubmissions += 1;
        throw new Error("an ambiguous retry must not reach the provider");
      },
    },
    repository: {
      async getCandidateContext() {
        return candidateContext("reference_pending");
      },
      async beginSubmissionIntent(input: unknown) {
        submissionIntents.push(input);
        return {
          id: intentId,
          attempt: 1,
          status: "ambiguous",
          created: false,
        };
      },
      async closeCreditReservation(id: string, status: string) {
        closedReservations.push({ id, status });
      },
      async transitionCandidate(
        _id: string,
        status: string,
        _actor: unknown,
        patch?: { rejectionReason?: string },
      ) {
        transitions.push({ status, reason: patch?.rejectionReason });
      },
    },
  } as unknown as WorkerContext;

  await createPollProviderTask(context)(
    { candidateId, stage: "reference", resubmit: true },
    workerHelpers(jobs),
  );

  assert.equal(referenceSubmissions, 0);
  assert.deepEqual(closedReservations, []);
  assert.equal(submissionIntents.length, 1);
  assert.equal(
    (submissionIntents[0] as { allowRetry: boolean }).allowRetry,
    true,
  );
  assert.deepEqual(transitions, [
    {
      status: "review_required",
      reason:
        "Submission reference/1 is ambiguous; refusing an automatic duplicate charge.",
    },
  ]);
  assert.deepEqual(jobs, [
    { name: "finalize_generation_run", payload: { runId } },
  ]);
});

test("a retried rig validator restores finalization after a terminal transition", async () => {
  for (const status of ["approved", "review_required"] as const) {
    const jobs: Array<{ name: string; payload: unknown }> = [];
    const closedReservations: string[] = [];
    const context = {
      repository: {
        async getCandidateContext() {
          return candidateContext(status);
        },
        async closeCreditReservation(id: string) {
          closedReservations.push(id);
        },
      },
    } as unknown as WorkerContext;

    await createValidateRiggedCandidateTask(context)(
      { candidateId },
      workerHelpers(jobs),
    );

    assert.deepEqual(jobs, [
      { name: "finalize_generation_run", payload: { runId } },
    ]);
    assert.deepEqual(
      closedReservations,
      status === "review_required" ? [candidateId] : [],
    );
  }
});

test("a structurally sound rig with nonsemantic joint names is cached for curator mapping", () => {
  assert.deepEqual(
    evaluateRigAdmission({
      structuralPassed: true,
      semanticChannelsReady: false,
      unnamedJoints: 0,
      duplicateJointNames: [],
      runtimeJointNameCollisions: [],
    }),
    {
      runtimeJointNamesPassed: true,
      runtimeChannelsPassed: false,
      structuralCachePassed: true,
      machineAdmissionPassed: false,
    },
  );

  assert.equal(
    evaluateRigAdmission({
      structuralPassed: true,
      semanticChannelsReady: false,
      unnamedJoints: 1,
      duplicateJointNames: [],
      runtimeJointNameCollisions: [],
    }).structuralCachePassed,
    false,
  );
});

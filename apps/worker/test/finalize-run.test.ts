import assert from "node:assert/strict";
import test from "node:test";
import type { WorkerContext } from "../src/context.js";
import { createFinalizeRunTask } from "../src/tasks/finalize-run.js";
import type { WorkerHelpers } from "../src/tasks/types.js";

const runId = "10000000-0000-4000-8000-000000000001";
const winnerId = "20000000-0000-4000-8000-000000000001";
const runnerUpId = "20000000-0000-4000-8000-000000000002";

function candidate(id: string, ordinal: number, score: number, rigged = false) {
  return {
    id,
    runId,
    speciesId: "30000000-0000-4000-8000-000000000001",
    ordinal,
    status: "approved" as const,
    seed: ordinal,
    prompt: "fixture",
    promptSummary: "fixture",
    negativePrompt: "",
    provider: "mock",
    modelVersion: "fixture-v1",
    technicalScore: score,
    silhouetteScore: score,
    validationReport: rigged
      ? {
          technicalPassed: true,
          silhouettePassed: true,
          rigging: { passed: true, rigType: "avian", skins: 1, bones: 8 },
        }
      : { technicalPassed: true, silhouettePassed: true },
    createdAt: new Date("2026-07-20T00:00:00.000Z"),
  };
}

function helpers(jobs: Array<{ name: string; payload: unknown }>) {
  return {
    logger: { info() {}, warn() {}, error() {} },
    async addJob(name: string, payload: unknown) {
      jobs.push({ name, payload });
    },
  } as unknown as WorkerHelpers;
}

test("finalizer statically ranks both candidates but rigs only the selected winner", async () => {
  const jobs: Array<{ name: string; payload: unknown }> = [];
  const transitions: Array<[string, string]> = [];
  const rejected: string[] = [];
  let published = 0;
  const context = {
    repository: {
      async getRun() {
        return {
          id: runId,
          status: "running",
          candidatesExpected: 2,
        };
      },
      async listRunCandidates() {
        return [candidate(runnerUpId, 2, 0.82), candidate(winnerId, 1, 0.94)];
      },
      async transitionCandidate(id: string, status: string) {
        transitions.push([id, status]);
      },
      async rejectCandidate(id: string) {
        rejected.push(id);
      },
      async publishCandidate() {
        published += 1;
      },
    },
  } as unknown as WorkerContext;

  await createFinalizeRunTask(context)({ runId }, helpers(jobs));

  assert.deepEqual(transitions, [[winnerId, "rigcheck_pending"]]);
  assert.deepEqual(rejected, [runnerUpId]);
  assert.equal(published, 0);
  assert.deepEqual(jobs, [
    {
      name: "rig_selected_candidate",
      payload: { candidateId: winnerId },
    },
  ]);
});

test("finalizer publishes only after the winner carries validated avian skin data", async () => {
  const jobs: Array<{ name: string; payload: unknown }> = [];
  const publications: string[] = [];
  const closed: Array<[string, string]> = [];
  const runTransitions: string[] = [];
  const context = {
    repository: {
      async getRun() {
        return {
          id: runId,
          status: "running",
          candidatesExpected: 2,
        };
      },
      async listRunCandidates() {
        return [
          candidate(winnerId, 1, 0.94, true),
          { ...candidate(runnerUpId, 2, 0.82), status: "rejected" },
        ];
      },
      async publishCandidate(id: string) {
        publications.push(id);
      },
      async closeCreditReservation(id: string, status: string) {
        closed.push([id, status]);
      },
      async transitionRun(_id: string, status: string) {
        runTransitions.push(status);
      },
      async rejectCandidate() {
        throw new Error("No other approved candidate should remain.");
      },
    },
  } as unknown as WorkerContext;

  await createFinalizeRunTask(context)({ runId }, helpers(jobs));

  assert.deepEqual(publications, [winnerId]);
  assert.deepEqual(closed, [[winnerId, "settled"]]);
  assert.deepEqual(runTransitions, ["published"]);
  assert.deepEqual(jobs, []);
});

test("finalizer recovers the crash window after the catalog transaction committed", async () => {
  const jobs: Array<{ name: string; payload: unknown }> = [];
  const closed: Array<[string, string]> = [];
  const runTransitions: string[] = [];
  let publicationAttempts = 0;
  const context = {
    repository: {
      async getRun() {
        return {
          id: runId,
          status: "running",
          candidatesExpected: 2,
        };
      },
      async listRunCandidates() {
        return [
          { ...candidate(winnerId, 1, 0.94, true), status: "published" },
          { ...candidate(runnerUpId, 2, 0.82), status: "rejected" },
        ];
      },
      async publishCandidate() {
        publicationAttempts += 1;
      },
      async closeCreditReservation(id: string, status: string) {
        closed.push([id, status]);
      },
      async transitionRun(_id: string, status: string) {
        runTransitions.push(status);
      },
      async rejectCandidate() {
        throw new Error("The rejected runner-up must remain untouched.");
      },
    },
  } as unknown as WorkerContext;

  await createFinalizeRunTask(context)({ runId }, helpers(jobs));

  assert.equal(publicationAttempts, 0);
  assert.deepEqual(closed, [[winnerId, "settled"]]);
  assert.deepEqual(runTransitions, ["published"]);
  assert.deepEqual(jobs, []);
});

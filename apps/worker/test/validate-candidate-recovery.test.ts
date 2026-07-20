import assert from "node:assert/strict";
import test from "node:test";
import type { WorkerContext } from "../src/context.js";
import { createValidateCandidateTask } from "../src/tasks/validate-candidate.js";
import type { WorkerHelpers } from "../src/tasks/types.js";

const candidateId = "10000000-0000-4000-8000-000000000001";
const runId = "20000000-0000-4000-8000-000000000001";

test("a retried static validator restores finalization after approval committed", async () => {
  const jobs: Array<{
    name: string;
    payload: unknown;
    options?: { jobKey?: string };
  }> = [];
  const context = {
    repository: {
      async getCandidateContext() {
        return {
          run: { id: runId },
          candidate: { id: candidateId, status: "approved" },
        };
      },
    },
    storage: {
      async read() {
        throw new Error("terminal recovery must not read assets again");
      },
    },
  } as unknown as WorkerContext;
  const helpers = {
    logger: { info() {}, warn() {}, error() {} },
    async addJob(
      name: string,
      payload: unknown,
      options?: { jobKey?: string },
    ) {
      jobs.push({ name, payload, options });
    },
  } as unknown as WorkerHelpers;

  await createValidateCandidateTask(context)({ candidateId }, helpers);

  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.name, "finalize_generation_run");
  assert.deepEqual(jobs[0]!.payload, { runId });
  assert.equal(jobs[0]!.options?.jobKey, `run:${runId}:finalize`);
});

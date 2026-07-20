import assert from "node:assert/strict";
import test from "node:test";
import { SpeciesQueueExhaustedError } from "@canopy/db";
import type { WorkerContext } from "../src/context.js";
import { createWeeklyGenerationTask } from "../src/tasks/weekly-generation.js";
import type { WorkerHelpers } from "../src/tasks/types.js";

test("queue exhaustion creates a durable operator alert without provider work", async () => {
  const recorded: unknown[] = [];
  const errors: string[] = [];
  let providerCalls = 0;
  let queuedJobs = 0;

  const context = {
    config: {
      generationEnabled: true,
      ebirdRegion: "US-CA",
    },
    generator: {
      name: "must-not-run",
      modelVersion: "must-not-run",
      async createTask() {
        providerCalls += 1;
        throw new Error("provider must not be called");
      },
    },
    discovery: {
      async recentSpecies() {
        return [];
      },
    },
    repository: {
      async createGenerationRun(input: { idempotencyKey: string }) {
        throw new SpeciesQueueExhaustedError(input.idempotencyKey);
      },
      async recordSpeciesQueueExhaustion(input: unknown) {
        recorded.push(input);
      },
    },
    wikipedia: {},
  } as unknown as WorkerContext;
  const helpers = {
    logger: {
      error(message: string) {
        errors.push(message);
      },
      info() {},
      warn() {},
    },
    async addJob() {
      queuedJobs += 1;
    },
  } as unknown as WorkerHelpers;

  await createWeeklyGenerationTask(context)(
    {
      source: "admin",
      nonce: "queue-exhaustion-fixture",
      requestedAt: "2026-07-20T16:00:00.000Z",
    },
    helpers,
  );

  assert.equal(recorded.length, 1);
  assert.deepEqual(recorded[0], {
    runKey: "manual:queue-exhaustion-fixture",
    scheduledFor: new Date("2026-07-20T16:00:00.000Z"),
    requestedBy: "admin",
    preferredSpeciesCodes: 0,
  });
  assert.equal(providerCalls, 0);
  assert.equal(queuedJobs, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /OPERATOR ACTION REQUIRED/);
  assert.match(errors[0]!, /No provider work was submitted/);
});

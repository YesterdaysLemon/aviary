import assert from "node:assert/strict";
import test from "node:test";
import { createTaskList } from "../src/tasks/index.js";

test("worker exposes every durable pipeline task referenced by cron and the API", () => {
  const tasks = createTaskList({} as never);
  assert.deepEqual(Object.keys(tasks).sort(), [
    "bootstrap_generation",
    "finalize_generation_run",
    "generate_reference",
    "poll_provider_task",
    "rig_selected_candidate",
    "validate_candidate",
    "validate_rigged_candidate",
    "weekly_generation",
  ]);
});

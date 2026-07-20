import assert from "node:assert/strict";
import test from "node:test";
import { MockModelGenerator } from "../src/mock.js";

test("mock provider mirrors the winning-candidate rigging budget and stages", async () => {
  const generator = new MockModelGenerator(() => ({
    status: "success",
    progress: 100,
    consumedCredits: 0,
    outputs: {},
  }));

  const check = await generator.submitRigCheck({
    originalModelTaskId: "mock-model-0001",
  });
  const rig = await generator.submitRig({
    originalModelTaskId: "mock-model-0001",
    rigType: "avian",
  });

  assert.equal(generator.pipelineCredits, 90);
  assert.equal(check.stage, "rigcheck");
  assert.equal(check.estimatedCredits, 0);
  assert.equal(rig.stage, "rig");
  assert.equal(rig.estimatedCredits, 25);
  assert.deepEqual(rig.sanitizedInput, {
    originalModelTaskId: "mock-model-0001",
    rigType: "avian",
  });
});

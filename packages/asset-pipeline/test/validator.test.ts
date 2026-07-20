import assert from "node:assert/strict";
import test from "node:test";
import { validateBirdAsset } from "../src/validator.js";

test("asset validator fails closed for malformed untrusted bytes", async () => {
  const report = await validateBirdAsset(Buffer.from("not-a-glb"), undefined, {
    maxModelBytes: 1_024,
    minTriangles: 1,
    maxTriangles: 10,
    maxMaterials: 2,
    maxTextures: 2,
    maxTextureDimension: 1_024,
    maxNodes: 4,
    maxMeshes: 2,
    maxPrimitives: 2,
    maxValidationMs: 1_000,
  });
  assert.equal(report.technicalPassed, false);
  assert.equal(report.silhouettePassed, false);
  assert.ok(
    report.gates.some((gate) => gate.name === "glb-structure" && !gate.passed),
  );
});

import assert from "node:assert/strict";
import test from "node:test";
import type {
  AssetValidationReport,
  OptimizedLod,
} from "@canopy/asset-pipeline";
import { validateDerivedLods } from "../src/derived-validation.js";

const passingReport: AssetValidationReport = {
  technicalPassed: true,
  silhouettePassed: true,
  score: 1,
  validator: { errors: 0, warnings: 0, infos: 0, truncated: false },
  durationMs: 1,
  gates: [],
};

test("derived LOD admission fails if any emitted model fails technical validation", async () => {
  const lods: OptimizedLod[] = [
    { level: 0, data: Buffer.from([0]), triangles: 7_000 },
    { level: 1, data: Buffer.from([1]), triangles: 3_500 },
    { level: 2, data: Buffer.from([2]), triangles: 1_500 },
  ];
  const result = await validateDerivedLods(
    lods,
    Buffer.from([1]),
    1_000,
    async (model) => ({
      ...passingReport,
      technicalPassed: model[0] !== 1,
    }),
  );
  assert.equal(result.passed, false);
  assert.equal(result.reports.length, 3);
});

test("derived LOD admission requires monotonically decreasing triangle counts", async () => {
  const lods: OptimizedLod[] = [
    { level: 0, data: Buffer.from([0]), triangles: 7_000 },
    { level: 1, data: Buffer.from([1]), triangles: 7_500 },
    { level: 2, data: Buffer.from([2]), triangles: 1_500 },
  ];
  const result = await validateDerivedLods(
    lods,
    Buffer.from([1]),
    1_000,
    async () => passingReport,
  );
  assert.equal(result.monotonicTriangles, false);
  assert.equal(result.passed, false);
});

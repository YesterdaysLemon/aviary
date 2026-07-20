import assert from "node:assert/strict";
import test from "node:test";
import type { GenerationStage } from "@canopy/contracts";
import {
  preserveRetryAuthorization,
  retryAuthorizationForStage,
} from "../src/tasks/retry-authorization.js";

const lineageId = "10000000-0000-4000-8000-000000000001";
const stages: GenerationStage[] = [
  "reference",
  "multiview",
  "model",
  "rigcheck",
  "rig",
];

test("curator retry authorization covers exactly the requested downstream cascade", () => {
  const expected: Record<
    GenerationStage | "validation",
    readonly GenerationStage[]
  > = {
    reference: stages,
    multiview: ["multiview", "model", "rigcheck", "rig"],
    model: ["model", "rigcheck", "rig"],
    validation: ["rigcheck", "rig"],
    rigcheck: ["rigcheck", "rig"],
    rig: ["rig"],
  };

  for (const [fromStage, authorizedStages] of Object.entries(expected)) {
    const report = {
      retryAuthorization: { id: lineageId, fromStage },
    };
    for (const stage of stages) {
      assert.equal(
        retryAuthorizationForStage(report, stage)?.id,
        authorizedStages.includes(stage) ? lineageId : undefined,
        `${fromStage} -> ${stage}`,
      );
    }
  }
});

test("validation preserves only a structurally valid retry authorization", () => {
  assert.deepEqual(
    preserveRetryAuthorization(
      {
        retryAuthorization: {
          id: lineageId,
          fromStage: "model",
        },
        staleGate: true,
      },
      { technicalPassed: true },
    ),
    {
      technicalPassed: true,
      retryAuthorization: {
        id: lineageId,
        fromStage: "model",
      },
    },
  );
  assert.deepEqual(
    preserveRetryAuthorization(
      {
        retryAuthorization: {
          id: "not-a-uuid",
          fromStage: "model",
        },
      },
      { technicalPassed: true },
    ),
    { technicalPassed: true },
  );
});

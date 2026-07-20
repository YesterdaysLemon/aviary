import assert from "node:assert/strict";
import test from "node:test";
import { ProviderApiError } from "@canopy/providers";
import { classifySubmissionFailure } from "../src/tasks/provider-pipeline.js";

test("only provider-proven pre-submission failures release stale reservations", () => {
  assert.equal(
    classifySubmissionFailure(
      new ProviderApiError("tripo", "credential rejected", {
        statusCode: 401,
        submissionMayHaveSucceeded: false,
      }),
    ),
    "failed",
  );
  assert.equal(
    classifySubmissionFailure(
      new ProviderApiError("tripo", "request outcome unknown", {
        submissionMayHaveSucceeded: true,
      }),
    ),
    "ambiguous",
  );
  assert.equal(
    classifySubmissionFailure(new Error("unexpected transport failure")),
    "ambiguous",
  );
});

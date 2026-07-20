import assert from "node:assert/strict";
import test from "node:test";
import {
  assertCandidateTransition,
  createBirdPrompt,
  isoWeekKey,
} from "../src/index.js";

test("candidate state machine accepts the normal pipeline", () => {
  assert.doesNotThrow(() =>
    assertCandidateTransition("queued", "reference_pending"),
  );
  assert.doesNotThrow(() =>
    assertCandidateTransition("quarantined", "validating"),
  );
  assert.doesNotThrow(() => assertCandidateTransition("approved", "published"));
});

test("a selected static winner must pass through the avian rigging states", () => {
  assert.doesNotThrow(() =>
    assertCandidateTransition("approved", "rigcheck_pending"),
  );
  assert.doesNotThrow(() =>
    assertCandidateTransition("rigcheck_pending", "rigging_pending"),
  );
  assert.doesNotThrow(() =>
    assertCandidateTransition("rigging_pending", "rigged_validating"),
  );
  assert.doesNotThrow(() =>
    assertCandidateTransition("rigged_validating", "approved"),
  );
  assert.throws(
    () => assertCandidateTransition("rigcheck_pending", "published"),
    /Invalid candidate state transition/,
  );
});

test("candidate state machine rejects unsafe publication jumps", () => {
  assert.throws(
    () => assertCandidateTransition("queued", "published"),
    /Invalid candidate state transition/,
  );
});

test("curator retries can resume each durable pipeline stage", () => {
  for (const failed of ["rejected", "review_required"] as const) {
    for (const retry of [
      "reference_pending",
      "multiview_pending",
      "model_pending",
      "validating",
      "rigcheck_pending",
      "rigging_pending",
    ] as const) {
      assert.doesNotThrow(
        () => assertCandidateTransition(failed, retry),
        `${failed} should resume at ${retry}`,
      );
    }
  }
});

test("bird prompts are deterministic and explicitly request a usable pose", () => {
  const species = {
    id: "test",
    speciesCode: "wesblu",
    slug: "western-bluebird",
    commonName: "Western Bluebird",
    scientificName: "Sialia mexicana",
    regionCodes: ["US-CA"],
    promptHints: ["blue back", "orange chest"],
    source: "curated" as const,
  };
  const first = createBirdPrompt(species, 1, "weekly:2026-W30");
  const second = createBirdPrompt(species, 1, "weekly:2026-W30");
  assert.deepEqual(first, second);
  assert.match(first.prompt, /folded wings/);
  assert.match(first.negativePrompt, /extra legs/);
});

test("ISO week keys remain stable at year boundaries", () => {
  assert.equal(isoWeekKey(new Date("2026-01-01T00:00:00Z")), "2026-W01");
});

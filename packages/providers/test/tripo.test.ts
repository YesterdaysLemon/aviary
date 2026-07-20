import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { TripoModelGenerator } from "../src/tripo.js";

test("Tripo adapter submits the documented P1 multiview pipeline without exposing credentials", async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    requests.push({ url: String(input), init });
    return new Response(
      JSON.stringify({ code: 0, data: { task_id: "abcd1234-task" } }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      },
    );
  };
  const generator = new TripoModelGenerator({
    apiKey: "not-a-real-secret",
    fetchImplementation: fakeFetch,
  });

  const submission = await generator.submitModel({
    multiviewTaskId: "multiview-task-1234",
    seed: 42,
    faceLimit: 7_000,
  });

  assert.equal(submission.estimatedCredits, 50);
  assert.equal(submission.modelVersion, "P1-20260311");
  const body = JSON.parse(String(requests[0]!.init?.body)) as Record<
    string,
    unknown
  >;
  assert.equal(body.type, "multiview_to_model");
  assert.equal(body.original_task_id, "multiview-task-1234");
  assert.equal(body.face_limit, 7_000);
  assert.equal(body.pbr, true);
  assert.doesNotMatch(
    JSON.stringify(submission.sanitizedInput),
    /not-a-real-secret/,
  );
});

test("Tripo task polling only accepts HTTPS output URLs", async () => {
  const fakeFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        code: 0,
        data: {
          task_id: "abcd1234-task",
          type: "image_to_model",
          status: "success",
          progress: 100,
          consumed_credit: 50,
          output: {
            pbr_model: "https://cdn.tripo3d.ai/model.glb",
            model: "http://insecure.invalid/model.glb",
          },
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  const generator = new TripoModelGenerator({
    apiKey: "fixture",
    fetchImplementation: fakeFetch,
  });
  const result = await generator.getTask("abcd1234-task");
  assert.equal(result.outputs.pbrModelUrl, "https://cdn.tripo3d.ai/model.glb");
  assert.equal(result.outputs.modelUrl, undefined);
});

test("checked-in provider fixtures cover every pipeline output and a rejection", async () => {
  const fixtureNames = [
    "tripo-reference-success.json",
    "tripo-multiview-success.json",
    "tripo-model-success.json",
    "tripo-failed.json",
    "tripo-expired-output.json",
  ] as const;
  const fixtures = await Promise.all(
    fixtureNames.map(async (name) =>
      JSON.parse(
        await readFile(
          new URL(`../../../tests/fixtures/backend/${name}`, import.meta.url),
          "utf8",
        ),
      ),
    ),
  );
  let fixtureIndex = 0;
  const generator = new TripoModelGenerator({
    apiKey: "fixture",
    fetchImplementation: async () =>
      new Response(JSON.stringify(fixtures[fixtureIndex++]), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  });

  const reference = await generator.getTask("fixture-reference-task");
  assert.equal(reference.consumedCredits, 5);
  assert.match(reference.outputs.referenceImageUrl ?? "", /reference\.png$/);

  const multiview = await generator.getTask("fixture-multiview-task");
  assert.deepEqual(Object.keys(multiview.outputs.multiview ?? {}), [
    "front",
    "left",
    "back",
    "right",
  ]);

  const model = await generator.getTask("fixture-model-task");
  assert.equal(model.consumedCredits, 50);
  assert.match(model.outputs.pbrModelUrl ?? "", /model-pbr\.glb$/);
  assert.match(model.outputs.previewUrl ?? "", /preview\.webp$/);

  const failed = await generator.getTask("fixture-failed-task");
  assert.equal(failed.status, "failed");
  assert.equal(failed.error?.code, "GENERATION_FAILED");

  const expired = await generator.getTask("fixture-expired-output-task");
  assert.match(expired.outputs.pbrModelUrl ?? "", /expired\/model-pbr\.glb$/);
});

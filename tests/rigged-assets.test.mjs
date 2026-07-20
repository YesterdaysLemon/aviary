import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { NodeIO } from "@gltf-transform/core";

const root = path.resolve(import.meta.dirname, "..");
const io = new NodeIO();

async function readJson(relativePath) {
  return JSON.parse(await readFile(path.join(root, relativePath), "utf8"));
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function publicPath(url) {
  assert.match(url, /^\/birds\/[a-f0-9]{64}\/[^/]+-rigged\.glb$/);
  return path.join(root, "public", ...url.split("/").filter(Boolean));
}

function assertRiggedPrimitive(primitive, boneCount, slug) {
  const positions = primitive.getAttribute("POSITION");
  const joints = primitive.getAttribute("JOINTS_0");
  const weights = primitive.getAttribute("WEIGHTS_0");

  assert.ok(positions, `${slug}: primitive is missing POSITION`);
  assert.ok(joints, `${slug}: primitive is missing JOINTS_0`);
  assert.ok(weights, `${slug}: primitive is missing WEIGHTS_0`);
  assert.equal(joints.getCount(), positions.getCount());
  assert.equal(weights.getCount(), positions.getCount());
  assert.equal(joints.getElementSize(), weights.getElementSize());
  assert.ok(
    joints.getElementSize() >= 1 && joints.getElementSize() <= 4,
    `${slug}: expected one to four skin influences per vertex`,
  );

  const jointValues = joints.getArray();
  const weightValues = weights.getArray();
  assert.ok(jointValues, `${slug}: JOINTS_0 has no data`);
  assert.ok(weightValues, `${slug}: WEIGHTS_0 has no data`);

  const elementSize = weights.getElementSize();
  let weightedVertices = 0;
  for (let vertex = 0; vertex < positions.getCount(); vertex += 1) {
    let weightSum = 0;
    for (let influence = 0; influence < elementSize; influence += 1) {
      const index = vertex * elementSize + influence;
      const joint = jointValues[index];
      const weight = weightValues[index];

      assert.ok(
        Number.isInteger(joint),
        `${slug}: joint index is not integral`,
      );
      assert.ok(
        joint >= 0 && joint < boneCount,
        `${slug}: joint index ${joint} is outside the ${boneCount}-bone skin`,
      );
      assert.ok(Number.isFinite(weight), `${slug}: weight is not finite`);
      assert.ok(
        weight >= 0 && weight <= 1,
        `${slug}: weight ${weight} is outside [0, 1]`,
      );
      weightSum += weight;
    }

    if (weightSum > 0) weightedVertices += 1;
    assert.ok(
      Math.abs(weightSum - 1) <= 0.000_01,
      `${slug}: vertex ${vertex} weights sum to ${weightSum}`,
    );
  }

  return weightedVertices;
}

test("rigging run is complete, internally consistent, and preserves the no-flight policy", async () => {
  const run = await readJson("seed-assets/rigging-run.json");

  assert.equal(run.schemaVersion, 1);
  assert.equal(run.provider, "tripo");
  assert.equal(run.rigModelVersion, "v2.5-20260210");
  assert.equal(run.rigType, "avian");
  assert.equal(run.models.length, 3);
  assert.equal(new Set(run.models.map((model) => model.slug)).size, 3);
  assert.equal(run.billing.modelCount, run.models.length);
  assert.equal(run.billing.rigCheckCredits, 0);
  assert.equal(
    run.billing.consumedCredits,
    run.models.reduce((sum, model) => sum + model.consumedCredits, 0),
  );
  assert.equal(run.billing.consumedCredits, 75);
  assert.equal(run.billing.projectCreditsAfterRun, 465);

  assert.ok(run.validation.motionPolicy.unsupported.includes("flight"));
  assert.ok(!run.validation.motionPolicy.supported.includes("flight"));
  assert.equal(run.validation.requiredSkins, 1);
  assert.equal(run.validation.requiresJoints0, true);
  assert.equal(run.validation.requiresWeights0, true);
  assert.equal(run.validation.requiresSelfContainedGlb, true);

  for (const model of run.models) {
    assert.equal(model.rigCheck.riggable, true);
    assert.equal(model.rigCheck.selectedType, "avian");
    assert.equal(model.consumedCredits, run.billing.rigCreditsPerModel);
    assert.equal(model.output.skins, run.validation.requiredSkins);
    assert.equal(model.output.animations, 0);
    assert.equal(model.output.khronosErrors, 0);
    assert.match(model.output.sha256, /^[a-f0-9]{64}$/);
    assert.ok(model.output.bones > 0);
    assert.ok(model.output.weightedVertices > 0);
  }
});

test("raw and published rigs match their provenance and contain sane avian skinning", async () => {
  const run = await readJson("seed-assets/rigging-run.json");
  const catalog = await readJson("public/birds/catalog.json");

  for (const model of run.models) {
    const bird = catalog.birds.find((entry) => entry.slug === model.slug);
    assert.ok(bird, `${model.slug}: missing from the bundled catalog`);

    const rawBytes = await readFile(path.join(root, model.output.path));
    const publishedBytes = await readFile(
      publicPath(bird.assets.riggedModel.url),
    );

    for (const bytes of [rawBytes, publishedBytes]) {
      assert.equal(bytes.byteLength, model.output.bytes);
      assert.equal(sha256(bytes), model.output.sha256);
    }
    assert.deepEqual(publishedBytes, rawBytes);
    assert.equal(bird.assets.riggedModel.sha256, model.output.sha256);
    assert.equal(bird.assets.riggedModel.bytes, model.output.bytes);
    assert.equal(bird.assets.riggedModel.mediaType, "model/gltf-binary");

    const document = await io.readBinary(new Uint8Array(rawBytes));
    const documentRoot = document.getRoot();
    const skins = documentRoot.listSkins();
    assert.equal(skins.length, 1);
    assert.equal(documentRoot.listAnimations().length, 0);

    const joints = skins[0].listJoints();
    assert.equal(joints.length, model.output.bones);
    assert.equal(new Set(joints).size, joints.length);
    assert.equal(skins[0].getInverseBindMatrices()?.getCount(), joints.length);

    const skinnedNodes = documentRoot
      .listNodes()
      .filter((node) => node.getSkin() !== null);
    assert.ok(skinnedNodes.length > 0, `${model.slug}: no node uses the skin`);
    assert.ok(
      skinnedNodes.every((node) => node.getSkin() === skins[0]),
      `${model.slug}: a mesh node references an unexpected skin`,
    );

    let weightedVertices = 0;
    let primitiveCount = 0;
    for (const mesh of documentRoot.listMeshes()) {
      for (const primitive of mesh.listPrimitives()) {
        primitiveCount += 1;
        weightedVertices += assertRiggedPrimitive(
          primitive,
          joints.length,
          model.slug,
        );
      }
    }
    assert.ok(primitiveCount > 0);
    assert.equal(weightedVertices, model.output.weightedVertices);
  }
});

test("catalog rig metadata resolves to each verified rig without claiming flight", async () => {
  const run = await readJson("seed-assets/rigging-run.json");
  const catalog = await readJson("public/birds/catalog.json");
  const runBySlug = new Map(run.models.map((model) => [model.slug, model]));

  assert.equal(catalog.birds.length, run.models.length);
  for (const bird of catalog.birds) {
    const model = runBySlug.get(bird.slug);
    const manifest = await readJson(
      `seed-assets/initial/${bird.slug}/manifest.json`,
    );
    assert.ok(model, `${bird.slug}: catalog bird has no rigging provenance`);
    assert.ok(!bird.animation.capabilities.includes("flight"));
    assert.deepEqual(bird.animation.capabilities, ["perch", "hop"]);
    assert.equal(bird.animation.rig.provider, run.provider);
    assert.equal(bird.animation.rig.version, run.rigModelVersion);
    assert.equal(bird.animation.rig.type, run.rigType);
    assert.equal(bird.animation.rig.boneCount, model.output.bones);
    assert.deepEqual(
      bird.animation.rig.perchOffset,
      manifest.generation.rigging.perchOffset,
    );
    assert.equal(
      bird.animation.rig.perchAnchor,
      manifest.generation.rigging.perchAnchor,
    );
    assert.equal(
      bird.animation.rig.gripRadius,
      manifest.generation.rigging.gripRadius,
    );
    assert.deepEqual(
      bird.animation.rig.channels,
      manifest.generation.rigging.channels,
    );
    const mappedChannels = Object.values(bird.animation.rig.channels).flat();
    assert.ok(mappedChannels.length > 0);
    assert.equal(new Set(mappedChannels).size, mappedChannels.length);
    assert.equal(bird.animation.rig.perchOffset.length, 3);
    assert.ok(
      bird.animation.rig.perchOffset.every(
        (component) => Number.isFinite(component) && Math.abs(component) <= 1,
      ),
    );
    assert.ok(
      bird.animation.rig.gripRadius >= 0.03 &&
        bird.animation.rig.gripRadius <= 0.15,
    );
    assert.equal(bird.assets.riggedModel.sha256, model.output.sha256);
    assert.equal(bird.assets.riggedModel.bytes, model.output.bytes);
    assert.match(
      bird.assets.riggedModel.url,
      new RegExp(`^/birds/${model.output.sha256}/${bird.slug}-rigged\\.glb$`),
    );
  }
});

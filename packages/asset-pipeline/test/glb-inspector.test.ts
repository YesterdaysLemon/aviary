import assert from "node:assert/strict";
import test from "node:test";
import { compareRestGeometry, inspectGlb } from "../src/glb-inspector.js";

test("GLB inspector verifies embedded joint and weight accessors", () => {
  const glb = makeFixtureGlb();
  const inspection = inspectGlb(glb);
  assert.equal(inspection.triangles, 1);
  assert.equal(inspection.vertices, 3);
  assert.equal(inspection.skins, 1);
  assert.equal(inspection.joints, 2);
  assert.deepEqual(inspection.jointNames, ["tripo::Head_0", "tripo::Spine_0"]);
  assert.deepEqual(inspection.duplicateJointNames, []);
  assert.deepEqual(inspection.runtimeJointNameCollisions, []);
  assert.equal(inspection.unnamedJoints, 0);
  assert.deepEqual(inspection.skinning, {
    valid: true,
    declaredSkins: 1,
    usedSkins: 1,
    skinnedNodes: 1,
    skinnedPrimitives: 1,
    jointAccessors: 1,
    weightAccessors: 1,
    weightedVertices: 3,
    nonZeroWeightedVertices: 3,
    invalidJointInfluences: 0,
    invalidWeightVertices: 0,
    weightSumRange: { min: 1, max: 1 },
    issues: [],
  });
  assert.equal(inspection.externalUris.length, 0);
  const corrupted = Buffer.from(glb);
  corrupted.writeUInt32LE(corrupted.byteLength + 4, 8);
  assert.throws(() => inspectGlb(corrupted), /declared length/);
});

test("a declared but unused skin does not qualify a static mesh as rigged", () => {
  const inspection = inspectGlb(
    makeFixtureGlb({ useSkin: false, includeSkinAttributes: false }),
  );
  assert.equal(inspection.skins, 1);
  assert.equal(inspection.skinning.valid, false);
  assert.equal(inspection.skinning.usedSkins, 0);
  assert.equal(inspection.skinning.skinnedNodes, 0);
  assert.equal(inspection.skinning.nonZeroWeightedVertices, 0);
  assert.match(inspection.skinning.issues.join(" "), /must be used/);
});

test("joint-name inspection reports unique names and unnamed joint nodes", () => {
  const duplicateNames = inspectGlb(
    makeFixtureGlb({
      jointNames: ["tripo::Head_0", "tripo::Head_0"],
    }),
  );
  assert.deepEqual(duplicateNames.jointNames, ["tripo::Head_0"]);
  assert.deepEqual(duplicateNames.duplicateJointNames, ["tripo::Head_0"]);
  assert.deepEqual(duplicateNames.runtimeJointNameCollisions, ["tripoHead_0"]);
  assert.equal(duplicateNames.unnamedJoints, 0);

  const runtimeCollision = inspectGlb(
    makeFixtureGlb({
      jointNames: ["tripo::Head_0", "tripoHead_0"],
    }),
  );
  assert.deepEqual(runtimeCollision.duplicateJointNames, []);
  assert.deepEqual(runtimeCollision.runtimeJointNameCollisions, [
    "tripoHead_0",
  ]);

  const inspection = inspectGlb(
    makeFixtureGlb({ jointNames: ["tripo::Head_0", null] }),
  );

  assert.deepEqual(inspection.jointNames, ["tripo::Head_0"]);
  assert.deepEqual(inspection.duplicateJointNames, []);
  assert.deepEqual(inspection.runtimeJointNameCollisions, []);
  assert.equal(inspection.unnamedJoints, 1);
});

test("out-of-range joints and non-normalized vertex weights fail skin validation", () => {
  const inspection = inspectGlb(
    makeFixtureGlb({ outOfRangeJoint: true, firstWeightSum: 0.5 }),
  );
  assert.equal(inspection.skinning.valid, false);
  assert.equal(inspection.skinning.invalidJointInfluences, 1);
  assert.equal(inspection.skinning.invalidWeightVertices, 1);
  assert.match(inspection.skinning.issues.join(" "), /outside skin 0/);
  assert.match(inspection.skinning.issues.join(" "), /normalization tolerance/);
});

test("skin accessor types and vertex counts must match", () => {
  const mismatchedCount = inspectGlb(makeFixtureGlb({ jointCount: 2 }));
  assert.equal(mismatchedCount.skinning.valid, false);
  assert.match(
    mismatchedCount.skinning.issues.join(" "),
    /counts do not match/,
  );

  const invalidType = inspectGlb(makeFixtureGlb({ weightType: "VEC3" }));
  assert.equal(invalidType.skinning.valid, false);
  assert.match(
    invalidType.skinning.issues.join(" "),
    /WEIGHTS_0.*must be a FLOAT VEC4/,
  );
});

test("negative skin weights fail even when their arithmetic sum is one", () => {
  const inspection = inspectGlb(makeFixtureGlb({ negativeWeight: true }));
  assert.equal(inspection.skinning.valid, false);
  assert.equal(inspection.skinning.invalidWeightVertices, 1);
  assert.match(inspection.skinning.issues.join(" "), /non-finite or negative/);
});

test("rest geometry requires exact faces and conservative vertex/bounds coverage", () => {
  const source = inspectGlb(makeFixtureGlb());
  const matching = compareRestGeometry(source, source);
  assert.equal(matching.passed, true);
  assert.equal(matching.vertexCoverageRatio, 1);

  const changedTopology = compareRestGeometry(source, {
    ...source,
    triangles: source.triangles + 1,
  });
  assert.equal(changedTopology.passed, false);
  assert.equal(changedTopology.trianglesExact, false);

  const changedBounds = compareRestGeometry(source, {
    ...source,
    bounds: {
      min: [0, 0, 0],
      max: [1, 0.5, 0],
      size: [1, 0.5, 0],
    },
  });
  assert.equal(changedBounds.passed, false);
  assert.equal(changedBounds.normalizedBoundsPassed, false);
});

type FixtureOptions = {
  useSkin?: boolean;
  includeSkinAttributes?: boolean;
  outOfRangeJoint?: boolean;
  firstWeightSum?: number;
  jointCount?: number;
  weightType?: "VEC3" | "VEC4";
  negativeWeight?: boolean;
  jointNames?: readonly [string | null, string | null];
};

function makeFixtureGlb(options: FixtureOptions = {}): Buffer {
  const positions = Buffer.alloc(36);
  const values = [0, 0, 0, 1, 0, 0, 0, 1, 0];
  values.forEach((value, index) => positions.writeFloatLE(value, index * 4));
  const joints = Buffer.from([
    options.outOfRangeJoint ? 2 : 0,
    1,
    0,
    0,
    0,
    1,
    0,
    0,
    0,
    1,
    0,
    0,
  ]);
  const weights = Buffer.alloc(48);
  const firstWeightSum = options.firstWeightSum ?? 1;
  const weightValues = [
    options.negativeWeight ? 1.25 : firstWeightSum * 0.75,
    options.negativeWeight ? -0.25 : firstWeightSum * 0.25,
    0,
    0,
    0.75,
    0.25,
    0,
    0,
    0.75,
    0.25,
    0,
    0,
  ];
  weightValues.forEach((value, index) =>
    weights.writeFloatLE(value, index * 4),
  );
  const binary = Buffer.concat([positions, joints, weights]);
  const includeSkinAttributes = options.includeSkinAttributes !== false;
  const jointNames = options.jointNames ?? ["tripo::Head_0", "tripo::Spine_0"];
  const json = {
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    scene: 0,
    nodes: [
      options.useSkin === false ? { mesh: 0 } : { mesh: 0, skin: 0 },
      jointNames[0] === null ? {} : { name: jointNames[0] },
      jointNames[1] === null ? {} : { name: jointNames[1] },
    ],
    skins: [{ joints: [1, 2] }],
    meshes: [
      {
        primitives: [
          {
            attributes: includeSkinAttributes
              ? { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 }
              : { POSITION: 0 },
            mode: 4,
          },
        ],
      },
    ],
    buffers: [{ byteLength: binary.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      {
        buffer: 0,
        byteOffset: positions.byteLength,
        byteLength: joints.byteLength,
      },
      {
        buffer: 0,
        byteOffset: positions.byteLength + joints.byteLength,
        byteLength: weights.byteLength,
      },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [1, 1, 0],
      },
      {
        bufferView: 1,
        componentType: 5121,
        count: options.jointCount ?? 3,
        type: "VEC4",
      },
      {
        bufferView: 2,
        componentType: 5126,
        count: 3,
        type: options.weightType ?? "VEC4",
      },
    ],
  };
  const jsonSource = Buffer.from(JSON.stringify(json), "utf8");
  const jsonPadding = Buffer.alloc((4 - (jsonSource.byteLength % 4)) % 4, 0x20);
  const jsonChunk = Buffer.concat([jsonSource, jsonPadding]);
  const total = 12 + 8 + jsonChunk.byteLength + 8 + binary.byteLength;
  const output = Buffer.alloc(total);
  output.writeUInt32LE(0x46546c67, 0);
  output.writeUInt32LE(2, 4);
  output.writeUInt32LE(total, 8);
  output.writeUInt32LE(jsonChunk.byteLength, 12);
  output.writeUInt32LE(0x4e4f534a, 16);
  jsonChunk.copy(output, 20);
  const binaryHeader = 20 + jsonChunk.byteLength;
  output.writeUInt32LE(binary.byteLength, binaryHeader);
  output.writeUInt32LE(0x004e4942, binaryHeader + 4);
  binary.copy(output, binaryHeader + 8);
  return output;
}

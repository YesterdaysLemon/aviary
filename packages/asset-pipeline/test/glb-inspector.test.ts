import assert from "node:assert/strict";
import test from "node:test";
import { inspectGlb } from "../src/glb-inspector.js";

test("GLB inspector counts triangles and rejects mismatched lengths", () => {
  const glb = makeFixtureGlb();
  const inspection = inspectGlb(glb);
  assert.equal(inspection.triangles, 1);
  assert.equal(inspection.externalUris.length, 0);
  const corrupted = Buffer.from(glb);
  corrupted.writeUInt32LE(corrupted.byteLength + 4, 8);
  assert.throws(() => inspectGlb(corrupted), /declared length/);
});

function makeFixtureGlb(): Buffer {
  const positions = Buffer.alloc(36);
  const values = [0, 0, 0, 1, 0, 0, 0, 1, 0];
  values.forEach((value, index) => positions.writeFloatLE(value, index * 4));
  const json = {
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    scene: 0,
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 4 }] }],
    buffers: [{ byteLength: positions.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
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
    ],
  };
  const jsonSource = Buffer.from(JSON.stringify(json), "utf8");
  const jsonPadding = Buffer.alloc((4 - (jsonSource.byteLength % 4)) % 4, 0x20);
  const jsonChunk = Buffer.concat([jsonSource, jsonPadding]);
  const total = 12 + 8 + jsonChunk.byteLength + 8 + positions.byteLength;
  const output = Buffer.alloc(total);
  output.writeUInt32LE(0x46546c67, 0);
  output.writeUInt32LE(2, 4);
  output.writeUInt32LE(total, 8);
  output.writeUInt32LE(jsonChunk.byteLength, 12);
  output.writeUInt32LE(0x4e4f534a, 16);
  jsonChunk.copy(output, 20);
  const binaryHeader = 20 + jsonChunk.byteLength;
  output.writeUInt32LE(positions.byteLength, binaryHeader);
  output.writeUInt32LE(0x004e4942, binaryHeader + 4);
  positions.copy(output, binaryHeader + 8);
  return output;
}

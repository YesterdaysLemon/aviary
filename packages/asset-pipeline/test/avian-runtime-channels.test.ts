import assert from "node:assert/strict";
import test from "node:test";
import { classifyAvianRuntimeChannels } from "../src/avian-runtime-channels.js";

test("classifies exact Tripo avian joint names into ready runtime channels", () => {
  const channels = classifyAvianRuntimeChannels([
    "tripo::Root",
    "tripo::Spine_0",
    "tripo::Spine_1",
    "tripo::Head_0",
    "tripo::Head_1",
    "tripo::0_Left_Limb_0",
    "tripo::0_Left_Limb_1",
    "tripo::0_Right_Limb_0",
    "bone_9",
    "tripo::Head_0",
  ]);

  assert.deepEqual(channels, {
    head: ["tripo::Head_0", "tripo::Head_1"],
    spine: ["tripo::Spine_0", "tripo::Spine_1"],
    leftLimb: ["tripo::0_Left_Limb_0", "tripo::0_Left_Limb_1"],
    rightLimb: ["tripo::0_Right_Limb_0"],
    ready: true,
  });
});

test("an inert or misleadingly named skeleton is not runtime ready", () => {
  const channels = classifyAvianRuntimeChannels([
    "Root",
    "bone_1",
    "tripo::Headish_0",
    "tripo::Spinal_0",
    "tripo::Not_Left_Limb_0",
    "Head_0_extra",
    "",
  ]);

  assert.deepEqual(channels, {
    head: [],
    spine: [],
    leftLimb: [],
    rightLimb: [],
    ready: false,
  });
});

test("head-only and spine-only rigs remain inert", () => {
  assert.equal(classifyAvianRuntimeChannels(["tripo::Head_0"]).ready, false);
  assert.equal(classifyAvianRuntimeChannels(["tripo::Spine_0"]).ready, false);
});

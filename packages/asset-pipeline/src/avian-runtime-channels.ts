export type AvianRuntimeChannelClassification = {
  head: string[];
  spine: string[];
  leftLimb: string[];
  rightLimb: string[];
  ready: boolean;
};

const HEAD_NAME = /^(?:tripo::)?Head(?:_\d+)?$/;
const SPINE_NAME = /^(?:tripo::)?Spine(?:_\d+)?$/;
const LEFT_LIMB_NAME = /^(?:tripo::)?(?:\d+_)?Left_Limb(?:_\d+)?$/;
const RIGHT_LIMB_NAME = /^(?:tripo::)?(?:\d+_)?Right_Limb(?:_\d+)?$/;

/**
 * Classifies exact Tripo avian joint names into runtime-safe channels.
 *
 * Matching is deliberately anchored so generic or coincidentally named bones
 * cannot silently qualify a rig for procedural animation. Limb channels are
 * optional; a head and spine channel are the minimum useful avian runtime rig.
 */
export function classifyAvianRuntimeChannels(
  jointNames: readonly string[],
): AvianRuntimeChannelClassification {
  const head: string[] = [];
  const spine: string[] = [];
  const leftLimb: string[] = [];
  const rightLimb: string[] = [];

  for (const name of new Set(jointNames)) {
    if (HEAD_NAME.test(name)) head.push(name);
    else if (SPINE_NAME.test(name)) spine.push(name);
    else if (LEFT_LIMB_NAME.test(name)) leftLimb.push(name);
    else if (RIGHT_LIMB_NAME.test(name)) rightLimb.push(name);
  }

  return {
    head,
    spine,
    leftLimb,
    rightLimb,
    ready: head.length > 0 && spine.length > 0,
  };
}

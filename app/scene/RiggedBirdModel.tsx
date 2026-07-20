"use client";

import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { SkeletonUtils } from "three-stdlib";
import type { BirdMotion, BirdPersonality, BirdRigChannels } from "../birds";

type RiggedBirdModelProps = {
  modelUrl: string;
  slug: string;
  personality: BirdPersonality;
  motion: BirdMotion;
  phase: number;
  reducedMotion: boolean;
  flight: boolean;
  restYaw: number;
  perchAnchor: number;
  perchOffset: readonly [number, number, number];
  channelMap?: BirdRigChannels;
  onRigReady?: (report: BirdRigReport) => void;
};

export type BirdRigReport = {
  slug: string;
  skinCount: number;
  boneCount: number;
  headBones: number;
  spineBones: number;
  leftLimbBones: number;
  rightLimbBones: number;
  profileComplete: boolean;
};

type BoneChannel = {
  bone: THREE.Bone;
  rest: THREE.Quaternion;
};

type RigChannels = {
  head: BoneChannel[];
  spine: BoneChannel[];
  leftLimb: BoneChannel[];
  rightLimb: BoneChannel[];
};

const rotationScratch = new THREE.Quaternion();
const eulerScratch = new THREE.Euler();
const worldUp = new THREE.Vector3(0, 1, 0);

/**
 * Drives Tripo's avian skin directly. The provider supplies skin weights but
 * no avian animation presets, so motion stays deterministic and authored here.
 * The deliberately small pose envelope protects imperfect auto-rigs while
 * still producing visible head, balance, wing-settle, and landing deformation.
 */
export function RiggedBirdModel({
  modelUrl,
  slug,
  personality,
  motion,
  phase,
  reducedMotion,
  flight,
  restYaw,
  perchAnchor,
  perchOffset,
  channelMap,
  onRigReady,
}: RiggedBirdModelProps) {
  const gltf = useGLTF(modelUrl);
  const normalized = useMemo(() => {
    const clone = SkeletonUtils.clone(gltf.scene);
    clone.updateMatrixWorld(true);
    // SkinnedMesh may carry a provider-authored/cached bounding box whose
    // world offset no longer matches the cloned skeleton. Precise expansion
    // evaluates the actual skinned vertices and keeps the perch at the feet.
    const box = new THREE.Box3().setFromObject(clone, true);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const maxAxis = Math.max(size.x, size.y, size.z, 0.001);
    const scale = 1.35 / maxAxis;
    clone.scale.setScalar(scale);
    const contactY =
      box.min.y + size.y * THREE.MathUtils.clamp(perchAnchor, -0.5, 1);
    const basis = new THREE.Vector3(
      center.x,
      flight ? center.y : contactY,
      center.z,
    )
      .multiplyScalar(scale)
      .applyAxisAngle(worldUp, restYaw);
    clone.position
      .copy(basis)
      .multiplyScalar(-1)
      .add(new THREE.Vector3(...perchOffset));
    clone.rotation.y = restYaw;

    const bones: THREE.Bone[] = [];
    const ownedMaterials = new Set<THREE.Material>();
    const ownedSkeletons = new Set<THREE.Skeleton>();
    let skinCount = 0;
    clone.traverse((object) => {
      if (object instanceof THREE.Bone) bones.push(object);
      if (object instanceof THREE.Mesh) {
        object.castShadow = true;
        object.receiveShadow = true;
        object.material = Array.isArray(object.material)
          ? object.material.map(normalizeBirdMaterial)
          : normalizeBirdMaterial(object.material);
        for (const material of Array.isArray(object.material)
          ? object.material
          : [object.material]) {
          ownedMaterials.add(material);
        }
      }
      if (object instanceof THREE.SkinnedMesh) {
        skinCount += 1;
        ownedSkeletons.add(object.skeleton);
        // Conservative bounds avoid popping when a procedural pose extends
        // beyond the static provider-authored rest-pose bounds.
        object.frustumCulled = false;
      }
    });

    const toChannels = (values: THREE.Bone[]): BoneChannel[] =>
      values.map((bone) => ({ bone, rest: bone.quaternion.clone() }));
    const named = (pattern: RegExp) =>
      bones.filter((bone) => pattern.test(bone.name));
    const exact = (names: readonly string[]) => {
      const byName = new Map<string, THREE.Bone[]>();
      for (const bone of bones) {
        const matches = byName.get(bone.name) ?? [];
        matches.push(bone);
        byName.set(bone.name, matches);
      }
      return names.flatMap((name) => {
        const runtimeName = THREE.PropertyBinding.sanitizeNodeName(name);
        return byName.get(name) ?? byName.get(runtimeName) ?? [];
      });
    };
    const fallbackHead = named(/(?:Head|head)/);
    const channels: RigChannels = {
      head: toChannels(
        channelMap
          ? exact(channelMap.head)
          : // Older last-good catalogs did not persist a channel profile.
            // New publications always provide exact, validated names.
            slug === "gouldian-finch"
            ? []
            : slug === "keel-billed-toucan"
              ? named(/^bone_(?:15|16)$/)
              : fallbackHead,
      ),
      spine: toChannels(channelMap ? exact(channelMap.spine) : named(/Spine/)),
      leftLimb: toChannels(
        channelMap ? exact(channelMap.leftLimb) : named(/Left_Limb/),
      ),
      rightLimb: toChannels(
        channelMap ? exact(channelMap.rightLimb) : named(/Right_Limb/),
      ),
    };
    const mappedChannelCount =
      channels.head.length +
      channels.spine.length +
      channels.leftLimb.length +
      channels.rightLimb.length;
    const expectedChannelCount = channelMap
      ? channelMap.head.length +
        channelMap.spine.length +
        channelMap.leftLimb.length +
        channelMap.rightLimb.length
      : mappedChannelCount;

    return {
      scene: clone,
      channels,
      ownedMaterials,
      ownedSkeletons,
      report: {
        slug,
        skinCount,
        boneCount: bones.length,
        headBones: channels.head.length,
        spineBones: channels.spine.length,
        leftLimbBones: channels.leftLimb.length,
        rightLimbBones: channels.rightLimb.length,
        profileComplete:
          mappedChannelCount > 0 && mappedChannelCount === expectedChannelCount,
      } satisfies BirdRigReport,
    };
  }, [channelMap, flight, gltf.scene, perchAnchor, perchOffset, restYaw, slug]);

  useEffect(() => {
    onRigReady?.(normalized.report);
  }, [normalized.report, onRigReady]);

  useEffect(
    () => () => {
      // R3F intentionally does not auto-dispose resources supplied through a
      // primitive. Geometry and textures remain owned by the shared useGLTF
      // cache; only resources created by this clone are released here.
      normalized.ownedMaterials.forEach((material) => material.dispose());
      normalized.ownedSkeletons.forEach((skeleton) => skeleton.dispose());
    },
    [normalized],
  );

  useFrame(({ clock }) => {
    const channels = normalized.channels;
    if (reducedMotion) {
      resetChannels(channels);
      return;
    }

    const time = clock.elapsedTime;
    const temperament =
      personality === "lively" ? 1.18 : personality === "curious" ? 1 : 0.78;
    const holdDuration =
      personality === "lively" ? 1.75 : personality === "curious" ? 2.35 : 3.1;
    const localTime = time + phase * 0.73;
    const lookIndex = Math.floor(localTime / holdDuration);
    const lookProgress = (localTime / holdDuration) % 1;
    const saccade = smoothStep01(Math.min(1, lookProgress / 0.075));
    const previousYaw =
      (seededUnit(lookIndex - 1, phase) - 0.5) * 0.38 * temperament;
    const targetYaw = (seededUnit(lookIndex, phase) - 0.5) * 0.38 * temperament;
    const previousTilt =
      (seededUnit(lookIndex - 1, phase + 11.7) - 0.5) * 0.12 * temperament;
    const targetTilt =
      (seededUnit(lookIndex, phase + 11.7) - 0.5) * 0.12 * temperament;
    let headYaw = THREE.MathUtils.lerp(previousYaw, targetYaw, saccade);
    let headTilt = THREE.MathUtils.lerp(previousTilt, targetTilt, saccade);

    // A short, occasional preen gesture replaces endless sine-wave nodding.
    // It remains subtle because these source meshes were generated with folded
    // wings, not in a purpose-built animation pose.
    const behaviorCycle = (localTime + phase * 1.9) % 13.5;
    const preen =
      behaviorCycle > 9.7 && behaviorCycle < 11.25
        ? Math.sin(((behaviorCycle - 9.7) / 1.55) * Math.PI)
        : 0;
    headYaw += preen * (personality === "calm" ? 0.2 : 0.28);
    headTilt -= preen * 0.13;

    channels.head.forEach((channel, index) => {
      const share = 1 / Math.max(1, Math.min(channels.head.length, 3));
      const falloff = index < 3 ? 1 : 0.35;
      applyLocalRotation(
        channel,
        headTilt * share * falloff,
        headYaw * share * falloff,
        -headTilt * 0.3 * share * falloff,
      );
    });

    const balance =
      Math.sin(time * 0.61 + phase) * 0.012 +
      Math.sin(time * 0.23 + phase * 2.1) * 0.006;
    const breath = Math.sin(time * 2.05 + phase) * 0.008;
    channels.spine.forEach((channel, index) => {
      const falloff = 1 / (index + 1);
      applyLocalRotation(
        channel,
        breath * 0.45 * falloff,
        balance * 0.2 * falloff,
        balance * falloff,
      );
    });

    const hopWave =
      motion === "hop"
        ? Math.pow(Math.max(0, Math.sin(time * 1.12 + phase)), 18)
        : 0;
    const wingSettle =
      Math.sin(time * 0.47 + phase * 1.3) * 0.009 +
      Math.sin(time * 0.17 + phase) * 0.006;
    channels.leftLimb.forEach((channel, index) => {
      const falloff = 1 / (index + 1);
      applyLocalRotation(
        channel,
        (wingSettle - hopWave * 0.045) * falloff,
        0,
        (0.008 + hopWave * 0.035) * falloff,
      );
    });
    channels.rightLimb.forEach((channel, index) => {
      const falloff = 1 / (index + 1);
      applyLocalRotation(
        channel,
        (-wingSettle - hopWave * 0.045) * falloff,
        0,
        (-0.008 - hopWave * 0.035) * falloff,
      );
    });
  });

  return <primitive object={normalized.scene} />;
}

function applyLocalRotation(
  channel: BoneChannel,
  x: number,
  y: number,
  z: number,
): void {
  eulerScratch.set(x, y, z, "XYZ");
  rotationScratch.setFromEuler(eulerScratch);
  channel.bone.quaternion.copy(channel.rest).multiply(rotationScratch);
}

function resetChannels(channels: RigChannels): void {
  for (const channel of [
    ...channels.head,
    ...channels.spine,
    ...channels.leftLimb,
    ...channels.rightLimb,
  ]) {
    channel.bone.quaternion.copy(channel.rest);
  }
}

function seededUnit(index: number, salt: number): number {
  const value = Math.sin(index * 91.17 + salt * 173.31) * 43_758.545_312_3;
  return value - Math.floor(value);
}

function smoothStep01(value: number): number {
  return value * value * (3 - 2 * value);
}

function normalizeBirdMaterial(material: THREE.Material): THREE.Material {
  const clone = material.clone();
  if (clone instanceof THREE.MeshStandardMaterial) {
    // Provider meshes occasionally encode feathers as metallic. Organic
    // plumage reads more naturally with a broad, matte highlight.
    clone.metalness = 0;
    clone.roughness = Math.max(clone.roughness, 0.66);
    clone.envMapIntensity = Math.min(clone.envMapIntensity, 0.72);
    clone.needsUpdate = true;
  }
  return clone;
}

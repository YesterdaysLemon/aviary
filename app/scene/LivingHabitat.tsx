"use client";

import { useFrame } from "@react-three/fiber";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type RefObject,
} from "react";
import * as THREE from "three";
import type { BirdRecord } from "../birds";
import {
  applyInstanceTransforms,
  composeInstanceMatrix,
  createBranchNetworkGeometry,
  createButterflyGeometry,
  createFernFrondGeometry,
  createPointCloud,
  createSeededRandom,
  createVineGeometry,
  randomRange,
  scatterInAnnulus,
  type BranchSegment,
  type InstanceTransform,
  type ScatterExclusion,
  type Vector3Tuple,
} from "./proceduralGeometry";

export type HabitatQuality = "high" | "balanced" | "lite";

export type LivingHabitatProps = {
  birds: readonly BirdRecord[];
  quality: HabitatQuality;
  reducedMotion: boolean;
};

export type HabitatCapabilitySummary = {
  profile: HabitatQuality;
  approximateDrawCalls: number;
  instances: number;
  animatedAccents: number;
  deterministic: true;
  reducedMotionStatic: boolean;
  decorativeRaycasts: false;
  sightlineClearance: number;
};

type HabitatProfile = {
  treeLeaves: number;
  ferns: number;
  rocks: number;
  litter: number;
  vineCount: number;
  waterPads: number;
  mist: number;
  insects: number;
  butterflies: number;
};

const QUALITY_PROFILES: Record<HabitatQuality, HabitatProfile> = {
  high: {
    treeLeaves: 280,
    ferns: 116,
    rocks: 34,
    litter: 126,
    vineCount: 7,
    waterPads: 12,
    mist: 74,
    insects: 22,
    butterflies: 8,
  },
  balanced: {
    treeLeaves: 190,
    ferns: 76,
    rocks: 24,
    litter: 82,
    vineCount: 5,
    waterPads: 8,
    mist: 44,
    insects: 14,
    butterflies: 5,
  },
  lite: {
    treeLeaves: 112,
    ferns: 42,
    rocks: 15,
    litter: 44,
    vineCount: 3,
    waterPads: 5,
    mist: 22,
    insects: 7,
    butterflies: 3,
  },
};

const CENTER_CLEARANCE = 3.65;
const NO_RAYCAST: THREE.Object3D["raycast"] = () => undefined;
const _animatedMatrix = new THREE.Matrix4();
const _animatedColor = new THREE.Color();

const LEFT_TREE_SEGMENTS: readonly BranchSegment[] = [
  {
    start: [0, 0, 0],
    end: [0.18, 3.4, 0.04],
    startRadius: 0.55,
    endRadius: 0.38,
    radialSegments: 9,
  },
  {
    start: [0.18, 3.15, 0.04],
    end: [-1.25, 5.15, -0.3],
    startRadius: 0.31,
    endRadius: 0.14,
  },
  {
    start: [0.2, 3.05, 0.02],
    end: [1.32, 5.55, 0.25],
    startRadius: 0.29,
    endRadius: 0.13,
  },
  {
    start: [0.05, 2.2, 0],
    end: [-1.65, 3.78, 0.72],
    startRadius: 0.25,
    endRadius: 0.1,
  },
  {
    start: [0.18, 3.85, 0.05],
    end: [0.1, 6.4, -0.22],
    startRadius: 0.25,
    endRadius: 0.11,
  },
];

const RIGHT_TREE_SEGMENTS: readonly BranchSegment[] = [
  {
    start: [0, 0, 0],
    end: [-0.08, 3.6, 0.05],
    startRadius: 0.52,
    endRadius: 0.36,
    radialSegments: 9,
  },
  {
    start: [-0.06, 2.95, 0.04],
    end: [-1.55, 4.85, 0.5],
    startRadius: 0.3,
    endRadius: 0.13,
  },
  {
    start: [-0.04, 3.18, 0.05],
    end: [1.4, 5.25, -0.35],
    startRadius: 0.28,
    endRadius: 0.13,
  },
  {
    start: [0, 2.22, 0.02],
    end: [1.72, 3.88, 0.62],
    startRadius: 0.24,
    endRadius: 0.1,
  },
  {
    start: [-0.03, 3.82, 0.04],
    end: [-0.35, 6.2, -0.18],
    startRadius: 0.24,
    endRadius: 0.1,
  },
];

const LEAF_COLORS = [
  "#244f37",
  "#326444",
  "#42764b",
  "#5b8250",
  "#77945a",
] as const;
const FERN_COLORS = ["#315d3c", "#466f43", "#65834d"] as const;
const ROCK_COLORS = ["#55675b", "#68766a", "#7d806f", "#4d5b51"] as const;
const LITTER_COLORS = ["#7b5938", "#9a7445", "#5f5535", "#ae8a53"] as const;
const BUTTERFLY_COLORS = ["#e7bc52", "#d66b43", "#6fa99c", "#eee0a4"] as const;

export function getHabitatCapabilities(
  quality: HabitatQuality,
  reducedMotion: boolean,
): HabitatCapabilitySummary {
  const profile = QUALITY_PROFILES[quality];
  const instances =
    profile.treeLeaves +
    profile.ferns +
    profile.rocks +
    profile.litter +
    profile.waterPads +
    profile.butterflies;
  return {
    profile: quality,
    // Two branch/leaf tree pairs (4), resident perches (1), understory (3),
    // vines (1), water garden (4), and atmospheric accents (3).
    approximateDrawCalls: 16,
    instances,
    animatedAccents: reducedMotion
      ? 0
      : profile.mist + profile.insects + profile.butterflies,
    deterministic: true,
    reducedMotionStatic: reducedMotion,
    decorativeRaycasts: false,
    sightlineClearance: CENTER_CLEARANCE,
  };
}

export function LivingHabitat({
  birds,
  quality,
  reducedMotion,
}: LivingHabitatProps) {
  const profile = QUALITY_PROFILES[quality];
  const exclusions = useMemo(() => createSightlineExclusions(birds), [birds]);
  const capabilities = useMemo(
    () => getHabitatCapabilities(quality, reducedMotion),
    [quality, reducedMotion],
  );

  useEffect(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      'canvas[data-testid="aviary-webgl"]',
    );
    if (!canvas) return;
    canvas.dataset.habitat = "living";
    canvas.dataset.habitatProfile = capabilities.profile;
    canvas.dataset.habitatInstances = String(capabilities.instances);
    canvas.dataset.habitatDrawCalls = String(capabilities.approximateDrawCalls);
    canvas.dataset.habitatMotion = reducedMotion ? "static" : "ambient";
    canvas.dataset.habitatBirds = birds.map((bird) => bird.id).join(",");
  }, [birds, capabilities, reducedMotion]);

  return (
    <group
      name="living-habitat"
      userData={{
        deterministic: true,
        profile: quality,
        sightlineClearance: CENTER_CLEARANCE,
      }}
    >
      <TreePair leafCount={profile.treeLeaves} reducedMotion={reducedMotion} />
      <BirdPerches birds={birds} />
      <Understory
        exclusions={exclusions}
        profile={profile}
        reducedMotion={reducedMotion}
      />
      <RearVines count={profile.vineCount} />
      <WaterGarden padCount={profile.waterPads} quality={quality} />
      <HabitatAtmosphere
        butterflyCount={profile.butterflies}
        insectCount={profile.insects}
        mistCount={profile.mist}
        reducedMotion={reducedMotion}
      />
    </group>
  );
}

function BirdPerches({ birds }: { birds: readonly BirdRecord[] }) {
  const geometry = useMemo(() => {
    const segments: BranchSegment[] = [];
    for (const bird of birds) {
      if (bird.motion === "flight") continue;
      const [x, y, z] = bird.perch;
      const outward = new THREE.Vector2(x, z);
      if (outward.lengthSq() < 0.01) outward.set(1, 0);
      outward.normalize();
      const tangent = new THREE.Vector2(
        Math.cos(bird.facing),
        -Math.sin(bird.facing),
      );
      const radius =
        bird.rigProfile?.gripRadius ??
        THREE.MathUtils.clamp(0.075 * bird.scale, 0.055, 0.105);
      const anchorSign = tangent.dot(outward) >= 0 ? 1 : -1;
      const anchorX = x + tangent.x * anchorSign * 1.5;
      const anchorZ = z + tangent.y * anchorSign * 1.5;

      // Each perch grows in from the habitat edge, continues just beyond the
      // feet, and forks once. That makes the birds feel placed in a living
      // canopy instead of hovering at arbitrary scene coordinates.
      segments.push(
        {
          start: [
            x - tangent.x * 1.45,
            y - radius * 0.92,
            z - tangent.y * 1.45,
          ],
          end: [x + tangent.x * 1.65, y - radius * 0.86, z + tangent.y * 1.65],
          startRadius: radius * 0.8,
          endRadius: radius,
          radialSegments: 8,
        },
        {
          start: [
            anchorX + outward.x * 2.35,
            y - 0.58,
            anchorZ + outward.y * 2.35,
          ],
          end: [anchorX, y - radius * 0.9, anchorZ],
          startRadius: radius * 1.5,
          endRadius: radius * 0.78,
          radialSegments: 8,
        },
        {
          start: [x - tangent.x * 0.55, y - radius * 0.9, z - tangent.y * 0.55],
          end: [
            x - tangent.x * 1.15 - outward.x * 0.35,
            y + 0.16,
            z - tangent.y * 1.15 - outward.y * 0.35,
          ],
          startRadius: radius * 0.6,
          endRadius: radius * 0.26,
          radialSegments: 7,
        },
      );
    }
    return createBranchNetworkGeometry(segments);
  }, [birds]);

  return (
    <mesh
      castShadow
      geometry={geometry}
      name="resident-perches"
      raycast={NO_RAYCAST}
      receiveShadow
    >
      <meshStandardMaterial color="#51422f" roughness={0.99} />
    </mesh>
  );
}

function createSightlineExclusions(
  birds: readonly BirdRecord[],
): ScatterExclusion[] {
  const exclusions: ScatterExclusion[] = [
    { x: 0, z: 0, radius: CENTER_CLEARANCE },
    { x: 4.7, z: 3.75, radius: 2.05 },
  ];
  for (const bird of birds) {
    if (bird.motion === "flight") continue;
    exclusions.push({
      x: bird.perch[0],
      z: bird.perch[2],
      radius: Math.max(1.15, bird.scale * 1.3),
    });
  }
  return exclusions;
}

function useStaticInstances(
  reference: RefObject<THREE.InstancedMesh | null>,
  transforms: readonly InstanceTransform[],
) {
  useLayoutEffect(() => {
    if (!reference.current) return;
    applyInstanceTransforms(
      reference.current,
      transforms,
      THREE.StaticDrawUsage,
    );
  }, [reference, transforms]);
}

function TreePair({
  leafCount,
  reducedMotion,
}: {
  leafCount: number;
  reducedMotion: boolean;
}) {
  const firstCount = Math.ceil(leafCount / 2);
  const secondCount = leafCount - firstCount;
  return (
    <group name="edge-trees">
      <HabitatTree
        leafCount={firstCount}
        position={[-5.35, 0, -3.72]}
        reducedMotion={reducedMotion}
        rotation={[0.02, 0.3, 0.045]}
        seed="canopy-left-tree-v2"
        segments={LEFT_TREE_SEGMENTS}
      />
      <HabitatTree
        leafCount={secondCount}
        position={[5.5, 0, -4.05]}
        reducedMotion={reducedMotion}
        rotation={[-0.01, -0.36, -0.04]}
        seed="canopy-right-tree-v2"
        segments={RIGHT_TREE_SEGMENTS}
      />
    </group>
  );
}

function HabitatTree({
  segments,
  leafCount,
  seed,
  position,
  rotation,
  reducedMotion,
}: {
  segments: readonly BranchSegment[];
  leafCount: number;
  seed: string;
  position: Vector3Tuple;
  rotation: Vector3Tuple;
  reducedMotion: boolean;
}) {
  const tree = useRef<THREE.Group>(null);
  const leaves = useRef<THREE.InstancedMesh>(null);
  const branchGeometry = useMemo(
    () => createBranchNetworkGeometry(segments),
    [segments],
  );
  const leafGeometry = useMemo(() => {
    const geometry = new THREE.SphereGeometry(0.42, 7, 5);
    geometry.scale(1, 0.32, 0.58);
    return geometry;
  }, []);
  const leafTransforms = useMemo(
    () => createTreeLeaves(segments, leafCount, seed),
    [leafCount, seed, segments],
  );
  useStaticInstances(leaves, leafTransforms);

  useFrame(({ clock }) => {
    if (!tree.current || reducedMotion) return;
    const time = clock.elapsedTime;
    tree.current.rotation.z =
      rotation[2] + Math.sin(time * 0.19 + leafCount) * 0.009;
    tree.current.rotation.x =
      rotation[0] + Math.sin(time * 0.14 + leafCount * 0.1) * 0.004;
  });

  return (
    <group ref={tree} position={position} rotation={rotation}>
      <mesh
        castShadow
        geometry={branchGeometry}
        raycast={NO_RAYCAST}
        receiveShadow
      >
        <meshStandardMaterial color="#584a38" roughness={0.98} />
      </mesh>
      <instancedMesh
        args={[leafGeometry, undefined, leafTransforms.length]}
        castShadow
        frustumCulled
        raycast={NO_RAYCAST}
        receiveShadow
        ref={leaves}
      >
        <meshStandardMaterial roughness={0.88} />
      </instancedMesh>
    </group>
  );
}

function createTreeLeaves(
  segments: readonly BranchSegment[],
  count: number,
  seed: string,
): InstanceTransform[] {
  const random = createSeededRandom(seed);
  const tips = segments
    .slice(1)
    .map((segment) => new THREE.Vector3(...segment.end));
  const transforms: InstanceTransform[] = [];
  for (let index = 0; index < count; index += 1) {
    const tip = tips[index % tips.length];
    const angle = random() * Math.PI * 2;
    const radius = Math.pow(random(), 0.58) * 1.5;
    const heightBias = (random() - 0.45) * 1.25;
    const size = randomRange(random, 0.72, 1.32);
    transforms.push({
      position: [
        tip.x + Math.cos(angle) * radius,
        tip.y + heightBias,
        tip.z + Math.sin(angle) * radius * 0.8,
      ],
      rotation: [
        (random() - 0.5) * 0.8,
        random() * Math.PI * 2,
        (random() - 0.5) * 0.7,
      ],
      scale: [size, size, size],
      phase: random() * Math.PI * 2,
      color: LEAF_COLORS[Math.floor(random() * LEAF_COLORS.length)],
    });
  }
  return transforms;
}

function Understory({
  exclusions,
  profile,
  reducedMotion,
}: {
  exclusions: readonly ScatterExclusion[];
  profile: HabitatProfile;
  reducedMotion: boolean;
}) {
  const ferns = useRef<THREE.InstancedMesh>(null);
  const rocks = useRef<THREE.InstancedMesh>(null);
  const litter = useRef<THREE.InstancedMesh>(null);
  const fernGeometry = useMemo(() => createFernFrondGeometry(), []);
  const rockGeometry = useMemo(
    () => new THREE.DodecahedronGeometry(0.38, 0),
    [],
  );
  const litterGeometry = useMemo(() => {
    const geometry = new THREE.CircleGeometry(0.19, 5);
    geometry.rotateX(-Math.PI / 2);
    return geometry;
  }, []);
  const fernTransforms = useMemo(() => {
    const transforms = scatterInAnnulus({
      count: profile.ferns,
      seed: `fern-ring-${profile.ferns}`,
      innerRadius: 4.3,
      outerRadius: 7.55,
      exclusions,
      scale: [0.68, 1.48],
      tilt: 0.15,
      colors: FERN_COLORS,
    });
    return transforms.map((transform, index) => ({
      ...transform,
      rotation: [
        -0.08 + (index % 4) * 0.025,
        transform.rotation[1],
        (index % 2 === 0 ? -1 : 1) * 0.08,
      ] as Vector3Tuple,
      scale: [
        transform.scale[0] * 0.76,
        transform.scale[1] * 1.45,
        transform.scale[2],
      ] as Vector3Tuple,
    }));
  }, [exclusions, profile.ferns]);
  const rockTransforms = useMemo(
    () =>
      scatterInAnnulus({
        count: profile.rocks,
        seed: `moss-rocks-${profile.rocks}`,
        innerRadius: 4.55,
        outerRadius: 7.7,
        exclusions,
        y: 0.18,
        yJitter: 0.16,
        scale: [0.52, 1.38],
        tilt: 0.5,
        colors: ROCK_COLORS,
      }).map((transform) => ({
        ...transform,
        scale: [
          transform.scale[0] * 1.25,
          transform.scale[1] * 0.72,
          transform.scale[2],
        ] as Vector3Tuple,
      })),
    [exclusions, profile.rocks],
  );
  const litterTransforms = useMemo(
    () =>
      scatterInAnnulus({
        count: profile.litter,
        seed: `forest-litter-${profile.litter}`,
        innerRadius: 3.75,
        outerRadius: 7.85,
        exclusions,
        y: 0.025,
        yJitter: 0.012,
        scale: [0.5, 1.4],
        colors: LITTER_COLORS,
      }).map((transform, index) => ({
        ...transform,
        rotation: [
          0,
          transform.rotation[1],
          ((index % 5) - 2) * 0.045,
        ] as Vector3Tuple,
        scale: [
          transform.scale[0] * 1.25,
          transform.scale[1],
          transform.scale[2] * 0.72,
        ] as Vector3Tuple,
      })),
    [exclusions, profile.litter],
  );
  useStaticInstances(rocks, rockTransforms);
  useStaticInstances(litter, litterTransforms);

  useLayoutEffect(() => {
    if (!ferns.current) return;
    applyInstanceTransforms(
      ferns.current,
      fernTransforms,
      reducedMotion ? THREE.StaticDrawUsage : THREE.DynamicDrawUsage,
    );
  }, [fernTransforms, reducedMotion]);

  useFrame(({ clock }) => {
    if (!ferns.current || reducedMotion) return;
    const time = clock.elapsedTime;
    for (let index = 0; index < fernTransforms.length; index += 1) {
      const transform = fernTransforms[index];
      const sway = Math.sin(time * 0.42 + transform.phase) * 0.035;
      composeInstanceMatrix(transform, _animatedMatrix, [sway * 0.35, 0, sway]);
      ferns.current.setMatrixAt(index, _animatedMatrix);
    }
    ferns.current.instanceMatrix.needsUpdate = true;
  });

  return (
    <group name="instanced-understory">
      <instancedMesh
        args={[fernGeometry, undefined, fernTransforms.length]}
        castShadow
        raycast={NO_RAYCAST}
        ref={ferns}
      >
        <meshStandardMaterial roughness={0.9} side={THREE.DoubleSide} />
      </instancedMesh>
      <instancedMesh
        args={[rockGeometry, undefined, rockTransforms.length]}
        castShadow
        raycast={NO_RAYCAST}
        receiveShadow
        ref={rocks}
      >
        <meshStandardMaterial roughness={1} />
      </instancedMesh>
      <instancedMesh
        args={[litterGeometry, undefined, litterTransforms.length]}
        raycast={NO_RAYCAST}
        ref={litter}
      >
        <meshStandardMaterial roughness={1} side={THREE.DoubleSide} />
      </instancedMesh>
    </group>
  );
}

function RearVines({ count }: { count: number }) {
  const paths = useMemo(() => createVinePaths(count), [count]);
  const geometry = useMemo(() => createVineGeometry(paths), [paths]);
  return (
    <mesh
      geometry={geometry}
      name="rear-vines"
      position={[0, 0, -0.12]}
      raycast={NO_RAYCAST}
    >
      <meshStandardMaterial color="#365e3e" roughness={0.96} />
    </mesh>
  );
}

function createVinePaths(count: number): Vector3Tuple[][] {
  const random = createSeededRandom(`rear-vines-${count}`);
  return Array.from({ length: count }, (_, index) => {
    const x = -6.25 + (index / Math.max(1, count - 1)) * 12.5;
    const top = randomRange(random, 6.2, 8.15);
    const bottom = randomRange(random, 0.7, 2.3);
    const amplitude = randomRange(random, 0.22, 0.72);
    return Array.from({ length: 6 }, (__, pointIndex) => {
      const progress = pointIndex / 5;
      return [
        x +
          Math.sin(progress * Math.PI * 2 + index) *
            amplitude *
            (0.55 + progress * 0.45),
        top + (bottom - top) * progress,
        -7.36 + Math.cos(progress * Math.PI * 3 + index) * 0.18,
      ] as Vector3Tuple;
    });
  });
}

function WaterGarden({
  padCount,
  quality,
}: {
  padCount: number;
  quality: HabitatQuality;
}) {
  const pads = useRef<THREE.InstancedMesh>(null);
  const padGeometry = useMemo(() => {
    const geometry = new THREE.CircleGeometry(0.26, 14);
    geometry.rotateX(-Math.PI / 2);
    return geometry;
  }, []);
  const padTransforms = useMemo(() => {
    const random = createSeededRandom(`water-pads-${padCount}`);
    return Array.from({ length: padCount }, (_, index) => {
      const angle = random() * Math.PI * 2;
      const radius = Math.sqrt(random()) * 1.28;
      const size = randomRange(random, 0.7, 1.32);
      return {
        position: [
          4.7 + Math.cos(angle) * radius,
          0.105 + index * 0.0003,
          3.75 + Math.sin(angle) * radius,
        ],
        rotation: [0, random() * Math.PI * 2, 0],
        scale: [size, size, size],
        phase: random() * Math.PI * 2,
        color: index % 3 === 0 ? "#5f8152" : "#426f4d",
      } satisfies InstanceTransform;
    });
  }, [padCount]);
  useStaticInstances(pads, padTransforms);

  return (
    <group name="shallow-water-garden">
      <mesh
        position={[4.7, 0.018, 3.75]}
        raycast={NO_RAYCAST}
        receiveShadow
        rotation={[-Math.PI / 2, 0, 0]}
      >
        <circleGeometry args={[1.72, 32]} />
        <meshStandardMaterial color="#384d42" roughness={0.94} />
      </mesh>
      <mesh
        position={[4.7, 0.075, 3.75]}
        raycast={NO_RAYCAST}
        rotation={[-Math.PI / 2, 0, 0]}
        renderOrder={1}
      >
        <circleGeometry args={[1.53, quality === "lite" ? 24 : 40]} />
        <meshStandardMaterial
          color="#5f8e83"
          depthWrite={false}
          metalness={0.12}
          opacity={0.72}
          roughness={0.2}
          transparent
        />
      </mesh>
      <mesh
        position={[4.7, 0.09, 3.75]}
        raycast={NO_RAYCAST}
        rotation={[-Math.PI / 2, 0, 0]}
      >
        <ringGeometry args={[1.5, 1.75, 36]} />
        <meshStandardMaterial color="#71806b" roughness={0.98} />
      </mesh>
      <instancedMesh
        args={[padGeometry, undefined, padTransforms.length]}
        raycast={NO_RAYCAST}
        ref={pads}
      >
        <meshStandardMaterial roughness={0.82} side={THREE.DoubleSide} />
      </instancedMesh>
    </group>
  );
}

function HabitatAtmosphere({
  mistCount,
  insectCount,
  butterflyCount,
  reducedMotion,
}: {
  mistCount: number;
  insectCount: number;
  butterflyCount: number;
  reducedMotion: boolean;
}) {
  return (
    <group name="habitat-atmosphere">
      <Mist count={mistCount} reducedMotion={reducedMotion} />
      <Insects count={insectCount} reducedMotion={reducedMotion} />
      <Butterflies count={butterflyCount} reducedMotion={reducedMotion} />
    </group>
  );
}

function Mist({
  count,
  reducedMotion,
}: {
  count: number;
  reducedMotion: boolean;
}) {
  const points = useRef<THREE.Points>(null);
  const basePositions = useMemo(
    () =>
      createPointCloud(count, `garden-mist-${count}`, {
        x: [-7.1, 7.1],
        y: [0.18, 2.2],
        z: [-6.7, 5.9],
      }),
    [count],
  );
  const positions = useMemo(() => basePositions.slice(), [basePositions]);

  useFrame(({ clock }) => {
    if (!points.current || reducedMotion) return;
    const attribute = points.current.geometry.getAttribute(
      "position",
    ) as THREE.BufferAttribute;
    const array = attribute.array as Float32Array;
    for (let index = 0; index < count; index += 1) {
      const offset = index * 3;
      array[offset] =
        basePositions[offset] +
        Math.sin(clock.elapsedTime * 0.09 + index * 1.37) * 0.18;
      array[offset + 1] =
        basePositions[offset + 1] +
        Math.sin(clock.elapsedTime * 0.12 + index * 0.73) * 0.08;
    }
    attribute.needsUpdate = true;
  });

  return (
    <points frustumCulled={false} raycast={NO_RAYCAST} ref={points}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
      </bufferGeometry>
      <pointsMaterial
        blending={THREE.AdditiveBlending}
        color="#d8e2cf"
        depthWrite={false}
        opacity={0.16}
        size={0.42}
        sizeAttenuation
        transparent
      />
    </points>
  );
}

function Insects({
  count,
  reducedMotion,
}: {
  count: number;
  reducedMotion: boolean;
}) {
  const points = useRef<THREE.Points>(null);
  const basePositions = useMemo(
    () =>
      createPointCloud(count, `insect-glints-${count}`, {
        x: [-6.4, 6.4],
        y: [0.9, 5.6],
        z: [-5.8, 5.2],
      }),
    [count],
  );
  const positions = useMemo(() => basePositions.slice(), [basePositions]);

  useFrame(({ clock }) => {
    if (!points.current || reducedMotion) return;
    const attribute = points.current.geometry.getAttribute(
      "position",
    ) as THREE.BufferAttribute;
    const array = attribute.array as Float32Array;
    for (let index = 0; index < count; index += 1) {
      const offset = index * 3;
      const time = clock.elapsedTime * (0.34 + (index % 5) * 0.035);
      array[offset] = basePositions[offset] + Math.sin(time + index) * 0.3;
      array[offset + 1] =
        basePositions[offset + 1] + Math.sin(time * 1.7 + index) * 0.13;
      array[offset + 2] =
        basePositions[offset + 2] + Math.cos(time * 0.8 + index) * 0.22;
    }
    attribute.needsUpdate = true;
  });

  return (
    <points raycast={NO_RAYCAST} ref={points}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
      </bufferGeometry>
      <pointsMaterial
        color="#f0ce72"
        depthWrite={false}
        opacity={0.68}
        size={0.055}
        sizeAttenuation
        transparent
      />
    </points>
  );
}

function Butterflies({
  count,
  reducedMotion,
}: {
  count: number;
  reducedMotion: boolean;
}) {
  const butterflies = useRef<THREE.InstancedMesh>(null);
  const geometry = useMemo(() => createButterflyGeometry(), []);
  const transforms = useMemo(() => createButterflyTransforms(count), [count]);

  useLayoutEffect(() => {
    if (!butterflies.current) return;
    applyInstanceTransforms(
      butterflies.current,
      transforms,
      reducedMotion ? THREE.StaticDrawUsage : THREE.DynamicDrawUsage,
    );
  }, [reducedMotion, transforms]);

  useFrame(({ clock }) => {
    if (!butterflies.current || reducedMotion) return;
    const time = clock.elapsedTime;
    for (let index = 0; index < transforms.length; index += 1) {
      const transform = transforms[index];
      const orbit = time * (0.08 + (index % 3) * 0.018) + transform.phase;
      composeInstanceMatrix(
        transform,
        _animatedMatrix,
        [
          Math.sin(time * 3.4 + transform.phase) * 0.1,
          Math.sin(orbit) * 0.24,
          Math.sin(time * 2.1 + transform.phase) * 0.08,
        ],
        [
          Math.cos(orbit) * 0.34,
          Math.sin(time * 0.55 + transform.phase) * 0.14,
          Math.sin(orbit) * 0.24,
        ],
      );
      butterflies.current.setMatrixAt(index, _animatedMatrix);
      _animatedColor.set(BUTTERFLY_COLORS[index % BUTTERFLY_COLORS.length]);
      butterflies.current.setColorAt(index, _animatedColor);
    }
    butterflies.current.instanceMatrix.needsUpdate = true;
    if (butterflies.current.instanceColor) {
      butterflies.current.instanceColor.needsUpdate = true;
    }
  });

  return (
    <instancedMesh
      args={[geometry, undefined, transforms.length]}
      raycast={NO_RAYCAST}
      ref={butterflies}
    >
      <meshStandardMaterial
        emissive="#5b4122"
        emissiveIntensity={0.08}
        roughness={0.72}
        side={THREE.DoubleSide}
      />
    </instancedMesh>
  );
}

function createButterflyTransforms(count: number): InstanceTransform[] {
  const random = createSeededRandom(`butterflies-${count}`);
  return Array.from({ length: count }, (_, index) => {
    const side = index % 2 === 0 ? -1 : 1;
    const size = randomRange(random, 0.48, 0.78);
    return {
      position: [
        side * randomRange(random, 3.75, 6.25),
        randomRange(random, 1.25, 4.2),
        randomRange(random, -4.8, 4.1),
      ],
      rotation: [
        randomRange(random, -0.18, 0.18),
        random() * Math.PI * 2,
        randomRange(random, -0.16, 0.16),
      ],
      scale: [size, size, size],
      phase: random() * Math.PI * 2,
      color: BUTTERFLY_COLORS[index % BUTTERFLY_COLORS.length],
    };
  });
}

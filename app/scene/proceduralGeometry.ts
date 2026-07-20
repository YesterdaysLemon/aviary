import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export type Vector3Tuple = readonly [number, number, number];

export type InstanceTransform = {
  position: Vector3Tuple;
  rotation: Vector3Tuple;
  scale: Vector3Tuple;
  phase: number;
  color?: THREE.ColorRepresentation;
};

export type ScatterExclusion = {
  x: number;
  z: number;
  radius: number;
};

export type AnnulusScatterOptions = {
  count: number;
  seed: string | number;
  innerRadius: number;
  outerRadius: number;
  y?: number;
  yJitter?: number;
  ellipse?: readonly [number, number];
  exclusions?: readonly ScatterExclusion[];
  scale?: readonly [number, number];
  tilt?: number;
  colors?: readonly THREE.ColorRepresentation[];
};

export type BranchSegment = {
  start: Vector3Tuple;
  end: Vector3Tuple;
  startRadius: number;
  endRadius: number;
  radialSegments?: number;
};

const UP = new THREE.Vector3(0, 1, 0);
const _position = new THREE.Vector3();
const _rotation = new THREE.Euler();
const _quaternion = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _matrix = new THREE.Matrix4();
const _color = new THREE.Color();

/**
 * Stable FNV-1a hash with a final avalanche. The same seed always produces the
 * same habitat layout across browsers and server/client renders.
 */
export function hashSeed(seed: string | number): number {
  const value = String(seed);
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/** A compact deterministic PRNG based on Mulberry32. */
export function createSeededRandom(seed: string | number): () => number {
  let state = hashSeed(seed);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomRange(
  random: () => number,
  minimum: number,
  maximum: number,
): number {
  return minimum + (maximum - minimum) * random();
}

export function isOutsideExclusions(
  x: number,
  z: number,
  exclusions: readonly ScatterExclusion[],
): boolean {
  return exclusions.every((exclusion) => {
    const deltaX = x - exclusion.x;
    const deltaZ = z - exclusion.z;
    return (
      deltaX * deltaX + deltaZ * deltaZ >= exclusion.radius * exclusion.radius
    );
  });
}

/**
 * Produces even-looking deterministic edge scatter. Radius uses sqrt sampling
 * to avoid crowding the inner band; a golden-angle fallback guarantees the
 * requested count even when exclusions are unusually dense.
 */
export function scatterInAnnulus({
  count,
  seed,
  innerRadius,
  outerRadius,
  y = 0,
  yJitter = 0,
  ellipse = [1, 1],
  exclusions = [],
  scale = [0.8, 1.2],
  tilt = 0,
  colors = [],
}: AnnulusScatterOptions): InstanceTransform[] {
  const random = createSeededRandom(seed);
  const result: InstanceTransform[] = [];
  const maximumAttempts = Math.max(96, count * 64);

  for (
    let attempt = 0;
    attempt < maximumAttempts && result.length < count;
    attempt += 1
  ) {
    const angle = random() * Math.PI * 2;
    const radius = Math.sqrt(
      random() * (outerRadius * outerRadius - innerRadius * innerRadius) +
        innerRadius * innerRadius,
    );
    const x = Math.cos(angle) * radius * ellipse[0];
    const z = Math.sin(angle) * radius * ellipse[1];
    if (!isOutsideExclusions(x, z, exclusions)) continue;

    const size = randomRange(random, scale[0], scale[1]);
    result.push({
      position: [x, y + (random() - 0.5) * yJitter, z],
      rotation: [
        (random() - 0.5) * tilt,
        random() * Math.PI * 2,
        (random() - 0.5) * tilt,
      ],
      scale: [size, size, size],
      phase: random() * Math.PI * 2,
      color:
        colors.length > 0
          ? colors[Math.floor(random() * colors.length) % colors.length]
          : undefined,
    });
  }

  let fallbackIndex = 0;
  while (result.length < count && fallbackIndex < count * 12) {
    const angle = fallbackIndex * 2.399963229728653 + random() * 0.12;
    const band =
      innerRadius +
      (outerRadius - innerRadius) * (0.22 + 0.72 * ((fallbackIndex % 7) / 6));
    const x = Math.cos(angle) * band * ellipse[0];
    const z = Math.sin(angle) * band * ellipse[1];
    fallbackIndex += 1;
    if (!isOutsideExclusions(x, z, exclusions)) continue;
    const size = randomRange(random, scale[0], scale[1]);
    result.push({
      position: [x, y, z],
      rotation: [0, angle, 0],
      scale: [size, size, size],
      phase: random() * Math.PI * 2,
      color:
        colors.length > 0
          ? colors[Math.floor(random() * colors.length) % colors.length]
          : undefined,
    });
  }

  return result;
}

export function applyInstanceTransforms(
  mesh: THREE.InstancedMesh,
  transforms: readonly InstanceTransform[],
  usage: THREE.Usage = THREE.StaticDrawUsage,
): void {
  mesh.instanceMatrix.setUsage(usage);
  for (let index = 0; index < transforms.length; index += 1) {
    const transform = transforms[index];
    _position.fromArray(transform.position);
    _rotation.set(...transform.rotation);
    _quaternion.setFromEuler(_rotation);
    _scale.fromArray(transform.scale);
    _matrix.compose(_position, _quaternion, _scale);
    mesh.setMatrixAt(index, _matrix);
    if (transform.color !== undefined) {
      _color.set(transform.color);
      mesh.setColorAt(index, _color);
    }
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
}

export function composeInstanceMatrix(
  transform: InstanceTransform,
  target: THREE.Matrix4,
  rotationOffset: Vector3Tuple = [0, 0, 0],
  positionOffset: Vector3Tuple = [0, 0, 0],
): THREE.Matrix4 {
  _position.set(
    transform.position[0] + positionOffset[0],
    transform.position[1] + positionOffset[1],
    transform.position[2] + positionOffset[2],
  );
  _rotation.set(
    transform.rotation[0] + rotationOffset[0],
    transform.rotation[1] + rotationOffset[1],
    transform.rotation[2] + rotationOffset[2],
  );
  _quaternion.setFromEuler(_rotation);
  _scale.fromArray(transform.scale);
  return target.compose(_position, _quaternion, _scale);
}

export function createBranchNetworkGeometry(
  segments: readonly BranchSegment[],
): THREE.BufferGeometry {
  const geometries = segments.map((segment) => {
    const start = new THREE.Vector3(...segment.start);
    const end = new THREE.Vector3(...segment.end);
    const direction = end.clone().sub(start);
    const length = Math.max(direction.length(), 0.001);
    const geometry = new THREE.CylinderGeometry(
      segment.endRadius,
      segment.startRadius,
      length,
      segment.radialSegments ?? 8,
      1,
      false,
    );
    const quaternion = new THREE.Quaternion().setFromUnitVectors(
      UP,
      direction.normalize(),
    );
    const midpoint = start.add(end).multiplyScalar(0.5);
    geometry.applyQuaternion(quaternion);
    geometry.translate(midpoint.x, midpoint.y, midpoint.z);
    return geometry;
  });
  const merged = mergeGeometries(geometries, false);
  for (const geometry of geometries) geometry.dispose();
  if (!merged) {
    throw new Error("Unable to build the procedural tree geometry.");
  }
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

export function createFernFrondGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const segments = 7;
  const addTriangle = (
    first: Vector3Tuple,
    second: Vector3Tuple,
    third: Vector3Tuple,
  ) => {
    positions.push(...first, ...second, ...third);
  };

  for (let index = 0; index < segments; index += 1) {
    const lower = index / segments;
    const upper = (index + 1) / segments;
    const width = Math.sin((lower * 0.88 + 0.08) * Math.PI) * 0.34;
    const bend = lower * lower * 0.16;
    const center: Vector3Tuple = [bend, lower, 0];
    const nextCenter: Vector3Tuple = [upper * upper * 0.16, upper, 0];
    const lift = index % 2 === 0 ? 0.035 : -0.035;
    addTriangle(center, [-width, lower + 0.095, lift], nextCenter);
    addTriangle(center, [width, lower + 0.095, -lift], nextCenter);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(positions, 3),
  );
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export function createButterflyGeometry(): THREE.BufferGeometry {
  const positions = new Float32Array([
    -0.02, 0, 0, -0.38, 0.08, 0.16, -0.18, 0.02, -0.26, 0.02, 0, 0, 0.38, 0.08,
    0.16, 0.18, 0.02, -0.26, -0.025, -0.02, -0.13, -0.025, -0.02, 0.15, 0.025,
    -0.02, 0.15, -0.025, -0.02, -0.13, 0.025, -0.02, 0.15, 0.025, -0.02, -0.13,
  ]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

export function createVineGeometry(
  paths: readonly (readonly Vector3Tuple[])[],
  radius = 0.025,
): THREE.BufferGeometry {
  const geometries = paths.map((path) => {
    const curve = new THREE.CatmullRomCurve3(
      path.map((point) => new THREE.Vector3(...point)),
      false,
      "catmullrom",
      0.45,
    );
    return new THREE.TubeGeometry(
      curve,
      Math.max(12, path.length * 8),
      radius,
      5,
      false,
    );
  });
  const merged = mergeGeometries(geometries, false);
  for (const geometry of geometries) geometry.dispose();
  if (!merged) {
    throw new Error("Unable to build the procedural vine geometry.");
  }
  merged.computeBoundingSphere();
  return merged;
}

export function createPointCloud(
  count: number,
  seed: string | number,
  bounds: {
    x: readonly [number, number];
    y: readonly [number, number];
    z: readonly [number, number];
  },
): Float32Array {
  const random = createSeededRandom(seed);
  const positions = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    const offset = index * 3;
    positions[offset] = randomRange(random, bounds.x[0], bounds.x[1]);
    positions[offset + 1] = randomRange(random, bounds.y[0], bounds.y[1]);
    positions[offset + 2] = randomRange(random, bounds.z[0], bounds.z[1]);
  }
  return positions;
}

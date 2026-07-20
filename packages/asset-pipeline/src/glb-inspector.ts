export type GlbInspection = {
  version: string;
  bytes: number;
  scenes: number;
  nodes: number;
  meshes: number;
  primitives: number;
  vertices: number;
  triangles: number;
  materials: number;
  textures: number;
  images: number;
  animations: number;
  skins: number;
  joints: number;
  jointNames: string[];
  duplicateJointNames: string[];
  runtimeJointNameCollisions: string[];
  unnamedJoints: number;
  skinning: GlbSkinningInspection;
  externalUris: string[];
  maxTextureDimension?: number;
  bounds?: {
    min: [number, number, number];
    max: [number, number, number];
    size: [number, number, number];
  };
};

export type GlbSkinningInspection = {
  valid: boolean;
  declaredSkins: number;
  usedSkins: number;
  skinnedNodes: number;
  skinnedPrimitives: number;
  jointAccessors: number;
  weightAccessors: number;
  weightedVertices: number;
  nonZeroWeightedVertices: number;
  invalidJointInfluences: number;
  invalidWeightVertices: number;
  weightSumRange?: {
    min: number;
    max: number;
  };
  issues: string[];
};

export type RestGeometryComparison = {
  passed: boolean;
  trianglesExact: boolean;
  sourceTriangles: number;
  candidateTriangles: number;
  vertexCoveragePassed: boolean;
  sourceVertices: number;
  candidateVertices: number;
  vertexCoverageRatio: number;
  normalizedBoundsPassed: boolean;
  normalizedBoundsDelta?: number;
  tolerances: {
    vertexCoverage: number;
    normalizedBounds: number;
  };
};

type GltfJson = {
  asset?: { version?: string };
  scenes?: unknown[];
  nodes?: Array<{ name?: string; mesh?: number; skin?: number }>;
  meshes?: Array<{
    primitives?: Array<{
      mode?: number;
      indices?: number;
      attributes?: Record<string, number>;
    }>;
  }>;
  accessors?: Array<{
    bufferView?: number;
    byteOffset?: number;
    componentType?: number;
    count?: number;
    type?: string;
    normalized?: boolean;
    sparse?: unknown;
    min?: number[];
    max?: number[];
  }>;
  materials?: unknown[];
  textures?: unknown[];
  images?: Array<{ uri?: string; bufferView?: number; mimeType?: string }>;
  buffers?: Array<{ uri?: string; byteLength?: number }>;
  bufferViews?: Array<{
    buffer?: number;
    byteOffset?: number;
    byteLength?: number;
    byteStride?: number;
  }>;
  animations?: unknown[];
  skins?: Array<{ joints?: number[] }>;
};

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
export const SKIN_WEIGHT_SUM_TOLERANCE = 0.01;
export const REST_GEOMETRY_VERTEX_COVERAGE_TOLERANCE = 0.02;
export const REST_GEOMETRY_NORMALIZED_BOUNDS_TOLERANCE = 0.02;

export function inspectGlb(data: Uint8Array): GlbInspection {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (bytes.byteLength < 20)
    throw new Error("GLB is shorter than the required header and JSON chunk.");
  if (bytes.readUInt32LE(0) !== GLB_MAGIC)
    throw new Error("Asset does not have the glTF binary magic header.");
  const version = bytes.readUInt32LE(4);
  if (version !== 2)
    throw new Error(`Unsupported GLB container version ${version}.`);
  const declaredLength = bytes.readUInt32LE(8);
  if (declaredLength !== bytes.byteLength)
    throw new Error("GLB declared length does not match the downloaded bytes.");

  let offset = 12;
  let json: GltfJson | undefined;
  let binary: Buffer | undefined;
  while (offset < bytes.byteLength) {
    if (offset + 8 > bytes.byteLength)
      throw new Error("GLB contains a truncated chunk header.");
    const chunkLength = bytes.readUInt32LE(offset);
    const chunkType = bytes.readUInt32LE(offset + 4);
    offset += 8;
    if (chunkLength % 4 !== 0 || offset + chunkLength > bytes.byteLength) {
      throw new Error("GLB contains an invalid chunk length.");
    }
    const chunk = bytes.subarray(offset, offset + chunkLength);
    offset += chunkLength;
    if (chunkType === JSON_CHUNK) {
      if (json) throw new Error("GLB contains more than one JSON chunk.");
      try {
        json = JSON.parse(
          chunk.toString("utf8").replace(/[\u0000\u0020]+$/g, ""),
        ) as GltfJson;
      } catch {
        throw new Error("GLB JSON chunk could not be parsed.");
      }
    } else if (chunkType === BIN_CHUNK) {
      if (binary) throw new Error("GLB contains more than one binary chunk.");
      binary = chunk;
    }
  }
  if (!json) throw new Error("GLB does not contain a JSON chunk.");
  if (json.asset?.version !== "2.0") throw new Error("Asset is not glTF 2.0.");

  const accessors = json.accessors ?? [];
  let primitives = 0;
  let vertices = 0;
  let triangles = 0;
  const positionBounds: Array<{ min: number[]; max: number[] }> = [];
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      primitives += 1;
      const accessorIndex = primitive.indices ?? primitive.attributes?.POSITION;
      const count =
        accessorIndex === undefined
          ? 0
          : Number(accessors[accessorIndex]?.count ?? 0);
      const position = primitive.attributes?.POSITION;
      const positionCount =
        position === undefined ? 0 : Number(accessors[position]?.count ?? 0);
      if (Number.isInteger(positionCount) && positionCount > 0) {
        vertices += positionCount;
      }
      const mode = primitive.mode ?? 4;
      if (mode === 4) triangles += Math.floor(count / 3);
      else if (mode === 5 || mode === 6) triangles += Math.max(0, count - 2);
      const accessor = position === undefined ? undefined : accessors[position];
      if (
        accessor?.min?.length === 3 &&
        accessor.max?.length === 3 &&
        accessor.min.every(Number.isFinite) &&
        accessor.max.every(Number.isFinite)
      ) {
        positionBounds.push({ min: accessor.min, max: accessor.max });
      }
    }
  }

  const externalUris = [
    ...(json.buffers ?? []).flatMap((buffer) =>
      buffer.uri ? [buffer.uri] : [],
    ),
    ...(json.images ?? []).flatMap((image) => (image.uri ? [image.uri] : [])),
  ];
  const maxTextureDimension = binary
    ? embeddedTextureDimension(json, binary)
    : undefined;
  const bounds = combineBounds(positionBounds);
  const jointNodeIndexes = new Set(
    (json.skins ?? []).flatMap((skin) => skin.joints ?? []),
  );
  const jointNames: string[] = [];
  const uniqueJointNames = new Set<string>();
  const duplicateJointNames = new Set<string>();
  const runtimeNameCounts = new Map<string, number>();
  for (const node of json.nodes ?? []) {
    if (typeof node.name !== "string" || node.name.trim().length === 0)
      continue;
    const runtimeName = sanitizeThreeNodeName(node.name);
    runtimeNameCounts.set(
      runtimeName,
      (runtimeNameCounts.get(runtimeName) ?? 0) + 1,
    );
  }
  const runtimeJointNameCollisions = new Set<string>();
  let unnamedJoints = 0;
  for (const jointNodeIndex of jointNodeIndexes) {
    const name = json.nodes?.[jointNodeIndex]?.name;
    if (typeof name !== "string" || name.trim().length === 0) {
      unnamedJoints += 1;
    } else if (uniqueJointNames.has(name)) {
      duplicateJointNames.add(name);
    } else {
      uniqueJointNames.add(name);
      jointNames.push(name);
      const runtimeName = sanitizeThreeNodeName(name);
      if ((runtimeNameCounts.get(runtimeName) ?? 0) > 1) {
        runtimeJointNameCollisions.add(runtimeName);
      }
    }
  }
  const skinning = inspectSkinning(json, binary);
  return {
    version: json.asset.version,
    bytes: bytes.byteLength,
    scenes: json.scenes?.length ?? 0,
    nodes: json.nodes?.length ?? 0,
    meshes: json.meshes?.length ?? 0,
    primitives,
    vertices,
    triangles,
    materials: json.materials?.length ?? 0,
    textures: json.textures?.length ?? 0,
    images: json.images?.length ?? 0,
    animations: json.animations?.length ?? 0,
    skins: json.skins?.length ?? 0,
    joints: jointNodeIndexes.size,
    jointNames,
    duplicateJointNames: [...duplicateJointNames],
    runtimeJointNameCollisions: [...runtimeJointNameCollisions],
    unnamedJoints,
    skinning,
    externalUris,
    maxTextureDimension,
    bounds,
  };
}

/**
 * Mirrors THREE.PropertyBinding.sanitizeNodeName, which GLTFLoader applies to
 * every loaded node. Persisted provider names may contain reserved separators
 * such as `::`; admission rejects names that become ambiguous after this step.
 */
export function sanitizeThreeNodeName(name: string): string {
  return name.replace(/\s/g, "_").replace(/[\[\]\.:/]/g, "");
}

/**
 * A rig provider may translate the bind pose and split a small number of seam
 * vertices while preserving the source surface. Admission therefore requires
 * exact triangle coverage, vertex coverage within 2%, and scale-independent
 * accessor-bound proportions within 2% on every axis.
 */
export function compareRestGeometry(
  source: GlbInspection,
  candidate: GlbInspection,
): RestGeometryComparison {
  const trianglesExact =
    source.triangles > 0 && candidate.triangles === source.triangles;
  const vertexCoverageRatio =
    source.vertices > 0 ? candidate.vertices / source.vertices : 0;
  const vertexCoveragePassed =
    source.vertices > 0 &&
    Number.isFinite(vertexCoverageRatio) &&
    Math.abs(vertexCoverageRatio - 1) <=
      REST_GEOMETRY_VERTEX_COVERAGE_TOLERANCE;
  const sourceBounds = normalizeBounds(source.bounds?.size);
  const candidateBounds = normalizeBounds(candidate.bounds?.size);
  const normalizedBoundsDelta =
    sourceBounds && candidateBounds
      ? Math.max(
          ...sourceBounds.map((value, index) =>
            Math.abs(value - candidateBounds[index]!),
          ),
        )
      : undefined;
  const normalizedBoundsPassed =
    normalizedBoundsDelta !== undefined &&
    normalizedBoundsDelta <= REST_GEOMETRY_NORMALIZED_BOUNDS_TOLERANCE;
  return {
    passed: trianglesExact && vertexCoveragePassed && normalizedBoundsPassed,
    trianglesExact,
    sourceTriangles: source.triangles,
    candidateTriangles: candidate.triangles,
    vertexCoveragePassed,
    sourceVertices: source.vertices,
    candidateVertices: candidate.vertices,
    vertexCoverageRatio: Number(vertexCoverageRatio.toFixed(6)),
    normalizedBoundsPassed,
    normalizedBoundsDelta:
      normalizedBoundsDelta === undefined
        ? undefined
        : Number(normalizedBoundsDelta.toFixed(6)),
    tolerances: {
      vertexCoverage: REST_GEOMETRY_VERTEX_COVERAGE_TOLERANCE,
      normalizedBounds: REST_GEOMETRY_NORMALIZED_BOUNDS_TOLERANCE,
    },
  };
}

type AccessorReader = {
  count: number;
  type: string;
  componentType: number;
  normalized: boolean;
  components: number;
  read: (element: number, component: number) => number;
};

function inspectSkinning(
  json: GltfJson,
  binary: Buffer | undefined,
): GlbSkinningInspection {
  const skins = json.skins ?? [];
  const nodes = json.nodes ?? [];
  const meshes = json.meshes ?? [];
  const issues = new Set<string>();
  const usedSkinIndexes = new Set<number>();
  const skinnedPrimitiveKeys = new Set<string>();
  const validatedBindingKeys = new Set<string>();
  const countedPrimitiveKeys = new Set<string>();
  const jointAccessorIndexes = new Set<number>();
  const weightAccessorIndexes = new Set<number>();
  let skinnedNodes = 0;
  let weightedVertices = 0;
  let nonZeroWeightedVertices = 0;
  let invalidJointInfluences = 0;
  let invalidWeightVertices = 0;
  let minimumWeightSum = Number.POSITIVE_INFINITY;
  let maximumWeightSum = Number.NEGATIVE_INFINITY;

  if (skins.length === 0) {
    issues.add("GLB does not declare a skin.");
  }
  skins.forEach((skin, skinIndex) => {
    if (!Array.isArray(skin.joints) || skin.joints.length === 0) {
      issues.add(`Skin ${skinIndex} does not declare any joints.`);
      return;
    }
    if (
      skin.joints.some(
        (joint) =>
          !Number.isInteger(joint) || joint < 0 || joint >= nodes.length,
      )
    ) {
      issues.add(`Skin ${skinIndex} references a joint node outside the GLB.`);
    }
  });

  nodes.forEach((node, nodeIndex) => {
    if (node.skin === undefined) return;
    if (
      !Number.isInteger(node.skin) ||
      node.skin < 0 ||
      node.skin >= skins.length
    ) {
      issues.add(`Node ${nodeIndex} references an invalid skin.`);
      return;
    }
    const skinIndex = node.skin;
    const skin = skins[skinIndex]!;
    if (
      node.mesh === undefined ||
      !Number.isInteger(node.mesh) ||
      node.mesh < 0 ||
      node.mesh >= meshes.length
    ) {
      issues.add(
        `Node ${nodeIndex} references skin ${skinIndex} without a valid mesh.`,
      );
      return;
    }

    usedSkinIndexes.add(skinIndex);
    skinnedNodes += 1;
    const meshIndex = node.mesh;
    const mesh = meshes[meshIndex]!;
    const jointCount = skin.joints?.length ?? 0;
    for (const [primitiveIndex, primitive] of (
      mesh.primitives ?? []
    ).entries()) {
      const primitiveKey = `${meshIndex}:${primitiveIndex}`;
      skinnedPrimitiveKeys.add(primitiveKey);
      const bindingKey = `${skinIndex}:${primitiveKey}`;
      if (validatedBindingKeys.has(bindingKey)) continue;
      validatedBindingKeys.add(bindingKey);
      const positionIndex = primitive.attributes?.POSITION;
      const jointsIndex = primitive.attributes?.JOINTS_0;
      const weightsIndex = primitive.attributes?.WEIGHTS_0;
      const position = getAccessor(json, positionIndex);
      if (
        !position ||
        position.type !== "VEC3" ||
        !Number.isInteger(position.count) ||
        Number(position.count) <= 0
      ) {
        issues.add(
          `Skinned primitive ${primitiveKey} has no valid POSITION accessor.`,
        );
      }
      if (Number.isInteger(jointsIndex)) {
        jointAccessorIndexes.add(Number(jointsIndex));
      }
      if (Number.isInteger(weightsIndex)) {
        weightAccessorIndexes.add(Number(weightsIndex));
      }
      const jointsReader = createAccessorReader(
        json,
        binary,
        jointsIndex,
        `JOINTS_0 on primitive ${primitiveKey}`,
        issues,
      );
      const weightsReader = createAccessorReader(
        json,
        binary,
        weightsIndex,
        `WEIGHTS_0 on primitive ${primitiveKey}`,
        issues,
      );
      const positionCount = Number(position?.count ?? 0);
      if (
        jointsReader &&
        (jointsReader.type !== "VEC4" ||
          ![5121, 5123].includes(jointsReader.componentType) ||
          jointsReader.normalized)
      ) {
        issues.add(
          `JOINTS_0 on primitive ${primitiveKey} must be an unnormalized UNSIGNED_BYTE or UNSIGNED_SHORT VEC4 accessor.`,
        );
      }
      if (
        weightsReader &&
        (weightsReader.type !== "VEC4" || !isValidWeightEncoding(weightsReader))
      ) {
        issues.add(
          `WEIGHTS_0 on primitive ${primitiveKey} must be a FLOAT VEC4 or a normalized UNSIGNED_BYTE/UNSIGNED_SHORT VEC4 accessor.`,
        );
      }
      if (
        !jointsReader ||
        !weightsReader ||
        positionCount <= 0 ||
        jointsReader.type !== "VEC4" ||
        weightsReader.type !== "VEC4" ||
        ![5121, 5123].includes(jointsReader.componentType) ||
        jointsReader.normalized ||
        !isValidWeightEncoding(weightsReader)
      ) {
        continue;
      }
      if (
        jointsReader.count !== weightsReader.count ||
        jointsReader.count !== positionCount
      ) {
        issues.add(
          `POSITION, JOINTS_0, and WEIGHTS_0 counts do not match on primitive ${primitiveKey}.`,
        );
        continue;
      }

      const countGeometry = !countedPrimitiveKeys.has(primitiveKey);
      if (countGeometry) {
        countedPrimitiveKeys.add(primitiveKey);
        weightedVertices += positionCount;
      }
      let primitiveHasOutOfRangeJoint = false;
      let primitiveHasInvalidWeight = false;
      let primitiveHasInvalidWeightSum = false;
      for (let vertex = 0; vertex < positionCount; vertex += 1) {
        let weightSum = 0;
        let finiteAndNonNegative = true;
        for (let component = 0; component < 4; component += 1) {
          const joint = jointsReader.read(vertex, component);
          if (!Number.isInteger(joint) || joint < 0 || joint >= jointCount) {
            invalidJointInfluences += 1;
            primitiveHasOutOfRangeJoint = true;
          }
          const weight = decodeWeight(
            weightsReader.read(vertex, component),
            weightsReader,
          );
          if (!Number.isFinite(weight) || weight < 0) {
            finiteAndNonNegative = false;
            primitiveHasInvalidWeight = true;
          } else {
            weightSum += weight;
          }
        }
        if (countGeometry) {
          if (finiteAndNonNegative && weightSum > 0) {
            nonZeroWeightedVertices += 1;
          }
          if (finiteAndNonNegative) {
            minimumWeightSum = Math.min(minimumWeightSum, weightSum);
            maximumWeightSum = Math.max(maximumWeightSum, weightSum);
          }
          if (
            !finiteAndNonNegative ||
            Math.abs(weightSum - 1) > SKIN_WEIGHT_SUM_TOLERANCE
          ) {
            invalidWeightVertices += 1;
          }
        }
        if (
          finiteAndNonNegative &&
          Math.abs(weightSum - 1) > SKIN_WEIGHT_SUM_TOLERANCE
        ) {
          primitiveHasInvalidWeightSum = true;
        }
      }
      if (primitiveHasOutOfRangeJoint) {
        issues.add(
          `JOINTS_0 on primitive ${primitiveKey} contains an index outside skin ${skinIndex}.`,
        );
      }
      if (primitiveHasInvalidWeight) {
        issues.add(
          `WEIGHTS_0 on primitive ${primitiveKey} contains a non-finite or negative value.`,
        );
      }
      if (primitiveHasInvalidWeightSum) {
        issues.add(
          `WEIGHTS_0 on primitive ${primitiveKey} has a vertex outside the ${SKIN_WEIGHT_SUM_TOLERANCE} normalization tolerance.`,
        );
      }
    }
  });

  if (usedSkinIndexes.size !== skins.length) {
    issues.add("Every declared skin must be used by a node with a valid mesh.");
  }
  if (skinnedPrimitiveKeys.size === 0) {
    issues.add("No mesh primitive is attached to a skin.");
  }
  if (nonZeroWeightedVertices === 0) {
    issues.add("No skinned vertex has a nonzero normalized weight.");
  }
  const issueList = [...issues];
  return {
    valid:
      skins.length > 0 &&
      usedSkinIndexes.size === skins.length &&
      skinnedNodes > 0 &&
      skinnedPrimitiveKeys.size > 0 &&
      nonZeroWeightedVertices > 0 &&
      issueList.length === 0,
    declaredSkins: skins.length,
    usedSkins: usedSkinIndexes.size,
    skinnedNodes,
    skinnedPrimitives: skinnedPrimitiveKeys.size,
    jointAccessors: jointAccessorIndexes.size,
    weightAccessors: weightAccessorIndexes.size,
    weightedVertices,
    nonZeroWeightedVertices,
    invalidJointInfluences,
    invalidWeightVertices,
    weightSumRange:
      minimumWeightSum === Number.POSITIVE_INFINITY
        ? undefined
        : {
            min: Number(minimumWeightSum.toFixed(6)),
            max: Number(maximumWeightSum.toFixed(6)),
          },
    issues: issueList,
  };
}

function getAccessor(
  json: GltfJson,
  index: number | undefined,
): NonNullable<GltfJson["accessors"]>[number] | undefined {
  if (
    index === undefined ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= (json.accessors?.length ?? 0)
  ) {
    return undefined;
  }
  return json.accessors?.[index];
}

function createAccessorReader(
  json: GltfJson,
  binary: Buffer | undefined,
  accessorIndex: number | undefined,
  label: string,
  issues: Set<string>,
): AccessorReader | undefined {
  const accessor = getAccessor(json, accessorIndex);
  if (!accessor) {
    issues.add(`${label} is missing or references an invalid accessor.`);
    return undefined;
  }
  if (accessor.sparse !== undefined) {
    issues.add(
      `${label} uses a sparse accessor, which rig admission disallows.`,
    );
    return undefined;
  }
  const components = accessorComponents(accessor.type);
  const componentBytes = accessorComponentBytes(accessor.componentType);
  if (
    !components ||
    !componentBytes ||
    !Number.isInteger(accessor.count) ||
    Number(accessor.count) <= 0
  ) {
    issues.add(`${label} has an unsupported type, component, or count.`);
    return undefined;
  }
  if (
    accessor.bufferView === undefined ||
    !Number.isInteger(accessor.bufferView) ||
    accessor.bufferView < 0 ||
    accessor.bufferView >= (json.bufferViews?.length ?? 0)
  ) {
    issues.add(`${label} is not backed by a valid embedded buffer view.`);
    return undefined;
  }
  const view = json.bufferViews?.[accessor.bufferView];
  if (
    !view ||
    (view.buffer ?? 0) !== 0 ||
    !Number.isInteger(view.byteLength) ||
    Number(view.byteLength) <= 0 ||
    !binary
  ) {
    issues.add(`${label} is not backed by the embedded GLB binary buffer.`);
    return undefined;
  }
  const viewOffset = view.byteOffset ?? 0;
  const accessorOffset = accessor.byteOffset ?? 0;
  const elementBytes = components * componentBytes;
  const stride = view.byteStride ?? elementBytes;
  if (
    !Number.isInteger(viewOffset) ||
    viewOffset < 0 ||
    !Number.isInteger(accessorOffset) ||
    accessorOffset < 0 ||
    !Number.isInteger(stride) ||
    stride < elementBytes
  ) {
    issues.add(`${label} has an invalid byte offset or stride.`);
    return undefined;
  }
  const start = viewOffset + accessorOffset;
  const end = start + (Number(accessor.count) - 1) * stride + elementBytes;
  if (
    start < viewOffset ||
    end > viewOffset + Number(view.byteLength) ||
    end > binary.byteLength
  ) {
    issues.add(`${label} extends outside its embedded buffer view.`);
    return undefined;
  }
  const componentType = Number(accessor.componentType);
  return {
    count: Number(accessor.count),
    type: String(accessor.type),
    componentType,
    normalized: accessor.normalized === true,
    components,
    read(element, component) {
      const offset = start + element * stride + component * componentBytes;
      return readComponent(binary, offset, componentType);
    },
  };
}

function accessorComponents(type: string | undefined): number | undefined {
  return {
    SCALAR: 1,
    VEC2: 2,
    VEC3: 3,
    VEC4: 4,
    MAT2: 4,
    MAT3: 9,
    MAT4: 16,
  }[String(type)];
}

function accessorComponentBytes(
  componentType: number | undefined,
): number | undefined {
  return {
    5120: 1,
    5121: 1,
    5122: 2,
    5123: 2,
    5125: 4,
    5126: 4,
  }[Number(componentType)];
}

function readComponent(
  data: Buffer,
  offset: number,
  componentType: number,
): number {
  switch (componentType) {
    case 5120:
      return data.readInt8(offset);
    case 5121:
      return data.readUInt8(offset);
    case 5122:
      return data.readInt16LE(offset);
    case 5123:
      return data.readUInt16LE(offset);
    case 5125:
      return data.readUInt32LE(offset);
    case 5126:
      return data.readFloatLE(offset);
    default:
      return Number.NaN;
  }
}

function isValidWeightEncoding(reader: AccessorReader): boolean {
  return (
    (reader.componentType === 5126 && !reader.normalized) ||
    ([5121, 5123].includes(reader.componentType) && reader.normalized)
  );
}

function decodeWeight(value: number, reader: AccessorReader): number {
  if (!reader.normalized) return value;
  if (reader.componentType === 5121) return value / 255;
  if (reader.componentType === 5123) return value / 65_535;
  return Number.NaN;
}

function normalizeBounds(
  size: [number, number, number] | undefined,
): [number, number, number] | undefined {
  if (!size?.every((value) => Number.isFinite(value) && value >= 0)) {
    return undefined;
  }
  const maximum = Math.max(...size);
  if (maximum <= 1e-8) return undefined;
  return [size[0] / maximum, size[1] / maximum, size[2] / maximum];
}

function combineBounds(
  values: Array<{ min: number[]; max: number[] }>,
): GlbInspection["bounds"] {
  if (values.length === 0) return undefined;
  const min: [number, number, number] = [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
  ];
  const max: [number, number, number] = [
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  for (const value of values) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], value.min[axis]!);
      max[axis] = Math.max(max[axis], value.max[axis]!);
    }
  }
  return {
    min,
    max,
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
  };
}

function embeddedTextureDimension(
  json: GltfJson,
  binary: Buffer,
): number | undefined {
  let maximum: number | undefined;
  for (const image of json.images ?? []) {
    if (image.bufferView === undefined) continue;
    const view = json.bufferViews?.[image.bufferView];
    if (!view || (view.buffer ?? 0) !== 0 || !view.byteLength) continue;
    const start = view.byteOffset ?? 0;
    const bytes = binary.subarray(start, start + view.byteLength);
    const dimensions = imageDimensions(bytes, image.mimeType);
    if (dimensions)
      maximum = Math.max(maximum ?? 0, dimensions.width, dimensions.height);
  }
  return maximum;
}

function imageDimensions(
  data: Buffer,
  mimeType?: string,
): { width: number; height: number } | undefined {
  if (
    (mimeType === "image/png" ||
      data.subarray(1, 4).toString("ascii") === "PNG") &&
    data.byteLength >= 24
  ) {
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (
    (mimeType === "image/webp" ||
      data.subarray(8, 12).toString("ascii") === "WEBP") &&
    data.byteLength >= 30
  ) {
    const type = data.subarray(12, 16).toString("ascii");
    if (type === "VP8X") {
      return {
        width: 1 + data.readUIntLE(24, 3),
        height: 1 + data.readUIntLE(27, 3),
      };
    }
  }
  if (
    (mimeType === "image/jpeg" || (data[0] === 0xff && data[1] === 0xd8)) &&
    data.byteLength > 4
  ) {
    let offset = 2;
    while (offset + 9 < data.byteLength) {
      if (data[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = data[offset + 1]!;
      const length = data.readUInt16BE(offset + 2);
      if (
        [
          0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd,
          0xce, 0xcf,
        ].includes(marker)
      ) {
        return {
          width: data.readUInt16BE(offset + 7),
          height: data.readUInt16BE(offset + 5),
        };
      }
      if (length < 2) break;
      offset += 2 + length;
    }
  }
  return undefined;
}

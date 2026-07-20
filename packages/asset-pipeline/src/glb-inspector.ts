export type GlbInspection = {
  version: string;
  bytes: number;
  scenes: number;
  nodes: number;
  meshes: number;
  primitives: number;
  triangles: number;
  materials: number;
  textures: number;
  images: number;
  animations: number;
  skins: number;
  externalUris: string[];
  maxTextureDimension?: number;
  bounds?: {
    min: [number, number, number];
    max: [number, number, number];
    size: [number, number, number];
  };
};

type GltfJson = {
  asset?: { version?: string };
  scenes?: unknown[];
  nodes?: unknown[];
  meshes?: Array<{
    primitives?: Array<{
      mode?: number;
      indices?: number;
      attributes?: Record<string, number>;
    }>;
  }>;
  accessors?: Array<{
    count?: number;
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
  }>;
  animations?: unknown[];
  skins?: unknown[];
};

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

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
      const mode = primitive.mode ?? 4;
      if (mode === 4) triangles += Math.floor(count / 3);
      else if (mode === 5 || mode === 6) triangles += Math.max(0, count - 2);
      const position = primitive.attributes?.POSITION;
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
  return {
    version: json.asset.version,
    bytes: bytes.byteLength,
    scenes: json.scenes?.length ?? 0,
    nodes: json.nodes?.length ?? 0,
    meshes: json.meshes?.length ?? 0,
    primitives,
    triangles,
    materials: json.materials?.length ?? 0,
    textures: json.textures?.length ?? 0,
    images: json.images?.length ?? 0,
    animations: json.animations?.length ?? 0,
    skins: json.skins?.length ?? 0,
    externalUris,
    maxTextureDimension,
    bounds,
  };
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

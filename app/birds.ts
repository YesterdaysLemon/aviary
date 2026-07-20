export type BirdPersonality = "calm" | "curious" | "lively";
export type BirdMotion = "perch" | "hop" | "flight";
export type BirdSource = "live" | "studio";
export type CatalogSource = "api" | "bundled" | "studio";
export type BirdRigChannels = {
  head: readonly string[];
  spine: readonly string[];
  leftLimb: readonly string[];
  rightLimb: readonly string[];
};

export type BirdPalette = {
  back: string;
  breast: string;
  wing: string;
  accent: string;
  beak: string;
};

export type BirdRecord = {
  id: string;
  slug: string;
  commonName: string;
  scientificName: string;
  nickname: string;
  description: string;
  fieldNote: string;
  conservationStatus: string;
  habitat: string;
  region: string;
  generatedAt: string;
  publishedAt: string;
  issue: number;
  featured: boolean;
  status: "published" | "preview";
  source: BirdSource;
  provenance: {
    provider: string;
    modelVersion: string;
    promptSummary: string;
    taskId?: string;
    sha256?: string;
    triangles?: number;
    bytes?: number;
  };
  modelUrl?: string;
  modelLods?: Partial<Record<0 | 1 | 2, string>>;
  riggedModelUrl?: string;
  animationCapabilities?: BirdMotion[];
  rigProfile?: {
    version: string;
    restYaw: number;
    perchAnchor: number;
    perchOffset: readonly [number, number, number];
    gripRadius: number;
    boneCount?: number;
    channels?: BirdRigChannels;
  };
  previewUrl?: string;
  personality: BirdPersonality;
  motion: BirdMotion;
  scale: number;
  palette: BirdPalette;
  perch: readonly [number, number, number];
  facing: number;
};

export type CatalogState = {
  source: CatalogSource;
  birds: BirdRecord[];
  generatedAt?: string;
  notice?: string;
};

export const MAX_SCENE_BIRDS = 5;

const SCENE_SLOTS = [
  {
    perch: [-3.45, 3.32, 0.95] as const,
    facing: 0.34,
    motion: "perch" as const,
  },
  { perch: [2.75, 4.52, -1.2] as const, facing: -0.62, motion: "hop" as const },
  { perch: [0.25, 2.14, 2.8] as const, facing: 2.68, motion: "perch" as const },
  { perch: [0, 0, 0] as const, facing: 0, motion: "flight" as const },
  {
    perch: [-1.8, 5.7, -3.25] as const,
    facing: 0.92,
    motion: "perch" as const,
  },
] as const;

const PERCH_SCENE_SLOTS = [
  SCENE_SLOTS[0],
  SCENE_SLOTS[1],
  SCENE_SLOTS[2],
  SCENE_SLOTS[4],
  {
    perch: [4.35, 3.46, 2.2] as const,
    facing: -2.14,
    motion: "perch" as const,
  },
] as const;

function sceneSlotForCapabilities(
  capabilities: readonly BirdMotion[],
  index: number,
) {
  const requestedSlot = SCENE_SLOTS[index % SCENE_SLOTS.length];
  return requestedSlot.motion === "flight" && capabilities.includes("flight")
    ? requestedSlot
    : PERCH_SCENE_SLOTS[index % PERCH_SCENE_SLOTS.length];
}

export function assignBirdToSceneSlot(
  bird: BirdRecord,
  index: number,
): BirdRecord {
  const capabilities = bird.animationCapabilities ?? [bird.motion];
  const slot = sceneSlotForCapabilities(capabilities, index);
  return {
    ...bird,
    motion: capabilities.includes(slot.motion) ? slot.motion : "perch",
    perch: slot.perch,
    facing: slot.facing,
  };
}

const PALETTES: readonly BirdPalette[] = [
  {
    back: "#17695e",
    breast: "#ca4c32",
    wing: "#123f43",
    accent: "#e8b84f",
    beak: "#e6bf73",
  },
  {
    back: "#282d38",
    breast: "#f0d37d",
    wing: "#101820",
    accent: "#56a9aa",
    beak: "#d68f4b",
  },
  {
    back: "#65478e",
    breast: "#efe5c9",
    wing: "#32234f",
    accent: "#86a7c4",
    beak: "#c9a26f",
  },
  {
    back: "#719b35",
    breast: "#e8d33d",
    wing: "#315e31",
    accent: "#63aa9c",
    beak: "#c9a45d",
  },
  {
    back: "#3d7b8f",
    breast: "#e8a547",
    wing: "#274954",
    accent: "#d86952",
    beak: "#d7b872",
  },
] as const;

export const STUDIO_BIRDS: readonly BirdRecord[] = [
  {
    id: "studio-quetzal",
    slug: "resplendent-quetzal",
    commonName: "Resplendent quetzal",
    scientificName: "Pharomachrus mocinno",
    nickname: "Viridian",
    description:
      "A cloud-forest jewel with an emerald mantle and a patient, watchful posture.",
    fieldNote:
      "Viridian prefers the high moss branch. At first light, the tail catches the glasshouse glow like a ribbon.",
    conservationStatus: "Near Threatened",
    habitat: "Montane cloud forest",
    region: "Cordillera de Talamanca, Costa Rica",
    generatedAt: "2026-07-15T16:20:00.000Z",
    publishedAt: "2026-07-16T17:00:00.000Z",
    issue: 7,
    featured: true,
    status: "preview",
    source: "studio",
    provenance: {
      provider: "Canopy procedural atelier",
      modelVersion: "fallback-bird/1",
      promptSummary: "Folded-wing quetzal study in a calm perched pose.",
    },
    personality: "calm",
    motion: "perch",
    scale: 1.12,
    palette: PALETTES[0],
    perch: SCENE_SLOTS[0].perch,
    facing: SCENE_SLOTS[0].facing,
  },
  {
    id: "studio-toucan",
    slug: "keel-billed-toucan",
    commonName: "Keel-billed toucan",
    scientificName: "Ramphastos sulfuratus",
    nickname: "Mango",
    description:
      "A bright-beaked canopy resident modeled after the fruit-loving toucans of Central America.",
    fieldNote:
      "Mango is the aviary extrovert: one hop, one head tilt, then another inspection of the upper rail.",
    conservationStatus: "Least Concern",
    habitat: "Lowland tropical canopy",
    region: "Osa Peninsula, Costa Rica",
    generatedAt: "2026-07-08T15:45:00.000Z",
    publishedAt: "2026-07-09T17:00:00.000Z",
    issue: 6,
    featured: false,
    status: "preview",
    source: "studio",
    provenance: {
      provider: "Canopy procedural atelier",
      modelVersion: "fallback-bird/1",
      promptSummary:
        "Compact toucan study with a folded silhouette and oversized keel bill.",
    },
    personality: "lively",
    motion: "hop",
    scale: 1.08,
    palette: PALETTES[1],
    perch: SCENE_SLOTS[1].perch,
    facing: SCENE_SLOTS[1].facing,
  },
  {
    id: "studio-starling",
    slug: "violet-backed-starling",
    commonName: "Violet-backed starling",
    scientificName: "Cinnyricinclus leucogaster",
    nickname: "Amethyst",
    description:
      "A small iridescent starling whose plumage shifts from violet to blue in the warm glasshouse light.",
    fieldNote:
      "Amethyst is a close observer. The slightest camera movement earns a curious turn of the head.",
    conservationStatus: "Least Concern",
    habitat: "Open woodland and forest edge",
    region: "Miombo woodland, Zambia",
    generatedAt: "2026-07-01T14:10:00.000Z",
    publishedAt: "2026-07-02T17:00:00.000Z",
    issue: 5,
    featured: false,
    status: "preview",
    source: "studio",
    provenance: {
      provider: "Canopy procedural atelier",
      modelVersion: "fallback-bird/1",
      promptSummary:
        "Violet-backed starling, natural proportions, folded wings, alert pose.",
    },
    personality: "curious",
    motion: "perch",
    scale: 0.84,
    palette: PALETTES[2],
    perch: SCENE_SLOTS[2].perch,
    facing: SCENE_SLOTS[2].facing,
  },
  {
    id: "studio-chlorophonia",
    slug: "golden-browed-chlorophonia",
    commonName: "Golden-browed chlorophonia",
    scientificName: "Chlorophonia callophrys",
    nickname: "Sol",
    description:
      "A pocket-sized green-and-gold songbird on a slow circuit through the upper canopy.",
    fieldNote:
      "Sol follows the morning thermals, making one gentle circuit before returning to the fig branches.",
    conservationStatus: "Least Concern",
    habitat: "Humid montane forest",
    region: "Sierra de Tilaran, Costa Rica",
    generatedAt: "2026-06-24T16:05:00.000Z",
    publishedAt: "2026-06-25T17:00:00.000Z",
    issue: 4,
    featured: false,
    status: "preview",
    source: "studio",
    provenance: {
      provider: "Canopy procedural atelier",
      modelVersion: "fallback-bird/1",
      promptSummary:
        "Golden-browed chlorophonia in compact folded-wing flight posture.",
    },
    personality: "lively",
    motion: "flight",
    scale: 0.72,
    palette: PALETTES[3],
    perch: SCENE_SLOTS[3].perch,
    facing: SCENE_SLOTS[3].facing,
  },
] as const;

type RemoteBird = {
  id: string;
  slug: string;
  commonName: string;
  scientificName: string;
  description?: string;
  conservationStatus?: string;
  habitat?: string;
  region?: string;
  generatedAt: string;
  publishedAt: string;
  status: "published";
  featured: boolean;
  provenance: {
    provider: string;
    modelVersion: string;
    promptSummary: string;
    generatedAt: string;
  };
  assets: {
    model: { url: string; sha256: string; bytes: number };
    riggedModel?: {
      url: string;
      sha256: string;
      bytes: number;
      mediaType?: string;
    };
    lods: Array<{
      level: 0 | 1 | 2;
      url: string;
      sha256: string;
      bytes: number;
      triangles: number;
    }>;
    preview?: { url: string; sha256: string; bytes: number };
  };
  animation: {
    personality: BirdPersonality;
    scale: number;
    capabilities?: BirdMotion[];
    rig?: {
      provider?: string;
      version?: string;
      type?: string;
      skinCount?: number;
      boneCount?: number;
      restYaw?: number;
      perchAnchor?: number;
      perchOffset?: [number, number, number];
      gripRadius?: number;
      channels?: BirdRigChannels;
    };
  };
};

type RemoteCatalog = {
  version: string;
  generatedAt: string;
  birds: RemoteBird[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isRemoteBird(value: unknown): value is RemoteBird {
  if (
    !isRecord(value) ||
    !isRecord(value.provenance) ||
    !isRecord(value.assets)
  ) {
    return false;
  }
  const model = value.assets.model;
  const animation = value.animation;
  return (
    typeof value.id === "string" &&
    typeof value.slug === "string" &&
    typeof value.commonName === "string" &&
    typeof value.scientificName === "string" &&
    typeof value.generatedAt === "string" &&
    typeof value.publishedAt === "string" &&
    value.status === "published" &&
    typeof value.provenance.provider === "string" &&
    typeof value.provenance.modelVersion === "string" &&
    typeof value.provenance.promptSummary === "string" &&
    isRecord(model) &&
    typeof model.url === "string" &&
    typeof model.sha256 === "string" &&
    typeof model.bytes === "number" &&
    isRecord(animation) &&
    (animation.personality === "calm" ||
      animation.personality === "curious" ||
      animation.personality === "lively") &&
    typeof animation.scale === "number"
  );
}

function parseRemoteCatalog(value: unknown): RemoteCatalog | null {
  if (
    !isRecord(value) ||
    typeof value.version !== "string" ||
    typeof value.generatedAt !== "string" ||
    !Array.isArray(value.birds)
  ) {
    return null;
  }
  const birds = value.birds.filter(isRemoteBird);
  if (
    birds.length === 0 ||
    new Set(birds.map((bird) => bird.id)).size !== birds.length
  ) {
    return null;
  }
  return { version: value.version, generatedAt: value.generatedAt, birds };
}

function nicknameFor(commonName: string): string {
  const first = commonName.split(/[\s-]+/)[0] ?? "New";
  return first.length > 8 ? first.slice(0, 8) : first;
}

function toBirdRecord(bird: RemoteBird, index: number): BirdRecord {
  const capabilities =
    bird.animation.capabilities?.filter((value): value is BirdMotion =>
      ["perch", "hop", "flight"].includes(value),
    ) ?? (bird.assets.riggedModel ? ["perch", "hop"] : ["perch"]);
  const slot = sceneSlotForCapabilities(capabilities, index);
  const lod0 = bird.assets.lods?.find((entry) => entry.level === 0);
  const lod1 = bird.assets.lods?.find((entry) => entry.level === 1);
  const lod2 = bird.assets.lods?.find((entry) => entry.level === 2);
  const rigOffset = bird.animation.rig?.perchOffset;
  const perchOffset: [number, number, number] =
    Array.isArray(rigOffset) &&
    rigOffset.length === 3 &&
    rigOffset.every((value) => Number.isFinite(value))
      ? [rigOffset[0], rigOffset[1], rigOffset[2]]
      : [0, 0, 0];
  return {
    id: bird.id,
    slug: bird.slug,
    commonName: bird.commonName,
    scientificName: bird.scientificName,
    nickname: nicknameFor(bird.commonName),
    description:
      bird.description ??
      `A weekly generated field study of ${bird.commonName.toLowerCase()}, prepared for the Canopy Slice collection.`,
    fieldNote: bird.assets.riggedModel
      ? "This resident passed silhouette, web-asset, and avian skinning checks before entering the living collection."
      : "This resident passed the aviary silhouette and web-asset checks before entering the public collection.",
    conservationStatus: bird.conservationStatus ?? "Not assessed",
    habitat: bird.habitat ?? "Habitat note pending",
    region: bird.region ?? "Curated species queue",
    generatedAt: bird.generatedAt,
    publishedAt: bird.publishedAt,
    issue: Math.max(1, 7 + index),
    featured: bird.featured,
    status: "published",
    source: "live",
    provenance: {
      provider: bird.provenance.provider,
      modelVersion: bird.provenance.modelVersion,
      promptSummary: bird.provenance.promptSummary,
      sha256: bird.assets.model.sha256,
      triangles: lod0?.triangles,
      bytes: bird.assets.model.bytes,
    },
    modelUrl: lod0?.url ?? bird.assets.model.url,
    modelLods: {
      0: lod0?.url ?? bird.assets.model.url,
      1: lod1?.url ?? lod0?.url ?? bird.assets.model.url,
      2: lod2?.url ?? lod1?.url ?? lod0?.url ?? bird.assets.model.url,
    },
    riggedModelUrl: bird.assets.riggedModel?.url,
    animationCapabilities: capabilities,
    rigProfile: bird.assets.riggedModel
      ? {
          version: bird.animation.rig?.version ?? "provider-avian",
          restYaw: bird.animation.rig?.restYaw ?? -Math.PI / 2,
          perchAnchor: bird.animation.rig?.perchAnchor ?? 0.03,
          perchOffset,
          gripRadius: Math.min(
            0.12,
            Math.max(0.04, bird.animation.rig?.gripRadius ?? 0.075),
          ),
          boneCount: bird.animation.rig?.boneCount,
          channels: parseRigChannels(bird.animation.rig?.channels),
        }
      : undefined,
    previewUrl: bird.assets.preview?.url,
    personality: bird.animation.personality,
    motion: capabilities.includes(slot.motion) ? slot.motion : "perch",
    scale: Math.min(1.45, Math.max(0.6, bird.animation.scale || 1)),
    palette: PALETTES[index % PALETTES.length],
    perch: slot.perch,
    facing: slot.facing,
  };
}

function parseRigChannels(value: unknown): BirdRigChannels | undefined {
  if (!isRecord(value)) return undefined;
  const read = (key: keyof BirdRigChannels): string[] | undefined => {
    const channel = value[key];
    return Array.isArray(channel) &&
      channel.every((name) => typeof name === "string" && name.length > 0)
      ? channel
      : undefined;
  };
  const channels = {
    head: read("head"),
    spine: read("spine"),
    leftLimb: read("leftLimb"),
    rightLimb: read("rightLimb"),
  };
  if (
    !channels.head ||
    !channels.spine ||
    !channels.leftLimb ||
    !channels.rightLimb
  ) {
    return undefined;
  }
  const names = [
    ...channels.head,
    ...channels.spine,
    ...channels.leftLimb,
    ...channels.rightLimb,
  ];
  return new Set(names).size === names.length
    ? (channels as BirdRigChannels)
    : undefined;
}

export async function loadCatalog(signal: AbortSignal): Promise<CatalogState> {
  const configuredBaseUrl =
    process.env.NEXT_PUBLIC_API_BASE_URL?.trim().replace(/\/$/, "");
  const urls = configuredBaseUrl
    ? [`${configuredBaseUrl}/v1/catalog`, "/birds/catalog.json"]
    : ["/birds/catalog.json"];
  let lastError: Error | undefined;

  for (const url of urls) {
    const requestTimeout = new AbortController();
    const timeout = window.setTimeout(
      () => requestTimeout.abort(),
      url === "/birds/catalog.json" ? 5000 : 2500,
    );
    try {
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, requestTimeout.signal]),
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (!response.ok) {
        throw new Error(`Catalog request returned ${response.status}.`);
      }
      const parsed = parseRemoteCatalog(await response.json());
      if (!parsed) {
        throw new Error("Catalog response did not match the supported format.");
      }
      return {
        source: url === "/birds/catalog.json" ? "bundled" : "api",
        birds: parsed.birds.map(toBirdRecord),
        generatedAt: parsed.generatedAt,
        notice:
          url === "/birds/catalog.json"
            ? "Using the bundled last-good catalog."
            : undefined,
      };
    } catch (error) {
      if (signal.aborted) throw error;
      lastError =
        error instanceof Error ? error : new Error("Catalog request failed.");
    } finally {
      window.clearTimeout(timeout);
    }
  }

  throw lastError ?? new Error("No catalog source was available.");
}

export function formatDate(value: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(value));
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes < 1) return "--";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

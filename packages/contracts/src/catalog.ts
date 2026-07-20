export type CatalogAsset = {
  url: string;
  sha256: string;
  bytes: number;
  mediaType: string;
};

export type CatalogLodAsset = CatalogAsset & {
  level: 0 | 1 | 2;
  triangles: number;
};

export type BirdProvenance = {
  provider: string;
  modelVersion: string;
  promptSummary: string;
  generatedAt: string;
  sourceUrls?: string[];
};

export type BirdCatalogItem = {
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
  provenance: BirdProvenance;
  assets: {
    model: CatalogAsset;
    lods: CatalogLodAsset[];
    riggedModel?: CatalogAsset;
    preview?: CatalogAsset;
    reference?: CatalogAsset;
  };
  animation: {
    perchId?: string;
    personality: "calm" | "curious" | "lively";
    scale: number;
    capabilities?: BirdRigCapability[];
    rig?: {
      provider: string;
      version: string;
      type: "avian";
      skinCount: number;
      boneCount: number;
      restYaw: number;
      perchAnchor: number;
      perchOffset: [number, number, number];
      gripRadius: number;
      channels: BirdRigChannels;
      providerTaskId?: InitialBirdRiggingMetadata["providerTaskId"];
      rigCheckTaskId?: InitialBirdRiggingMetadata["rigCheckTaskId"];
    };
  };
};

export type CatalogResponse = {
  version: string;
  generatedAt: string;
  birds: BirdCatalogItem[];
};

export type ApiErrorResponse = {
  error: {
    code: string;
    message: string;
    requestId: string;
  };
};
import type {
  BirdRigCapability,
  BirdRigChannels,
  InitialBirdRiggingMetadata,
} from "./generation.js";

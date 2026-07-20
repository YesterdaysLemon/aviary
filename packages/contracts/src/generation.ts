export const GENERATION_STAGES = [
  "reference",
  "multiview",
  "model",
  "rigcheck",
  "rig",
] as const;
export type GenerationStage = (typeof GENERATION_STAGES)[number];

export const PROVIDER_TASK_STATUSES = [
  "queued",
  "running",
  "success",
  "failed",
  "banned",
  "expired",
  "cancelled",
  "unknown",
] as const;
export type ProviderTaskStatus = (typeof PROVIDER_TASK_STATUSES)[number];

export const CANDIDATE_STATUSES = [
  "queued",
  "reference_pending",
  "multiview_pending",
  "model_pending",
  "downloading",
  "quarantined",
  "validating",
  "optimizing",
  "rigcheck_pending",
  "rigging_pending",
  "rigged_validating",
  "approved",
  "published",
  "rejected",
  "review_required",
] as const;
export type CandidateStatus = (typeof CANDIDATE_STATUSES)[number];

export const RUN_STATUSES = [
  "queued",
  "running",
  "review_required",
  "published",
  "failed",
  "cancelled",
] as const;
export type GenerationRunStatus = (typeof RUN_STATUSES)[number];

export type SpeciesRecord = {
  id: string;
  speciesCode: string;
  slug: string;
  commonName: string;
  scientificName: string;
  family?: string;
  habitat?: string;
  regionCodes: string[];
  description?: string;
  conservationStatus?: string;
  promptHints: string[];
  source: "curated" | "ebird";
};

export type ValidationGate = {
  name: string;
  passed: boolean;
  measured?: number | string | boolean;
  limit?: number | string | boolean;
  message?: string;
};

export type CandidateInspection = {
  candidateId: string;
  status: CandidateStatus;
  species: {
    slug: string;
    commonName: string;
    personality: "calm" | "curious" | "lively";
    displayScale: number;
  };
  technicalPassed: boolean;
  silhouettePassed: boolean;
  gates: ValidationGate[];
  rigging?: {
    passed: boolean;
    runtimeChannelsPassed: boolean;
    jointNames: string[];
    channels?: BirdRigChannels;
    placement?: BirdRigPlacement;
    curatorReviewRequired: boolean;
    curatorReviewReasons: string[];
  };
  rawAssets: Array<{
    role: string;
    sha256: string;
    bytes: number;
    quarantined: boolean;
  }>;
  derivatives: Array<{
    role: string;
    lod?: number;
    sha256: string;
    bytes: number;
    triangles?: number;
    filename: string;
    mediaType: string;
    url?: string;
  }>;
};

export type GenerateNowRequest = {
  speciesId?: string;
  confirmSpend: true;
};

export type BootstrapGenerationRequest = {
  speciesCount: 1 | 2 | 3;
  confirmSpend: true;
};

export type RetryCandidateRequest = {
  fromStage?: GenerationStage | "validation";
  confirmSpend: true;
};

export type RejectCandidateRequest = {
  reason: string;
};

export type ApproveCandidateRequest = {
  note?: string;
  featured?: boolean;
  rigPlacement?: BirdRigPlacement;
  rigChannels?: BirdRigChannels;
  confirmRigReview?: true;
};

export type CatalogRollbackRequest = {
  releaseId: string;
  reason: string;
};

export type AdminMutationResponse = {
  accepted: boolean;
  id: string;
  status: string;
};

export type AdminPublicationItem = {
  id: string;
  slug: string;
  commonName: string;
  scientificName: string;
  visible: boolean;
  featured: boolean;
  publishedAt: string;
  hiddenAt?: string;
  candidateStatus: CandidateStatus;
};

export type InitialBirdSeedManifest = {
  schemaVersion: 1;
  species: {
    speciesCode: string;
    slug: string;
    commonName: string;
    scientificName: string;
    family?: string;
    habitat?: string;
    description?: string;
    conservationStatus?: string;
    regionCodes?: string[];
    promptHints?: string[];
    personality?: "calm" | "curious" | "lively";
    displayScale?: number;
  };
  generation: {
    provider: string;
    modelVersion: string;
    providerTaskIds?: string[];
    prompt: string;
    promptSummary: string;
    negativePrompt?: string;
    seed: number;
    generatedAt: string;
    consumedCredits?: number;
    rigging?: InitialBirdRiggingMetadata;
  };
  assets: {
    rawModel: string;
    preview: string;
    reference?: string;
    riggedModel?: {
      path: string;
      sha256?: string;
    };
    modelLods: Array<{
      level: 0 | 1 | 2;
      path: string;
      triangles: number;
      sha256?: string;
    }>;
  };
};

export const BIRD_RIG_CAPABILITIES = ["perch", "hop", "flight"] as const;
export type BirdRigCapability = (typeof BIRD_RIG_CAPABILITIES)[number];

export type BirdRigChannels = {
  head: string[];
  spine: string[];
  leftLimb: string[];
  rightLimb: string[];
};

export type BirdRigPlacement = {
  restYaw: number;
  perchAnchor: number;
  perchOffset: [number, number, number];
  gripRadius: number;
};

export type InitialBirdRiggingMetadata = {
  providerTaskId: string;
  rigCheckTaskId: string;
  modelVersion: string;
  rigType: "avian";
  skinCount: number;
  boneCount: number;
  capabilities: BirdRigCapability[];
  restYaw: BirdRigPlacement["restYaw"];
  perchAnchor: BirdRigPlacement["perchAnchor"];
  perchOffset: BirdRigPlacement["perchOffset"];
  gripRadius: BirdRigPlacement["gripRadius"];
  channels: BirdRigChannels;
};

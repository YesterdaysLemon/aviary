export const GENERATION_STAGES = ["reference", "multiview", "model"] as const;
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
  technicalPassed: boolean;
  silhouettePassed: boolean;
  gates: ValidationGate[];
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
};

export type RejectCandidateRequest = {
  reason: string;
};

export type ApproveCandidateRequest = {
  note?: string;
  featured?: boolean;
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
  };
  assets: {
    rawModel: string;
    preview: string;
    reference?: string;
    modelLods: Array<{
      level: 0 | 1 | 2;
      path: string;
      triangles: number;
      sha256?: string;
    }>;
  };
};

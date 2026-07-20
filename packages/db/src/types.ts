import type {
  CandidateStatus,
  GenerationRunStatus,
  GenerationStage,
  ProviderTaskStatus,
  SpeciesRecord,
} from "@canopy/contracts";

export type GenerationRunRecord = {
  id: string;
  idempotencyKey: string;
  scheduledFor: Date;
  status: GenerationRunStatus;
  speciesId: string;
  requestedBy: string;
  candidatesExpected: number;
  autoPublish: boolean;
  failureReason?: string;
  metadata: Record<string, unknown>;
  startedAt?: Date;
  completedAt?: Date;
  createdAt: Date;
};

export type GenerationCandidateRecord = {
  id: string;
  runId: string;
  speciesId: string;
  ordinal: number;
  status: CandidateStatus;
  seed: number;
  prompt: string;
  promptSummary: string;
  negativePrompt: string;
  provider: string;
  modelVersion: string;
  technicalScore?: number;
  silhouetteScore?: number;
  validationReport: Record<string, unknown>;
  rejectionReason?: string;
  generatedAt?: Date;
  approvedAt?: Date;
  publishedAt?: Date;
  createdAt: Date;
};

export type CandidateContext = {
  run: GenerationRunRecord;
  candidate: GenerationCandidateRecord;
  species: SpeciesRecord & {
    personality: "calm" | "curious" | "lively";
    displayScale: number;
  };
  reservationId?: string;
};

export type ProviderTaskRecord = {
  id: string;
  candidateId: string;
  stage: GenerationStage;
  attempt: number;
  provider: string;
  externalTaskId: string;
  status: ProviderTaskStatus;
  requestHash: string;
  modelVersion: string;
  sanitizedInput: Record<string, unknown>;
  sanitizedOutput: Record<string, unknown>;
  consumedCredits: number;
  progress?: number;
  lastError?: string;
  submittedAt: Date;
  completedAt?: Date;
};

export type AssetObjectRecord = {
  sha256: string;
  namespace: "quarantine" | "public";
  storageKey: string;
  filename: string;
  mediaType: string;
  kind: string;
  bytes: number;
  metadata: Record<string, unknown>;
};

export type AuditActor = {
  actor: string;
  requestId?: string;
};

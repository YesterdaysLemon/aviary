import type { GenerationStage, ProviderTaskStatus } from "@canopy/contracts";

export type ProviderSubmission = {
  provider: string;
  taskId: string;
  stage: GenerationStage;
  modelVersion: string;
  estimatedCredits: number;
  requestHash: string;
  sanitizedInput: Record<string, unknown>;
};

export type MultiviewOutput = {
  front: string;
  left: string;
  back: string;
  right: string;
};

export type ProviderOutputs = {
  referenceImageUrl?: string;
  multiview?: MultiviewOutput;
  modelUrl?: string;
  baseModelUrl?: string;
  pbrModelUrl?: string;
  riggedModelUrl?: string;
  previewUrl?: string;
  riggable?: boolean;
  rigType?: RigType;
};

export type ProviderTaskResult = {
  provider: string;
  taskId: string;
  status: ProviderTaskStatus;
  progress: number;
  consumedCredits: number;
  outputs: ProviderOutputs;
  error?: {
    code?: string;
    message: string;
  };
};

export type ReferenceRequest = {
  prompt: string;
  negativePrompt: string;
  seed: number;
};

export type MultiviewRequest = {
  referenceTaskId: string;
  referenceImageUrl: string;
};

export type ModelRequest = {
  multiviewTaskId: string;
  seed: number;
  faceLimit: number;
};

export const RIG_TYPES = [
  "biped",
  "quadruped",
  "hexapod",
  "octopod",
  "avian",
  "serpentine",
  "aquatic",
] as const;
export type RigType = (typeof RIG_TYPES)[number];

export type RigCheckRequest = {
  originalModelTaskId: string;
};

export type RigRequest = {
  originalModelTaskId: string;
  rigType: "avian";
};

export interface ModelGenerator {
  readonly name: string;
  readonly modelVersion: string;
  /** Maximum durable reservation for a complete winning candidate. */
  readonly pipelineCredits: number;
  submitReference(request: ReferenceRequest): Promise<ProviderSubmission>;
  submitMultiview(request: MultiviewRequest): Promise<ProviderSubmission>;
  submitModel(request: ModelRequest): Promise<ProviderSubmission>;
  submitRigCheck(request: RigCheckRequest): Promise<ProviderSubmission>;
  submitRig(request: RigRequest): Promise<ProviderSubmission>;
  getTask(taskId: string): Promise<ProviderTaskResult>;
  readFixtureAsset?(url: string): Promise<{ data: Buffer; mediaType: string }>;
}

export class ProviderApiError extends Error {
  readonly provider: string;
  readonly statusCode?: number;
  readonly retryable: boolean;
  readonly submissionMayHaveSucceeded: boolean;

  constructor(
    provider: string,
    message: string,
    options: {
      statusCode?: number;
      retryable?: boolean;
      submissionMayHaveSucceeded?: boolean;
    } = {},
  ) {
    super(message);
    this.name = "ProviderApiError";
    this.provider = provider;
    this.statusCode = options.statusCode;
    this.retryable = options.retryable ?? false;
    this.submissionMayHaveSucceeded =
      options.submissionMayHaveSucceeded ?? false;
  }
}

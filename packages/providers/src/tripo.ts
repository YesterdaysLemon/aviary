import { createHash } from "node:crypto";
import type { ProviderTaskStatus } from "@canopy/contracts";
import type {
  ModelGenerator,
  ModelRequest,
  MultiviewOutput,
  MultiviewRequest,
  ProviderOutputs,
  ProviderSubmission,
  ProviderTaskResult,
  ReferenceRequest,
  RigCheckRequest,
  RigRequest,
  RigType,
} from "./model-generator.js";
import { ProviderApiError, RIG_TYPES } from "./model-generator.js";

type TripoEnvelope<T> = {
  code: number;
  message?: string;
  data?: T;
};

type TripoTaskData = {
  task_id: string;
  type: string;
  status: string;
  progress?: number;
  consumed_credit?: number;
  output?: {
    generated_image?: string;
    generate_multiview_image?: {
      front_view_url?: string;
      left_view_url?: string;
      back_view_url?: string;
      right_view_url?: string;
    };
    model?: string;
    base_model?: string;
    pbr_model?: string;
    rendered_image?: string;
    riggable?: boolean;
    rig_type?: string;
  };
  error_code?: string;
  error_msg?: string;
};

type TripoMultiviewData = NonNullable<
  TripoTaskData["output"]
>["generate_multiview_image"];

export type TripoGeneratorOptions = {
  apiKey: string;
  baseUrl?: string;
  fetchImplementation?: typeof fetch;
  requestTimeoutMs?: number;
};

const MODEL_VERSION = "P1-20260311";
const REFERENCE_VERSION = "flux.1_kontext_pro";
const RIG_VERSION = "v2.5-20260210";
const PIPELINE_CREDITS = 90;

export class TripoModelGenerator implements ModelGenerator {
  readonly name = "tripo";
  readonly modelVersion = MODEL_VERSION;
  readonly pipelineCredits = PIPELINE_CREDITS;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImplementation: typeof fetch;
  private readonly requestTimeoutMs: number;

  constructor(options: TripoGeneratorOptions) {
    if (!options.apiKey.trim())
      throw new Error("A Tripo API credential is required.");
    this.apiKey = options.apiKey;
    this.baseUrl = (
      options.baseUrl ?? "https://api.tripo3d.ai/v2/openapi"
    ).replace(/\/+$/, "");
    this.fetchImplementation = options.fetchImplementation ?? fetch;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 20_000;
  }

  submitReference(request: ReferenceRequest): Promise<ProviderSubmission> {
    const body = {
      type: "generate_image",
      model_version: REFERENCE_VERSION,
      prompt: `${request.prompt} Avoid: ${request.negativePrompt}`.slice(
        0,
        1024,
      ),
    };
    return this.submit("reference", REFERENCE_VERSION, 5, body);
  }

  submitMultiview(request: MultiviewRequest): Promise<ProviderSubmission> {
    const body = {
      type: "generate_multiview_image",
      file: {
        type: "png",
        url: request.referenceImageUrl,
      },
    };
    return this.submit("multiview", "generate_multiview_image", 10, body, {
      type: body.type,
      sourceTaskId: request.referenceTaskId,
    });
  }

  submitModel(request: ModelRequest): Promise<ProviderSubmission> {
    const body = {
      type: "multiview_to_model",
      original_task_id: request.multiviewTaskId,
      model_version: MODEL_VERSION,
      model_seed: request.seed,
      texture_seed: request.seed ^ 0x5f3759df,
      face_limit: Math.max(5_000, Math.min(request.faceLimit, 8_000)),
      texture: true,
      pbr: true,
      texture_quality: "standard",
    };
    return this.submit("model", MODEL_VERSION, 50, body);
  }

  submitRigCheck(request: RigCheckRequest): Promise<ProviderSubmission> {
    const body = {
      type: "animate_prerigcheck",
      original_model_task_id: request.originalModelTaskId,
    };
    return this.submit("rigcheck", RIG_VERSION, 0, body);
  }

  submitRig(request: RigRequest): Promise<ProviderSubmission> {
    const body = {
      type: "animate_rig",
      original_model_task_id: request.originalModelTaskId,
      out_format: "glb",
      model_version: RIG_VERSION,
      rig_type: request.rigType,
      spec: "tripo",
    };
    return this.submit("rig", RIG_VERSION, 25, body);
  }

  async getTask(taskId: string): Promise<ProviderTaskResult> {
    if (!/^[a-zA-Z0-9-]{8,128}$/.test(taskId))
      throw new Error("Invalid provider task id.");
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const envelope = await this.request<TripoTaskData>(
          `/task/${encodeURIComponent(taskId)}`,
          {
            method: "GET",
          },
        );
        const data = envelope.data;
        if (!data)
          throw new ProviderApiError(
            this.name,
            "Tripo returned an empty task response.",
            { retryable: true },
          );
        return {
          provider: this.name,
          taskId: data.task_id,
          status: normalizeStatus(data.status),
          progress: boundedNumber(data.progress, 0, 100),
          consumedCredits: boundedNumber(data.consumed_credit, 0, 10_000),
          outputs: mapOutputs(data.type, data.output),
          error:
            data.error_msg || data.error_code
              ? {
                  code: data.error_code,
                  message: data.error_msg ?? "Provider task failed.",
                }
              : undefined,
        };
      } catch (error) {
        lastError = error;
        if (
          !(error instanceof ProviderApiError) ||
          !error.retryable ||
          attempt === 3
        )
          throw error;
        await delay(250 * 2 ** (attempt - 1));
      }
    }
    throw lastError;
  }

  private async submit(
    stage: ProviderSubmission["stage"],
    modelVersion: string,
    estimatedCredits: number,
    body: Record<string, unknown>,
    sanitizedInput: Record<string, unknown> = body,
  ): Promise<ProviderSubmission> {
    const requestHash = hashCanonical(body);
    const envelope = await this.request<{ task_id?: string }>(
      "/task",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      true,
    );
    const taskId = envelope.data?.task_id;
    if (!taskId) {
      throw new ProviderApiError(
        this.name,
        "Tripo accepted no task id for the submission.",
        {
          submissionMayHaveSucceeded: true,
        },
      );
    }
    return {
      provider: this.name,
      taskId,
      stage,
      modelVersion,
      estimatedCredits,
      requestHash,
      sanitizedInput,
    };
  }

  private async request<T>(
    path: string,
    init: RequestInit,
    isSubmission = false,
  ): Promise<TripoEnvelope<T>> {
    let response: Response;
    try {
      response = await this.fetchImplementation(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          accept: "application/json",
          authorization: `Bearer ${this.apiKey}`,
          ...init.headers,
        },
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch {
      throw new ProviderApiError(
        this.name,
        "Tripo could not be reached before the request deadline.",
        {
          retryable: !isSubmission,
          submissionMayHaveSucceeded: isSubmission,
          statusCode: undefined,
        },
      );
    }

    let payload: TripoEnvelope<T> | undefined;
    try {
      payload = (await response.json()) as TripoEnvelope<T>;
    } catch {
      payload = undefined;
    }
    if (!response.ok || !payload || payload.code !== 0) {
      const rateLimited = response.status === 429;
      const serverFailure = response.status >= 500;
      const message =
        response.status === 401 || response.status === 403
          ? "Tripo rejected the configured server credential."
          : rateLimited
            ? "Tripo rate limit reached."
            : `Tripo request failed with HTTP ${response.status}.`;
      throw new ProviderApiError(this.name, message, {
        statusCode: response.status,
        retryable: !isSubmission && (rateLimited || serverFailure),
        submissionMayHaveSucceeded: isSubmission && serverFailure,
      });
    }
    return payload;
  }
}

function mapOutputs(
  taskType: string,
  output: TripoTaskData["output"],
): ProviderOutputs {
  if (!output) return {};
  const multiview = output.generate_multiview_image;
  return {
    referenceImageUrl: safeHttpsUrl(output.generated_image),
    multiview: completeMultiview(multiview),
    modelUrl: safeHttpsUrl(output.model),
    baseModelUrl: safeHttpsUrl(output.base_model),
    pbrModelUrl: safeHttpsUrl(output.pbr_model),
    riggedModelUrl:
      taskType === "animate_rig" ? safeHttpsUrl(output.model) : undefined,
    previewUrl: safeHttpsUrl(output.rendered_image),
    riggable:
      typeof output.riggable === "boolean" ? output.riggable : undefined,
    rigType: safeRigType(output.rig_type),
  };
}

function safeRigType(value: unknown): RigType | undefined {
  return typeof value === "string" && RIG_TYPES.includes(value as RigType)
    ? (value as RigType)
    : undefined;
}

function completeMultiview(
  value: TripoMultiviewData,
): MultiviewOutput | undefined {
  const front = safeHttpsUrl(value?.front_view_url);
  const left = safeHttpsUrl(value?.left_view_url);
  const back = safeHttpsUrl(value?.back_view_url);
  const right = safeHttpsUrl(value?.right_view_url);
  return front && left && back && right
    ? { front, left, back, right }
    : undefined;
}

function safeHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

function normalizeStatus(value: string): ProviderTaskStatus {
  const statuses: ProviderTaskStatus[] = [
    "queued",
    "running",
    "success",
    "failed",
    "banned",
    "expired",
    "cancelled",
    "unknown",
  ];
  return statuses.includes(value as ProviderTaskStatus)
    ? (value as ProviderTaskStatus)
    : "unknown";
}

function boundedNumber(
  value: unknown,
  minimum: number,
  maximum: number,
): number {
  const number =
    typeof value === "number" && Number.isFinite(value) ? value : minimum;
  return Math.round(Math.max(minimum, Math.min(maximum, number)));
}

function hashCanonical(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([left], [right]) => left.localeCompare(right),
    );
    return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

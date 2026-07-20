import type { GenerationStage } from "@canopy/contracts";

type RetryFromStage = GenerationStage | "validation";

const RETRY_CASCADE: Record<RetryFromStage, ReadonlySet<GenerationStage>> = {
  reference: new Set(["reference", "multiview", "model", "rigcheck", "rig"]),
  multiview: new Set(["multiview", "model", "rigcheck", "rig"]),
  model: new Set(["model", "rigcheck", "rig"]),
  validation: new Set(["rigcheck", "rig"]),
  rigcheck: new Set(["rigcheck", "rig"]),
  rig: new Set(["rig"]),
};

export type RetryAuthorization = {
  id: string;
  fromStage: RetryFromStage;
};

/**
 * Returns the durable retry lineage only when the curator-authorized retry
 * includes this provider stage. A single lineage fingerprints every stage in
 * the downstream cascade, so worker/job retries reuse that lineage's intent
 * instead of submitting another paid provider task.
 */
export function retryAuthorizationForStage(
  validationReport: Record<string, unknown>,
  stage: GenerationStage,
): RetryAuthorization | undefined {
  const value = validationReport.retryAuthorization;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    !isUuid(record.id) ||
    !isRetryFromStage(record.fromStage) ||
    !RETRY_CASCADE[record.fromStage].has(stage)
  ) {
    return undefined;
  }
  return {
    id: record.id,
    fromStage: record.fromStage,
  };
}

/**
 * Validation replaces the public gate report. Preserve only a structurally
 * valid internal retry authorization so a validation/model retry can continue
 * into its authorized rig-check and rig stages after optimization.
 */
export function preserveRetryAuthorization(
  previousReport: Record<string, unknown>,
  nextReport: Record<string, unknown>,
): Record<string, unknown> {
  const authorization = readRetryAuthorization(previousReport);
  return authorization
    ? { ...nextReport, retryAuthorization: authorization }
    : nextReport;
}

function readRetryAuthorization(
  validationReport: Record<string, unknown>,
): RetryAuthorization | undefined {
  const value = validationReport.retryAuthorization;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    !isUuid(record.id) ||
    !isRetryFromStage(record.fromStage)
  ) {
    return undefined;
  }
  return { id: record.id, fromStage: record.fromStage };
}

function isRetryFromStage(value: unknown): value is RetryFromStage {
  return (
    value === "reference" ||
    value === "multiview" ||
    value === "model" ||
    value === "validation" ||
    value === "rigcheck" ||
    value === "rig"
  );
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

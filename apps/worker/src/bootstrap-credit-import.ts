import { createHash } from "node:crypto";

const INITIAL_BOOTSTRAP_OCCURRED_AT = "2026-07-20T03:44:17.769Z";
const INITIAL_BOOTSTRAP_API_VERSION = "v2/openapi";
const INITIAL_BOOTSTRAP_MODEL_VERSION = "P1-20260311";
const INITIAL_BOOTSTRAP_IDEMPOTENCY_KEY =
  "initial-bootstrap:tripo:2026-07-20:P1-20260311";

export type HistoricalBootstrapCreditAdjustment = {
  provider: string;
  idempotencyKey: string;
  credits: number;
  occurredAt: Date;
  reason: string;
  sourceSha256: string;
  metadata: Record<string, unknown>;
};

export function parseBootstrapCreditAdjustment(
  source: string,
): HistoricalBootstrapCreditAdjustment {
  const value = JSON.parse(source) as unknown;
  const manifest = requireRecord(value, "Bootstrap run");
  if (manifest.schemaVersion !== 1) {
    throw new Error(
      "Bootstrap credit provenance uses an unsupported schema version.",
    );
  }
  if (manifest.provider !== "tripo") {
    throw new Error(
      "Bootstrap credit provenance must identify Tripo as its provider.",
    );
  }
  const apiVersion = requireString(manifest.apiVersion, "apiVersion");
  const modelVersion = requireString(manifest.modelVersion, "modelVersion");
  const createdAt = requireDate(manifest.createdAt, "createdAt");
  const completedAt = requireDate(manifest.completedAt, "completedAt");
  if (
    createdAt.toISOString() !== INITIAL_BOOTSTRAP_OCCURRED_AT ||
    apiVersion !== INITIAL_BOOTSTRAP_API_VERSION ||
    modelVersion !== INITIAL_BOOTSTRAP_MODEL_VERSION
  ) {
    throw new Error(
      "Bootstrap credit provenance does not identify the authoritative July 2026 run.",
    );
  }
  const candidates = requireRecord(manifest.candidates, "candidates");
  const candidateEntries = Object.entries(candidates);
  if (candidateEntries.length !== 6) {
    throw new Error(
      "Bootstrap credit provenance must contain exactly six candidates.",
    );
  }

  const taskIds: string[] = [];
  let taskCredits = 0;
  let taskCount = 0;
  for (const [candidateId, candidateValue] of candidateEntries) {
    const candidate = requireRecord(candidateValue, `candidate ${candidateId}`);
    const tasks = requireRecord(
      candidate.tasks,
      `candidate ${candidateId} tasks`,
    );
    const stages = ["reference", "multiview", "model"] as const;
    let candidateCredits = 0;
    for (const stage of stages) {
      const task = requireRecord(tasks[stage], `${candidateId} ${stage} task`);
      if (task.status !== "success") {
        throw new Error(
          `${candidateId} ${stage} was not a successful billed task.`,
        );
      }
      const taskId = requireString(
        task.taskId,
        `${candidateId} ${stage} taskId`,
      );
      const credits = requireInteger(
        task.consumedCredit,
        `${candidateId} ${stage} consumedCredit`,
      );
      const created = requireUnixSeconds(
        task.createTime,
        `${candidateId} ${stage} createTime`,
      );
      if (utcMonth(created) !== utcMonth(createdAt)) {
        throw new Error(
          `${candidateId} ${stage} is outside the bootstrap UTC accounting month.`,
        );
      }
      taskIds.push(taskId);
      candidateCredits += credits;
      taskCredits += credits;
      taskCount += 1;
    }
    if (Object.keys(tasks).length !== stages.length) {
      throw new Error(`${candidateId} contains an unexpected provider task.`);
    }
    const provenance = requireRecord(
      candidate.provenance,
      `candidate ${candidateId} provenance`,
    );
    if (
      requireInteger(
        provenance.consumedCredits,
        `${candidateId} provenance consumedCredits`,
      ) !== candidateCredits
    ) {
      throw new Error(
        `${candidateId} task credits do not match its provenance.`,
      );
    }
  }

  const actualCredits = requireInteger(manifest.actualCredits, "actualCredits");
  const reportedTotal = requireInteger(
    manifest.totalConsumedCredits,
    "totalConsumedCredits",
  );
  if (
    actualCredits !== 390 ||
    reportedTotal !== 390 ||
    taskCredits !== 390 ||
    requireInteger(manifest.hardCapCredits, "hardCapCredits") !== 390
  ) {
    throw new Error(
      "Bootstrap credit provenance must reconcile exactly 390 Tripo credits.",
    );
  }
  if (utcMonth(completedAt) !== utcMonth(createdAt)) {
    throw new Error(
      "Bootstrap completion is outside its UTC accounting month.",
    );
  }
  if (new Set(taskIds).size !== taskIds.length || taskCount !== 18) {
    throw new Error(
      "Bootstrap credit provenance must contain 18 unique task ids.",
    );
  }

  // Hash the parsed document rather than its raw bytes. The accounting fact
  // must retain the same identity after a Git checkout changes JSON
  // whitespace or line endings (for example, LF on Linux versus CRLF on
  // Windows).
  const sourceSha256 = createHash("sha256")
    .update(canonicalJson(value))
    .digest("hex");
  return {
    provider: "tripo",
    idempotencyKey: INITIAL_BOOTSTRAP_IDEMPOTENCY_KEY,
    credits: actualCredits,
    occurredAt: createdAt,
    reason: "Initial six-candidate Tripo bootstrap",
    sourceSha256,
    metadata: {
      sourceFile: "seed-assets/bootstrap-run.json",
      schemaVersion: 1,
      apiVersion,
      modelVersion,
      candidateCount: candidateEntries.length,
      taskCount,
      completedAt: completedAt.toISOString(),
      taskIds,
    },
  };
}

function requireRecord(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${name} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 200) {
    throw new Error(`${name} must be a non-empty string.`);
  }
  return value;
}

function requireInteger(value: unknown, name: string): number {
  if (!Number.isInteger(value) || Number(value) < 0) {
    throw new Error(`${name} must be a non-negative integer.`);
  }
  return Number(value);
}

function requireDate(value: unknown, name: string): Date {
  const source = requireString(value, name);
  const date = new Date(source);
  if (Number.isNaN(date.getTime()))
    throw new Error(`${name} is not a timestamp.`);
  return date;
}

function requireUnixSeconds(value: unknown, name: string): Date {
  if (!Number.isInteger(value) || Number(value) <= 0) {
    throw new Error(`${name} must be a positive Unix timestamp.`);
  }
  const date = new Date(Number(value) * 1_000);
  if (Number.isNaN(date.getTime())) throw new Error(`${name} is invalid.`);
  return date;
}

function utcMonth(value: Date): string {
  return value.toISOString().slice(0, 7);
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([left], [right]) => (left < right ? -1 : left > right ? 1 : 0),
    );
    return `{${entries
      .map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

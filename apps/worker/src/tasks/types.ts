import type { Task } from "graphile-worker";
import type { WorkerContext } from "../context.js";

export type WorkerHelpers = Parameters<Task>[1];
export type ContextTask = (
  payload: unknown,
  helpers: WorkerHelpers,
) => Promise<void>;

export function requireObjectPayload(
  payload: unknown,
): Record<string, unknown> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Worker payload must be an object.");
  }
  return payload as Record<string, unknown>;
}

export function requireUuid(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  ) {
    throw new Error(`${field} must be a UUID.`);
  }
  return value;
}

export function requireString(
  value: unknown,
  field: string,
  maximum = 200,
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maximum
  ) {
    throw new Error(
      `${field} must be a non-empty string no longer than ${maximum} characters.`,
    );
  }
  return value;
}

export function generationAvailable(
  context: WorkerContext,
  helpers: WorkerHelpers,
): context is WorkerContext & {
  generator: NonNullable<WorkerContext["generator"]>;
} {
  if (!context.config.generationEnabled) {
    helpers.logger.info(
      "Generation task skipped because GENERATION_ENABLED is false.",
    );
    return false;
  }
  if (!context.generator) {
    helpers.logger.error(
      "Generation task cannot run because no provider credential is configured.",
    );
    return false;
  }
  return true;
}

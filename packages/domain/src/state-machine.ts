import type { CandidateStatus, GenerationRunStatus } from "@canopy/contracts";

const candidateTransitions: Record<
  CandidateStatus,
  ReadonlySet<CandidateStatus>
> = {
  queued: new Set(["reference_pending", "rejected"]),
  reference_pending: new Set([
    "multiview_pending",
    "review_required",
    "rejected",
  ]),
  multiview_pending: new Set(["model_pending", "review_required", "rejected"]),
  model_pending: new Set(["downloading", "review_required", "rejected"]),
  downloading: new Set(["quarantined", "review_required", "rejected"]),
  quarantined: new Set(["validating", "rejected"]),
  validating: new Set(["optimizing", "review_required", "rejected"]),
  optimizing: new Set(["approved", "review_required", "rejected"]),
  rigcheck_pending: new Set(["rigging_pending", "review_required", "rejected"]),
  rigging_pending: new Set([
    "rigged_validating",
    "review_required",
    "rejected",
  ]),
  rigged_validating: new Set(["approved", "review_required", "rejected"]),
  approved: new Set(["rigcheck_pending", "published", "rejected"]),
  published: new Set(["approved"]),
  rejected: new Set([
    "queued",
    "reference_pending",
    "multiview_pending",
    "model_pending",
    "validating",
    "rigcheck_pending",
    "rigging_pending",
    "rigged_validating",
  ]),
  review_required: new Set([
    "queued",
    "reference_pending",
    "multiview_pending",
    "model_pending",
    "validating",
    "rigcheck_pending",
    "rigging_pending",
    "rigged_validating",
    "approved",
    "rejected",
  ]),
};

const runTransitions: Record<
  GenerationRunStatus,
  ReadonlySet<GenerationRunStatus>
> = {
  queued: new Set(["running", "cancelled", "failed"]),
  running: new Set(["review_required", "published", "failed", "cancelled"]),
  review_required: new Set(["running", "published", "failed", "cancelled"]),
  published: new Set(),
  failed: new Set(["running", "cancelled"]),
  cancelled: new Set(),
};

export class InvalidStateTransitionError extends Error {
  readonly from: string;
  readonly to: string;

  constructor(entity: "candidate" | "run", from: string, to: string) {
    super(`Invalid ${entity} state transition: ${from} -> ${to}`);
    this.name = "InvalidStateTransitionError";
    this.from = from;
    this.to = to;
  }
}

export function assertCandidateTransition(
  from: CandidateStatus,
  to: CandidateStatus,
): void {
  if (from === to) return;
  if (!candidateTransitions[from].has(to)) {
    throw new InvalidStateTransitionError("candidate", from, to);
  }
}

export function assertRunTransition(
  from: GenerationRunStatus,
  to: GenerationRunStatus,
): void {
  if (from === to) return;
  if (!runTransitions[from].has(to)) {
    throw new InvalidStateTransitionError("run", from, to);
  }
}

export function isTerminalProviderStatus(status: string): boolean {
  return [
    "success",
    "failed",
    "banned",
    "expired",
    "cancelled",
    "unknown",
  ].includes(status);
}

# Generation and asset pipeline

## Weekly selection

Each ISO week has a stable run key. The selector first excludes species already
published or pending. When configured, recent eBird observations for
`EBIRD_REGION` can inform the remaining candidates. Sorting and seeded choice
make the result reproducible. eBird can only reprioritize species already
admitted to the curated database; an observation never becomes an unreviewed
generation prompt. Network failure or no observations falls back to a
self-contained 60-species queue. After the three bootstrap publications, a
fresh installation has at least 52 unpublished weekly choices, providing more
than one year of offline operation.

If every enabled species has been published, disabled, or is already pending,
the worker submits no provider task. It upserts the durable critical alert
`species-queue-exhausted`, emits an `OPERATOR ACTION REQUIRED` log, and completes
the scheduled job without a retry storm. The alert resolves automatically when
a later automatic selection succeeds after an operator adds queue records in a
new migration.

The normal run creates two candidates for one species. Prompts specify a
natural-history specimen, folded wings, a stable perched pose, clean silhouette,
closed beak where appropriate, and no branch or scenery fused to the bird.

## Provider stages

The production Tripo adapter uses:

1. Text to reference image.
2. Generated multiview images.
3. P1 multiview-to-model with PBR textures and a 5,000–8,000-face target.

The adapter implements a provider-neutral interface: create, inspect, cancel
where supported, refresh output links, and report debited credits. Provider
task IDs and response metadata are persisted before polling continues.
Temporary output links are refreshed and downloaded immediately; signed URLs
are never logged or stored in public metadata.

## Durable state machine

```mermaid
stateDiagram-v2
    [*] --> Scheduled
    Scheduled --> BudgetReserved
    BudgetReserved --> ReferencePending
    ReferencePending --> MultiviewPending
    MultiviewPending --> ModelPending
    ModelPending --> Downloading
    Downloading --> Quarantined
    Quarantined --> Validating
    Validating --> Optimizing
    Optimizing --> SilhouetteReview
    SilhouetteReview --> Published: all gates pass
    SilhouetteReview --> NeedsReview: visual gate uncertain
    Validating --> Rejected: technical gate fails
    Optimizing --> Rejected: derivative fails
    ReferencePending --> Retryable: transient failure
    MultiviewPending --> Retryable: transient failure
    ModelPending --> Retryable: transient failure
    Downloading --> Retryable: expired link
    Retryable --> ReferencePending: bounded retry
```

Every transition is compare-and-set in PostgreSQL. Paid-task submission is
guarded by a unique idempotency key and a transactional credit reservation.
Retries resume the earliest incomplete stage; they do not silently create a
second paid task.

## Untrusted-file boundary

All provider bytes first enter `ASSET_ROOT/quarantine`. Before parsing, the
pipeline enforces:

- HTTPS and an explicit provider-download host allowlist
- connect/read timeout and redirect limits
- maximum response bytes and expected content type
- a safe generated filename; no archive path traversal
- SHA-256 while streaming to a temporary file

The glTF technical gate then checks container structure and validator output,
buffer and accessor bounds, scene/node/mesh/primitive counts, triangles,
materials, textures and their dimensions, geometry aspect ratio, and total
model bytes. External URIs, network references, malformed values, and limits
above policy are rejected.

## Normalization and optimization

Approved geometry is transformed without executing provider content:

- remove unused nodes, accessors, and materials
- assume the requested Y-up provider pose, center X/Z, and place its lowest
  geometry at ground level
- normalize the longest model dimension to a unit envelope
- weld vertices and simplify with bounded ratios and error thresholds
- resize/compress textures and preserve PBR material semantics
- emit practical high/medium/low LODs with Meshopt
- validate every derivative again

Each output is streamed into the storage interface under its content digest.
Only after the digest, byte count, triangle count, and validator report agree is
the quarantine file eligible to become an accepted raw master.

## Visual-silhouette gate

Technical validity is necessary but not sufficient. The provider preview gate
checks foreground occupancy, bounding-box fill, connected-component cohesion,
and edge cropping. Retained reference and multiview images give the curator
additional front/side/back evidence. A candidate auto-publishes only when every
deterministic threshold passes. Rejected or review-required specimens remain
available to a curator; failures never replace the current catalog.

## Curator operations

Protected actions cover generate-now, retry, inspect, approve, reject, hide,
and restore. Each mutation records actor, timestamp, reason, previous state, and
new state. Approval cannot bypass required technical gates. Restoring a hidden
bird creates history rather than deleting the hide event.

## Primary implementation references

- [Tripo generation overview](https://platform.tripo3d.ai/docs/generation)
- [Tripo text-to-image](https://platform.tripo3d.ai/docs/generate-image)
- [Tripo generated multiview images](https://platform.tripo3d.ai/docs/generate-multiview-image)
- [Tripo task lifecycle and temporary outputs](https://platform.tripo3d.ai/docs/task)
- [Khronos glTF specification and tooling](https://www.khronos.org/gltf/)
- [glTF Transform SDK and optimization functions](https://gltf-transform.dev/)

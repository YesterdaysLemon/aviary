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

4. A free `animate_prerigcheck` only after both static candidates pass and the
   finalizer selects the higher-scoring candidate.
5. One 25-credit `animate_rig` request for that winner, explicitly using
   `model_version=v2.5-20260210`, `rig_type=avian`, `spec=tripo`, and GLB
   output.

No retarget task is submitted. Motion is driven at runtime against the avian
skeleton, which keeps animation behavior under application control.

The adapter implements a provider-neutral interface: submit, inspect, refresh
output links, and report debited credits. Provider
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
    Optimizing --> StaticApproved
    StaticApproved --> Rejected: lower static score
    StaticApproved --> RigCheckPending: selected winner
    RigCheckPending --> RiggingPending: riggable; explicit avian type
    RigCheckPending --> NeedsReview: not positively classified
    RiggingPending --> RiggedValidating
    RiggedValidating --> NeedsReview: machine gates pass; cache rig
    RiggedValidating --> NeedsReview: rig output invalid
    NeedsReview --> Published: curator pose/contact approval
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
Curator retries carry a persisted authorization UUID through every downstream
stage. Each authorized stage gets one lineage-specific submission intent;
ordinary worker/job retries reuse it and cannot silently create another paid
task. A retry from `validation` reruns static validation and then creates a
fresh free rig check and, when riggable, a fresh 25-credit avian rig.

Each candidate reserves 90 credits before its first provider submission: 65
for static generation plus 25 for the possible winning rig. The lower-ranked
candidate releases its unused rig allowance. Both the zero-credit rig check and
paid rig still use durable submission intents, so a crash cannot cause an
untracked duplicate request.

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

Optimization is deliberately complete before rigging. Tripo documents that
mesh editing and remeshing strip skeleton, skin-weight, and animation binding
data. The winning rigged GLB therefore receives structural, Khronos,
silhouette, skin-weight, rest-geometry, uniquely named joint, and exact
runtime-channel validation but no post-rig remesh. It is stored under the
distinct public role `rigged_model`; publication rejects a non-seed candidate
until that role and its avian validation report both exist. Because a
structurally valid skin cannot prove beak direction, foot contact, semantic bone
roles, or plausible deformation by itself, new weekly winners enter
`review_required` after caching. When the provider uses opaque joint names, the
curator assigns exact unique joints to head, spine, and optional limb channels
in the live rig laboratory. A candidate-specific map is stored in its
validation evidence without mutating the shared content-addressed GLB. The
curator then previews the bind pose and small pose envelope before publishing.

Three.js sanitizes reserved punctuation in glTF node names while loading. The
runtime resolves persisted provider joint names through that same transform,
and admission rejects any joint name that would collide after sanitization.
This keeps the reviewed channel profile exact in both the source GLB and the
browser skeleton.

Fresh installations ingest the same evidence without provider calls. An
initial manifest may pair `assets.riggedModel` with `generation.rigging`; the
importer verifies its SHA-256, GLB validator result, skin count, joint count,
and that every persisted channel name resolves uniquely in the inspected GLB
before recording the public role and catalog motion capabilities. Older seed
manifests without that optional pair remain valid. Migration 007 normalizes
legacy hash-suffixed seed run keys, so upgrading enriches the existing
publication and advances its catalog instead of duplicating a bird.

## Visual-silhouette gate

Technical validity is necessary but not sufficient. The provider preview gate
checks foreground occupancy, bounding-box fill, connected-component cohesion,
and edge cropping. Retained reference and multiview images give the curator
additional front/side/back evidence. Static candidates advance automatically
only when every deterministic threshold passes. The selected rigged winner is
cached but requires the explicit pose/contact review described above. Rejected
or review-required specimens remain available to a curator; failures never
replace the current catalog.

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
- [Tripo rig check, v2.5 rigging, and retarget separation](https://platform.tripo3d.ai/docs/animation)
- [Khronos glTF specification and tooling](https://www.khronos.org/gltf/)
- [glTF Transform SDK and optimization functions](https://gltf-transform.dev/)

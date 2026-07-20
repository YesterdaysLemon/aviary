# Architecture

Canopy Slice separates the interactive public experience from the durable,
potentially expensive generation path.

```mermaid
flowchart LR
    Browser["Browser · React Three Fiber"] --> Caddy["Caddy · TLS and cache policy"]
    Caddy --> Web["Web · vinext"]
    Caddy --> API["Typed Fastify API"]
    API --> DB[("PostgreSQL")]
    API --> Assets[("Content-addressed assets")]
    Worker["Graphile Worker"] --> DB
    Worker --> Assets
    Worker --> Provider["Generator provider · Tripo"]
    Worker --> EBird["Optional eBird"]
```

## Runtime responsibilities

The web runtime renders the glasshouse, procedural fallback birds, catalog,
timeline, details, and curator interface. It fetches a small mutable catalog;
model files referenced by that catalog are immutable and independently cached.
Validated avian rigs receive bone-driven breathing, looking, hopping, and
perching. Folded-wing seed geometry does not claim flight capability. Legacy
or unavailable rigs retain the procedural whole-model fallback so the scene
degrades safely.

The API owns public catalog reads, asset delivery, health probes, and
authenticated curator mutations. Contract schemas are shared with the client.
It does not expose provider keys or permit the browser to choose arbitrary
download URLs.

The worker owns the weekly schedule, provider calls, downloads, validation,
optimization, and winner-only rigging. Graphile Worker stores jobs and retry
state in PostgreSQL. A stable run key makes a scheduled week idempotent.
Machine-valid rigs are cached in a review-required state; the authenticated
curator action owns the final publication transaction after a pose/contact
preview.

PostgreSQL is the source of truth for species rotation, generation state,
budgets, model metadata, approval history, and the current catalog pointer.
The asset volume stores accepted raw masters and derived artifacts. Quarantine
is not web-addressable.

Static LODs and the selected winner's rig have separate immutable roles. The
catalog can expose `assets.riggedModel`, motion capabilities, bone/skin counts,
rest yaw, perch anchor, and exact named runtime channels while retaining the
static LODs for low-quality and fallback rendering.

## Package boundaries

- `contracts` contains runtime schemas and inferred TypeScript types.
- `config` parses environment once and fails closed on unsafe combinations.
- `domain` contains provider-neutral states, species selection, and budget
  rules.
- `db` contains migrations and transactional persistence.
- `providers` implements the generator interface and Tripo/mock adapters.
- `asset-pipeline` validates, normalizes, optimizes, and derives LODs.
- `storage` maps logical object operations onto a local filesystem today and
  can later map them onto an S3-compatible object store.

Provider, persistence, and storage code depend on domain contracts; the domain
does not depend on a provider SDK or filesystem.

## Data and publication

Mutable records use opaque IDs. Immutable public assets use their SHA-256
digest in the path:

```text
/assets/sha256/ab/cd/<full-digest>/bird-lod0.glb
```

The API emits a short-cache or `no-store` catalog response. Caddy gives hashed
assets a one-year `immutable` cache policy. A publication transaction creates
the asset/version records, appends approval history, and advances the catalog
pointer together. Failure leaves the previous pointer unchanged.

Three initial accepted specimens are versioned as bootstrap evidence under
`seed-assets/initial`; their hashed, web-ready derivatives live under
`public/birds`. Dynamic weekly output uses the same catalog contract and the
API-backed content-addressed store. The bootstrap importer is idempotent, so a
fresh persistent volume and database reproduce the demonstration catalog
without provider calls.

Raw provider output, reference images, multiview sheets, optimized derivatives,
hashes, prompts, seeds, task IDs, validation reports, and credit ledger entries
remain related through one generation run. See
[provenance.md](provenance.md).

## Failure behavior

- The client substitutes procedural birds when a GLB cannot load.
- Missing optional enrichment falls back to the deterministic local queue.
- Queue exhaustion creates a durable operator alert and blocks provider
  submission until a reviewed species migration replenishes the queue.
- Missing paid credentials leaves the worker healthy but generation disabled.
- A rejected candidate remains quarantined and never enters the public path.
- Two failed candidates preserve the last-good catalog and schedule review or
  bounded retry.
- A worker crash resumes from the persisted state without duplicating a paid
  task.

## Deployment shape

`docker-compose.yml` targets one CPU-only VPS:

- Caddy is the only public container.
- The web and API share only the edge network.
- PostgreSQL stays on an internal data network; the worker has a separate
  outbound-only network for provider and enrichment APIs, with no published
  port.
- API and worker share the persistent asset volume.
- PostgreSQL, assets, and Caddy state live in named volumes.
- All application containers run without root, drop Linux capabilities, and
  use restart policies and health checks.
- The worker's health probe performs a bounded PostgreSQL connection and
  query; Compose also caps its memory at `WORKER_MEMORY_LIMIT` (1.5 GB by
  default).

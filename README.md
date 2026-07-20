# Canopy Slice

Canopy Slice is a living 3D glasshouse aviary. Orbit through a warm,
sun-dappled habitat, focus individual birds, and browse a dated catalog that
records where every model came from. Validated avian skeletons drive breathing,
head turns, hops, and perching; procedural motion keeps the experience intact
while a rig is loading or unavailable.

![Canopy Slice desktop aviary](tests/e2e/__screenshots__/aviary-canvas-desktop-chromium.png)

Behind the scene is a durable weekly pipeline. It chooses a non-repeating
species, creates two Tripo candidates, downloads temporary results immediately,
quarantines and validates them, optimizes approved GLBs into immutable
content-addressed assets, selects the stronger candidate, and gives only that
winner a validated Tripo v2.5 avian rig. Machine-valid winners are cached for a
short curator preview of forward axis, perch contact, and conservative poses
before publication. The last-good catalog remains live when a run fails or is
waiting for that review.

## Highlights

- React, TypeScript, React Three Fiber, Drei, and Three.js
- Mouse, keyboard, and touch orbit controls with camera reset and bird focus
- Responsive desktop/mobile presentation and reduced-motion behavior
- Typed Fastify API with a protected local curator surface
- PostgreSQL-backed scheduled worker with idempotent weekly jobs
- Provider-neutral generation with Tripo P1, winner-only v2.5 avian rigs, and
  deterministic mock fixtures
- Exact persisted runtime bone-channel profiles plus a required visual
  rig/contact review for new weekly residents
- Three retained Tripo demo birds, selected from six generated candidates
- Optional eBird species enrichment with an offline curated queue
- Untrusted-asset quarantine, glTF validation, normalization, LODs, and Meshopt
- Persistent content-addressed storage with swappable storage interfaces
- CPU-only Docker Compose stack behind Caddy
- Unit, integration, asset-pipeline, Playwright, and Docker smoke coverage

## Quick start

Prerequisites:

- Node.js 22.14 or newer
- npm 10 or newer
- PostgreSQL 17, or Docker with Compose v2

Install dependencies:

```bash
npm ci
```

Copy `.env.example` to `.env.local` and replace the database and admin
placeholders. For direct host development, set
`NEXT_PUBLIC_API_BASE_URL=http://localhost:3001` and
`PUBLIC_BASE_URL=http://localhost:3001`. Keep
`GENERATION_ENABLED=false` and `MODEL_PROVIDER=mock` until you deliberately
enable paid generation.

Start PostgreSQL, apply migrations, then run the three processes in separate
terminals:

```bash
npm run db:migrate
npm run birds:seed
npm run dev:api
npm run dev:worker
npm run dev:web
```

Open `http://localhost:3000`. The API listens on
`http://localhost:3001`; its live and ready probes are
`/health/live` and `/health/ready`.

For the complete stack:

```bash
cp .env.example .env
# Edit .env and set POSTGRES_PASSWORD and ADMIN_TOKEN.
docker compose config --quiet
docker compose build
docker compose up -d db
docker compose run --rm api npm run db:migrate
docker compose run --rm worker \
  npm run seed:initial --workspace @canopy/worker -- \
  --source=seed-assets/initial
docker compose up -d --wait
docker compose ps
```

Open `http://localhost:8080`. Paid generation is off by default. See
[Operations](docs/operations.md) for HTTPS/VPS setup, upgrades, backups, and
restore.

## Provider configuration

The browser never receives provider credentials. Put these values only in an
ignored host file or VPS secret store:

```dotenv
GENERATION_ENABLED=true
MODEL_PROVIDER=tripo
TRIPO_API_KEY=your-key
```

The worker reserves estimated credits transactionally before creating a paid
task. It refuses work that could cross `MONTHLY_CREDIT_LIMIT=1000`. A normal
two-candidate week debits about 155 credits, while the initial 90-credit
reservation per candidate safely includes either candidate becoming the
25-credit rigged winner. CI forces mock mode and cannot spend provider credits.

The initial demonstration generated six candidates and admitted and rigged
three birds for an actual 465-credit provider charge (US $4.65 at the project
accounting rate).

`EBIRD_API_KEY` and `EBIRD_REGION` are optional. When eBird is unavailable, the
worker uses the checked-in deterministic species queue.

## Useful commands

| Command                        | Purpose                                     |
| ------------------------------ | ------------------------------------------- |
| `npm run dev:web`              | Start the 3D client with hot reload         |
| `npm run dev:api`              | Start the API                               |
| `npm run dev:worker`           | Start the durable worker                    |
| `npm run db:migrate`           | Apply PostgreSQL migrations                 |
| `npm run birds:seed`           | Idempotently import three demo specimens    |
| `npm run build`                | Build every runtime                         |
| `npm run format:check`         | Check formatting                            |
| `npm run lint`                 | Run static lint checks                      |
| `npm run typecheck`            | Run strict TypeScript checks                |
| `npm run test:unit`            | Run isolated tests and provider fixtures    |
| `npm run test:integration`     | Run PostgreSQL-backed tests                 |
| `npm run test:e2e`             | Run desktop/mobile WebGL smoke tests        |
| `npm run test`                 | Run the local non-Docker verification suite |
| `docker compose up --build -d` | Start the production-shaped stack           |

## Repository map

```text
app/                      React/vinext client and curator UI
apps/api/                 Fastify catalog, asset, health, and admin API
apps/worker/              Graphile Worker scheduler and generation jobs
packages/contracts/       Shared request, response, and catalog schemas
packages/domain/          Species queue, state machine, and budget rules
packages/db/              PostgreSQL schema, queries, and migrations
packages/providers/       Generator interface, Tripo adapter, and fixtures
packages/asset-pipeline/  Quarantine, validation, optimization, and LODs
packages/storage/         Local content-addressed storage abstraction
seed-assets/initial/      Accepted demo masters and provenance evidence
public/birds/             Hashed, web-ready demo GLBs and previews
docs/                     Architecture, pipeline, operations, and policy
```

## Documentation

- [Architecture](docs/architecture.md)
- [HTTP API](docs/api.md)
- [Generation and asset pipeline](docs/model-pipeline.md)
- [Operations, backup, and restore](docs/operations.md)
- [Security model](docs/security.md)
- [Provenance policy](docs/provenance.md)
- [Credit and cost model](docs/costs.md)
- [Contributing](CONTRIBUTING.md)
- [Security reporting](SECURITY.md)

## License

The source code and authored documentation are [MIT licensed](LICENSE).
Generated bird models, images, previews, and derivatives are explicitly
excluded from that grant; see [Generated asset rights](GENERATED_ASSETS.md)
and each checked-in provenance record before redistributing them.

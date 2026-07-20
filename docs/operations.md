# Operations

This runbook targets one modest, CPU-only Linux VPS. Generation happens at the
provider; local CPU work validates and optimizes models.

## Provisioning

Recommended baseline:

- 2–4 vCPU
- 4–8 GB RAM and swap
- 40 GB or more SSD, sized for raw masters and derivatives
- Ubuntu 24.04 LTS or another supported Docker host
- Docker Engine 27+ with Compose v2
- DNS A/AAAA records pointing to the VPS

The worker defaults to a 1.5 GB container memory ceiling. Raise
`WORKER_MEMORY_LIMIT` only after observing representative models and preserving
headroom for PostgreSQL, Caddy, and the web/API containers.

Allow SSH, TCP 80, and TCP/UDP 443 in the firewall. Port 3001 is bound only to
host loopback for local curation; do not expose 3000, 3001, or 5432 on a public
interface.

```bash
git clone https://github.com/YesterdaysLemon/aviary.git
cd aviary
cp .env.example .env
chmod 600 .env
```

Edit `.env`:

```dotenv
SITE_ADDRESS=aviary.example.com
HTTP_PORT=80
HTTPS_PORT=443
PUBLIC_BASE_URL=https://aviary.example.com
POSTGRES_PASSWORD=<long-random-value>
ADMIN_TOKEN=<at-least-32-random-bytes>
DOCKER_ADMIN_ALLOW_REMOTE=true
GENERATION_ENABLED=false
MODEL_PROVIDER=mock
```

Use URL-safe random values, for example `openssl rand -hex 32`, for both the
database password and admin token.

Validate before starting:

```bash
docker compose config --quiet
docker compose build --pull
```

Caddy obtains and renews TLS automatically when the DNS name resolves and ports
80/443 are reachable.

Caddy returns 404 for curator API routes from public client addresses. The
Compose-only `DOCKER_ADMIN_ALLOW_REMOTE=true` lets the API accept requests that
Caddy or Docker forwards from a private address; the bearer token remains
mandatory. Reach the local curator through an SSH tunnel instead of weakening
that proxy rule.

For the visual curator, add `CORS_ORIGINS=http://localhost:3000`, tunnel host
loopback port 3001, and run a local web checkout with
`NEXT_PUBLIC_API_BASE_URL=http://localhost:3001`. Remove the CORS origin when it
is no longer needed.

## Migrations and first start

Apply migrations with an ephemeral API image on the private data network:

```bash
docker compose up -d db
docker compose run --rm api npm run db:migrate
docker compose run --rm worker \
  npm run seed:initial --workspace @canopy/worker -- \
  --source=seed-assets/initial
docker compose up -d --wait
docker compose ps
curl --fail https://aviary.example.com/health/live
curl --fail https://aviary.example.com/health/ready
```

Keep generation disabled until the catalog, storage volume, probes, backups,
admin boundary, and provider balance have been checked. Then add the Tripo key,
set `MODEL_PROVIDER=tripo`, and deliberately set `GENERATION_ENABLED=true`.

```bash
docker compose up -d --force-recreate api worker
docker compose logs --tail=100 worker
```

## Routine checks

```bash
docker compose ps
docker compose logs --since=1h caddy api worker
curl --fail --silent https://aviary.example.com/health/ready
docker compose exec db pg_isready \
  -U "${POSTGRES_USER:-canopy}" \
  -d "${POSTGRES_DB:-canopy_slice}"
docker system df
```

Alert on an unready API, repeated worker retries, a stale last-successful weekly
run, credit-ledger discrepancies, less than 20% free disk, or backups older
than the recovery objective. The worker's container health probe opens a
bounded PostgreSQL connection and executes `SELECT 1`; a healthy result confirms
database reachability, while task/run freshness remains a separate application
signal.

The versioned worker crontab runs Monday at 16:00 UTC. Schedule changes are code
changes and should receive the same review as budget-policy changes.

## Species queue horizon and recovery

A fresh database contains 60 ranked curated species. Because the three bootstrap
birds are separate published records, at least 52 unpublished choices remain
available after initial seeding. eBird observations only reprioritize matching
curated rows; they cannot silently add a species or prompt.

Check the remaining automatic horizon and open alerts:

```bash
curl --fail --silent \
  -H "Authorization: Bearer ${ADMIN_TOKEN}" \
  http://127.0.0.1:3001/v1/admin/alerts
docker compose exec db psql \
  -U "${POSTGRES_USER:-canopy}" \
  -d "${POSTGRES_DB:-canopy_slice}" \
  -c "SELECT count(*) AS selectable_species
      FROM canopy.species species
      WHERE species.enabled
        AND NOT EXISTS (
          SELECT 1
          FROM canopy.publications publication
          JOIN canopy.generation_candidates candidate
            ON candidate.id = publication.candidate_id
          WHERE candidate.species_id = species.id
        )
        AND NOT EXISTS (
          SELECT 1
          FROM canopy.generation_runs run
          WHERE run.species_id = species.id
            AND run.status IN ('queued', 'running', 'review_required')
        );"
```

When the queue is exhausted, the worker does not call the model provider. It
opens the durable critical alert `species-queue-exhausted` and logs
`OPERATOR ACTION REQUIRED`. Add reviewed species records in a new numbered
migration—never edit an applied migration—then apply it with
`npm run db:migrate`. Queue a confirmed admin generation after the migration.
The alert resolves automatically as soon as automatic selection succeeds, while
its occurrence history remains in PostgreSQL.

### PostgreSQL roles in the baseline stack

The supplied Compose stack intentionally favors a simple one-VPS bootstrap: the
API, worker, migration command, and PostgreSQL container all use
`POSTGRES_USER`. That user owns the application schemas. The database is
unpublished and isolated on the internal `data` network, but API and worker
processes are not separated from schema-owner privileges.

Before using the stack for multiple tenants or a higher-risk public service,
create an offline owner/migrator role and distinct login roles for the API and
worker, then grant each only its required tables, sequences, and functions.
Graphile Worker's schema and job functions make that a deliberate migration,
not a password-only Compose change. Until the repository ships that split,
rotate the shared database password like an application secret, keep the data
network private, and assume compromise of either application process can
mutate the whole database.

## Credit circuit-breaker recovery

When provider-reported task debits exceed their reservation, the worker records
the full debit, moves the candidate to manual review, and opens a durable
provider-wide circuit breaker. Generation remains paused even after a restart.
Inspect the local ledger against the provider invoice before clearing it:

```bash
docker compose exec db psql \
  -U "${POSTGRES_USER:-canopy}" \
  -d "${POSTGRES_DB:-canopy_slice}" \
  -c "SELECT * FROM canopy.provider_credit_circuit_breakers WHERE cleared_at IS NULL;"
```

If the provider invoice includes spend absent from the ledger, record an
immutable `credit_adjustments` row before proceeding. Once the ledger and
provider invoice agree, clear the open breaker with a specific reconciliation
note:

```bash
docker compose exec db psql \
  -U "${POSTGRES_USER:-canopy}" \
  -d "${POSTGRES_DB:-canopy_slice}" \
  -c "SELECT canopy.clear_provider_credit_circuit_breaker(
        'tripo',
        'Reconciled against provider invoice <reference>'
      );"
```

Never clear a breaker merely to make a scheduled run proceed. Closed rows
remain in the table as billing incident history.

## Backup

Database and asset storage are one recoverable unit. Capture both close
together and retain the Git commit and `.env` configuration separately in an
encrypted secret store.

On the Linux VPS:

```bash
mkdir -p backups
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
docker compose stop api worker
docker compose exec -T db pg_dump \
  -U "${POSTGRES_USER:-canopy}" \
  -d "${POSTGRES_DB:-canopy_slice}" \
  --format=custom --no-owner > "backups/db-${stamp}.dump"
docker run --rm \
  -v canopy-slice_bird_assets:/source:ro \
  -v "$PWD/backups:/backup" \
  alpine:3.22 \
  tar -C /source -czf "/backup/assets-${stamp}.tar.gz" .
sha256sum "backups/db-${stamp}.dump" \
  "backups/assets-${stamp}.tar.gz" > "backups/SHA256SUMS-${stamp}"
docker compose start api worker
```

Copy backups off-host and encrypt them. A database-only backup cannot restore
catalog models; an asset-only backup cannot restore provenance or approval
state. The deliberate API pause prevents curator mutations during the snapshot;
restart the API and worker manually if any backup command exits early.

The default asset volume name above follows Compose project
`canopy-slice`. If `COMPOSE_PROJECT_NAME` is customized, substitute that
project's `bird_assets` volume name.

## Restore drill

Restore into a newly created database in a disposable stack first. Never
restore a full dump over the live `canopy`, Graphile Worker, or `public`
schemas. Confirm the checksum before proceeding:

```bash
sha256sum --check "backups/SHA256SUMS-<stamp>"
docker compose stop api worker
restore_db="${POSTGRES_DB:-canopy_slice}_restore"
docker compose exec -T db dropdb \
  --if-exists --force \
  -U "${POSTGRES_USER:-canopy}" "$restore_db"
docker compose exec -T db createdb \
  -U "${POSTGRES_USER:-canopy}" \
  -O "${POSTGRES_USER:-canopy}" "$restore_db"
docker compose exec -T db pg_restore \
  -U "${POSTGRES_USER:-canopy}" \
  -d "$restore_db" \
  --no-owner --exit-on-error < "backups/db-<stamp>.dump"
docker run --rm \
  -v canopy-slice_bird_assets:/target \
  -v "$PWD/backups:/backup:ro" \
  alpine:3.22 \
  sh -c 'find /target -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + &&
         tar -C /target -xzf /backup/assets-<stamp>.tar.gz'
POSTGRES_DB="$restore_db" docker compose up -d --force-recreate
curl --fail https://aviary.example.com/health/ready
```

The destructive asset replacement above is appropriate only for an explicitly
selected restore target. The `_restore` database keeps the original application
schemas untouched and makes name/data collisions impossible. Record the
restored catalog revision, verify at least one model from each LOD, then either
promote the restored database intentionally or tear down the disposable stack.

## Upgrade and rollback

Back up first, then:

```bash
git fetch --tags origin
git checkout main
git pull --ff-only
docker compose build --pull
docker compose stop api worker
docker compose run --rm api npm run db:migrate
docker compose run --rm worker \
  npm run seed:initial --workspace @canopy/worker -- \
  --source=seed-assets/initial
docker compose up -d --wait
docker compose ps
```

For application rollback, check out the prior known-good commit and rebuild.
Database migrations must be backward compatible or supply an explicit down
procedure. Never delete content-addressed assets during an application rollback;
point the catalog back through the audited restore operation.

## Local Docker smoke

After copying `.env.example` to `.env` and setting non-default passwords:

```bash
bash scripts/docker-smoke.sh
```

On PowerShell:

```powershell
./scripts/docker-smoke.ps1
```

The smoke scripts force mock generation, build the images, wait for health,
fetch a real seeded GLB through Caddy, verify its media type and immutable cache
policy, reject an unauthenticated admin mutation, restart the API and worker,
and fetch the same catalog/model again to prove volume persistence. They never
provide a Tripo key or submit paid work.

The proxy rules follow Caddy's official
[`handle_path`](https://caddyserver.com/docs/caddyfile/directives/handle_path)
and [request matcher](https://caddyserver.com/docs/caddyfile/matchers)
documentation.

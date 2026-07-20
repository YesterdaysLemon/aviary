# Contributing

Thank you for helping Canopy Slice grow.

## Development setup

Use Node.js 22.14 or newer and PostgreSQL 17. Start from the template without
overwriting an existing local secret file:

```bash
npm ci
cp .env.example .env.local
npm run db:migrate
npm run birds:seed
```

Run the web client, API, and worker in separate terminals:

```bash
npm run dev:web
npm run dev:api
npm run dev:worker
```

Keep `GENERATION_ENABLED=false` and `MODEL_PROVIDER=mock` for ordinary
development and tests. A pull request must never require, print, or exercise a
real provider key.

## Before opening a pull request

```bash
npm run format:check
npm run lint
npm run typecheck
npm run test:unit
npm run test:integration
npm run build
npm run test:e2e
```

If Docker-facing files changed, also run:

```bash
docker compose config --quiet
bash scripts/docker-smoke.sh
```

On Windows PowerShell, use `./scripts/docker-smoke.ps1`.

## Change guidelines

- Keep TypeScript strict and validate data at every process boundary.
- Add a provider fixture for each new provider response shape.
- Make generation jobs idempotent before adding retries.
- Treat every downloaded model as hostile until all validation gates pass.
- Preserve the last-good catalog on any ingest or publish failure.
- Include reduced-motion and mobile behavior in UI work.
- Do not commit `.env` files, access tokens, raw provider responses containing
  signed URLs, quarantine contents, or generated runtime assets.
- Keep commits small and describe the reason for a change, not only the files.

Visual changes should include desktop and mobile evidence. Pipeline changes
should include a failure-path test as well as a happy-path test.

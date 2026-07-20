#!/usr/bin/env bash
set -Eeuo pipefail

export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-canopy-slice-smoke-$$}"
export SITE_ADDRESS="${SITE_ADDRESS:-:80}"
export HTTP_PORT="${HTTP_PORT:-18080}"
export HTTPS_PORT="${HTTPS_PORT:-18443}"
export PUBLIC_BASE_URL="http://localhost:${HTTP_PORT}"
export POSTGRES_DB="${POSTGRES_DB:-canopy_slice}"
export POSTGRES_USER="${POSTGRES_USER:-canopy}"
export POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-smoke-database-password-not-for-production}"
export ADMIN_TOKEN="${ADMIN_TOKEN:-smoke-admin-token-not-for-production-00000000}"
export ADMIN_ALLOW_REMOTE=false
export DOCKER_ADMIN_ALLOW_REMOTE=true
export GENERATION_ENABLED=false
export MODEL_PROVIDER=mock
export TRIPO_API_KEY=
export EBIRD_API_KEY=

smoke_tmp="$(mktemp -d)"
model_headers="${smoke_tmp}/model.headers"
model_body="${smoke_tmp}/model.glb"

cleanup() {
  status=$?
  if (( status != 0 )); then
    docker compose ps || true
    docker compose logs --no-color --tail=200 || true
  fi
  if [[ "${KEEP_STACK:-0}" != "1" ]]; then
    docker compose down --volumes --remove-orphans || true
  fi
  rm -f "$model_headers" "$model_body"
  rmdir "$smoke_tmp" 2>/dev/null || true
  exit "$status"
}
trap cleanup EXIT

catalog_model_url() {
  docker compose exec -T api node -e '
    let source = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { source += chunk; });
    process.stdin.on("end", () => {
      const catalog = JSON.parse(source);
      const url = catalog.birds?.[0]?.assets?.model?.url;
      if (!url) process.exit(2);
      process.stdout.write(url);
    });
  '
}

catalog_version() {
  docker compose exec -T api node -e '
    let source = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { source += chunk; });
    process.stdin.on("end", () => {
      const version = JSON.parse(source).version;
      if (!version) process.exit(2);
      process.stdout.write(version);
    });
  '
}

assert_seeded_model() {
  local url="$1"
  local normalized_headers
  curl --fail --silent --show-error \
    --dump-header "$model_headers" \
    --output "$model_body" \
    "$url"
  if [[ ! -s "$model_body" ]]; then
    echo "Seeded model response was empty" >&2
    exit 1
  fi
  normalized_headers="$(tr -d '\r' <"$model_headers")"
  if ! grep --extended-regexp --ignore-case --quiet \
    '^content-type:[[:space:]]*model/gltf-binary([[:space:]]*;|[[:space:]]*$)' \
    <<<"$normalized_headers"; then
    echo "Seeded model did not return model/gltf-binary" >&2
    exit 1
  fi
  if ! grep --extended-regexp --ignore-case --quiet \
    '^cache-control:.*max-age=31536000.*immutable' \
    <<<"$normalized_headers"; then
    echo "Seeded model did not return immutable one-year cache headers" >&2
    exit 1
  fi
}

docker compose config --quiet
docker compose build
docker compose up --detach db
docker compose run --rm api npm run db:migrate
docker compose run --rm worker \
  npm run seed:initial --workspace @canopy/worker -- \
  --source=seed-assets/initial
docker compose up --detach --wait --wait-timeout 240

curl --fail --silent --show-error \
  "http://127.0.0.1:${HTTP_PORT}/health/live" >/dev/null
curl --fail --silent --show-error \
  "http://127.0.0.1:${HTTP_PORT}/health/ready" >/dev/null
curl --fail --silent --show-error \
  "http://127.0.0.1:${HTTP_PORT}/" >/dev/null
catalog="$(
  curl --fail --silent --show-error \
    "http://127.0.0.1:${HTTP_PORT}/api/v1/catalog"
)"
for slug in gouldian-finch lilac-breasted-roller keel-billed-toucan; do
  if [[ "$catalog" != *"\"slug\":\"${slug}\""* ]]; then
    echo "Seed catalog is missing ${slug}" >&2
    exit 1
  fi
done
model_url="$(printf '%s' "$catalog" | catalog_model_url)"
version="$(printf '%s' "$catalog" | catalog_version)"
assert_seeded_model "$model_url"

admin_status="$(
  curl --silent --show-error \
    --output /dev/null \
    --write-out '%{http_code}' \
    --request POST \
    --header 'content-type: application/json' \
    --data '{"confirmSpend":true}' \
    "http://127.0.0.1:${HTTP_PORT}/api/v1/admin/generate"
)"
if [[ "$admin_status" != "401" ]]; then
  echo "Unauthenticated admin POST returned HTTP ${admin_status} instead of 401" >&2
  exit 1
fi

docker compose restart api worker
docker compose up --detach --wait --wait-timeout 240
catalog_after_restart="$(
  curl --fail --silent --show-error \
    "http://127.0.0.1:${HTTP_PORT}/api/v1/catalog"
)"
version_after_restart="$(printf '%s' "$catalog_after_restart" | catalog_version)"
model_url_after_restart="$(
  printf '%s' "$catalog_after_restart" | catalog_model_url
)"
if [[ "$version_after_restart" != "$version" ]]; then
  echo "Catalog version changed across an API/worker restart" >&2
  exit 1
fi
if [[ "$model_url_after_restart" != "$model_url" ]]; then
  echo "Seeded model URL changed across an API/worker restart" >&2
  exit 1
fi
assert_seeded_model "$model_url_after_restart"

echo "Canopy Slice Docker smoke passed on http://127.0.0.1:${HTTP_PORT}"

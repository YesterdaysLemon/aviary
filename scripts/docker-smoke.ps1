[CmdletBinding()]
param(
    [switch]$KeepStack
)

$ErrorActionPreference = "Stop"
$env:COMPOSE_PROJECT_NAME = if ($env:COMPOSE_PROJECT_NAME) { $env:COMPOSE_PROJECT_NAME } else { "canopy-slice-smoke-$PID" }
$env:SITE_ADDRESS = if ($env:SITE_ADDRESS) { $env:SITE_ADDRESS } else { ":80" }
$env:HTTP_PORT = if ($env:HTTP_PORT) { $env:HTTP_PORT } else { "18080" }
$env:HTTPS_PORT = if ($env:HTTPS_PORT) { $env:HTTPS_PORT } else { "18443" }
$env:PUBLIC_BASE_URL = "http://localhost:$($env:HTTP_PORT)"
$env:POSTGRES_DB = if ($env:POSTGRES_DB) { $env:POSTGRES_DB } else { "canopy_slice" }
$env:POSTGRES_USER = if ($env:POSTGRES_USER) { $env:POSTGRES_USER } else { "canopy" }
$env:POSTGRES_PASSWORD = if ($env:POSTGRES_PASSWORD) { $env:POSTGRES_PASSWORD } else { "smoke-database-password-not-for-production" }
$env:ADMIN_TOKEN = if ($env:ADMIN_TOKEN) { $env:ADMIN_TOKEN } else { "smoke-admin-token-not-for-production-00000000" }
$env:ADMIN_ALLOW_REMOTE = "false"
$env:DOCKER_ADMIN_ALLOW_REMOTE = "true"
$env:GENERATION_ENABLED = "false"
$env:MODEL_PROVIDER = "mock"
$env:TRIPO_API_KEY = ""
$env:EBIRD_API_KEY = ""

function Get-Catalog {
    return (
        Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$($env:HTTP_PORT)/api/v1/catalog"
    ).Content | ConvertFrom-Json
}

function Assert-SeededModel {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Url
    )

    $response = Invoke-WebRequest -UseBasicParsing $Url
    $contentType = [string]$response.Headers["Content-Type"]
    $cacheControl = [string]$response.Headers["Cache-Control"]
    if ($contentType -notmatch "^model/gltf-binary(?:\s*;|$)") {
        throw "Seeded model returned unexpected Content-Type: $contentType"
    }
    if ($cacheControl -notmatch "(?i)max-age=31536000" -or $cacheControl -notmatch "(?i)immutable") {
        throw "Seeded model is missing immutable one-year cache headers: $cacheControl"
    }
    if ([int64]$response.RawContentLength -le 0) {
        throw "Seeded model response was empty"
    }
}

function Assert-UnauthenticatedAdminDenied {
    $status = $null
    try {
        $response = Invoke-WebRequest `
            -UseBasicParsing `
            -Method Post `
            -ContentType "application/json" `
            -Body '{"confirmSpend":true}' `
            "http://127.0.0.1:$($env:HTTP_PORT)/api/v1/admin/generate"
        $status = [int]$response.StatusCode
    }
    catch {
        if ($null -eq $_.Exception.Response) {
            throw
        }
        $status = [int]$_.Exception.Response.StatusCode
    }
    if ($status -ne 401) {
        throw "Unauthenticated admin POST returned HTTP $status instead of 401"
    }
}

try {
    docker compose config --quiet
    if ($LASTEXITCODE -ne 0) { throw "docker compose config failed" }

    docker compose build
    if ($LASTEXITCODE -ne 0) { throw "docker compose build failed" }

    docker compose up --detach db
    if ($LASTEXITCODE -ne 0) { throw "database start failed" }

    docker compose run --rm api npm run db:migrate
    if ($LASTEXITCODE -ne 0) { throw "database migration failed" }

    docker compose run --rm worker npm run seed:initial --workspace @canopy/worker -- --source=seed-assets/initial
    if ($LASTEXITCODE -ne 0) { throw "bootstrap bird import failed" }

    docker compose up --detach --wait --wait-timeout 240
    if ($LASTEXITCODE -ne 0) { throw "docker compose up failed" }

    Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$($env:HTTP_PORT)/health/live" | Out-Null
    Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$($env:HTTP_PORT)/health/ready" | Out-Null
    Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$($env:HTTP_PORT)/" | Out-Null
    $catalog = Get-Catalog
    $expectedSlugs = @("gouldian-finch", "lilac-breasted-roller", "keel-billed-toucan")
    $actualSlugs = @($catalog.birds | ForEach-Object { $_.slug })
    foreach ($slug in $expectedSlugs) {
        if ($actualSlugs -notcontains $slug) {
            throw "Seed catalog is missing $slug"
        }
    }
    $catalogVersion = [string]$catalog.version
    $modelUrl = [string]$catalog.birds[0].assets.model.url
    if ([string]::IsNullOrWhiteSpace($modelUrl)) {
        throw "Seed catalog did not expose a model URL"
    }
    Assert-SeededModel -Url $modelUrl
    Assert-UnauthenticatedAdminDenied

    docker compose restart api worker
    if ($LASTEXITCODE -ne 0) { throw "API/worker restart failed" }
    docker compose up --detach --wait --wait-timeout 240
    if ($LASTEXITCODE -ne 0) { throw "API/worker did not become healthy after restart" }

    $catalogAfterRestart = Get-Catalog
    if ([string]$catalogAfterRestart.version -ne $catalogVersion) {
        throw "Catalog version changed across an API/worker restart"
    }
    $modelUrlAfterRestart = [string]$catalogAfterRestart.birds[0].assets.model.url
    if ($modelUrlAfterRestart -ne $modelUrl) {
        throw "Seeded model URL changed across an API/worker restart"
    }
    Assert-SeededModel -Url $modelUrlAfterRestart

    Write-Host "Canopy Slice Docker smoke passed on http://127.0.0.1:$($env:HTTP_PORT)"
}
catch {
    docker compose ps
    docker compose logs --no-color --tail=200
    throw
}
finally {
    if (-not $KeepStack) {
        docker compose down --volumes --remove-orphans
    }
}

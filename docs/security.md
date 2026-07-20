# Security model

The highest-risk boundaries are paid provider actions, curator mutations,
temporary downloads, untrusted 3D files, and persistent operator secrets.

## Threats and controls

| Threat                            | Primary controls                                                                                           |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Provider key exposed to a browser | Keys exist only in the worker environment; API/web containers and public contracts omit them               |
| Unauthorized paid generation      | Long random admin bearer token, remote admin disabled by default, rate limits, audit history               |
| Duplicate provider charge         | Transactional reservation, unique run/stage key, persisted task ID                                         |
| Provider debit exceeds estimate   | Full debit ledger entry, durable provider circuit breaker, explicit reconciliation before further spend    |
| Server-side request forgery       | HTTPS-only downloads, hostname allowlist, literal-IP rejection, redirect limits, timeout and byte cap      |
| Malicious or oversized GLB        | Non-public quarantine, streaming hash, glTF structural limits, no external URIs, post-transform validation |
| Path traversal or overwrite       | Generated storage keys, normalized paths, exclusive temporary writes, content-addressed final names        |
| Catalog corruption                | Transactional publication pointer and append-only approval history                                         |
| Database compromise from edge     | PostgreSQL is unbound and lives on an internal Docker network                                              |
| Container escape impact           | Non-root app users, dropped capabilities, no-new-privileges, bounded tmpfs, minimal public ports           |
| Secret leakage in logs/CI         | Structured redaction, mock provider in CI, ignored env files, no signed URL persistence                    |

## Admin boundary

`ADMIN_ALLOW_REMOTE=false` is the safe API default for direct host development.
In Compose, Caddy returns 404 for `/api/v1/admin/*` unless the client address is
private, while `DOCKER_ADMIN_ALLOW_REMOTE=true` lets the API accept the proxy's
private bridge address. The bearer token remains mandatory. A production
operator can reach the curator through an SSH tunnel:

```bash
ssh -L 3001:127.0.0.1:3001 operator@aviary.example.com
```

The default Compose stack binds the API port to host loopback only; it is not
reachable on a public host interface. To use the visual curator through that
tunnel, run the web client locally with
`NEXT_PUBLIC_API_BASE_URL=http://localhost:3001` and explicitly allow
`http://localhost:3000` in the VPS `CORS_ORIGINS`. An operator may instead use
the direct API or execute the curator CLI inside the network. Do not remove
Caddy's public-client block merely to make the page convenient; add
identity-aware access or a private VPN first.

Curator mutations require `Authorization: Bearer <ADMIN_TOKEN>`, use constant
time token comparison, reject query-string tokens, rate-limit failures, and
write an audit entry. Read-only public catalog routes never accept admin-only
fields. The curator UI keeps the token in browser session storage, never local
storage, and its lock action removes it.

## Secret handling

- Keep `.env`, `.env.local`, provider responses, and database dumps out of Git.
- Use a restrictive mode on VPS secrets: `chmod 600 .env`.
- Prefer an external secret manager when the stack moves beyond one VPS.
- Rotate the admin token, database password, and provider key after exposure.
- Avoid shell commands that echo secret-bearing environment or Compose config.
- Backups are sensitive; encrypt them off-host and restrict their retention.

## Network and host hardening

Expose only SSH and Caddy's HTTP/HTTPS ports. Disable PostgreSQL host publishing.
Keep host and base images patched, use SSH keys, disable password login, enable
a firewall, and configure unattended security updates. Set `SITE_ADDRESS` to a
DNS name so Caddy obtains TLS certificates automatically.

Caddy strips its server header and adds conservative content-type, framing,
referrer, and browser-permission headers. Hashed model assets are public and
immutable; API/catalog responses are not cached by shared intermediaries.

## Database privilege limitation

The single-VPS Compose profile currently uses the same PostgreSQL owner
credential for migrations, the API, and the worker. Keeping PostgreSQL
unpublished on the internal `data` network limits reachability, but it does not
provide least privilege after an API or worker compromise: either process can
exercise the schema owner's database rights.

A hardened multi-tenant or internet-facing installation should split this into
an offline migrator/owner credential and separate runtime roles. Grant the API
only the table, sequence, and function access its routes need; grant the worker
the additional Graphile Worker and pipeline mutation rights it needs. The
checked-in Compose profile does not yet automate that role split, so operators
must treat both application containers and the shared database credential as
part of one trust boundary.

## Asset review

Never open a rejected asset in a privileged desktop viewer. Keep quarantine
unmounted from the web container. Transform jobs run under an unprivileged user
with download, parse, wall-clock, memory, texture, and geometry limits. The
pipeline validates both input and every output derivative.

## Release checklist

- Confirm `GENERATION_ENABLED=false` during migrations and smoke tests.
- Run secret scanning and dependency review.
- Verify only intended ports listen on the host.
- Confirm backup age and perform a scheduled restore drill.
- Exercise an invalid admin token and a rejected fixture.
- Confirm a previous catalog remains available during a forced ingest failure.

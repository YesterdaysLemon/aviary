# HTTP API

The API validates request shapes in Fastify and shares catalog/generation
schemas with the client through `@canopy/contracts`.

When accessed through Caddy, prefix versioned routes with `/api`. Caddy strips
that prefix before proxying:

```text
Browser:  GET /api/v1/catalog
API:      GET /v1/catalog
```

Health and immutable asset paths are not prefixed.

## Public reads

| Method | Path                        | Behavior                                 |
| ------ | --------------------------- | ---------------------------------------- |
| `GET`  | `/health/live`              | Process liveness                         |
| `GET`  | `/health/ready`             | PostgreSQL and asset-storage readiness   |
| `GET`  | `/api/v1/catalog`           | Active catalog with ETag and short cache |
| `GET`  | `/api/v1/catalog/:slug`     | One currently visible bird               |
| `GET`  | `/assets/:sha256/:filename` | Validated immutable asset                |

Catalog consumers should send `If-None-Match` and accept `304 Not Modified`.
Asset hashes are 64 lowercase hexadecimal characters; filenames are restricted
to a small safe character set.

## Curator routes

Curator requests require:

```http
Authorization: Bearer <ADMIN_TOKEN>
X-Canopy-Actor: optional-audit-label
```

The actor label is restricted to 64 letters, numbers, and `_.@-`. Caddy returns
404 for curator routes from public client addresses; use local development, a
private network, or the documented SSH tunnel.

| Method | Path                                   | Body or result                                                                                                         |
| ------ | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/v1/admin/runs`                   | Recent generation runs                                                                                                 |
| `GET`  | `/api/v1/admin/publications`           | Published and hidden bird records                                                                                      |
| `GET`  | `/api/v1/admin/alerts`                 | Open operational alerts, critical first                                                                                |
| `GET`  | `/api/v1/admin/candidates/:id`         | Candidate, tasks, assets, and gate evidence                                                                            |
| `POST` | `/api/v1/admin/generate`               | `{ "confirmSpend": true, "speciesId"?: "<uuid>" }`                                                                     |
| `POST` | `/api/v1/admin/bootstrap`              | `{ "speciesCount": 1..3, "confirmSpend": true }`                                                                       |
| `POST` | `/api/v1/admin/candidates/:id/retry`   | `{ "confirmSpend": true, "fromStage"?: "reference" \| "multiview" \| "model" \| "rigcheck" \| "rig" \| "validation" }` |
| `POST` | `/api/v1/admin/candidates/:id/approve` | `{ "note"?: "...", "featured"?: false, "confirmRigReview"?: true, "rigPlacement"?: { ... }, "rigChannels"?: { ... } }` |
| `POST` | `/api/v1/admin/candidates/:id/reject`  | `{ "reason": "..." }`                                                                                                  |
| `POST` | `/api/v1/admin/birds/:id/hide`         | `{ "reason"?: "..." }`                                                                                                 |
| `POST` | `/api/v1/admin/birds/:id/restore`      | `{ "reason"?: "..." }`                                                                                                 |
| `GET`  | `/api/v1/admin/catalog/releases`       | Catalog release history                                                                                                |
| `POST` | `/api/v1/admin/catalog/rollback`       | `{ "releaseId": "<uuid>", "reason": "..." }`                                                                           |

Paid entrypoints require both server-side generation enablement and an explicit
`confirmSpend: true`. Accepted mutations return `202` when work is queued.
Retry maximums cover the selected stage and every provider stage after it:
reference 90 credits, multiview 85, model 75, and rig-check, rig, or validation 25. Validation retry includes a fresh avian rig.
Approval cannot bypass the required technical or runtime-channel gates. For a
new rig, approval records the curator's required forward-axis, perch-contact,
conservative-pose review, and exact unique bone-channel map. Opaque provider
joint names can be assigned in the live rig laboratory, but at least one head
and one spine joint must resolve in the inspected GLB before publication. The
approved candidate then advances its parent run to published.
Curator routes share a 30-request-per-minute per-client limiter and return
`429` when it is exceeded.

## Errors

Errors use one stable envelope:

```json
{
  "error": {
    "code": "BIRD_NOT_FOUND",
    "message": "That bird is not in the current aviary.",
    "requestId": "req-1"
  }
}
```

Clients should branch on `error.code`, not the human message. Request IDs are
safe to include in operator reports. Authorization values and signed provider
URLs are redacted from structured logs.

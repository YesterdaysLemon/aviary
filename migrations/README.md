# Database migrations

Apply the numbered SQL files in order with `psql` or the migration command in the
root workspace. They are additive and hash-checked. The migration command also
runs Graphile Worker's official schema migrator after the reviewed bootstrap
ledger is present.

`canopy.reserve_monthly_credits` is the authoritative billing gate. It obtains a
provider-wide transaction advisory lock and rejects any reservation that would
make current-UTC-month task charges, immutable historical adjustments, and all
active reservation remainders exceed 1,000 credits. Active reservations remain
committed across UTC month boundaries. Expiry releases only stale reservations
with proof that no request could have reached the provider; preparing,
submitted, ambiguous, task-backed, and billed reservations require explicit
reconciliation.

Provider-reported spend is written to the ledger even when it exceeds the
estimate. An over-estimate debit opens a durable provider circuit breaker, and
the reservation gate refuses all further paid work until an operator reconciles
the provider bill and explicitly clears the breaker.

The initial seed command validates `seed-assets/bootstrap-run.json` and imports
its 390-credit Tripo debit once into `canopy.credit_adjustments`, timestamped
2026-07-20 rather than the date the import happens.

Migration 007 records the initial three paid avian rig tasks as a separate
immutable 75-credit July 2026 adjustment. Its reviewed source identity is
`seed-assets/rigging-run.json`. Future candidates reserve 90
credits each (65 for static generation and 25 for a possible winning rig), so
the authoritative gate includes the rig before any provider request is made.

The curated species queue is migration-owned and self-contained. Migration 006
extends the original 12 rows to 60 ranked entries and creates durable operator
alerts. Replenish an exhausted queue with a new additive migration; never edit
the JSON fixture inside an already applied migration.

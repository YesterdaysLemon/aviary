# Credit and cost model

The application accounts in provider credits and enforces a hard ceiling before
submitting work. Dollar figures below use the project planning assumption of
1,000 Tripo credits per US $10; operators should verify current provider
pricing before enabling production generation.

## Planned weekly run

| Stage                                 | Candidate work | Weekly debit |
| ------------------------------------- | -------------: | -----------: |
| Text-to-reference image               |         5 each |           10 |
| Generated multiview images            |        10 each |           20 |
| P1 textured multiview-to-model        |        50 each |          100 |
| Selected winner `animate_prerigcheck` |         0 once |            0 |
| Selected winner Tripo v2.5 avian rig  |        25 once |           25 |
| **Expected provider debit**           |                |      **155** |
| **Initial hard-cap reservation**      |        90 each |      **180** |

At 52 weeks per year, the average month is 4.33 weeks:

```text
155 credits × 52 ÷ 12 = 671.7 credits/month
```

That is approximately US $6.72/month under the planning assumption, leaving
about 328 credits for controlled retries while staying below the 1,000-credit
hard cap. A five-run month normally consumes 775 credits.

Bootstrapping three admitted demonstration birds used 390 credits for static
generation. Rigging the three admitted winners used another 75 credits. Actual
cost is recorded from provider-reported debits and is reported separately from
reservations.

## Initial demonstration actuals

The 2026-07-20 bootstrap completed all three stages for six candidates. Tripo
reported 390 credits consumed: 30 for reference images, 60 for multiview
images, and 300 for P1 models. Three candidates were admitted and three were
retained as rejected review evidence. The static bootstrap cost was US $3.90.
The three free pre-rig checks reported zero credits and the three Tripo v2.5
avian rigs reported 25 credits each, bringing the reviewed initial collection
to 465 credits, or US $4.65.

The initial seed command validates `seed-assets/bootstrap-run.json` and imports
that debit once as an immutable adjustment dated 2026-07-20. Re-running the
command verifies the existing row instead of duplicating it. The accounting
month comes from the provider run timestamp, never from the date on which a
server imports the seed, so this historical debit belongs only to July 2026.
Migration 007 records the separate 75-credit rigging adjustment from
`seed-assets/rigging-run.json`; its three provider task IDs
and 2026-07-20 timestamp are immutable accounting evidence.

## Enforcement

- The worker reads one configured ceiling: `MONTHLY_CREDIT_LIMIT`, never above
  1,000 in production.
- A database transaction reserves the full worst-case next stage before a
  provider call.
- Current-month adjustments, reconciled spend, and every active reservation
  remainder may not exceed the ceiling.
- The unique provider idempotency key prevents duplicate debits after crashes.
- Retries that require a new paid task need a fresh reservation.
- Retry reservations cover the complete authorized downstream cascade:
  reference 90, multiview 85, model 75, and rig-check, rig, or validation 25
  credits. Validation retry includes a fresh winning rig rather than reusing an
  older skeleton.
- A provider-reported charge greater than estimate halts new work for review.
- Month boundaries use UTC and do not release or stop counting incomplete
  reservations. Provider-wide locking serializes reservations, settlements,
  releases, and historical adjustments across a month boundary.
- A stale reservation expires automatically only when it has no consumed
  credits, provider task, ledger entry, or preparing/submitted/ambiguous
  submission intent. Failed-before-submission intents are safe to expire;
  anything that might have reached the provider remains reserved until an
  operator reconciles it.
- If reported task debits exceed a reservation, the complete debit is written
  to the ledger first and a durable provider circuit breaker blocks every new
  reservation. Clearing that breaker is a deliberate billing-reconciliation
  operation; excess consumption is never subtracted from the monthly total.
- CI sets `GENERATION_ENABLED=false` and `MODEL_PROVIDER=mock`.

The dashboard should distinguish estimated, reserved, reported, and reconciled
credits. Provider dashboards remain the billing authority; discrepancies are
an operational alert, not permission to exceed the local cap.

Provider pricing and credit behavior should be rechecked against the
[official Tripo billing documentation](https://platform.tripo3d.ai/docs/billing)
before changing the accounting policy.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("asset identity includes the trust namespace in both primary and foreign keys", async () => {
  const migrationUrl = new URL(
    "../../../migrations/001_canopy.sql",
    import.meta.url,
  );
  const migration = await readFile(migrationUrl, "utf8");
  assert.match(migration, /PRIMARY KEY \(namespace, sha256\)/);
  assert.match(migration, /FOREIGN KEY \(asset_namespace, asset_sha256\)/);
  assert.doesNotMatch(migration, /sha256 char\(64\) PRIMARY KEY/);
});

test("credit accounting includes immutable adjustments and every active remainder", async () => {
  const migrationUrl = new URL(
    "../../../migrations/005_credit_accounting.sql",
    import.meta.url,
  );
  const migration = await readFile(migrationUrl, "utf8");
  assert.match(
    migration,
    /CREATE TABLE IF NOT EXISTS canopy\.credit_adjustments/,
  );
  assert.match(
    migration,
    /date_trunc\('month', occurred_at AT TIME ZONE 'UTC'\)/,
  );
  assert.match(migration, /credit_adjustments_immutable/);
  assert.match(migration, /credit_adjustments_provider_lock/);
  assert.match(migration, /credit_ledger_provider_lock/);
  assert.match(
    migration,
    /FROM canopy\.credit_adjustments\s+WHERE provider = p_provider AND month_start = v_month/,
  );
  assert.match(
    migration,
    /FROM canopy\.credit_reservations\s+WHERE provider = p_provider AND status = 'active'/,
  );
  assert.match(
    migration,
    /sum\(GREATEST\(reserved_credits - consumed_credits, 0\)\)/,
  );
  assert.doesNotMatch(migration, /month_start = v_month AND status = 'active'/);
  assert.match(
    migration,
    /pg_advisory_xact_lock\(hashtext\('canopy-credit:' \|\| p_provider\)\)/,
  );
  assert.match(
    migration,
    /settle_provider_credits[\s\S]+pg_advisory_xact_lock\(hashtext\('canopy-credit:' \|\| v_provider\)\)/,
  );
});

test("stale reservations expire only with proof that no provider submission occurred", async () => {
  const migrationUrl = new URL(
    "../../../migrations/005_credit_accounting.sql",
    import.meta.url,
  );
  const migration = await readFile(migrationUrl, "utf8");
  const expiry = migration.match(
    /UPDATE canopy\.credit_reservations AS reservation[\s\S]+?;\s*\n\s*SELECT \* INTO v_existing/,
  )?.[0];

  assert.ok(expiry);
  assert.match(expiry, /reservation\.consumed_credits = 0/);
  assert.match(
    expiry,
    /intent\.status IN \('preparing', 'submitted', 'ambiguous'\)/,
  );
  assert.match(expiry, /FROM canopy\.provider_tasks task/);
  assert.match(expiry, /FROM canopy\.credit_ledger ledger/);
  assert.match(migration, /submission_intents_protect_credit/);
  assert.match(migration, /provider_tasks_protect_credit/);
});

test("over-estimate debits are recorded before a durable provider breaker opens", async () => {
  const migrationUrl = new URL(
    "../../../migrations/005_credit_accounting.sql",
    import.meta.url,
  );
  const migration = await readFile(migrationUrl, "utf8");
  const settlement = migration.match(
    /CREATE OR REPLACE FUNCTION canopy\.settle_provider_credits[\s\S]+?\n\$\$;/,
  )?.[0];

  assert.ok(settlement);
  assert.match(
    migration,
    /CREATE TABLE IF NOT EXISTS canopy\.provider_credit_circuit_breakers/,
  );
  assert.match(
    migration,
    /Provider credit circuit breaker is open; reconcile billing/,
  );
  assert.match(settlement, /INSERT INTO canopy\.credit_ledger/);
  assert.match(
    settlement,
    /INSERT INTO canopy\.provider_credit_circuit_breakers/,
  );
  assert.ok(
    settlement.indexOf("INSERT INTO canopy.credit_ledger") <
      settlement.indexOf("INSERT INTO canopy.provider_credit_circuit_breakers"),
  );
  assert.doesNotMatch(
    settlement,
    /charged more than the reserved pipeline budget/,
  );
});

test("avian rigging migration is additive and accounts for the three initial paid rigs", async () => {
  const migration = await readFile(
    new URL("../../../migrations/007_avian_rigging.sql", import.meta.url),
    "utf8",
  );
  const source = await readFile(
    new URL("../../../seed-assets/rigging-run.json", import.meta.url),
  );
  const sourceHash = createHash("sha256").update(source).digest("hex");

  assert.match(migration, /ADD VALUE IF NOT EXISTS 'rigcheck'/);
  assert.match(migration, /ADD VALUE IF NOT EXISTS 'rig'/);
  assert.match(migration, /ADD VALUE IF NOT EXISTS 'rigged_validating'/);
  assert.match(migration, /SET idempotency_key = 'seed:' \|\| ranked\.slug/);
  assert.match(migration, /row_number\(\) OVER/);
  assert.match(migration, /ranked\.preference = 1/);
  assert.match(migration, /'initial-rigging:tripo:2026-07-20:v2\.5-20260210'/);
  assert.match(migration, /\n\s*75,/);
  assert.match(migration, /'taskCount', 3/);
  assert.match(
    migration,
    /adjustment\.metadata IS DISTINCT FROM expected_metadata/,
  );
  assert.match(migration, /RAISE EXCEPTION/);
  assert.match(migration, new RegExp(sourceHash));
  const manifest = JSON.parse(source.toString("utf8"));
  assert.equal(manifest.billing.consumedCredits, 75);
  assert.equal(manifest.models.length, 3);
  assert.ok(
    manifest.models.every(
      (model: { consumedCredits: number }) => model.consumedCredits === 25,
    ),
  );
});

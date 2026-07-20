import assert from "node:assert/strict";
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

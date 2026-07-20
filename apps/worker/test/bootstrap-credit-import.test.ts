import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parseBootstrapCreditAdjustment } from "../src/bootstrap-credit-import.js";

const bootstrapUrl = new URL(
  "../../../seed-assets/bootstrap-run.json",
  import.meta.url,
);

test("bootstrap provenance reconciles the authoritative July Tripo debit", async () => {
  const source = await readFile(bootstrapUrl, "utf8");
  const adjustment = parseBootstrapCreditAdjustment(source);
  assert.equal(adjustment.provider, "tripo");
  assert.equal(adjustment.credits, 390);
  assert.equal(adjustment.occurredAt.toISOString(), "2026-07-20T03:44:17.769Z");
  assert.equal(
    adjustment.idempotencyKey,
    "initial-bootstrap:tripo:2026-07-20:P1-20260311",
  );
  assert.match(adjustment.sourceSha256, /^[a-f0-9]{64}$/);
  assert.equal(adjustment.metadata.taskCount, 18);
});

test("bootstrap provenance identity is stable across LF and CRLF checkouts", async () => {
  const source = await readFile(bootstrapUrl, "utf8");
  const lf = source.replaceAll("\r\n", "\n");
  const crlf = lf.replaceAll("\n", "\r\n");

  assert.equal(
    parseBootstrapCreditAdjustment(lf).sourceSha256,
    parseBootstrapCreditAdjustment(crlf).sourceSha256,
  );
});

test("bootstrap provenance fails closed on totals or UTC-month drift", async () => {
  const value = JSON.parse(await readFile(bootstrapUrl, "utf8")) as Record<
    string,
    unknown
  >;
  value.actualCredits = 391;
  assert.throws(
    () => parseBootstrapCreditAdjustment(JSON.stringify(value)),
    /reconcile exactly 390/,
  );

  value.actualCredits = 390;
  value.createdAt = "2026-08-01T00:00:00.000Z";
  assert.throws(
    () => parseBootstrapCreditAdjustment(JSON.stringify(value)),
    /authoritative July 2026 run/,
  );
});

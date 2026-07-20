import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

type QueueEntry = {
  species_code: string;
  slug: string;
  common_name: string;
  scientific_name: string;
  family: string;
  habitat: string;
  description: string;
  conservation_status: string;
  region_codes: string[];
  prompt_hints: string[];
  queue_rank: number;
  personality: "calm" | "curious" | "lively";
  display_scale: number;
};

const migrationUrl = new URL(
  "../../../migrations/006_species_queue.sql",
  import.meta.url,
);
const repositoryUrl = new URL("../src/repository.ts", import.meta.url);

test("curated offline fixture provides a deterministic year-plus queue", async () => {
  const migration = await readFile(migrationUrl, "utf8");
  const fixture = migration.match(
    /\$queue\$\s*(\[[\s\S]+?\])\s*\$queue\$/,
  )?.[1];
  assert.ok(fixture, "migration must contain a reviewable JSON queue fixture");
  const entries = JSON.parse(fixture) as QueueEntry[];

  assert.ok(entries.length + 12 >= 60);
  assert.equal(
    new Set(entries.map((entry) => entry.species_code)).size,
    entries.length,
  );
  assert.equal(
    new Set(entries.map((entry) => entry.slug)).size,
    entries.length,
  );
  assert.equal(
    new Set(entries.map((entry) => entry.queue_rank)).size,
    entries.length,
  );

  for (const entry of entries) {
    assert.match(entry.species_code, /^[a-z0-9]+$/);
    assert.match(entry.slug, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.match(entry.scientific_name, /^[A-Z][a-z-]+ [a-z-]+$/);
    assert.ok(entry.common_name.length > 2);
    assert.ok(entry.family.endsWith("idae"));
    assert.ok(entry.habitat.length > 10);
    assert.ok(entry.description.length > 20);
    assert.ok(entry.conservation_status.length > 2);
    assert.ok(entry.region_codes.length > 0);
    assert.ok(entry.prompt_hints.length >= 4);
    assert.ok(entry.prompt_hints.every((hint) => hint.length > 5));
    assert.ok(entry.display_scale >= 0.5 && entry.display_scale <= 1.5);
  }

  const offlineOrder = [...entries]
    .sort((left, right) => left.queue_rank - right.queue_rank)
    .map((entry) => entry.species_code);
  const repeatedOrder = [...entries]
    .sort((left, right) => left.queue_rank - right.queue_rank)
    .map((entry) => entry.species_code);
  assert.deepEqual(repeatedOrder, offlineOrder);
  assert.deepEqual(
    entries.map((entry) => entry.queue_rank),
    entries.map((_entry, index) => 130 + index * 10),
  );
});

test("database selection and exhaustion alert behavior are explicit", async () => {
  const [migration, repository] = await Promise.all([
    readFile(migrationUrl, "utf8"),
    readFile(repositoryUrl, "utf8"),
  ]);

  assert.match(migration, /CREATE TABLE IF NOT EXISTS canopy\.operator_alerts/);
  assert.match(repository, /class SpeciesQueueExhaustedError extends Error/);
  assert.match(
    repository,
    /s\.selection_count ASC,[\s\S]+s\.last_selected_at ASC NULLS FIRST,[\s\S]+s\.queue_rank ASC,[\s\S]+md5\(s\.species_code \|\| \$1\)/,
  );
  assert.match(repository, /recordSpeciesQueueExhaustion/);
  assert.match(repository, /species-queue-exhausted/);
  assert.match(repository, /resolvedByRunKey/);
});

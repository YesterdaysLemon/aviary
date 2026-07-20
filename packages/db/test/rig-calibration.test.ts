import assert from "node:assert/strict";
import test from "node:test";
import type { BirdRigChannels, BirdRigPlacement } from "@canopy/contracts";
import { CanopyRepository, type Database } from "../src/index.js";

const candidateId = "10000000-0000-4000-8000-000000000001";
const jointNames = ["bone_3", "bone_4", "bone_8", "bone_12", "bone_15"];
const placement: BirdRigPlacement = {
  restYaw: -1.35,
  perchAnchor: 0.05,
  perchOffset: [0.01, 0, -0.02],
  gripRadius: 0.07,
};
const channels: BirdRigChannels = {
  head: ["bone_15"],
  spine: ["bone_3", "bone_4"],
  leftLimb: ["bone_8"],
  rightLimb: ["bone_12"],
};

function candidateReport(runtimeChannelsPassed = false) {
  return {
    technicalPassed: true,
    silhouettePassed: true,
    rigging: {
      passed: runtimeChannelsPassed,
      structuralPassed: true,
      runtimeChannelsPassed,
      rigType: "avian",
      skins: 1,
      bones: jointNames.length,
      jointNames,
      channels: runtimeChannelsPassed
        ? channels
        : { head: [], spine: [], leftLimb: [], rightLimb: [] },
      unnamedJoints: 0,
      duplicateJointNames: [],
      runtimeJointNameCollisions: [],
    },
  };
}

function riggedAssetMetadata() {
  return {
    provider: "tripo",
    rigging: {
      providerTaskId: "rig-task",
      rigCheckTaskId: "rigcheck-task",
      modelVersion: "fixture-rig-v1",
      rigType: "avian",
      skinCount: 1,
      boneCount: jointNames.length,
      capabilities: ["perch", "hop"],
      restYaw: -Math.PI / 2,
      perchAnchor: 0.04,
      perchOffset: [0, 0, 0],
      gripRadius: 0.075,
      jointNames,
      channels: { head: [], spine: [], leftLimb: [], rightLimb: [] },
    },
  };
}

function calibrationHarness(report = candidateReport()) {
  const metadata = riggedAssetMetadata();
  let persistedReport: Record<string, unknown> | undefined;
  const auditActions: string[] = [];
  const client = {
    async query(sql: string, parameters: unknown[] = []) {
      if (sql.startsWith("SELECT status, validation_report")) {
        return {
          rows: [{ status: "review_required", validation_report: report }],
        };
      }
      if (sql.includes("ca.role = 'rigged_model'")) {
        return { rows: [{ sha256: "a".repeat(64), metadata }] };
      }
      if (sql.startsWith("UPDATE canopy.generation_candidates")) {
        persistedReport = parameters[1] as Record<string, unknown>;
        return { rows: [] };
      }
      if (sql.includes("INSERT INTO canopy.audit_events")) {
        auditActions.push(String(parameters[1]));
        return { rows: [] };
      }
      throw new Error(`Unexpected calibration query: ${sql}`);
    },
  };
  const database = {
    async transaction<T>(callback: (queryable: typeof client) => Promise<T>) {
      return callback(client);
    },
  } as unknown as Database;
  return {
    repository: new CanopyRepository(database, "http://canopy.test"),
    metadata,
    get persistedReport() {
      return persistedReport;
    },
    auditActions,
  };
}

test("repository persists candidate-specific channels without mutating the shared rig asset", async () => {
  const harness = calibrationHarness();
  const originalMetadata = structuredClone(harness.metadata);

  await harness.repository.updateRigPlacement(
    candidateId,
    placement,
    { actor: "test-curator" },
    channels,
  );

  const rigging = harness.persistedReport?.rigging as Record<string, unknown>;
  assert.deepEqual(rigging.calibratedPlacement, placement);
  assert.deepEqual(rigging.calibratedChannels, channels);
  assert.equal(rigging.runtimeChannelsPassed, true);
  assert.equal(rigging.passed, true);
  assert.deepEqual(harness.metadata, originalMetadata);
  assert.deepEqual(harness.auditActions, ["candidate.rig-calibrated"]);
});

test("repository rejects channel maps that are not an exact unique inspected-joint subset", async () => {
  const invalid: BirdRigChannels[] = [
    { ...channels, head: [] },
    { ...channels, spine: ["bone_15"] },
    { ...channels, head: ["bone_99"] },
  ];

  for (const channelMap of invalid) {
    const harness = calibrationHarness();
    await assert.rejects(
      harness.repository.updateRigPlacement(
        candidateId,
        placement,
        { actor: "test-curator" },
        channelMap,
      ),
      /unique inspected joints/,
    );
    assert.equal(harness.persistedReport, undefined);
  }
});

test("repository persists classifier channels when semantic mapping was already valid", async () => {
  const harness = calibrationHarness(candidateReport(true));

  await harness.repository.updateRigPlacement(candidateId, placement, {
    actor: "test-curator",
  });

  const rigging = harness.persistedReport?.rigging as Record<string, unknown>;
  assert.deepEqual(rigging.calibratedChannels, channels);
  assert.equal(rigging.runtimeChannelsPassed, true);
  assert.equal(rigging.passed, true);
});

test("catalog mapping prefers candidate calibration over immutable asset channels", async () => {
  const metadata = {
    ...riggedAssetMetadata(),
    rigging: {
      ...riggedAssetMetadata().rigging,
      channels: {
        head: ["bone_3"],
        spine: ["bone_4"],
        leftLimb: [],
        rightLimb: [],
      },
    },
  };
  const calibrated = {
    ...candidateReport(true),
    rigging: {
      ...candidateReport(true).rigging,
      calibratedChannels: channels,
      calibratedPlacement: placement,
    },
  };
  const row = {
    candidate_id: candidateId,
    slug: "fixture-bird",
    common_name: "Fixture Bird",
    scientific_name: "Avis fixture",
    description: null,
    conservation_status: null,
    habitat: null,
    region: null,
    generated_at: new Date("2026-07-20T00:00:00Z"),
    published_at: new Date("2026-07-20T01:00:00Z"),
    featured: false,
    provider: "tripo",
    model_version: "fixture-v1",
    prompt_summary: "fixture",
    personality: "curious",
    display_scale: 1,
    validation_report: calibrated,
    assets: [
      {
        role: "model",
        lod: 0,
        triangles: 100,
        sha256: "b".repeat(64),
        filename: "bird-lod0.glb",
        mediaType: "model/gltf-binary",
        bytes: 100,
        metadata: {},
      },
      {
        role: "rigged_model",
        lod: null,
        triangles: null,
        sha256: "c".repeat(64),
        filename: "bird-rigged.glb",
        mediaType: "model/gltf-binary",
        bytes: 200,
        metadata,
      },
    ],
  };
  const database = {
    async query() {
      return { rows: [] };
    },
    pool: {
      async query() {
        return { rows: [row] };
      },
    },
  } as unknown as Database;

  const catalog = await new CanopyRepository(
    database,
    "http://canopy.test",
  ).getActiveCatalog();

  assert.deepEqual(catalog.birds[0]?.animation.rig?.channels, channels);
  assert.equal(catalog.birds[0]?.animation.rig?.restYaw, placement.restYaw);
});

test("publication rejects a non-seed rig until final runtime channels are calibrated", async () => {
  const report = candidateReport(false);
  const client = {
    async query(sql: string) {
      if (sql.startsWith("SELECT * FROM canopy.generation_candidates")) {
        return {
          rows: [
            {
              id: candidateId,
              run_id: "20000000-0000-4000-8000-000000000001",
              status: "approved",
              validation_report: {
                ...report,
                rigging: { ...report.rigging, passed: true },
              },
            },
          ],
        };
      }
      if (sql.includes("ca.role = 'model'")) {
        return { rows: [{ count: "3" }] };
      }
      if (sql.startsWith("SELECT metadata FROM canopy.generation_runs")) {
        return { rows: [{ metadata: {} }] };
      }
      if (sql.includes("ca.role = 'rigged_model'")) {
        return { rows: [{ count: "1" }] };
      }
      throw new Error(`Unexpected publication query: ${sql}`);
    },
  };
  const database = {
    async transaction<T>(callback: (queryable: typeof client) => Promise<T>) {
      return callback(client);
    },
  } as unknown as Database;
  const repository = new CanopyRepository(database, "http://canopy.test");

  await assert.rejects(
    repository.publishCandidate(
      candidateId,
      { actor: "test-curator" },
      "must not publish",
    ),
    /validated public avian rigged model/,
  );
});

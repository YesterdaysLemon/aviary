import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import type { ApiConfig } from "@canopy/config";
import type { CanopyRepository } from "@canopy/db";
import type { ContentAddressedStorage } from "@canopy/storage";
import { buildApi } from "../src/app.js";
import { createAdminGuard } from "../src/auth.js";
import { MemoryGenerationJobQueue } from "../src/job-queue.js";

test("admin guard rejects missing credentials without echoing the configured token", async () => {
  const app = Fastify({ logger: false });
  app.get(
    "/admin",
    {
      preHandler: createAdminGuard({
        token: "fixture-token-with-enough-entropy",
        allowRemote: false,
      }),
    },
    async () => ({ ok: true }),
  );
  const response = await app.inject({ method: "GET", url: "/admin" });
  assert.equal(response.statusCode, 401);
  assert.doesNotMatch(response.body, /fixture-token/);
  await app.close();
});

test("rig publication requires durable confirmation of the exact reviewed placement", async () => {
  const candidateId = "10000000-0000-4000-8000-000000000001";
  const runId = "20000000-0000-4000-8000-000000000001";
  const token = "fixture-token-with-enough-entropy";
  const calls: string[] = [];
  const placement = {
    restYaw: -1.4,
    perchAnchor: 0.04,
    perchOffset: [0, 0, 0] as [number, number, number],
    gripRadius: 0.075,
  };
  const repository = {
    async getCandidateContext() {
      return {
        run: { id: runId, status: "review_required" },
        candidate: {
          id: candidateId,
          validationReport: {
            rigging: {
              passed: true,
              runtimeChannelsPassed: true,
              jointNames: ["Head", "Spine"],
              channels: {
                head: ["Head"],
                spine: ["Spine"],
                leftLimb: [],
                rightLimb: [],
              },
              curatorReview: { required: true, reasons: ["preview"] },
            },
          },
        },
      };
    },
    async updateRigPlacement(_id: string, value: unknown) {
      assert.deepEqual(value, placement);
      calls.push("placement");
    },
    async approveCandidate() {
      calls.push("approve");
    },
    async publishCandidate() {
      calls.push("publish");
      return {
        version: "fixture",
        generatedAt: new Date(0).toISOString(),
        birds: [],
      };
    },
    async closeCreditReservation() {
      calls.push("settle");
    },
    async transitionRun() {
      calls.push("run");
    },
  } as unknown as CanopyRepository;
  const config: ApiConfig = {
    nodeEnv: "test",
    databaseUrl: "postgresql://unused",
    assetRoot: ".",
    publicBaseUrl: "http://canopy.test",
    corsOrigins: [],
    host: "127.0.0.1",
    apiPort: 3001,
    adminToken: token,
    adminAllowRemote: true,
    generationEnabled: false,
    provider: "mock",
    monthlyCreditLimit: 1000,
  };
  const queue = new MemoryGenerationJobQueue();
  const app = await buildApi({
    config,
    repository,
    storage: {} as ContentAddressedStorage,
    queue,
  });
  const headers = { authorization: `Bearer ${token}` };

  const missingReview = await app.inject({
    method: "POST",
    url: `/v1/admin/candidates/${candidateId}/approve`,
    headers,
    payload: {},
  });
  assert.equal(missingReview.statusCode, 409);
  assert.equal(missingReview.json().error.code, "RIG_REVIEW_REQUIRED");
  assert.deepEqual(calls, []);

  const confirmed = await app.inject({
    method: "POST",
    url: `/v1/admin/candidates/${candidateId}/approve`,
    headers,
    payload: {
      confirmRigReview: true,
      rigPlacement: placement,
      note: "Pose and contact reviewed.",
    },
  });
  assert.equal(confirmed.statusCode, 200);
  assert.deepEqual(calls, ["placement", "approve", "publish", "settle", "run"]);

  await app.close();
  await queue.close();
});

test("validation retry reserves the fresh downstream avian rig budget", async () => {
  const candidateId = "10000000-0000-4000-8000-000000000002";
  const token = "fixture-token-with-enough-entropy";
  const repository = {
    async resetCandidateForRetry(
      id: string,
      stage: string,
      _actor: unknown,
      creditReservation: unknown,
    ) {
      assert.equal(id, candidateId);
      assert.equal(stage, "validation");
      assert.deepEqual(creditReservation, {
        provider: "mock",
        credits: 25,
        monthlyLimit: 1000,
      });
      return { id: candidateId, status: "validating" };
    },
  } as unknown as CanopyRepository;
  const config: ApiConfig = {
    nodeEnv: "test",
    databaseUrl: "postgresql://unused",
    assetRoot: ".",
    publicBaseUrl: "http://canopy.test",
    corsOrigins: [],
    host: "127.0.0.1",
    apiPort: 3001,
    adminToken: token,
    adminAllowRemote: true,
    generationEnabled: false,
    provider: "mock",
    monthlyCreditLimit: 1000,
  };
  const queue = new MemoryGenerationJobQueue();
  const app = await buildApi({
    config,
    repository,
    storage: {} as ContentAddressedStorage,
    queue,
  });

  const response = await app.inject({
    method: "POST",
    url: `/v1/admin/candidates/${candidateId}/retry`,
    headers: { authorization: `Bearer ${token}` },
    payload: { fromStage: "validation", confirmSpend: true },
  });

  assert.equal(response.statusCode, 202);
  assert.equal(response.json<{ maximumCredits: number }>().maximumCredits, 25);
  assert.deepEqual(queue.jobs.at(-1)?.payload, { candidateId });

  await app.close();
  await queue.close();
});

test("approval safely resumes publication after a post-approval failure", async () => {
  const candidateId = "10000000-0000-4000-8000-000000000003";
  const runId = "20000000-0000-4000-8000-000000000003";
  const token = "fixture-token-with-enough-entropy";
  const placement = {
    restYaw: -1.2,
    perchAnchor: 0.06,
    perchOffset: [0.01, 0, -0.02] as [number, number, number],
    gripRadius: 0.07,
  };
  const rigChannels = {
    head: ["bone_15"],
    spine: ["bone_3", "bone_4"],
    leftLimb: ["bone_8"],
    rightLimb: ["bone_12"],
  };
  const context = {
    run: { id: runId, status: "review_required" },
    candidate: {
      id: candidateId,
      status: "review_required",
      validationReport: {
        rigging: {
          passed: false,
          structuralPassed: true,
          runtimeChannelsPassed: false,
          rigType: "avian",
          skins: 1,
          bones: 5,
          jointNames: ["bone_3", "bone_4", "bone_8", "bone_12", "bone_15"],
          channels: {
            head: [],
            spine: [],
            leftLimb: [],
            rightLimb: [],
          },
          unnamedJoints: 0,
          duplicateJointNames: [],
          runtimeJointNameCollisions: [],
          curatorReview: { required: true, reasons: ["preview"] },
        },
      } as Record<string, unknown>,
    },
  };
  const calls: string[] = [];
  let publishAttempts = 0;
  const repository = {
    async getCandidateContext() {
      return context;
    },
    async updateRigPlacement(
      _id: string,
      value: typeof placement,
      _actor: unknown,
      channels: typeof rigChannels,
    ) {
      assert.deepEqual(channels, rigChannels);
      calls.push("placement");
      const rigging = context.candidate.validationReport.rigging as Record<
        string,
        unknown
      >;
      rigging.calibratedPlacement = value;
      rigging.calibratedChannels = channels;
      rigging.runtimeChannelsPassed = true;
      rigging.passed = true;
    },
    async approveCandidate() {
      calls.push("approve");
      context.candidate.status = "approved";
    },
    async publishCandidate() {
      calls.push("publish");
      publishAttempts += 1;
      if (publishAttempts === 1) {
        throw new Error("injected release failure");
      }
      context.candidate.status = "published";
      return {
        version: "recovered",
        generatedAt: new Date(0).toISOString(),
        birds: [],
      };
    },
    async getActiveCatalog() {
      calls.push("catalog");
      return {
        version: "recovered",
        generatedAt: new Date(0).toISOString(),
        birds: [],
      };
    },
    async closeCreditReservation() {
      calls.push("settle");
    },
    async transitionRun() {
      calls.push("run");
      context.run.status = "published";
    },
  } as unknown as CanopyRepository;
  const config: ApiConfig = {
    nodeEnv: "test",
    databaseUrl: "postgresql://unused",
    assetRoot: ".",
    publicBaseUrl: "http://canopy.test",
    corsOrigins: [],
    host: "127.0.0.1",
    apiPort: 3001,
    adminToken: token,
    adminAllowRemote: true,
    generationEnabled: false,
    provider: "mock",
    monthlyCreditLimit: 1000,
  };
  const queue = new MemoryGenerationJobQueue();
  const app = await buildApi({
    config,
    repository,
    storage: {} as ContentAddressedStorage,
    queue,
  });
  const headers = { authorization: `Bearer ${token}` };
  const body = {
    confirmRigReview: true,
    rigPlacement: placement,
    rigChannels,
    note: "Reviewed exact perch contact.",
  };

  const missingChannels = await app.inject({
    method: "POST",
    url: `/v1/admin/candidates/${candidateId}/approve`,
    headers,
    payload: {
      confirmRigReview: true,
      rigPlacement: placement,
      note: "Mapping has not been reviewed.",
    },
  });
  assert.equal(missingChannels.statusCode, 409);
  assert.equal(missingChannels.json().error.code, "RIG_REVIEW_REQUIRED");
  assert.deepEqual(calls, []);

  const invalidChannels = await app.inject({
    method: "POST",
    url: `/v1/admin/candidates/${candidateId}/approve`,
    headers,
    payload: {
      ...body,
      rigChannels: { ...rigChannels, head: ["bone_99"] },
    },
  });
  assert.equal(invalidChannels.statusCode, 409);
  assert.equal(invalidChannels.json().error.code, "RIG_CHANNELS_INVALID");
  assert.deepEqual(calls, []);

  const interrupted = await app.inject({
    method: "POST",
    url: `/v1/admin/candidates/${candidateId}/approve`,
    headers,
    payload: body,
  });
  assert.equal(interrupted.statusCode, 500);
  assert.equal(context.candidate.status, "approved");

  const mismatched = await app.inject({
    method: "POST",
    url: `/v1/admin/candidates/${candidateId}/approve`,
    headers,
    payload: {
      ...body,
      rigPlacement: { ...placement, restYaw: placement.restYaw + 0.1 },
    },
  });
  assert.equal(mismatched.statusCode, 409);
  assert.equal(mismatched.json().error.code, "RIG_REVIEW_MISMATCH");

  const mismatchedChannels = await app.inject({
    method: "POST",
    url: `/v1/admin/candidates/${candidateId}/approve`,
    headers,
    payload: {
      ...body,
      rigChannels: {
        ...rigChannels,
        spine: ["bone_4", "bone_3"],
      },
    },
  });
  assert.equal(mismatchedChannels.statusCode, 409);
  assert.equal(mismatchedChannels.json().error.code, "RIG_REVIEW_MISMATCH");

  const recovered = await app.inject({
    method: "POST",
    url: `/v1/admin/candidates/${candidateId}/approve`,
    headers,
    payload: body,
  });
  assert.equal(recovered.statusCode, 200);
  assert.equal(recovered.json().catalogVersion, "recovered");
  assert.deepEqual(calls, [
    "placement",
    "approve",
    "publish",
    "publish",
    "settle",
    "run",
  ]);

  const repeated = await app.inject({
    method: "POST",
    url: `/v1/admin/candidates/${candidateId}/approve`,
    headers,
    payload: body,
  });
  assert.equal(repeated.statusCode, 200);
  assert.equal(repeated.json().catalogVersion, "recovered");
  assert.deepEqual(calls.slice(-2), ["catalog", "settle"]);

  await app.close();
  await queue.close();
});

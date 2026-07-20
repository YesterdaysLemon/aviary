import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import rateLimit from "@fastify/rate-limit";
import type { ApiConfig } from "@canopy/config";
import type {
  ApproveCandidateRequest,
  BirdRigChannels,
  BirdRigPlacement,
  BootstrapGenerationRequest,
  CatalogRollbackRequest,
  GenerateNowRequest,
  RejectCandidateRequest,
  RetryCandidateRequest,
} from "@canopy/contracts";
import type { CanopyRepository } from "@canopy/db";
import { adminActor, createAdminGuard } from "../auth.js";
import { WORKER_TASKS, type GenerationJobQueue } from "../job-queue.js";

const uuidSchema = { type: "string", format: "uuid" } as const;

export async function registerAdminRoutes(
  app: FastifyInstance,
  dependencies: {
    config: ApiConfig;
    repository: CanopyRepository;
    queue: GenerationJobQueue;
  },
): Promise<void> {
  await app.register(rateLimit, {
    global: true,
    max: 30,
    timeWindow: "1 minute",
    ban: 5,
    keyGenerator: (request) => request.ip,
  });
  app.addHook(
    "preHandler",
    createAdminGuard({
      token: dependencies.config.adminToken,
      allowRemote: dependencies.config.adminAllowRemote,
    }),
  );

  app.get("/runs", async () => ({
    runs: await dependencies.repository.listRuns(),
  }));

  app.get("/publications", async () => ({
    publications: await dependencies.repository.listPublications(),
  }));

  app.get("/alerts", async () => ({
    alerts: await dependencies.repository.listOpenOperatorAlerts(),
  }));

  app.get<{ Params: { id: string } }>(
    "/candidates/:id",
    { schema: { params: idParamsSchema } },
    async (request, reply) => {
      const inspection = await dependencies.repository.inspectCandidate(
        request.params.id,
      );
      if (!inspection) return notFound(reply, request.id, "Candidate");
      const publicBaseUrl = dependencies.config.publicBaseUrl.replace(
        /\/+$/,
        "",
      );
      return {
        ...inspection,
        derivatives: inspection.derivatives.map((asset) => ({
          ...asset,
          url: `${publicBaseUrl}/assets/${asset.sha256}/${encodeURIComponent(asset.filename)}`,
        })),
      };
    },
  );

  app.post<{ Body: GenerateNowRequest }>(
    "/generate",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["confirmSpend"],
          properties: { speciesId: uuidSchema, confirmSpend: { const: true } },
        },
      },
    },
    async (request, reply) => {
      if (!dependencies.config.generationEnabled)
        return generationDisabled(reply, request.id);
      const nonce = randomUUID();
      await dependencies.queue.enqueue(
        WORKER_TASKS.weeklyGeneration,
        {
          source: "admin",
          requestedAt: new Date().toISOString(),
          requestId: request.id,
          nonce,
          preferredSpeciesId: request.body.speciesId,
        },
        {
          jobKey: `admin:generation:${nonce}`,
          queueName: "generation",
          maxAttempts: 5,
        },
      );
      return reply
        .code(202)
        .send({ accepted: true, id: nonce, status: "queued" });
    },
  );

  app.post<{ Body: BootstrapGenerationRequest }>(
    "/bootstrap",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["speciesCount", "confirmSpend"],
          properties: {
            speciesCount: { type: "integer", minimum: 1, maximum: 3 },
            confirmSpend: { const: true },
          },
        },
      },
    },
    async (request, reply) => {
      if (!dependencies.config.generationEnabled)
        return generationDisabled(reply, request.id);
      const nonce = randomUUID();
      await dependencies.queue.enqueue(
        WORKER_TASKS.bootstrapGeneration,
        {
          source: "admin",
          requestedAt: new Date().toISOString(),
          requestId: request.id,
          nonce,
          speciesCount: request.body.speciesCount,
        },
        {
          jobKey: `admin:bootstrap:${nonce}`,
          queueName: "generation",
          maxAttempts: 3,
        },
      );
      return reply.code(202).send({
        accepted: true,
        id: nonce,
        status: "queued",
        maximumCredits: request.body.speciesCount * 2 * 90,
      });
    },
  );

  app.post<{ Params: { id: string }; Body: RetryCandidateRequest }>(
    "/candidates/:id/retry",
    {
      schema: {
        params: idParamsSchema,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["confirmSpend"],
          properties: {
            fromStage: {
              enum: [
                "reference",
                "multiview",
                "model",
                "rigcheck",
                "rig",
                "validation",
              ],
            },
            confirmSpend: { const: true },
          },
        },
      },
    },
    async (request, reply) => {
      const stage = request.body.fromStage ?? "reference";
      const retryCredits =
        stage === "validation"
          ? 25
          : stage === "reference"
            ? 90
            : stage === "multiview"
              ? 85
              : stage === "model"
                ? 75
                : 25;
      const candidate = await dependencies.repository.resetCandidateForRetry(
        request.params.id,
        stage,
        adminActor(request),
        {
          provider: dependencies.config.provider,
          credits: retryCredits,
          monthlyLimit: dependencies.config.monthlyCreditLimit,
        },
      );
      const task =
        stage === "validation"
          ? WORKER_TASKS.validateCandidate
          : WORKER_TASKS.pollProviderTask;
      await dependencies.queue.enqueue(
        task,
        stage === "validation"
          ? { candidateId: candidate.id }
          : { candidateId: candidate.id, stage, resubmit: true },
        {
          jobKey: `candidate:${candidate.id}:retry:${stage}:${randomUUID()}`,
          queueName: `candidate:${candidate.id}`,
          maxAttempts: 5,
        },
      );
      return reply.code(202).send({
        accepted: true,
        id: candidate.id,
        status: candidate.status,
        maximumCredits: retryCredits,
      });
    },
  );

  app.post<{ Params: { id: string }; Body: ApproveCandidateRequest }>(
    "/candidates/:id/approve",
    {
      schema: {
        params: idParamsSchema,
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            note: { type: "string", minLength: 1, maxLength: 500 },
            featured: { type: "boolean" },
            confirmRigReview: { const: true },
            rigPlacement: {
              type: "object",
              additionalProperties: false,
              required: ["restYaw", "perchAnchor", "perchOffset", "gripRadius"],
              properties: {
                restYaw: {
                  type: "number",
                  minimum: -Math.PI,
                  maximum: Math.PI,
                },
                perchAnchor: { type: "number", minimum: -0.5, maximum: 1 },
                perchOffset: {
                  type: "array",
                  minItems: 3,
                  maxItems: 3,
                  items: { type: "number", minimum: -1, maximum: 1 },
                },
                gripRadius: {
                  type: "number",
                  minimum: 0.03,
                  maximum: 0.15,
                },
              },
            },
            rigChannels: {
              type: "object",
              additionalProperties: false,
              required: ["head", "spine", "leftLimb", "rightLimb"],
              properties: {
                head: rigChannelNamesSchema,
                spine: rigChannelNamesSchema,
                leftLimb: rigChannelNamesSchema,
                rightLimb: rigChannelNamesSchema,
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const context = await dependencies.repository.getCandidateContext(
        request.params.id,
      );
      if (!context) {
        return notFound(reply, request.id, "Candidate");
      }
      const validationRigging =
        context.candidate.validationReport.rigging &&
        typeof context.candidate.validationReport.rigging === "object" &&
        !Array.isArray(context.candidate.validationReport.rigging)
          ? (context.candidate.validationReport.rigging as Record<
              string,
              unknown
            >)
          : undefined;
      const curatorReview =
        validationRigging?.curatorReview &&
        typeof validationRigging.curatorReview === "object" &&
        !Array.isArray(validationRigging.curatorReview)
          ? (validationRigging.curatorReview as Record<string, unknown>)
          : undefined;
      const publicationRecovery =
        context.candidate.status === "approved" ||
        context.candidate.status === "published";
      const curatorChannelAssignmentRequired =
        curatorReview?.required === true &&
        validationRigging?.runtimeChannelsPassed !== true;
      if (
        curatorReview?.required === true &&
        (request.body.confirmRigReview !== true ||
          request.body.rigPlacement === undefined ||
          (curatorChannelAssignmentRequired &&
            request.body.rigChannels === undefined))
      ) {
        return rigReviewRequired(reply, request.id);
      }
      if (
        request.body.rigChannels !== undefined &&
        !rigChannelsResolveToInspectedJoints(
          validationRigging?.jointNames,
          request.body.rigChannels,
        )
      ) {
        return rigChannelsInvalid(reply, request.id);
      }
      if (
        curatorReview?.required === true &&
        publicationRecovery &&
        !rigPlacementsEqual(
          validationRigging?.calibratedPlacement,
          request.body.rigPlacement,
        )
      ) {
        return rigReviewMismatch(reply, request.id);
      }
      if (
        publicationRecovery &&
        request.body.rigChannels !== undefined &&
        !rigChannelsEqual(
          validationRigging?.calibratedChannels,
          request.body.rigChannels,
        )
      ) {
        return rigReviewMismatch(reply, request.id);
      }
      if (request.body.rigPlacement && !publicationRecovery) {
        await dependencies.repository.updateRigPlacement(
          request.params.id,
          request.body.rigPlacement,
          adminActor(request),
          request.body.rigChannels,
        );
      }
      if (!publicationRecovery) {
        await dependencies.repository.approveCandidate(
          request.params.id,
          adminActor(request),
          request.body.featured ?? false,
        );
      }
      const catalog =
        context.candidate.status === "published"
          ? await dependencies.repository.getActiveCatalog()
          : await dependencies.repository.publishCandidate(
              request.params.id,
              adminActor(request),
              request.body.note ?? "Curator approval",
              request.body.featured ?? false,
            );
      await dependencies.repository.closeCreditReservation(
        request.params.id,
        "settled",
      );
      if (context.run.status !== "published") {
        await dependencies.repository.transitionRun(
          context.run.id,
          "published",
          adminActor(request),
        );
      }
      return {
        accepted: true,
        id: request.params.id,
        status: "published",
        catalogVersion: catalog.version,
      };
    },
  );

  app.post<{ Params: { id: string }; Body: RejectCandidateRequest }>(
    "/candidates/:id/reject",
    {
      schema: {
        params: idParamsSchema,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["reason"],
          properties: {
            reason: { type: "string", minLength: 3, maxLength: 500 },
          },
        },
      },
    },
    async (request) => {
      const candidate = await dependencies.repository.rejectCandidate(
        request.params.id,
        request.body.reason,
        adminActor(request),
      );
      return { accepted: true, id: candidate.id, status: candidate.status };
    },
  );

  app.post<{ Params: { id: string }; Body: { reason?: string } }>(
    "/birds/:id/hide",
    { schema: { params: idParamsSchema, body: reasonBodySchema } },
    async (request) => {
      const catalog = await dependencies.repository.setPublicationVisibility(
        request.params.id,
        false,
        adminActor(request),
        request.body.reason ?? "Hidden by curator",
      );
      return {
        accepted: true,
        id: request.params.id,
        status: "hidden",
        catalogVersion: catalog.version,
      };
    },
  );

  app.post<{ Params: { id: string }; Body: { reason?: string } }>(
    "/birds/:id/restore",
    { schema: { params: idParamsSchema, body: reasonBodySchema } },
    async (request) => {
      const catalog = await dependencies.repository.setPublicationVisibility(
        request.params.id,
        true,
        adminActor(request),
        request.body.reason ?? "Restored by curator",
      );
      return {
        accepted: true,
        id: request.params.id,
        status: "published",
        catalogVersion: catalog.version,
      };
    },
  );

  app.get("/catalog/releases", async () => ({
    releases: await dependencies.repository.listCatalogReleases(),
  }));

  app.post<{ Body: CatalogRollbackRequest }>(
    "/catalog/rollback",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["releaseId", "reason"],
          properties: {
            releaseId: uuidSchema,
            reason: { type: "string", minLength: 3, maxLength: 500 },
          },
        },
      },
    },
    async (request) => {
      const catalog = await dependencies.repository.rollbackCatalog(
        request.body.releaseId,
        adminActor(request),
        request.body.reason,
      );
      return {
        accepted: true,
        id: request.body.releaseId,
        status: "rolled_back",
        catalogVersion: catalog.version,
      };
    },
  );
}

const idParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: uuidSchema },
} as const;

const reasonBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: { reason: { type: "string", minLength: 3, maxLength: 500 } },
} as const;

const rigChannelNamesSchema = {
  type: "array",
  maxItems: 256,
  items: { type: "string", minLength: 1, maxLength: 256 },
} as const;

function generationDisabled(reply: FastifyReply, requestId: string) {
  return reply.code(503).send({
    error: {
      code: "GENERATION_DISABLED",
      message:
        "Provider spending is disabled. Set GENERATION_ENABLED=true deliberately to enable it.",
      requestId,
    },
  });
}

function notFound(reply: FastifyReply, requestId: string, entity: string) {
  return reply.code(404).send({
    error: {
      code: "NOT_FOUND",
      message: `${entity} was not found.`,
      requestId,
    },
  });
}

function rigReviewRequired(reply: FastifyReply, requestId: string) {
  return reply.code(409).send({
    error: {
      code: "RIG_REVIEW_REQUIRED",
      message:
        "Confirm the rig preview and submit the exact reviewed placement and required joint-channel assignment before publication.",
      requestId,
    },
  });
}

function rigReviewMismatch(reply: FastifyReply, requestId: string) {
  return reply.code(409).send({
    error: {
      code: "RIG_REVIEW_MISMATCH",
      message:
        "This candidate was already approved with a different rig placement or joint-channel assignment. Reinspect it before retrying publication.",
      requestId,
    },
  });
}

function rigChannelsInvalid(reply: FastifyReply, requestId: string) {
  return reply.code(409).send({
    error: {
      code: "RIG_CHANNELS_INVALID",
      message:
        "Animation channels must be a unique exact subset of inspected joints and include at least one head and one spine joint.",
      requestId,
    },
  });
}

function rigPlacementsEqual(
  persisted: unknown,
  requested: BirdRigPlacement | undefined,
): boolean {
  if (
    !persisted ||
    typeof persisted !== "object" ||
    Array.isArray(persisted) ||
    !requested
  ) {
    return false;
  }
  const value = persisted as Record<string, unknown>;
  return (
    value.restYaw === requested.restYaw &&
    value.perchAnchor === requested.perchAnchor &&
    value.gripRadius === requested.gripRadius &&
    Array.isArray(value.perchOffset) &&
    value.perchOffset.length === 3 &&
    value.perchOffset.every(
      (component, index) => component === requested.perchOffset[index],
    )
  );
}

function rigChannelsEqual(
  persisted: unknown,
  requested: BirdRigChannels,
): boolean {
  if (!persisted || typeof persisted !== "object" || Array.isArray(persisted)) {
    return false;
  }
  const value = persisted as Record<string, unknown>;
  return (
    stringArraysEqual(value.head, requested.head) &&
    stringArraysEqual(value.spine, requested.spine) &&
    stringArraysEqual(value.leftLimb, requested.leftLimb) &&
    stringArraysEqual(value.rightLimb, requested.rightLimb)
  );
}

function rigChannelsResolveToInspectedJoints(
  inspected: unknown,
  requested: BirdRigChannels,
): boolean {
  if (
    !Array.isArray(inspected) ||
    inspected.some((name) => typeof name !== "string" || name.length === 0) ||
    requested.head.length === 0 ||
    requested.spine.length === 0
  ) {
    return false;
  }
  const inspectedNames = new Set(inspected as string[]);
  const requestedNames = [
    ...requested.head,
    ...requested.spine,
    ...requested.leftLimb,
    ...requested.rightLimb,
  ];
  return (
    new Set(requestedNames).size === requestedNames.length &&
    requestedNames.every((name) => inspectedNames.has(name))
  );
}

function stringArraysEqual(
  persisted: unknown,
  requested: readonly string[],
): boolean {
  return (
    Array.isArray(persisted) &&
    persisted.length === requested.length &&
    persisted.every((value, index) => value === requested[index])
  );
}

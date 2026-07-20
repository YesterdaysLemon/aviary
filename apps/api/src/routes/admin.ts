import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import rateLimit from "@fastify/rate-limit";
import type { ApiConfig } from "@canopy/config";
import type {
  ApproveCandidateRequest,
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
      return inspection;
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
        maximumCredits: request.body.speciesCount * 2 * 65,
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
          properties: {
            fromStage: {
              enum: ["reference", "multiview", "model", "validation"],
            },
          },
        },
      },
    },
    async (request, reply) => {
      const stage = request.body.fromStage ?? "reference";
      const retryCredits =
        stage === "validation"
          ? 0
          : stage === "reference"
            ? 65
            : stage === "multiview"
              ? 60
              : 50;
      const candidate = await dependencies.repository.resetCandidateForRetry(
        request.params.id,
        stage,
        adminActor(request),
        retryCredits > 0
          ? {
              provider: dependencies.config.provider,
              credits: retryCredits,
              monthlyLimit: dependencies.config.monthlyCreditLimit,
            }
          : undefined,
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
          },
        },
      },
    },
    async (request) => {
      await dependencies.repository.approveCandidate(
        request.params.id,
        adminActor(request),
        request.body.featured ?? false,
      );
      const catalog = await dependencies.repository.publishCandidate(
        request.params.id,
        adminActor(request),
        request.body.note ?? "Curator approval",
        request.body.featured ?? false,
      );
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

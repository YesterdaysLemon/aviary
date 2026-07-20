import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import type { ApiConfig } from "@canopy/config";
import type { CanopyRepository } from "@canopy/db";
import type { ContentAddressedStorage } from "@canopy/storage";
import type { GenerationJobQueue } from "./job-queue.js";
import { registerAdminRoutes } from "./routes/admin.js";
import { registerPublicRoutes } from "./routes/public.js";

export type ApiDependencies = {
  config: ApiConfig;
  repository: CanopyRepository;
  storage: ContentAddressedStorage;
  queue: GenerationJobQueue;
};

export async function buildApi(
  dependencies: ApiDependencies,
): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      dependencies.config.nodeEnv === "test"
        ? false
        : {
            level:
              dependencies.config.nodeEnv === "production" ? "info" : "debug",
            redact: {
              paths: [
                "req.headers.authorization",
                "req.headers.cookie",
                "headers.authorization",
                "headers.cookie",
              ],
              censor: "[REDACTED]",
            },
          },
    bodyLimit: 64 * 1024,
    requestIdHeader: false,
  });

  app.addHook("onSend", async (_request, reply) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
  });
  if (dependencies.config.corsOrigins.length > 0) {
    await app.register(cors, {
      origin(origin, callback) {
        if (
          !origin ||
          dependencies.config.corsOrigins.includes(origin.replace(/\/+$/, ""))
        ) {
          callback(null, true);
        } else {
          callback(new Error("Origin is not allowed."), false);
        }
      },
      methods: ["GET", "HEAD", "POST", "OPTIONS"],
      allowedHeaders: [
        "authorization",
        "content-type",
        "if-none-match",
        "x-canopy-actor",
      ],
      credentials: false,
      maxAge: 600,
    });
  }
  app.setErrorHandler((error, request, reply) => {
    const status =
      error && typeof error === "object" && "statusCode" in error
        ? Number((error as { statusCode?: unknown }).statusCode)
        : 500;
    const statusCode =
      Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
    const message = error instanceof Error ? error.message : "Invalid request.";
    request.log.error({ err: error, requestId: request.id }, "request failed");
    void reply.code(statusCode).send({
      error: {
        code: statusCode >= 500 ? "INTERNAL_ERROR" : "INVALID_REQUEST",
        message:
          statusCode >= 500 ? "The request could not be completed." : message,
        requestId: request.id,
      },
    });
  });
  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send({
      error: {
        code: "NOT_FOUND",
        message: "No API route exists at this path.",
        requestId: request.id,
      },
    }),
  );

  await registerPublicRoutes(app, dependencies);
  await app.register(
    async (admin) => {
      await registerAdminRoutes(admin, dependencies);
    },
    { prefix: "/v1/admin" },
  );
  return app;
}

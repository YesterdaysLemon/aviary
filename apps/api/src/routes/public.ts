import type { FastifyInstance } from "fastify";
import type { CanopyRepository } from "@canopy/db";
import type { ContentAddressedStorage } from "@canopy/storage";

export async function registerPublicRoutes(
  app: FastifyInstance,
  dependencies: {
    repository: CanopyRepository;
    storage: ContentAddressedStorage;
  },
): Promise<void> {
  app.get("/health/live", async () => ({ status: "ok" }));

  app.get("/health/ready", async (_request, reply) => {
    try {
      await Promise.all([
        dependencies.repository.healthcheck(),
        dependencies.storage.healthcheck(),
      ]);
      return { status: "ready" };
    } catch {
      return reply.code(503).send({ status: "not_ready" });
    }
  });

  app.get("/v1/catalog", async (request, reply) => {
    const catalog = await dependencies.repository.getActiveCatalog();
    const etag = `"${catalog.version}"`;
    if (request.headers["if-none-match"] === etag)
      return reply.code(304).send();
    return reply
      .header("etag", etag)
      .header("cache-control", "public, max-age=60, stale-while-revalidate=300")
      .send(catalog);
  });

  app.get<{ Params: { slug: string } }>(
    "/v1/catalog/:slug",
    {
      schema: {
        params: {
          type: "object",
          additionalProperties: false,
          required: ["slug"],
          properties: {
            slug: {
              type: "string",
              pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
              maxLength: 100,
            },
          },
        },
      },
    },
    async (request, reply) => {
      const bird = await dependencies.repository.getCatalogBird(
        request.params.slug,
      );
      if (!bird) {
        return reply.code(404).send({
          error: {
            code: "BIRD_NOT_FOUND",
            message: "That bird is not in the current aviary.",
            requestId: request.id,
          },
        });
      }
      return reply.header("cache-control", "public, max-age=60").send(bird);
    },
  );

  app.get<{ Params: { sha256: string; filename: string } }>(
    "/assets/:sha256/:filename",
    {
      schema: {
        params: {
          type: "object",
          additionalProperties: false,
          required: ["sha256", "filename"],
          properties: {
            sha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
            filename: { type: "string", pattern: "^[a-zA-Z0-9._-]{1,160}$" },
          },
        },
      },
    },
    async (request, reply) => {
      const asset = await dependencies.repository.getAsset(
        request.params.sha256,
        request.params.filename,
      );
      if (!asset || !(await dependencies.storage.exists(asset.storageKey))) {
        return reply.code(404).send({
          error: {
            code: "ASSET_NOT_FOUND",
            message: "That immutable asset does not exist.",
            requestId: request.id,
          },
        });
      }
      return reply
        .header("content-type", asset.mediaType)
        .header("content-length", String(asset.bytes))
        .header("cache-control", "public, max-age=31536000, immutable")
        .header("x-content-type-options", "nosniff")
        .send(dependencies.storage.createReadStream(asset.storageKey));
    },
  );
}

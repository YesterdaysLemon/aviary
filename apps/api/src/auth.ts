import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";

export type AdminAuthOptions = {
  token?: string;
  allowRemote: boolean;
};

export function createAdminGuard(options: AdminAuthOptions) {
  return async function adminGuard(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    if (!options.token) {
      await reply.code(503).send({
        error: {
          code: "ADMIN_DISABLED",
          message: "Curator access is not configured.",
          requestId: request.id,
        },
      });
      return;
    }
    if (!options.allowRemote && !isLoopback(request.ip)) {
      await reply.code(403).send({
        error: {
          code: "ADMIN_LOCAL_ONLY",
          message: "Curator access is restricted to localhost.",
          requestId: request.id,
        },
      });
      return;
    }
    const authorization = request.headers.authorization;
    const supplied = authorization?.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";
    if (!constantTimeMatch(supplied, options.token)) {
      await reply
        .header("www-authenticate", "Bearer")
        .code(401)
        .send({
          error: {
            code: "UNAUTHORIZED",
            message: "A valid curator token is required.",
            requestId: request.id,
          },
        });
    }
  };
}

export function adminActor(request: FastifyRequest): {
  actor: string;
  requestId: string;
} {
  const header = request.headers["x-canopy-actor"];
  const raw = Array.isArray(header) ? header[0] : header;
  const actor =
    typeof raw === "string" && /^[a-zA-Z0-9_.@-]{1,64}$/.test(raw)
      ? raw
      : "curator";
  return { actor, requestId: request.id };
}

function constantTimeMatch(left: string, right: string): boolean {
  const leftHash = createHash("sha256").update(left).digest();
  const rightHash = createHash("sha256").update(right).digest();
  return timingSafeEqual(leftHash, rightHash);
}

function isLoopback(ip: string): boolean {
  const normalized = ip.replace(/^::ffff:/, "");
  return normalized === "127.0.0.1" || normalized === "::1";
}

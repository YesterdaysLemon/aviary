import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { createAdminGuard } from "../src/auth.js";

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

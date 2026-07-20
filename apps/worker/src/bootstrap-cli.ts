import { randomUUID } from "node:crypto";
import { makeWorkerUtils } from "graphile-worker";
import { readBackendConfig } from "@canopy/config";

const argumentsSet = new Set(process.argv.slice(2));
if (!argumentsSet.has("--confirm-spend")) {
  throw new Error(
    "Refusing to queue paid generation without the explicit --confirm-spend flag.",
  );
}
const countArgument = process.argv
  .slice(2)
  .find((value) => value.startsWith("--count="));
const count = Number(countArgument?.split("=", 2)[1] ?? 3);
if (!Number.isInteger(count) || count < 1 || count > 3) {
  throw new Error("--count must be an integer from 1 to 3.");
}
const config = readBackendConfig(process.env, { requireAdminToken: false });
if (!config.generationEnabled) {
  throw new Error(
    "GENERATION_ENABLED must be true before paid generation can be queued.",
  );
}
if (config.provider !== "tripo" || !config.tripoApiKey) {
  throw new Error(
    "The bootstrap command requires the server-side Tripo provider configuration.",
  );
}
const maximumCredits = count * 2 * 90;
if (maximumCredits > config.monthlyCreditLimit) {
  throw new Error(
    `This bootstrap can reserve up to ${maximumCredits} credits, above the configured ${config.monthlyCreditLimit}-credit limit.`,
  );
}

const workerUtils = await makeWorkerUtils({
  connectionString: config.databaseUrl,
});
try {
  const nonce = randomUUID();
  const job = await workerUtils.addJob(
    "bootstrap_generation",
    {
      source: "bootstrap-cli",
      requestedAt: new Date().toISOString(),
      nonce,
      speciesCount: count,
    },
    {
      jobKey: `bootstrap-cli:${nonce}`,
      jobKeyMode: "preserve_run_at",
      queueName: "generation",
      maxAttempts: 3,
    },
  );
  if (!job)
    throw new Error("Graphile Worker did not accept the bootstrap job.");
  console.info(
    `Queued bootstrap job ${job.id} for ${count} species (maximum ${maximumCredits} credits).`,
  );
} finally {
  await workerUtils.release();
}

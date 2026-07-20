import { readApiConfig, safeApiConfigSummary } from "@canopy/config";
import { CanopyRepository, Database } from "@canopy/db";
import { LocalContentAddressedStorage } from "@canopy/storage";
import { buildApi } from "./app.js";
import { GraphileGenerationJobQueue } from "./job-queue.js";

const config = readApiConfig();
const database = new Database(config.databaseUrl);
const repository = new CanopyRepository(database, config.publicBaseUrl);
const storage = new LocalContentAddressedStorage(config.assetRoot);
const queue = await GraphileGenerationJobQueue.connect(config.databaseUrl);
const app = await buildApi({ config, repository, storage, queue });

app.log.info(
  { config: safeApiConfigSummary(config) },
  "Canopy Slice API configuration loaded",
);
await app.listen({ host: config.host, port: config.apiPort });

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  app.log.info({ signal }, "shutting down");
  await app.close();
  await queue.close();
  await database.close();
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

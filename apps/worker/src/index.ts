import { fileURLToPath } from "node:url";
import { run } from "graphile-worker";
import { safeConfigSummary } from "@canopy/config";
import { buildWorkerContext } from "./context.js";
import { createTaskList } from "./tasks/index.js";

const context = buildWorkerContext();
const configuredCrontab = process.env.WORKER_CRONTAB_FILE?.trim();
const crontabFile = configuredCrontab
  ? configuredCrontab
  : fileURLToPath(new URL("../crontab", import.meta.url));

console.info(
  "Canopy Slice worker configuration",
  safeConfigSummary(context.config),
);
const runner = await run({
  connectionString: context.config.databaseUrl,
  concurrency: 2,
  taskList: createTaskList(context),
  crontabFile,
  noHandleSignals: true,
});

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  console.info(
    `Canopy Slice worker received ${signal}; stopping after active tasks.`,
  );
  await runner.stop();
  await context.database.close();
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
await runner.promise;

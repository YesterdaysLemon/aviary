import type { BackendConfig } from "@canopy/config";
import { readBackendConfig } from "@canopy/config";
import { CanopyRepository, Database } from "@canopy/db";
import {
  EBirdSpeciesDiscovery,
  MockModelGenerator,
  OfflineSpeciesDiscovery,
  TripoModelGenerator,
  WikipediaEnricher,
  type ModelGenerator,
  type SpeciesDiscovery,
} from "@canopy/providers";
import {
  LocalContentAddressedStorage,
  type ContentAddressedStorage,
} from "@canopy/storage";

export type WorkerContext = {
  config: BackendConfig;
  database: Database;
  repository: CanopyRepository;
  storage: ContentAddressedStorage;
  generator?: ModelGenerator;
  discovery: SpeciesDiscovery;
  wikipedia: WikipediaEnricher;
};

export function buildWorkerContext(
  config = readBackendConfig(process.env, { requireAdminToken: false }),
): WorkerContext {
  const database = new Database(config.databaseUrl);
  const repository = new CanopyRepository(database, config.publicBaseUrl);
  const storage = new LocalContentAddressedStorage(config.assetRoot);
  const generator = createGenerator(config);
  const discovery = config.ebirdApiKey
    ? new EBirdSpeciesDiscovery({ apiKey: config.ebirdApiKey })
    : new OfflineSpeciesDiscovery();
  return {
    config,
    database,
    repository,
    storage,
    generator,
    discovery,
    wikipedia: new WikipediaEnricher(config.wikimediaUserAgent),
  };
}

function createGenerator(config: BackendConfig): ModelGenerator | undefined {
  if (config.provider === "mock") {
    return new MockModelGenerator(() => ({
      status: "failed",
      progress: 0,
      consumedCredits: 0,
      outputs: {},
      error: {
        code: "MOCK_NOT_CONFIGURED",
        message: "No mock fixture was registered.",
      },
    }));
  }
  if (!config.tripoApiKey) return undefined;
  return new TripoModelGenerator({
    apiKey: config.tripoApiKey,
    baseUrl: config.tripoBaseUrl,
    requestTimeoutMs: config.downloadTimeoutMs,
  });
}

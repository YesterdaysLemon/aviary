import path from "node:path";

export type BackendConfig = {
  nodeEnv: "development" | "test" | "production";
  databaseUrl: string;
  assetRoot: string;
  publicBaseUrl: string;
  corsOrigins: string[];
  host: string;
  apiPort: number;
  adminToken?: string;
  adminAllowRemote: boolean;
  generationEnabled: boolean;
  provider: "tripo" | "mock";
  tripoApiKey?: string;
  tripoBaseUrl: string;
  ebirdApiKey?: string;
  ebirdRegion: string;
  wikimediaUserAgent: string;
  monthlyCreditLimit: number;
  downloadMaxBytes: number;
  downloadTimeoutMs: number;
  assetValidationTimeoutMs: number;
  assetOptimizationTimeoutMs: number;
  assetDownloadHosts: string[];
};

export type ApiConfig = Pick<
  BackendConfig,
  | "nodeEnv"
  | "databaseUrl"
  | "assetRoot"
  | "publicBaseUrl"
  | "corsOrigins"
  | "host"
  | "apiPort"
  | "adminToken"
  | "adminAllowRemote"
  | "generationEnabled"
  | "provider"
  | "monthlyCreditLimit"
>;

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

export function readBackendConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: { requireAdminToken?: boolean } = {},
): BackendConfig {
  return parseBackendConfig(env, options, true);
}

export function readApiConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: { requireAdminToken?: boolean } = {},
): ApiConfig {
  const config = parseBackendConfig(env, options, false);
  return {
    nodeEnv: config.nodeEnv,
    databaseUrl: config.databaseUrl,
    assetRoot: config.assetRoot,
    publicBaseUrl: config.publicBaseUrl,
    corsOrigins: config.corsOrigins,
    host: config.host,
    apiPort: config.apiPort,
    adminToken: config.adminToken,
    adminAllowRemote: config.adminAllowRemote,
    generationEnabled: config.generationEnabled,
    provider: config.provider,
    monthlyCreditLimit: config.monthlyCreditLimit,
  };
}

function parseBackendConfig(
  env: NodeJS.ProcessEnv,
  options: { requireAdminToken?: boolean },
  requireProviderCredentials: boolean,
): BackendConfig {
  const nodeEnv = enumValue(
    env.NODE_ENV,
    ["development", "test", "production"] as const,
    "development",
  );
  const provider = enumValue(
    env.MODEL_PROVIDER,
    ["tripo", "mock"] as const,
    nodeEnv === "test" ? "mock" : "tripo",
  );
  const generationEnabled = booleanValue(env.GENERATION_ENABLED, false);
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new ConfigurationError("DATABASE_URL is required.");

  const adminToken = env.ADMIN_TOKEN?.trim() || undefined;
  if (
    nodeEnv === "production" &&
    options.requireAdminToken !== false &&
    (!adminToken || adminToken.length < 24)
  ) {
    throw new ConfigurationError(
      "ADMIN_TOKEN must contain at least 24 characters in production.",
    );
  }

  const tripoApiKey = env.TRIPO_API_KEY?.trim() || undefined;
  if (
    requireProviderCredentials &&
    generationEnabled &&
    provider === "tripo" &&
    !tripoApiKey
  ) {
    throw new ConfigurationError(
      "TRIPO_API_KEY is required when Tripo generation is enabled.",
    );
  }

  const assetRoot = path.resolve(env.ASSET_ROOT?.trim() || "./var/assets");
  const downloadMaxBytes = integerValue(
    env.DOWNLOAD_MAX_BYTES,
    48 * 1024 * 1024,
    1,
    128 * 1024 * 1024,
  );
  const downloadTimeoutMs = integerValue(
    env.DOWNLOAD_TIMEOUT_MS,
    30_000,
    1_000,
    120_000,
  );

  return {
    nodeEnv,
    databaseUrl,
    assetRoot,
    publicBaseUrl: (
      env.PUBLIC_BASE_URL?.trim() || "http://localhost:8080"
    ).replace(/\/+$/, ""),
    corsOrigins: (
      env.CORS_ORIGINS?.trim() ||
      (nodeEnv === "development"
        ? "http://localhost:3000,http://127.0.0.1:3000,http://localhost:5173"
        : "")
    )
      .split(",")
      .map((value) => value.trim().replace(/\/+$/, ""))
      .filter(Boolean),
    host: env.API_HOST?.trim() || "0.0.0.0",
    apiPort: integerValue(env.API_PORT, 3001, 1, 65_535),
    adminToken,
    adminAllowRemote: booleanValue(env.ADMIN_ALLOW_REMOTE, false),
    generationEnabled,
    provider,
    tripoApiKey,
    tripoBaseUrl: (
      env.TRIPO_API_BASE_URL?.trim() || "https://api.tripo3d.ai/v2/openapi"
    ).replace(/\/+$/, ""),
    ebirdApiKey: env.EBIRD_API_KEY?.trim() || undefined,
    ebirdRegion: env.EBIRD_REGION?.trim().toUpperCase() || "US-CA",
    wikimediaUserAgent:
      env.WIKIMEDIA_USER_AGENT?.trim() ||
      "CanopySlice/0.1 (https://github.com/YesterdaysLemon/aviary; contact via repository)",
    monthlyCreditLimit: integerValue(env.MONTHLY_CREDIT_LIMIT, 1000, 1, 1000),
    downloadMaxBytes,
    downloadTimeoutMs,
    assetValidationTimeoutMs: integerValue(
      env.ASSET_VALIDATION_TIMEOUT_MS,
      20_000,
      1_000,
      60_000,
    ),
    assetOptimizationTimeoutMs: integerValue(
      env.ASSET_OPTIMIZATION_TIMEOUT_MS,
      180_000,
      10_000,
      600_000,
    ),
    assetDownloadHosts: (env.ASSET_DOWNLOAD_HOSTS || ".tripo3d.ai")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  };
}

export function safeConfigSummary(
  config: BackendConfig,
): Record<string, unknown> {
  return {
    nodeEnv: config.nodeEnv,
    databaseConfigured: Boolean(config.databaseUrl),
    assetRoot: config.assetRoot,
    publicBaseUrl: config.publicBaseUrl,
    corsOrigins: config.corsOrigins,
    host: config.host,
    apiPort: config.apiPort,
    adminConfigured: Boolean(config.adminToken),
    adminAllowRemote: config.adminAllowRemote,
    generationEnabled: config.generationEnabled,
    provider: config.provider,
    providerCredentialConfigured:
      config.provider === "mock" || Boolean(config.tripoApiKey),
    ebirdConfigured: Boolean(config.ebirdApiKey),
    ebirdRegion: config.ebirdRegion,
    monthlyCreditLimit: config.monthlyCreditLimit,
  };
}

export function safeApiConfigSummary(
  config: ApiConfig,
): Record<string, unknown> {
  return {
    nodeEnv: config.nodeEnv,
    databaseConfigured: Boolean(config.databaseUrl),
    assetRoot: config.assetRoot,
    publicBaseUrl: config.publicBaseUrl,
    corsOrigins: config.corsOrigins,
    host: config.host,
    apiPort: config.apiPort,
    adminConfigured: Boolean(config.adminToken),
    adminAllowRemote: config.adminAllowRemote,
    generationEnabled: config.generationEnabled,
    provider: config.provider,
    monthlyCreditLimit: config.monthlyCreditLimit,
  };
}

function booleanValue(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  if (["1", "true", "yes", "on"].includes(value.toLowerCase())) return true;
  if (["0", "false", "no", "off"].includes(value.toLowerCase())) return false;
  throw new ConfigurationError(
    `Expected a boolean value, received "${value}".`,
  );
}

function integerValue(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ConfigurationError(`Expected an integer from ${min} to ${max}.`);
  }
  return parsed;
}

function enumValue<const T extends readonly string[]>(
  value: string | undefined,
  values: T,
  fallback: T[number],
): T[number] {
  if (!value) return fallback;
  if ((values as readonly string[]).includes(value)) return value as T[number];
  throw new ConfigurationError(`Expected one of: ${values.join(", ")}.`);
}

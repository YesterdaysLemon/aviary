import assert from "node:assert/strict";
import test from "node:test";
import {
  ConfigurationError,
  readApiConfig,
  readBackendConfig,
  safeApiConfigSummary,
  safeConfigSummary,
} from "../src/index.js";

const baseEnvironment: NodeJS.ProcessEnv = {
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://canopy:test@127.0.0.1:5432/canopy",
  MODEL_PROVIDER: "mock",
  GENERATION_ENABLED: "false",
};

test("paid Tripo generation fails closed when its credential is missing", () => {
  assert.throws(
    () =>
      readBackendConfig({
        ...baseEnvironment,
        MODEL_PROVIDER: "tripo",
        GENERATION_ENABLED: "true",
        TRIPO_API_KEY: "",
      }),
    (error: unknown) =>
      error instanceof ConfigurationError &&
      error.message ===
        "TRIPO_API_KEY is required when Tripo generation is enabled.",
  );
});

test("API configuration never requires or retains provider credentials", () => {
  const config = readApiConfig({
    ...baseEnvironment,
    MODEL_PROVIDER: "tripo",
    GENERATION_ENABLED: "true",
    TRIPO_API_KEY: "",
    EBIRD_API_KEY: "must-not-enter-api-config",
  });
  assert.equal(config.generationEnabled, true);
  assert.equal(config.provider, "tripo");
  assert.equal("tripoApiKey" in config, false);
  assert.equal("ebirdApiKey" in config, false);
  assert.doesNotMatch(
    JSON.stringify(safeApiConfigSummary(config)),
    /credential|ebird/i,
  );
});

test("configuration enforces the absolute credit ceiling and redacts secrets", () => {
  assert.throws(
    () =>
      readBackendConfig({
        ...baseEnvironment,
        MONTHLY_CREDIT_LIMIT: "1001",
      }),
    /integer from 1 to 1000/,
  );

  const config = readBackendConfig({
    ...baseEnvironment,
    MODEL_PROVIDER: "tripo",
    GENERATION_ENABLED: "true",
    TRIPO_API_KEY: "test-secret-that-must-not-be-serialized",
  });
  const summary = JSON.stringify(safeConfigSummary(config));
  assert.doesNotMatch(summary, /test-secret/);
  assert.match(summary, /"providerCredentialConfigured":true/);
});

test("production API startup requires a high-entropy curator token", () => {
  assert.throws(
    () =>
      readBackendConfig({
        ...baseEnvironment,
        NODE_ENV: "production",
        ADMIN_TOKEN: "too-short",
      }),
    /ADMIN_TOKEN/,
  );
});

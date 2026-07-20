import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readApiConfig } from "@canopy/config";
import { Database } from "@canopy/db";
import { runMigrations as runGraphileWorkerMigrations } from "graphile-worker";

const config = readApiConfig(process.env, { requireAdminToken: false });
const database = new Database(config.databaseUrl);
const client = await database.pool.connect();
const configuredDirectory = process.env.MIGRATIONS_DIR?.trim();
const migrationsDirectory = configuredDirectory
  ? path.resolve(configuredDirectory)
  : fileURLToPath(new URL("../../../migrations/", import.meta.url));

try {
  await client.query(
    "SELECT pg_advisory_lock(hashtext('canopy-schema-migrations'))",
  );
  await client.query("CREATE SCHEMA IF NOT EXISTS canopy");
  await client.query(`
    CREATE TABLE IF NOT EXISTS canopy.schema_migrations (
      filename text PRIMARY KEY,
      sha256 char(64) NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  const filenames = (await readdir(migrationsDirectory))
    .filter((filename) => /^\d+_[a-z0-9_-]+\.sql$/.test(filename))
    .sort();
  if (filenames.length === 0)
    throw new Error(`No SQL migrations were found in ${migrationsDirectory}.`);

  for (const filename of filenames) {
    const source = await readFile(
      path.join(migrationsDirectory, filename),
      "utf8",
    );
    const hash = createHash("sha256").update(source).digest("hex");
    const applied = await client.query<{ sha256: string }>(
      "SELECT sha256 FROM canopy.schema_migrations WHERE filename = $1",
      [filename],
    );
    if (applied.rows[0]) {
      if (applied.rows[0].sha256 !== hash) {
        throw new Error(
          `Applied migration ${filename} has changed; create a new migration instead.`,
        );
      }
      console.info(`Already applied ${filename}.`);
      continue;
    }
    await client.query(source);
    await client.query(
      "INSERT INTO canopy.schema_migrations (filename, sha256) VALUES ($1, $2)",
      [filename, hash],
    );
    console.info(`Applied ${filename}.`);
  }
  await runGraphileWorkerMigrations({ connectionString: config.databaseUrl });
  console.info("Graphile Worker schema is current.");
} finally {
  await client
    .query("SELECT pg_advisory_unlock(hashtext('canopy-schema-migrations'))")
    .catch(() => undefined);
  client.release();
  await database.close();
}

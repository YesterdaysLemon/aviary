import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { InitialBirdSeedManifest } from "@canopy/contracts";
import { inspectGlb } from "@canopy/asset-pipeline";
import type { AssetObjectRecord } from "@canopy/db";
import { buildWorkerContext } from "./context.js";
import { parseBootstrapCreditAdjustment } from "./bootstrap-credit-import.js";
import {
  prepareImageInIsolation,
  validateInIsolation,
} from "./asset-isolation.js";
import { validateDerivedLods } from "./derived-validation.js";

const sourceArgument = process.argv
  .slice(2)
  .find((value) => value.startsWith("--source="));
const bootstrapRunArgument = process.argv
  .slice(2)
  .find((value) => value.startsWith("--bootstrap-run="));
const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
const sourceValue = sourceArgument?.split("=", 2)[1];
const sourceRoot = sourceValue
  ? path.resolve(repositoryRoot, sourceValue)
  : path.join(repositoryRoot, "seed-assets", "initial");
const bootstrapRunValue = bootstrapRunArgument?.split("=", 2)[1];
const bootstrapRunPath = bootstrapRunValue
  ? path.resolve(repositoryRoot, bootstrapRunValue)
  : path.join(path.dirname(sourceRoot), "bootstrap-run.json");
const context = buildWorkerContext();

let imported = 0;
try {
  const bootstrapSource = await readFile(bootstrapRunPath, "utf8");
  const bootstrapAdjustment = parseBootstrapCreditAdjustment(bootstrapSource);
  const recordedAdjustment =
    await context.repository.recordHistoricalCreditAdjustment(
      bootstrapAdjustment,
    );
  console.info(
    `${recordedAdjustment.created ? "Recorded" : "Verified"} ${bootstrapAdjustment.credits} historical Tripo credits in UTC month ${recordedAdjustment.monthStart}.`,
  );

  const directories = (await readdir(sourceRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (directories.length === 0) {
    throw new Error(
      `No initial bird directories were found under ${sourceRoot}.`,
    );
  }
  for (const directory of directories) {
    const birdRoot = path.resolve(sourceRoot, directory);
    assertInside(sourceRoot, birdRoot);
    const manifestPath = path.join(birdRoot, "manifest.json");
    const manifestSource = await readFile(manifestPath, "utf8");
    const manifest = parseManifest(manifestSource);
    if (manifest.species.slug !== directory) {
      throw new Error(`${manifestPath} slug must match its directory name.`);
    }
    const rawModel = await readManifestAsset(
      birdRoot,
      manifest.assets.rawModel,
    );
    const preview = await readManifestAsset(birdRoot, manifest.assets.preview);
    const reference = manifest.assets.reference
      ? await readManifestAsset(birdRoot, manifest.assets.reference)
      : undefined;
    const validation = await validateInIsolation(
      rawModel,
      preview,
      context.config.assetValidationTimeoutMs,
    );
    if (!validation.technicalPassed || !validation.silhouettePassed) {
      throw new Error(
        `${manifest.species.slug} failed initial seed admission gates.`,
      );
    }
    if (
      manifest.assets.modelLods.length !== 3 ||
      new Set(manifest.assets.modelLods.map((lod) => lod.level)).size !== 3
    ) {
      throw new Error(
        `${manifest.species.slug} must provide exactly LOD 0, 1, and 2.`,
      );
    }

    const assets: Array<{
      asset: AssetObjectRecord;
      role: string;
      lod?: 0 | 1 | 2;
      triangles?: number;
    }> = [];
    const storedRaw = await context.storage.put(rawModel, {
      namespace: "quarantine",
      filename: "master.glb",
      mediaType: "model/gltf-binary",
      kind: "seed_raw_model",
    });
    assets.push({
      asset: { ...storedRaw, metadata: { seed: true } },
      role: "raw_model",
    });

    const preparedLods = [];
    for (const lod of [...manifest.assets.modelLods].sort(
      (left, right) => left.level - right.level,
    )) {
      const bytes = await readManifestAsset(birdRoot, lod.path);
      const inspection = inspectGlb(bytes);
      if (lod.sha256 && sha256(bytes) !== lod.sha256) {
        throw new Error(
          `${manifest.species.slug} LOD ${lod.level} hash does not match its manifest.`,
        );
      }
      if (inspection.triangles !== lod.triangles) {
        throw new Error(
          `${manifest.species.slug} LOD ${lod.level} triangle count does not match its manifest.`,
        );
      }
      preparedLods.push({
        level: lod.level,
        data: bytes,
        triangles: inspection.triangles,
      });
    }
    const derivativeValidation = await validateDerivedLods(
      preparedLods,
      preview,
      context.config.assetValidationTimeoutMs,
    );
    if (!derivativeValidation.passed) {
      throw new Error(
        `${manifest.species.slug} has an invalid optimized LOD set.`,
      );
    }
    for (const lod of preparedLods) {
      const stored = await context.storage.put(lod.data, {
        namespace: "public",
        filename: `bird-lod${lod.level}.glb`,
        mediaType: "model/gltf-binary",
        kind: `seed_model_lod${lod.level}`,
      });
      assets.push({
        asset: {
          ...stored,
          metadata: {
            seed: true,
            optimizer: "gltf-transform",
            validation: derivativeValidation.reports.find(
              (entry) => entry.level === lod.level,
            )?.report,
          },
        },
        role: "model",
        lod: lod.level,
        triangles: lod.triangles,
      });
    }
    const publicPreview = await prepareImageInIsolation(
      preview,
      1_280,
      context.config.assetValidationTimeoutMs,
    );
    const storedPreview = await context.storage.put(publicPreview, {
      namespace: "public",
      filename: "preview.webp",
      mediaType: "image/webp",
      kind: "seed_preview",
    });
    assets.push({
      asset: { ...storedPreview, metadata: { seed: true } },
      role: "preview",
    });
    if (reference) {
      const storedRawReference = await context.storage.put(reference, {
        namespace: "quarantine",
        filename: "reference-source.png",
        mediaType: "image/png",
        kind: "seed_raw_reference",
      });
      assets.push({
        asset: { ...storedRawReference, metadata: { seed: true } },
        role: "raw_reference",
      });
      const publicReference = await prepareImageInIsolation(
        reference,
        1_280,
        context.config.assetValidationTimeoutMs,
      );
      const storedReference = await context.storage.put(publicReference, {
        namespace: "public",
        filename: "reference.webp",
        mediaType: "image/webp",
        kind: "seed_reference",
      });
      assets.push({
        asset: { ...storedReference, metadata: { seed: true } },
        role: "reference",
      });
    }
    const fingerprint = sha256(Buffer.from(manifestSource));
    const importedCandidate =
      await context.repository.importApprovedSeedCandidate({
        manifest,
        fingerprint,
        validationReport: validation as unknown as Record<string, unknown>,
        assets,
      });
    if (!importedCandidate.alreadyPublished) {
      await context.repository.publishCandidate(
        importedCandidate.candidateId,
        { actor: "seed-import" },
        "Initial verified AI bird seed",
      );
    }
    const importedRun = await context.repository.getRun(
      importedCandidate.runId,
    );
    if (importedRun?.status !== "published") {
      await context.repository.transitionRun(
        importedCandidate.runId,
        "published",
        { actor: "seed-import" },
      );
    }
    imported += 1;
    console.info(
      `Imported ${manifest.species.commonName} (${manifest.species.slug}).`,
    );
  }
  console.info(`Initial seed import complete: ${imported} bird(s).`);
} finally {
  await context.database.close();
}

function parseManifest(source: string): InitialBirdSeedManifest {
  const value = JSON.parse(source) as Partial<InitialBirdSeedManifest>;
  if (
    value.schemaVersion !== 1 ||
    !value.species?.slug ||
    !value.species.speciesCode ||
    !value.species.commonName ||
    !value.species.scientificName ||
    !value.generation?.provider ||
    !value.generation.modelVersion ||
    !value.generation.prompt ||
    !value.generation.promptSummary ||
    !value.generation.generatedAt ||
    !Number.isInteger(value.generation.seed) ||
    !value.assets?.rawModel ||
    !value.assets.preview ||
    !Array.isArray(value.assets.modelLods)
  ) {
    throw new Error(
      "Initial bird manifest is incomplete or uses an unsupported schema version.",
    );
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.species.slug))
    throw new Error("Invalid initial bird slug.");
  if (Number.isNaN(new Date(value.generation.generatedAt).getTime()))
    throw new Error("Invalid generatedAt timestamp.");
  return value as InitialBirdSeedManifest;
}

async function readManifestAsset(
  root: string,
  relativePath: string,
): Promise<Buffer> {
  if (path.isAbsolute(relativePath))
    throw new Error("Seed asset paths must be relative.");
  const resolved = path.resolve(root, relativePath);
  assertInside(root, resolved);
  return readFile(resolved);
}

function assertInside(root: string, candidate: string): void {
  const relative = path.relative(root, candidate);
  if (relative.startsWith("..") || path.isAbsolute(relative))
    throw new Error("Seed path escapes its bird directory.");
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

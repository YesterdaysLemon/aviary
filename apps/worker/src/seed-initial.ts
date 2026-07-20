import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  BirdRigChannels,
  InitialBirdSeedManifest,
} from "@canopy/contracts";
import {
  compareRestGeometry,
  inspectGlb,
  type GlbSkinningInspection,
  type RestGeometryComparison,
} from "@canopy/asset-pipeline";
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
    const riggedModel = manifest.assets.riggedModel
      ? await readManifestAsset(birdRoot, manifest.assets.riggedModel.path)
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
    let riggedValidation:
      | {
          passed: true;
          runtimeChannelsPassed: true;
          rigType: "avian";
          skins: number;
          bones: number;
          sourcePreviewSilhouettePassed: true;
          restGeometryPassed: true;
          restGeometry: RestGeometryComparison;
          skinning: GlbSkinningInspection;
          channels: BirdRigChannels;
          curatorReview: {
            required: false;
            reasons: string[];
          };
        }
      | undefined;
    if (riggedModel && manifest.generation.rigging) {
      if (
        manifest.assets.riggedModel?.sha256 &&
        sha256(riggedModel) !== manifest.assets.riggedModel.sha256
      ) {
        throw new Error(
          `${manifest.species.slug} rigged-model hash does not match its manifest.`,
        );
      }
      const report = await validateInIsolation(
        riggedModel,
        preview,
        context.config.assetValidationTimeoutMs,
      );
      const sourceInspection = validation.inspection ?? inspectGlb(rawModel);
      const riggedInspection = report.inspection;
      const skins = report.inspection?.skins ?? 0;
      const bones = report.inspection?.joints ?? 0;
      const skinning = riggedInspection?.skinning;
      const restGeometry = riggedInspection
        ? compareRestGeometry(sourceInspection, riggedInspection)
        : undefined;
      if (
        !report.technicalPassed ||
        !report.silhouettePassed ||
        skins < 1 ||
        bones < 1 ||
        skinning?.valid !== true ||
        skinning.usedSkins < 1 ||
        skinning.nonZeroWeightedVertices < 1 ||
        (riggedInspection?.unnamedJoints ?? 1) > 0 ||
        (riggedInspection?.duplicateJointNames.length ?? 1) > 0 ||
        (riggedInspection?.runtimeJointNameCollisions.length ?? 1) > 0 ||
        restGeometry?.passed !== true
      ) {
        throw new Error(
          `${manifest.species.slug} rigged model failed GLB, source-preview, skin-weight, or rest-geometry validation.`,
        );
      }
      if (
        skins !== manifest.generation.rigging.skinCount ||
        bones !== manifest.generation.rigging.boneCount
      ) {
        throw new Error(
          `${manifest.species.slug} rigged-model skin or bone count does not match its inspected GLB.`,
        );
      }
      const persistedChannelNames = Object.values(
        manifest.generation.rigging.channels,
      ).flat();
      const inspectedJointNames = new Set(riggedInspection?.jointNames ?? []);
      if (
        new Set(persistedChannelNames).size !== persistedChannelNames.length ||
        persistedChannelNames.some((name) => !inspectedJointNames.has(name))
      ) {
        throw new Error(
          `${manifest.species.slug} rig channel profile does not resolve exactly to inspected GLB joints.`,
        );
      }
      riggedValidation = {
        passed: true,
        runtimeChannelsPassed: true,
        rigType: "avian",
        skins,
        bones,
        sourcePreviewSilhouettePassed: true,
        restGeometryPassed: true,
        restGeometry,
        skinning,
        channels: manifest.generation.rigging.channels,
        curatorReview: { required: false, reasons: [] },
      };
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
    if (riggedModel && manifest.generation.rigging && riggedValidation) {
      const storedRigged = await context.storage.put(riggedModel, {
        namespace: "public",
        filename: "bird-rigged.glb",
        mediaType: "model/gltf-binary",
        kind: "seed_rigged_model",
      });
      assets.push({
        asset: {
          ...storedRigged,
          metadata: {
            seed: true,
            provider: manifest.generation.provider,
            operation: "animate_rig",
            rigging: manifest.generation.rigging,
            validation: riggedValidation,
          },
        },
        role: "rigged_model",
      });
    }
    const fingerprint = sha256(Buffer.from(manifestSource));
    const combinedValidation = riggedValidation
      ? { ...validation, rigging: riggedValidation }
      : validation;
    const importedCandidate =
      await context.repository.importApprovedSeedCandidate({
        manifest,
        fingerprint,
        validationReport: combinedValidation as unknown as Record<
          string,
          unknown
        >,
        assets,
      });
    if (
      !importedCandidate.alreadyPublished ||
      importedCandidate.catalogNeedsRefresh
    ) {
      await context.repository.publishCandidate(
        importedCandidate.candidateId,
        { actor: "seed-import" },
        importedCandidate.catalogNeedsRefresh
          ? "Initial verified AI bird seed enriched with validated avian rig"
          : "Initial verified AI bird seed",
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
  const hasRiggedModel = value.assets.riggedModel !== undefined;
  const hasRiggingMetadata = value.generation.rigging !== undefined;
  if (hasRiggedModel !== hasRiggingMetadata) {
    throw new Error(
      "Initial bird riggedModel and generation.rigging must be provided together.",
    );
  }
  if (value.assets.riggedModel && value.generation.rigging) {
    const riggedAsset = value.assets.riggedModel;
    const rigging = value.generation.rigging;
    if (
      !riggedAsset.path ||
      (riggedAsset.sha256 !== undefined &&
        !/^[a-f0-9]{64}$/.test(riggedAsset.sha256)) ||
      !isUuid(rigging.providerTaskId) ||
      !isUuid(rigging.rigCheckTaskId) ||
      rigging.modelVersion !== "v2.5-20260210" ||
      rigging.rigType !== "avian" ||
      !Number.isInteger(rigging.skinCount) ||
      rigging.skinCount < 1 ||
      !Number.isInteger(rigging.boneCount) ||
      rigging.boneCount < 1 ||
      !Array.isArray(rigging.capabilities) ||
      rigging.capabilities.length === 0 ||
      new Set(rigging.capabilities).size !== rigging.capabilities.length ||
      rigging.capabilities.some(
        (capability) => !["perch", "hop", "flight"].includes(capability),
      ) ||
      !Number.isFinite(rigging.restYaw) ||
      !Number.isFinite(rigging.perchAnchor) ||
      rigging.perchAnchor < -0.5 ||
      rigging.perchAnchor > 1 ||
      !Array.isArray(rigging.perchOffset) ||
      rigging.perchOffset.length !== 3 ||
      rigging.perchOffset.some(
        (value) => !Number.isFinite(value) || Math.abs(value) > 1,
      ) ||
      !Number.isFinite(rigging.gripRadius) ||
      rigging.gripRadius < 0.03 ||
      rigging.gripRadius > 0.15 ||
      !isRigChannelMap(rigging.channels, rigging.boneCount)
    ) {
      throw new Error("Initial bird rigging metadata is invalid.");
    }
  }
  return value as InitialBirdSeedManifest;
}

function isRigChannelMap(value: unknown, boneCount: number): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const channels = value as Record<string, unknown>;
  const names = ["head", "spine", "leftLimb", "rightLimb"].flatMap((key) => {
    const channel = channels[key];
    return Array.isArray(channel) ? channel : [null];
  });
  return (
    names.every((name) => typeof name === "string" && name.length > 0) &&
    new Set(names).size === names.length &&
    names.length <= boneCount &&
    Array.isArray(channels.head) &&
    Array.isArray(channels.spine) &&
    Array.isArray(channels.leftLimb) &&
    Array.isArray(channels.rightLimb) &&
    channels.spine.length > 0
  );
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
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

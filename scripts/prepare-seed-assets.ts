import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import {
  GltfTransformOptimizer,
  validateBirdAsset,
  type AssetValidationReport,
} from "@canopy/asset-pipeline";

type SeedDefinition = {
  candidateId: string;
  slug: string;
  commonName: string;
  scientificName: string;
  description: string;
  conservationStatus: string;
  habitat: string;
  region: string;
  featured: boolean;
  personality: "calm" | "curious" | "lively";
  scale: number;
  decision: "accepted" | "rejected";
  reviewNote: string;
};

type PublicAsset = {
  url: string;
  sha256: string;
  bytes: number;
  mediaType: string;
};

const root = process.cwd();
const bootstrapRoot = path.join(root, "data", "bootstrap");
const seedRoot = path.join(root, "seed-assets");
const publicRoot = path.join(root, "public", "birds");
const preparedAt = "2026-07-20T04:00:00.000Z";

const definitions: readonly SeedDefinition[] = [
  {
    candidateId: "gouldian-finch-a",
    slug: "gouldian-finch",
    commonName: "Gouldian Finch",
    scientificName: "Erythrura gouldiae",
    description:
      "A jewel-bright Australian grass finch with a compact silhouette and a softly inquisitive stance.",
    conservationStatus: "Least Concern",
    habitat: "Tropical savanna woodland near permanent water",
    region: "Northern Australia",
    featured: false,
    personality: "curious",
    scale: 0.76,
    decision: "rejected",
    reviewNote:
      "Technically valid, but the first color treatment is less anatomically faithful than candidate B.",
  },
  {
    candidateId: "gouldian-finch-b",
    slug: "gouldian-finch",
    commonName: "Gouldian Finch",
    scientificName: "Erythrura gouldiae",
    description:
      "A jewel-bright Australian grass finch with a compact silhouette and a softly inquisitive stance.",
    conservationStatus: "Least Concern",
    habitat: "Tropical savanna woodland near permanent water",
    region: "Northern Australia",
    featured: false,
    personality: "curious",
    scale: 0.76,
    decision: "accepted",
    reviewNote:
      "Selected for its clean folded wings, readable feet, balanced volume, and species-specific red, violet, gold, and green plumage.",
  },
  {
    candidateId: "lilac-breasted-roller-a",
    slug: "lilac-breasted-roller",
    commonName: "Lilac-breasted Roller",
    scientificName: "Coracias caudatus",
    description:
      "A vivid roller with a lilac breast, turquoise belly, and the poised profile of an exposed-perch hunter.",
    conservationStatus: "Least Concern",
    habitat: "Open savanna and lightly wooded grassland",
    region: "Eastern and southern Africa",
    featured: false,
    personality: "calm",
    scale: 1,
    decision: "rejected",
    reviewNote:
      "The model is structurally valid, but the feet sit too high against the belly for a convincing perch silhouette.",
  },
  {
    candidateId: "lilac-breasted-roller-b",
    slug: "lilac-breasted-roller",
    commonName: "Lilac-breasted Roller",
    scientificName: "Coracias caudatus",
    description:
      "A vivid roller with a lilac breast, turquoise belly, and the poised profile of an exposed-perch hunter.",
    conservationStatus: "Least Concern",
    habitat: "Open savanna and lightly wooded grassland",
    region: "Eastern and southern Africa",
    featured: true,
    personality: "calm",
    scale: 1,
    decision: "accepted",
    reviewNote:
      "Selected for its strong side silhouette, complete toes, long tail, folded wings, and coherent lilac-to-turquoise plumage.",
  },
  {
    candidateId: "keel-billed-toucan-a",
    slug: "keel-billed-toucan",
    commonName: "Keel-billed Toucan",
    scientificName: "Ramphastos sulfuratus",
    description:
      "A sociable canopy toucan with a rainbow bill, yellow bib, and an unmistakably bold tropical profile.",
    conservationStatus: "Least Concern",
    habitat: "Lowland tropical forest and forest edge",
    region: "Central America and northern South America",
    featured: false,
    personality: "lively",
    scale: 1.22,
    decision: "accepted",
    reviewNote:
      "Selected for its clean upright stance, separated feet, compact folded wings, and especially readable keel-bill silhouette.",
  },
  {
    candidateId: "keel-billed-toucan-b",
    slug: "keel-billed-toucan",
    commonName: "Keel-billed Toucan",
    scientificName: "Ramphastos sulfuratus",
    description:
      "A sociable canopy toucan with a rainbow bill, yellow bib, and an unmistakably bold tropical profile.",
    conservationStatus: "Least Concern",
    habitat: "Lowland tropical forest and forest edge",
    region: "Central America and northern South America",
    featured: false,
    personality: "lively",
    scale: 1.22,
    decision: "rejected",
    reviewNote:
      "The candidate passed structural checks, but its feet are tucked against the body and read less naturally than candidate A.",
  },
] as const;

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function emitPublic(
  data: Uint8Array,
  filename: string,
  mediaType: string,
): Promise<PublicAsset> {
  const sha256 = createHash("sha256").update(data).digest("hex");
  const directory = path.join(publicRoot, sha256);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, filename), data);
  return {
    url: `/birds/${sha256}/${filename}`,
    sha256,
    bytes: data.byteLength,
    mediaType,
  };
}

async function copyCandidateEvidence(
  definition: SeedDefinition,
  report: AssetValidationReport,
): Promise<void> {
  const source = path.join(bootstrapRoot, definition.candidateId);
  const destination = path.join(
    seedRoot,
    definition.decision === "accepted" ? "initial" : "quarantine",
    definition.decision === "accepted"
      ? definition.slug
      : definition.candidateId,
  );
  await mkdir(destination, { recursive: true });
  for (const filename of [
    "model.raw.glb",
    "preview.webp",
    "reference.png",
    "front.png",
    "left.png",
    "back.png",
    "right.png",
    "provenance.json",
  ]) {
    await copyFile(
      path.join(source, filename),
      path.join(destination, filename),
    );
  }
  await writeJson(path.join(destination, "validation.json"), report);
  await writeJson(path.join(destination, "review.json"), {
    decision: definition.decision,
    reviewedAt: preparedAt,
    reviewer: "Canopy Slice bootstrap curator",
    note: definition.reviewNote,
  });
}

async function prepare(): Promise<void> {
  const optimizer = new GltfTransformOptimizer();
  const catalogBirds: unknown[] = [];
  const runState = JSON.parse(
    await readFile(path.join(bootstrapRoot, "state.json"), "utf8"),
  ) as Record<string, unknown>;
  let actualCredits = 0;

  for (const definition of definitions) {
    const source = path.join(bootstrapRoot, definition.candidateId);
    const [model, preview, reference, provenanceSource] = await Promise.all([
      readFile(path.join(source, "model.raw.glb")),
      readFile(path.join(source, "preview.webp")),
      readFile(path.join(source, "reference.png")),
      readFile(path.join(source, "provenance.json"), "utf8"),
    ]);
    const provenance = JSON.parse(provenanceSource) as {
      generatedAt: string;
      provider: string;
      providerModelVersion: string;
      prompt: string;
      negativePrompt: string;
      modelSeed: number;
      consumedCredits: number;
      taskIds: Record<string, string>;
    };
    actualCredits += provenance.consumedCredits;
    const report = await validateBirdAsset(model, preview);
    await copyCandidateEvidence(definition, report);

    if (definition.decision !== "accepted") {
      process.stdout.write(
        `${definition.candidateId}: quarantined (${report.technicalPassed ? "technical pass" : "technical fail"}).\n`,
      );
      continue;
    }
    if (!report.technicalPassed || !report.silhouettePassed) {
      throw new Error(
        `Accepted candidate ${definition.candidateId} did not pass every validation gate.`,
      );
    }

    const optimized = await optimizer.optimize(model);
    if (optimized.length !== 3) {
      throw new Error(`${definition.candidateId} did not produce three LODs.`);
    }
    const lods = [];
    const manifestLods: Array<{
      level: 0 | 1 | 2;
      path: string;
      triangles: number;
      sha256: string;
    }> = [];
    const seedDirectory = path.join(seedRoot, "initial", definition.slug);
    for (const lod of optimized) {
      const optimizedReport = await validateBirdAsset(lod.data, preview, {
        maxModelBytes: 32 * 1024 * 1024,
        minTriangles: lod.level === 2 ? 300 : 750,
        maxTriangles: 12_000,
        maxMaterials: 16,
        maxTextures: 16,
        maxTextureDimension: 4_096,
        maxNodes: 256,
        maxMeshes: 64,
        maxPrimitives: 128,
        maxValidationMs: 20_000,
      });
      if (!optimizedReport.technicalPassed) {
        throw new Error(
          `${definition.candidateId} LOD ${lod.level} failed optimized validation.`,
        );
      }
      const asset = await emitPublic(
        lod.data,
        `${definition.slug}-lod${lod.level}.glb`,
        "model/gltf-binary",
      );
      lods.push({ ...asset, level: lod.level, triangles: lod.triangles });
      const seedFilename = `bird-lod${lod.level}.glb`;
      await writeFile(path.join(seedDirectory, seedFilename), lod.data);
      manifestLods.push({
        level: lod.level,
        path: seedFilename,
        triangles: lod.triangles,
        sha256: asset.sha256,
      });
      await writeJson(
        path.join(
          seedRoot,
          "initial",
          definition.slug,
          `lod${lod.level}.validation.json`,
        ),
        optimizedReport,
      );
    }

    const previewAsset = await emitPublic(
      preview,
      `${definition.slug}-preview.webp`,
      "image/webp",
    );
    const referenceAsset = await emitPublic(
      reference,
      `${definition.slug}-reference.png`,
      "image/png",
    );
    await writeJson(path.join(seedDirectory, "manifest.json"), {
      schemaVersion: 1,
      species: {
        speciesCode: definition.slug,
        slug: definition.slug,
        commonName: definition.commonName,
        scientificName: definition.scientificName,
        habitat: definition.habitat,
        description: definition.description,
        conservationStatus: definition.conservationStatus,
        promptHints: [definition.commonName, definition.habitat],
        personality: definition.personality,
        displayScale: definition.scale,
      },
      generation: {
        provider: provenance.provider,
        modelVersion: provenance.providerModelVersion,
        providerTaskIds: Object.values(provenance.taskIds),
        prompt: provenance.prompt,
        promptSummary: `${definition.commonName}, folded-wing perched natural-history reference`,
        negativePrompt: provenance.negativePrompt,
        seed: provenance.modelSeed,
        generatedAt: provenance.generatedAt,
        consumedCredits: provenance.consumedCredits,
      },
      assets: {
        rawModel: "model.raw.glb",
        preview: "preview.webp",
        reference: "reference.png",
        modelLods: manifestLods,
      },
    });
    if (definition.candidateId !== definition.slug) {
      await rm(path.join(seedRoot, "initial", definition.candidateId), {
        recursive: true,
        force: true,
      });
    }
    catalogBirds.push({
      id: `seed-${definition.slug}`,
      slug: definition.slug,
      commonName: definition.commonName,
      scientificName: definition.scientificName,
      description: definition.description,
      conservationStatus: definition.conservationStatus,
      habitat: definition.habitat,
      region: definition.region,
      generatedAt: provenance.generatedAt,
      publishedAt: preparedAt,
      status: "published",
      featured: definition.featured,
      provenance: {
        provider: provenance.provider,
        modelVersion: provenance.providerModelVersion,
        promptSummary: `${definition.commonName}, folded-wing perched natural-history reference`,
        generatedAt: provenance.generatedAt,
      },
      assets: {
        model: lods[0],
        lods,
        preview: previewAsset,
        reference: referenceAsset,
      },
      animation: {
        personality: definition.personality,
        scale: definition.scale,
      },
    });
    process.stdout.write(
      `${definition.candidateId}: accepted and optimized (${lods.map((lod) => lod.triangles).join("/")} triangles).\n`,
    );
  }

  const catalogBody = { generatedAt: preparedAt, birds: catalogBirds };
  const versionHash = createHash("sha256")
    .update(JSON.stringify(catalogBody))
    .digest("hex");
  await writeJson(path.join(publicRoot, "catalog.json"), {
    version: `seed-${versionHash.slice(0, 12)}`,
    ...catalogBody,
  });
  await writeJson(path.join(seedRoot, "bootstrap-run.json"), {
    ...runState,
    completedAt: preparedAt,
    actualCredits,
    actualCostUsdAtOneCentPerCredit: Number((actualCredits / 100).toFixed(2)),
    decisions: Object.fromEntries(
      definitions.map((definition) => [
        definition.candidateId,
        {
          decision: definition.decision,
          reviewNote: definition.reviewNote,
        },
      ]),
    ),
  });
  process.stdout.write(
    `Seed catalog prepared with ${catalogBirds.length} accepted birds; ${actualCredits} credits recorded.\n`,
  );
}

prepare().catch((error) => {
  process.stderr.write(
    `Seed preparation failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});

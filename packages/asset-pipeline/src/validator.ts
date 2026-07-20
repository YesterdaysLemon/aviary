import { createRequire } from "node:module";
import type { ValidationGate } from "@canopy/contracts";
import { inspectGlb, type GlbInspection } from "./glb-inspector.js";
import { inspectSilhouette, type SilhouetteReport } from "./silhouette.js";

type KhronosValidationReport = {
  issues?: {
    numErrors?: number;
    numWarnings?: number;
    numInfos?: number;
    truncated?: boolean;
  };
};

const { validateBytes } = createRequire(import.meta.url)("gltf-validator") as {
  validateBytes(
    data: Uint8Array,
    options?: {
      uri?: string;
      maxIssues?: number;
      externalResourceFunction?: (uri: string) => Promise<Uint8Array>;
    },
  ): Promise<KhronosValidationReport>;
};

export type AssetPolicy = {
  maxModelBytes: number;
  minTriangles: number;
  maxTriangles: number;
  maxMaterials: number;
  maxTextures: number;
  maxTextureDimension: number;
  maxNodes: number;
  maxMeshes: number;
  maxPrimitives: number;
  maxValidationMs: number;
};

export const DEFAULT_ASSET_POLICY: AssetPolicy = {
  maxModelBytes: 32 * 1024 * 1024,
  minTriangles: 1_500,
  maxTriangles: 12_000,
  maxMaterials: 16,
  maxTextures: 16,
  maxTextureDimension: 4_096,
  maxNodes: 256,
  maxMeshes: 64,
  maxPrimitives: 128,
  maxValidationMs: 20_000,
};

export type AssetValidationReport = {
  technicalPassed: boolean;
  silhouettePassed: boolean;
  score: number;
  inspection?: GlbInspection;
  silhouette?: SilhouetteReport;
  validator: {
    errors: number;
    warnings: number;
    infos: number;
    truncated: boolean;
  };
  durationMs: number;
  gates: ValidationGate[];
};

export async function validateBirdAsset(
  model: Uint8Array,
  preview: Uint8Array | undefined,
  policy: AssetPolicy = DEFAULT_ASSET_POLICY,
): Promise<AssetValidationReport> {
  const started = performance.now();
  const gates: ValidationGate[] = [];
  let inspection: GlbInspection | undefined;
  let validator = { errors: 1, warnings: 0, infos: 0, truncated: false };

  gates.push(
    limitGate(
      "model-bytes",
      model.byteLength <= policy.maxModelBytes,
      model.byteLength,
      policy.maxModelBytes,
    ),
  );
  if (model.byteLength <= policy.maxModelBytes) {
    try {
      inspection = inspectGlb(model);
      gates.push(
        minimumGate(
          "triangle-count-min",
          inspection.triangles >= policy.minTriangles,
          inspection.triangles,
          policy.minTriangles,
        ),
        limitGate(
          "triangle-count-max",
          inspection.triangles <= policy.maxTriangles,
          inspection.triangles,
          policy.maxTriangles,
        ),
        limitGate(
          "material-count",
          inspection.materials <= policy.maxMaterials,
          inspection.materials,
          policy.maxMaterials,
        ),
        limitGate(
          "texture-count",
          inspection.textures <= policy.maxTextures,
          inspection.textures,
          policy.maxTextures,
        ),
        limitGate(
          "node-count",
          inspection.nodes <= policy.maxNodes,
          inspection.nodes,
          policy.maxNodes,
        ),
        limitGate(
          "mesh-count",
          inspection.meshes <= policy.maxMeshes,
          inspection.meshes,
          policy.maxMeshes,
        ),
        limitGate(
          "primitive-count",
          inspection.primitives <= policy.maxPrimitives,
          inspection.primitives,
          policy.maxPrimitives,
        ),
        {
          name: "self-contained-glb",
          passed: inspection.externalUris.length === 0,
          measured: inspection.externalUris.length,
          limit: 0,
          message: inspection.externalUris.length
            ? "External resource URIs are not permitted."
            : undefined,
        },
      );
      if (inspection.maxTextureDimension !== undefined) {
        gates.push(
          limitGate(
            "texture-dimension",
            inspection.maxTextureDimension <= policy.maxTextureDimension,
            inspection.maxTextureDimension,
            policy.maxTextureDimension,
          ),
        );
      }
      if (inspection.bounds) {
        const nonZero = inspection.bounds.size.filter((value) => value > 1e-8);
        const aspect = nonZero.length
          ? Math.max(...nonZero) / Math.min(...nonZero)
          : Number.POSITIVE_INFINITY;
        gates.push(
          limitGate(
            "geometry-aspect-ratio",
            aspect <= 20,
            Number(aspect.toFixed(3)),
            20,
          ),
        );
      }

      const result = await validateBytes(new Uint8Array(model), {
        uri: "quarantine.glb",
        maxIssues: 200,
        externalResourceFunction: async () => {
          throw new Error("External resources are disabled in quarantine.");
        },
      });
      validator = {
        errors: Number(result.issues?.numErrors ?? 0),
        warnings: Number(result.issues?.numWarnings ?? 0),
        infos: Number(result.issues?.numInfos ?? 0),
        truncated: Boolean(result.issues?.truncated),
      };
      gates.push({
        name: "khronos-validator",
        passed: validator.errors === 0 && !validator.truncated,
        measured: validator.errors,
        limit: 0,
        message: validator.truncated
          ? "Validator issue list was truncated."
          : undefined,
      });
    } catch (error) {
      gates.push({
        name: "glb-structure",
        passed: false,
        message:
          error instanceof Error ? error.message : "GLB inspection failed.",
      });
    }
  }

  let silhouette: SilhouetteReport | undefined;
  if (preview && preview.byteLength <= 8 * 1024 * 1024) {
    try {
      silhouette = await inspectSilhouette(preview);
      gates.push(...silhouette.gates);
    } catch (error) {
      gates.push({
        name: "silhouette-readable",
        passed: false,
        message:
          error instanceof Error
            ? error.message
            : "Preview image could not be inspected.",
      });
    }
  } else {
    gates.push({
      name: "silhouette-preview-present",
      passed: false,
      measured: preview?.byteLength ?? 0,
      limit: 8 * 1024 * 1024,
      message: preview
        ? "Preview exceeds the size limit."
        : "A rendered preview is required.",
    });
  }

  const durationMs = Math.round(performance.now() - started);
  gates.push(
    limitGate(
      "validation-duration",
      durationMs <= policy.maxValidationMs,
      durationMs,
      policy.maxValidationMs,
    ),
  );
  const silhouetteGateNames = new Set(
    silhouette?.gates.map((gate) => gate.name) ?? [
      "silhouette-preview-present",
    ],
  );
  const technicalPassed = gates
    .filter(
      (gate) =>
        !silhouetteGateNames.has(gate.name) &&
        !gate.name.startsWith("silhouette-"),
    )
    .every((gate) => gate.passed);
  const silhouettePassed = silhouette?.passed === true;
  const technicalRatio =
    gates
      .filter((gate) => !gate.name.startsWith("silhouette-"))
      .filter((gate) => gate.passed).length /
    Math.max(
      1,
      gates.filter((gate) => !gate.name.startsWith("silhouette-")).length,
    );
  const score = Number(
    (technicalRatio * 0.7 + (silhouette?.score ?? 0) * 0.3).toFixed(4),
  );
  return {
    technicalPassed,
    silhouettePassed,
    score,
    inspection,
    silhouette,
    validator,
    durationMs,
    gates,
  };
}

function limitGate(
  name: string,
  passed: boolean,
  measured: number,
  limit: number,
): ValidationGate {
  return { name, passed, measured, limit };
}

function minimumGate(
  name: string,
  passed: boolean,
  measured: number,
  limit: number,
): ValidationGate {
  return {
    name,
    passed,
    measured,
    limit,
    message: passed ? undefined : `Expected at least ${limit}.`,
  };
}

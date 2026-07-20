import {
  DEFAULT_ASSET_POLICY,
  type AssetPolicy,
  type AssetValidationReport,
  type OptimizedLod,
} from "@canopy/asset-pipeline";
import { validateInIsolation } from "./asset-isolation.js";

export type DerivedLodValidation = {
  passed: boolean;
  monotonicTriangles: boolean;
  reports: Array<{
    level: 0 | 1 | 2;
    report: AssetValidationReport;
  }>;
};

type ValidateFunction = (
  model: Uint8Array,
  preview: Uint8Array,
  timeoutMs: number,
  policy: AssetPolicy,
) => Promise<AssetValidationReport>;

export async function validateDerivedLods(
  lods: OptimizedLod[],
  preview: Uint8Array,
  timeoutMs: number,
  validate: ValidateFunction = validateInIsolation,
): Promise<DerivedLodValidation> {
  const ordered = [...lods].sort((left, right) => left.level - right.level);
  if (
    ordered.length !== 3 ||
    ordered.some((lod, index) => lod.level !== index)
  ) {
    throw new Error("Optimizer must emit exactly LOD 0, 1, and 2.");
  }
  const minimumTriangles = [1_500, 700, 300] as const;
  const reports: DerivedLodValidation["reports"] = [];
  for (const lod of ordered) {
    const report = await validate(lod.data, preview, timeoutMs, {
      ...DEFAULT_ASSET_POLICY,
      minTriangles: minimumTriangles[lod.level],
      maxTriangles: DEFAULT_ASSET_POLICY.maxTriangles,
      maxValidationMs: timeoutMs,
    });
    reports.push({ level: lod.level, report });
  }
  const monotonicTriangles =
    ordered[0]!.triangles >= ordered[1]!.triangles &&
    ordered[1]!.triangles >= ordered[2]!.triangles;
  return {
    passed:
      monotonicTriangles &&
      reports.every(
        (entry) =>
          entry.report.technicalPassed && entry.report.silhouettePassed,
      ),
    monotonicTriangles,
    reports,
  };
}

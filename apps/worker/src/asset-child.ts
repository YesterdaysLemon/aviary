import { parentPort, workerData } from "node:worker_threads";
import {
  GltfTransformOptimizer,
  preparePublicImage,
  validateBirdAsset,
  type AssetPolicy,
  type AssetValidationReport,
} from "@canopy/asset-pipeline";

type Request =
  | {
      action: "validate";
      model: Uint8Array;
      preview: Uint8Array;
      policy?: AssetPolicy;
    }
  | { action: "optimize"; model: Uint8Array }
  | { action: "image"; image: Uint8Array; maximumDimension: number };

type Response =
  | { ok: true; action: "validate"; report: AssetValidationReport }
  | {
      ok: true;
      action: "optimize";
      lods: Array<{ level: 0 | 1 | 2; data: Uint8Array; triangles: number }>;
    }
  | { ok: true; action: "image"; image: Uint8Array }
  | { ok: false; message: string };

if (!parentPort) throw new Error("Asset child must run in a worker thread.");

void execute(workerData as Request)
  .then((response) => parentPort!.postMessage(response))
  .catch((error) =>
    parentPort!.postMessage({
      ok: false,
      message:
        error instanceof Error
          ? error.message
          : "Isolated asset processing failed.",
    } satisfies Response),
  );

async function execute(request: Request): Promise<Response> {
  if (request.action === "validate") {
    return {
      ok: true,
      action: "validate",
      report: await validateBirdAsset(
        request.model,
        request.preview,
        request.policy,
      ),
    };
  }
  if (request.action === "optimize") {
    const optimizer = new GltfTransformOptimizer();
    const lods = await optimizer.optimize(request.model);
    return {
      ok: true,
      action: "optimize",
      lods: lods.map((lod) => ({ ...lod, data: new Uint8Array(lod.data) })),
    };
  }
  return {
    ok: true,
    action: "image",
    image: new Uint8Array(
      await preparePublicImage(request.image, request.maximumDimension),
    ),
  };
}

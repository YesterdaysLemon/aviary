import { Worker } from "node:worker_threads";
import type {
  AssetPolicy,
  AssetValidationReport,
  OptimizedLod,
} from "@canopy/asset-pipeline";

type ChildResponse =
  | { ok: true; action: "validate"; report: AssetValidationReport }
  | {
      ok: true;
      action: "optimize";
      lods: Array<{ level: 0 | 1 | 2; data: Uint8Array; triangles: number }>;
    }
  | { ok: true; action: "image"; image: Uint8Array }
  | { ok: false; message: string };

export async function validateInIsolation(
  model: Uint8Array,
  preview: Uint8Array,
  timeoutMs: number,
  policy?: AssetPolicy,
): Promise<AssetValidationReport> {
  const response = await runChild(
    { action: "validate", model, preview, policy },
    timeoutMs,
  );
  if (!response.ok) throw new Error(response.message);
  if (response.action !== "validate")
    throw new Error("Asset child returned the wrong operation.");
  return response.report;
}

export async function optimizeInIsolation(
  model: Uint8Array,
  timeoutMs: number,
): Promise<OptimizedLod[]> {
  const response = await runChild({ action: "optimize", model }, timeoutMs);
  if (!response.ok) throw new Error(response.message);
  if (response.action !== "optimize")
    throw new Error("Asset child returned the wrong operation.");
  return response.lods.map((lod) => ({ ...lod, data: Buffer.from(lod.data) }));
}

export async function prepareImageInIsolation(
  image: Uint8Array,
  maximumDimension: number,
  timeoutMs: number,
): Promise<Buffer> {
  const response = await runChild(
    { action: "image", image, maximumDimension },
    timeoutMs,
  );
  if (!response.ok) throw new Error(response.message);
  if (response.action !== "image")
    throw new Error("Asset child returned the wrong operation.");
  return Buffer.from(response.image);
}

async function runChild(
  workerData: unknown,
  timeoutMs: number,
): Promise<ChildResponse> {
  const childExtension = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
  const childUrl = new URL(`./asset-child${childExtension}`, import.meta.url);
  const worker = new Worker(childUrl, {
    workerData,
    resourceLimits: {
      maxOldGenerationSizeMb: 512,
      maxYoungGenerationSizeMb: 128,
      stackSizeMb: 8,
    },
  });
  return new Promise<ChildResponse>((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      void worker.terminate();
      reject(
        new Error(
          `Isolated asset processing exceeded its ${timeoutMs}ms deadline.`,
        ),
      );
    }, timeoutMs);
    worker.once("message", (message: ChildResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      void worker.terminate();
      resolve(message);
    });
    worker.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      void worker.terminate();
      reject(error);
    });
    worker.once("exit", (code) => {
      if (settled || code === 0) return;
      settled = true;
      clearTimeout(timeout);
      reject(new Error(`Asset worker exited with code ${code}.`));
    });
  });
}

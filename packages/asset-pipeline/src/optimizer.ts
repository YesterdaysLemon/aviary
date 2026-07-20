import { NodeIO, type Document, type Scene } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import {
  dedup,
  getBounds,
  meshopt,
  prune,
  simplify,
  textureCompress,
  weld,
} from "@gltf-transform/functions";
import {
  MeshoptDecoder,
  MeshoptEncoder,
  MeshoptSimplifier,
} from "meshoptimizer";
import sharp from "sharp";
import { inspectGlb } from "./glb-inspector.js";

export type OptimizedLod = {
  level: 0 | 1 | 2;
  data: Buffer;
  triangles: number;
};

export interface ModelOptimizer {
  optimize(source: Uint8Array): Promise<OptimizedLod[]>;
}

export class GltfTransformOptimizer implements ModelOptimizer {
  private readonly io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      "meshopt.decoder": MeshoptDecoder,
      "meshopt.encoder": MeshoptEncoder,
    });

  async optimize(source: Uint8Array): Promise<OptimizedLod[]> {
    await Promise.all([
      MeshoptEncoder.ready,
      MeshoptDecoder.ready,
      MeshoptSimplifier.ready,
    ]);
    const configurations = [
      { level: 0 as const, ratio: 1, textureSize: 2_048 },
      { level: 1 as const, ratio: 0.55, textureSize: 1_024 },
      { level: 2 as const, ratio: 0.28, textureSize: 512 },
    ];
    const output: OptimizedLod[] = [];
    for (const configuration of configurations) {
      const document = await this.io.readBinary(new Uint8Array(source));
      await document.transform(dedup(), prune(), weld());
      normalizeDocument(document);
      if (configuration.ratio < 1) {
        await document.transform(
          simplify({
            simplifier: MeshoptSimplifier,
            ratio: configuration.ratio,
            error: configuration.level === 1 ? 0.005 : 0.012,
          }),
        );
      }
      await document.transform(
        textureCompress({
          encoder: sharp,
          targetFormat: "webp",
          resize: [configuration.textureSize, configuration.textureSize],
        }),
        prune(),
        meshopt({ encoder: MeshoptEncoder, level: "medium" }),
      );
      const data = Buffer.from(await this.io.writeBinary(document));
      output.push({
        level: configuration.level,
        data,
        triangles: inspectGlb(data).triangles,
      });
    }
    return output;
  }
}

function normalizeDocument(document: Document): void {
  const scenes = document.getRoot().listScenes();
  scenes.forEach((scene, index) => normalizeScene(document, scene, index));
}

function normalizeScene(document: Document, scene: Scene, index: number): void {
  const { min, max } = getBounds(scene);
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const longest = Math.max(...size);
  if (!Number.isFinite(longest) || longest <= 1e-8)
    throw new Error("Model has unusable geometry bounds.");
  const scale = 1 / longest;
  const centerX = (min[0] + max[0]) / 2;
  const centerZ = (min[2] + max[2]) / 2;
  const wrapper = document
    .createNode(`Canopy normalized root ${index}`)
    .setScale([scale, scale, scale])
    .setTranslation([-centerX * scale, -min[1] * scale, -centerZ * scale]);
  for (const child of [...scene.listChildren()]) wrapper.addChild(child);
  scene.addChild(wrapper);
}

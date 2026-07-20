import sharp from "sharp";
import type { ValidationGate } from "@canopy/contracts";

export type SilhouetteReport = {
  passed: boolean;
  score: number;
  coverage: number;
  boundingBoxFill: number;
  largestComponentRatio: number;
  touchesEdge: boolean;
  gates: ValidationGate[];
};

export async function inspectSilhouette(
  image: Uint8Array,
): Promise<SilhouetteReport> {
  const { data, info } = await sharp(image, {
    failOn: "error",
    limitInputPixels: 20_000_000,
  })
    .rotate()
    .resize(256, 256, {
      fit: "contain",
      background: { r: 255, g: 255, b: 255, alpha: 0 },
    })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const background = cornerAverage(
    data,
    info.width,
    info.height,
    info.channels,
  );
  const transparentBackground = background[3] < 48;
  const mask = new Uint8Array(info.width * info.height);
  let foreground = 0;
  let minX = info.width;
  let minY = info.height;
  let maxX = -1;
  let maxY = -1;
  let edgePixels = 0;

  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const pixel = (y * info.width + x) * info.channels;
      const alpha = data[pixel + 3]!;
      const distance = Math.sqrt(
        (data[pixel]! - background[0]) ** 2 +
          (data[pixel + 1]! - background[1]) ** 2 +
          (data[pixel + 2]! - background[2]) ** 2,
      );
      const isForeground = transparentBackground
        ? alpha >= 64
        : alpha >= 64 && distance >= 42;
      if (!isForeground) continue;
      const index = y * info.width + x;
      mask[index] = 1;
      foreground += 1;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      if (x <= 1 || y <= 1 || x >= info.width - 2 || y >= info.height - 2)
        edgePixels += 1;
    }
  }

  const pixels = info.width * info.height;
  const coverage = foreground / pixels;
  const width = foreground ? maxX - minX + 1 : 0;
  const height = foreground ? maxY - minY + 1 : 0;
  const boundingBoxFill = (width * height) / pixels;
  const largestComponentRatio = foreground
    ? largestComponent(mask, info.width, info.height) / foreground
    : 0;
  const touchesEdge = edgePixels > Math.max(6, foreground * 0.002);
  const gates: ValidationGate[] = [
    metricGate("silhouette-coverage-min", coverage >= 0.06, coverage, 0.06),
    metricGate("silhouette-coverage-max", coverage <= 0.82, coverage, 0.82),
    metricGate(
      "silhouette-bounds",
      boundingBoxFill >= 0.12,
      boundingBoxFill,
      0.12,
    ),
    metricGate(
      "silhouette-cohesion",
      largestComponentRatio >= 0.68,
      largestComponentRatio,
      0.68,
    ),
    {
      name: "silhouette-not-cropped",
      passed: !touchesEdge,
      measured: touchesEdge,
      limit: false,
      message: touchesEdge
        ? "The subject appears to touch the preview edge."
        : undefined,
    },
  ];
  const passed = gates.every((gate) => gate.passed);
  const score = clamp01(
    0.25 * normalizedRange(coverage, 0.06, 0.5) +
      0.2 * normalizedRange(boundingBoxFill, 0.12, 0.7) +
      0.45 * largestComponentRatio +
      0.1 * (touchesEdge ? 0 : 1),
  );
  return {
    passed,
    score,
    coverage,
    boundingBoxFill,
    largestComponentRatio,
    touchesEdge,
    gates,
  };
}

export async function preparePublicImage(
  image: Uint8Array,
  maximumDimension = 1_280,
): Promise<Buffer> {
  return sharp(image, { failOn: "error", limitInputPixels: 20_000_000 })
    .rotate()
    .resize(maximumDimension, maximumDimension, {
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp({ quality: 82, effort: 5, smartSubsample: true })
    .toBuffer();
}

function cornerAverage(
  data: Buffer,
  width: number,
  height: number,
  channels: number,
): [number, number, number, number] {
  const sum = [0, 0, 0, 0];
  let samples = 0;
  const area = 8;
  for (const originY of [0, height - area]) {
    for (const originX of [0, width - area]) {
      for (let y = originY; y < originY + area; y += 1) {
        for (let x = originX; x < originX + area; x += 1) {
          const pixel = (y * width + x) * channels;
          for (let channel = 0; channel < 4; channel += 1)
            sum[channel] += data[pixel + channel] ?? 255;
          samples += 1;
        }
      }
    }
  }
  return sum.map((value) => value / samples) as [
    number,
    number,
    number,
    number,
  ];
}

function largestComponent(
  mask: Uint8Array,
  width: number,
  height: number,
): number {
  const seen = new Uint8Array(mask.length);
  let maximum = 0;
  const queue = new Int32Array(mask.length);
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    while (head < tail) {
      const index = queue[head++]!;
      const x = index % width;
      const y = Math.floor(index / width);
      const neighbors = [
        x > 0 ? index - 1 : -1,
        x + 1 < width ? index + 1 : -1,
        y > 0 ? index - width : -1,
        y + 1 < height ? index + width : -1,
      ];
      for (const neighbor of neighbors) {
        if (neighbor >= 0 && mask[neighbor] && !seen[neighbor]) {
          seen[neighbor] = 1;
          queue[tail++] = neighbor;
        }
      }
    }
    maximum = Math.max(maximum, tail);
  }
  return maximum;
}

function metricGate(
  name: string,
  passed: boolean,
  measured: number,
  limit: number,
): ValidationGate {
  return { name, passed, measured: Number(measured.toFixed(4)), limit };
}

function normalizedRange(
  value: number,
  minimum: number,
  ideal: number,
): number {
  return clamp01((value - minimum) / (ideal - minimum));
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

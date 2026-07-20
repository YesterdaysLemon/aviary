import type { SpeciesRecord } from "@canopy/contracts";
import { stableHash } from "./species.js";

export type BirdPrompt = {
  prompt: string;
  promptSummary: string;
  negativePrompt: string;
  seed: number;
};

export function createBirdPrompt(
  species: SpeciesRecord,
  candidateOrdinal: number,
  runKey: string,
): BirdPrompt {
  const seed =
    stableHash(`${runKey}:${species.speciesCode}:${candidateOrdinal}`) &
    0x7fffffff;
  const details =
    species.promptHints.length > 0
      ? species.promptHints.join(", ")
      : species.commonName;
  const prompt =
    `Single ${species.commonName} (${species.scientificName}) bird, ${details}. ` +
    "Accurate natural proportions, complete body fully visible, folded wings, toes visibly curled as if gripping an invisible dowel about five percent of body height, no modeled support. " +
    "Left-facing three-quarter side profile with the beak pointing toward image left, clean pale studio background, centered subject, even soft light, " +
    "stylized natural-history museum figure with realistic feather color blocks, game-ready 3D reference.";

  return {
    prompt,
    promptSummary: `${species.commonName}, folded-wing perched natural-history figure`,
    negativePrompt:
      "spread wings, flying, extra wings, extra legs, missing feet, duplicate bird, scenery, branch, perch, stand, pedestal, cage, text, watermark, cropped body",
    seed,
  };
}

export function isoWeekKey(date: Date): string {
  const utc = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(
    ((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7,
  );
  return `${utc.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

import type { SpeciesRecord } from "@canopy/contracts";

export type CuratedSpecies = Omit<SpeciesRecord, "id" | "source"> & {
  queueRank: number;
  personality: "calm" | "curious" | "lively";
  scale: number;
};

export const CURATED_SPECIES: readonly CuratedSpecies[] = [
  {
    speciesCode: "amerob",
    slug: "american-robin",
    commonName: "American Robin",
    scientificName: "Turdus migratorius",
    family: "Turdidae",
    habitat: "Woodlands, gardens, and open lawns",
    regionCodes: ["US", "CA"],
    description:
      "A familiar thrush with a warm orange breast and an alert, ground-foraging posture.",
    conservationStatus: "Least Concern",
    promptHints: [
      "brick-orange breast",
      "charcoal back",
      "yellow bill",
      "subtle white eye ring",
    ],
    queueRank: 10,
    personality: "curious",
    scale: 0.95,
  },
  {
    speciesCode: "carchi",
    slug: "carolina-chickadee",
    commonName: "Carolina Chickadee",
    scientificName: "Poecile carolinensis",
    family: "Paridae",
    habitat: "Deciduous and mixed woodland",
    regionCodes: ["US"],
    description:
      "A tiny, energetic songbird wearing a crisp black cap and bib.",
    conservationStatus: "Least Concern",
    promptHints: [
      "black cap and bib",
      "white cheeks",
      "soft gray wings",
      "compact round body",
    ],
    queueRank: 20,
    personality: "lively",
    scale: 0.72,
  },
  {
    speciesCode: "wesblu",
    slug: "western-bluebird",
    commonName: "Western Bluebird",
    scientificName: "Sialia mexicana",
    family: "Turdidae",
    habitat: "Open conifer woodland and meadow edges",
    regionCodes: ["US-CA", "US-OR", "US-WA"],
    description:
      "A small blue thrush with a rusty chest, often seen watching from an exposed perch.",
    conservationStatus: "Least Concern",
    promptHints: [
      "cobalt blue head and wings",
      "rust-orange chest",
      "pale belly",
      "short dark bill",
    ],
    queueRank: 30,
    personality: "calm",
    scale: 0.83,
  },
  {
    speciesCode: "annhum",
    slug: "annas-hummingbird",
    commonName: "Anna's Hummingbird",
    scientificName: "Calypte anna",
    family: "Trochilidae",
    habitat: "Gardens, chaparral, and open woodland",
    regionCodes: ["US-CA", "US-OR", "US-WA"],
    description:
      "A jewel-like hummingbird whose rose-magenta crown flashes as it turns.",
    conservationStatus: "Least Concern",
    promptHints: [
      "iridescent rose crown",
      "emerald back",
      "gray breast",
      "long straight black bill",
    ],
    queueRank: 40,
    personality: "lively",
    scale: 0.55,
  },
  {
    speciesCode: "cedwax",
    slug: "cedar-waxwing",
    commonName: "Cedar Waxwing",
    scientificName: "Bombycilla cedrorum",
    family: "Bombycillidae",
    habitat: "Woodland edges and fruiting trees",
    regionCodes: ["US", "CA"],
    description:
      "A sleek, social songbird with a swept crest and wax-red wing tips.",
    conservationStatus: "Least Concern",
    promptHints: [
      "silky tan plumage",
      "black eye mask",
      "swept crest",
      "yellow tail tip",
    ],
    queueRank: 50,
    personality: "calm",
    scale: 0.82,
  },
  {
    speciesCode: "varthr",
    slug: "varied-thrush",
    commonName: "Varied Thrush",
    scientificName: "Ixoreus naevius",
    family: "Turdidae",
    habitat: "Moist Pacific Northwest forest",
    regionCodes: ["US-WA", "US-OR", "US-CA", "CA-BC"],
    description:
      "A secretive forest thrush patterned in deep slate and burnt orange.",
    conservationStatus: "Least Concern",
    promptHints: [
      "burnt-orange breast",
      "slate blue back",
      "dark breast band",
      "orange eyebrow",
    ],
    queueRank: 60,
    personality: "calm",
    scale: 0.96,
  },
  {
    speciesCode: "grnjay",
    slug: "green-jay",
    commonName: "Green Jay",
    scientificName: "Cyanocorax yncas",
    family: "Corvidae",
    habitat: "Tropical woodland and dense scrub",
    regionCodes: ["US-TX", "MX"],
    description:
      "A vivid corvid combining moss-green wings, a blue crown, and a dark face.",
    conservationStatus: "Least Concern",
    promptHints: [
      "moss-green body",
      "turquoise crown",
      "black face bib",
      "yellow-green tail",
    ],
    queueRank: 70,
    personality: "curious",
    scale: 1.08,
  },
  {
    speciesCode: "bkhgro",
    slug: "black-headed-grosbeak",
    commonName: "Black-headed Grosbeak",
    scientificName: "Pheucticus melanocephalus",
    family: "Cardinalidae",
    habitat: "Open deciduous woodland and stream corridors",
    regionCodes: ["US-W", "CA-W"],
    description: "A stout-billed songbird in orange, black, and white.",
    conservationStatus: "Least Concern",
    promptHints: [
      "black head",
      "cinnamon-orange breast",
      "white wing patches",
      "large pale conical bill",
    ],
    queueRank: 80,
    personality: "curious",
    scale: 0.91,
  },
  {
    speciesCode: "easblu",
    slug: "eastern-bluebird",
    commonName: "Eastern Bluebird",
    scientificName: "Sialia sialis",
    family: "Turdidae",
    habitat: "Open country with scattered trees",
    regionCodes: ["US-E", "CA-E"],
    description:
      "A bright blue-backed thrush with a warm russet breast and gentle stance.",
    conservationStatus: "Least Concern",
    promptHints: [
      "royal blue back",
      "russet chest",
      "white lower belly",
      "small straight bill",
    ],
    queueRank: 90,
    personality: "calm",
    scale: 0.82,
  },
  {
    speciesCode: "rubcro",
    slug: "ruby-crowned-kinglet",
    commonName: "Ruby-crowned Kinglet",
    scientificName: "Corthylio calendula",
    family: "Regulidae",
    habitat: "Coniferous forest and winter thickets",
    regionCodes: ["US", "CA"],
    description:
      "A minute olive songbird with a hidden ruby crown and restless energy.",
    conservationStatus: "Least Concern",
    promptHints: [
      "olive-gray plumage",
      "white eye ring",
      "two pale wing bars",
      "tiny ruby crown patch",
    ],
    queueRank: 100,
    personality: "lively",
    scale: 0.6,
  },
  {
    speciesCode: "norcar",
    slug: "northern-cardinal",
    commonName: "Northern Cardinal",
    scientificName: "Cardinalis cardinalis",
    family: "Cardinalidae",
    habitat: "Shrublands, gardens, and woodland edges",
    regionCodes: ["US", "CA-SE"],
    description:
      "An unmistakable crested songbird with rich red plumage and a coral bill.",
    conservationStatus: "Least Concern",
    promptHints: [
      "rich cardinal red",
      "black face mask",
      "high pointed crest",
      "coral conical bill",
    ],
    queueRank: 110,
    personality: "curious",
    scale: 0.9,
  },
  {
    speciesCode: "blujay",
    slug: "blue-jay",
    commonName: "Blue Jay",
    scientificName: "Cyanocitta cristata",
    family: "Corvidae",
    habitat: "Oak woodland, forest edge, and gardens",
    regionCodes: ["US-E", "CA-E"],
    description: "A bold crested corvid patterned in blue, white, and black.",
    conservationStatus: "Least Concern",
    promptHints: [
      "blue barred wings",
      "white face and belly",
      "black necklace",
      "blue crest",
    ],
    queueRank: 120,
    personality: "lively",
    scale: 1.12,
  },
] as const;

export function stableHash(value: string): number {
  let output = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    output ^= value.charCodeAt(index);
    output = Math.imul(output, 16777619);
  }
  return output >>> 0;
}

export function chooseDeterministically<T>(
  values: readonly T[],
  key: string,
): T {
  if (values.length === 0)
    throw new Error("Cannot choose from an empty collection.");
  return values[stableHash(key) % values.length]!;
}

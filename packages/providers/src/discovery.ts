export type RecentBirdObservation = {
  speciesCode: string;
  commonName: string;
  scientificName: string;
  observedAt: string;
  locationName: string;
  checklistUrl?: string;
};

export interface SpeciesDiscovery {
  recentSpecies(regionCode: string): Promise<RecentBirdObservation[]>;
}

export type EBirdDiscoveryOptions = {
  apiKey: string;
  fetchImplementation?: typeof fetch;
  lookbackDays?: number;
  maxResults?: number;
};

type EBirdObservation = {
  speciesCode?: string;
  comName?: string;
  sciName?: string;
  obsDt?: string;
  locName?: string;
  subId?: string;
};

export class EBirdSpeciesDiscovery implements SpeciesDiscovery {
  private readonly fetchImplementation: typeof fetch;
  private readonly lookbackDays: number;
  private readonly maxResults: number;

  constructor(private readonly options: EBirdDiscoveryOptions) {
    if (!options.apiKey.trim())
      throw new Error("An eBird API credential is required.");
    this.fetchImplementation = options.fetchImplementation ?? fetch;
    this.lookbackDays = Math.max(1, Math.min(options.lookbackDays ?? 14, 30));
    this.maxResults = Math.max(1, Math.min(options.maxResults ?? 80, 100));
  }

  async recentSpecies(regionCode: string): Promise<RecentBirdObservation[]> {
    const region = normalizeRegion(regionCode);
    const url = new URL(
      `https://api.ebird.org/v2/data/obs/${encodeURIComponent(region)}/recent/notable`,
    );
    url.searchParams.set("back", String(this.lookbackDays));
    url.searchParams.set("maxResults", String(this.maxResults));
    url.searchParams.set("detail", "full");
    const response = await this.fetchImplementation(url, {
      headers: {
        accept: "application/json",
        "x-ebirdapitoken": this.options.apiKey,
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) {
      throw new Error(
        response.status === 401 || response.status === 403
          ? "eBird rejected the configured server credential."
          : `eBird returned HTTP ${response.status}.`,
      );
    }
    const observations = (await response.json()) as EBirdObservation[];
    const unique = new Map<string, RecentBirdObservation>();
    for (const observation of observations) {
      if (
        !observation.speciesCode ||
        !observation.comName ||
        !observation.sciName ||
        !observation.obsDt ||
        !observation.locName ||
        unique.has(observation.speciesCode)
      ) {
        continue;
      }
      unique.set(observation.speciesCode, {
        speciesCode: observation.speciesCode,
        commonName: observation.comName,
        scientificName: observation.sciName,
        observedAt: toIsoDateTime(observation.obsDt),
        locationName: observation.locName,
        checklistUrl: observation.subId
          ? `https://ebird.org/checklist/${encodeURIComponent(observation.subId)}`
          : undefined,
      });
    }
    return [...unique.values()];
  }
}

export class OfflineSpeciesDiscovery implements SpeciesDiscovery {
  async recentSpecies(): Promise<RecentBirdObservation[]> {
    return [];
  }
}

export type WikipediaSummary = {
  title: string;
  extract: string;
  description?: string;
  imageUrl?: string;
  pageUrl?: string;
};

export class WikipediaEnricher {
  constructor(
    private readonly userAgent: string,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {}

  async summary(scientificName: string): Promise<WikipediaSummary | undefined> {
    const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(scientificName)}`;
    const response = await this.fetchImplementation(url, {
      headers: { accept: "application/json", "user-agent": this.userAgent },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return undefined;
    const value = (await response.json()) as {
      title?: string;
      extract?: string;
      description?: string;
      type?: string;
      thumbnail?: { source?: string };
      originalimage?: { source?: string };
      content_urls?: { desktop?: { page?: string } };
    };
    if (!value.title || !value.extract || value.type === "disambiguation")
      return undefined;
    return {
      title: value.title,
      extract: value.extract,
      description: value.description,
      imageUrl: value.originalimage?.source ?? value.thumbnail?.source,
      pageUrl: value.content_urls?.desktop?.page,
    };
  }
}

function normalizeRegion(regionCode: string): string {
  const normalized = regionCode.trim().toUpperCase();
  if (!/^[A-Z0-9-]{2,20}$/.test(normalized))
    throw new Error("Invalid eBird region code.");
  return normalized;
}

function toIsoDateTime(value: string): string {
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? normalized : parsed.toISOString();
}

import { isIP } from "node:net";

export type EphemeralDownloadOptions = {
  url: string;
  allowedHosts: readonly string[];
  maxBytes: number;
  timeoutMs: number;
  expectedMediaTypes?: readonly string[];
  fetchImplementation?: typeof fetch;
  refreshUrl?: () => Promise<string>;
  maxAttempts?: number;
};

export type DownloadedAsset = {
  data: Buffer;
  mediaType: string;
  sourceUrl: string;
  attempts: number;
};

export class AssetDownloadError extends Error {
  readonly statusCode?: number;
  readonly expired: boolean;
  readonly retryable: boolean;

  constructor(
    message: string,
    options: {
      statusCode?: number;
      expired?: boolean;
      retryable?: boolean;
    } = {},
  ) {
    super(message);
    this.name = "AssetDownloadError";
    this.statusCode = options.statusCode;
    this.expired = options.expired ?? false;
    this.retryable = options.retryable ?? false;
  }
}

export async function downloadEphemeralAsset(
  options: EphemeralDownloadOptions,
): Promise<DownloadedAsset> {
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const attempts = Math.max(1, Math.min(options.maxAttempts ?? 3, 5));
  let currentUrl = options.url;
  let refreshed = false;
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const result = await fetchWithValidatedRedirects(
        currentUrl,
        options,
        fetchImplementation,
      );
      return { ...result, attempts: attempt };
    } catch (error) {
      lastError = error;
      if (
        error instanceof AssetDownloadError &&
        error.expired &&
        !refreshed &&
        options.refreshUrl
      ) {
        currentUrl = await options.refreshUrl();
        validateDownloadUrl(currentUrl, options.allowedHosts);
        refreshed = true;
        continue;
      }
      if (
        !(error instanceof AssetDownloadError) ||
        !error.retryable ||
        attempt === attempts
      )
        throw error;
      await delay(200 * 2 ** (attempt - 1));
    }
  }
  throw lastError;
}

async function fetchWithValidatedRedirects(
  initialUrl: string,
  options: EphemeralDownloadOptions,
  fetchImplementation: typeof fetch,
): Promise<Omit<DownloadedAsset, "attempts">> {
  let currentUrl = initialUrl;
  for (let redirect = 0; redirect <= 3; redirect += 1) {
    validateDownloadUrl(currentUrl, options.allowedHosts);
    let response: Response;
    try {
      response = await fetchImplementation(currentUrl, {
        headers: { accept: "*/*" },
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs),
      });
    } catch {
      throw new AssetDownloadError(
        "Asset download failed before the deadline.",
        { retryable: true },
      );
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location)
        throw new AssetDownloadError("Asset redirect omitted its destination.");
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    if (!response.ok) {
      const expired = [401, 403, 404, 410].includes(response.status);
      throw new AssetDownloadError(
        `Asset host returned HTTP ${response.status}.`,
        {
          statusCode: response.status,
          expired,
          retryable: response.status === 429 || response.status >= 500,
        },
      );
    }

    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > options.maxBytes) {
      await response.body?.cancel();
      throw new AssetDownloadError(
        `Asset exceeds the ${options.maxBytes}-byte limit.`,
      );
    }
    const mediaType = (
      response.headers.get("content-type") || "application/octet-stream"
    )
      .split(";", 1)[0]!
      .trim()
      .toLowerCase();
    if (
      options.expectedMediaTypes &&
      options.expectedMediaTypes.length > 0 &&
      !options.expectedMediaTypes.includes(mediaType)
    ) {
      await response.body?.cancel();
      throw new AssetDownloadError(
        `Unexpected asset media type "${mediaType}".`,
      );
    }
    if (!response.body)
      throw new AssetDownloadError("Asset response had no body.");

    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      const buffer = Buffer.from(chunk);
      bytes += buffer.byteLength;
      if (bytes > options.maxBytes) {
        await response.body.cancel();
        throw new AssetDownloadError(
          `Asset exceeds the ${options.maxBytes}-byte limit.`,
        );
      }
      chunks.push(buffer);
    }
    if (bytes === 0) throw new AssetDownloadError("Asset response was empty.");
    return {
      data: Buffer.concat(chunks, bytes),
      mediaType,
      sourceUrl: currentUrl,
    };
  }
  throw new AssetDownloadError("Asset host exceeded the redirect limit.");
}

export function validateDownloadUrl(
  value: string,
  allowedHosts: readonly string[],
): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AssetDownloadError("Asset URL is invalid.");
  }
  if (url.protocol !== "https:")
    throw new AssetDownloadError("Asset downloads require HTTPS.");
  if (url.username || url.password)
    throw new AssetDownloadError("Asset URLs may not contain credentials.");
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (isIP(hostname))
    throw new AssetDownloadError(
      "Asset URLs may not use literal IP addresses.",
    );
  const allowed = allowedHosts.some((rule) => {
    const normalized = rule.toLowerCase().replace(/\.$/, "");
    return normalized.startsWith(".")
      ? hostname.endsWith(normalized) && hostname.length > normalized.length
      : hostname === normalized;
  });
  if (!allowed)
    throw new AssetDownloadError(
      "Asset host is not on the configured allowlist.",
    );
  return url;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, mkdir, open, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";

export type AssetNamespace = "quarantine" | "public";

export type PutAssetOptions = {
  namespace: AssetNamespace;
  filename: string;
  mediaType: string;
  kind: string;
};

export type StoredAsset = PutAssetOptions & {
  sha256: string;
  bytes: number;
  storageKey: string;
};

export interface ContentAddressedStorage {
  put(data: Uint8Array, options: PutAssetOptions): Promise<StoredAsset>;
  promote(source: StoredAsset, filename?: string): Promise<StoredAsset>;
  createReadStream(storageKey: string): Readable;
  read(storageKey: string, maxBytes?: number): Promise<Buffer>;
  exists(storageKey: string): Promise<boolean>;
  healthcheck(): Promise<void>;
}

export class LocalContentAddressedStorage implements ContentAddressedStorage {
  readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  async put(data: Uint8Array, options: PutAssetOptions): Promise<StoredAsset> {
    if (data.byteLength === 0) throw new Error("Cannot store an empty asset.");
    const filename = safeFilename(options.filename);
    const sha256 = createHash("sha256").update(data).digest("hex");
    const storageKey = path.posix.join(
      options.namespace,
      sha256.slice(0, 2),
      sha256,
      filename,
    );
    const target = this.resolveKey(storageKey);
    await mkdir(path.dirname(target), { recursive: true });
    const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o640);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await rename(temporary, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        await unlink(temporary).catch(() => undefined);
      } else {
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
    }
    return {
      ...options,
      filename,
      sha256,
      bytes: data.byteLength,
      storageKey,
    };
  }

  async promote(
    source: StoredAsset,
    filename = source.filename,
  ): Promise<StoredAsset> {
    if (source.namespace !== "quarantine")
      throw new Error("Only quarantined assets may be promoted.");
    const bytes = await this.read(source.storageKey, source.bytes);
    const promoted = await this.put(bytes, {
      namespace: "public",
      filename,
      mediaType: source.mediaType,
      kind: source.kind,
    });
    if (promoted.sha256 !== source.sha256)
      throw new Error("Asset hash changed during promotion.");
    return promoted;
  }

  createReadStream(storageKey: string): Readable {
    return createReadStream(this.resolveKey(storageKey));
  }

  async read(storageKey: string, maxBytes = 64 * 1024 * 1024): Promise<Buffer> {
    const target = this.resolveKey(storageKey);
    const file = await stat(target);
    if (!file.isFile())
      throw new Error("Asset storage key does not refer to a file.");
    if (file.size > maxBytes)
      throw new Error(`Stored asset exceeds the ${maxBytes}-byte read limit.`);
    const handle = await open(target, "r");
    try {
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  }

  async exists(storageKey: string): Promise<boolean> {
    try {
      await access(this.resolveKey(storageKey));
      return true;
    } catch {
      return false;
    }
  }

  async healthcheck(): Promise<void> {
    await mkdir(path.join(this.root, "quarantine"), { recursive: true });
    await mkdir(path.join(this.root, "public"), { recursive: true });
    const probeDirectory = path.join(this.root, ".healthcheck");
    await mkdir(probeDirectory, { recursive: true });
    const probePath = path.join(
      probeDirectory,
      `${process.pid}-${randomUUID()}.probe`,
    );
    const payload = Buffer.from(`canopy-storage-health:${randomUUID()}`);
    const handle = await open(probePath, "wx+", 0o600);
    try {
      await handle.writeFile(payload);
      await handle.sync();
      const stored = Buffer.alloc(payload.byteLength);
      const { bytesRead } = await handle.read(stored, 0, stored.byteLength, 0);
      if (bytesRead !== payload.byteLength || !stored.equals(payload)) {
        throw new Error("Durable storage health probe did not read back.");
      }
    } finally {
      try {
        await handle.close();
      } finally {
        await unlink(probePath);
      }
    }
  }

  private resolveKey(storageKey: string): string {
    if (
      !/^(?:quarantine|public)\/[a-f0-9]{2}\/[a-f0-9]{64}\/[a-zA-Z0-9._-]+$/.test(
        storageKey,
      )
    ) {
      throw new Error("Invalid content-addressed storage key.");
    }
    const resolved = path.resolve(this.root, ...storageKey.split("/"));
    const relative = path.relative(this.root, resolved);
    if (relative.startsWith("..") || path.isAbsolute(relative))
      throw new Error("Storage key escapes the asset root.");
    return resolved;
  }
}

function safeFilename(value: string): string {
  const filename = path
    .basename(value)
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!filename || filename === "." || filename === "..")
    throw new Error("Invalid asset filename.");
  return filename.slice(0, 160);
}

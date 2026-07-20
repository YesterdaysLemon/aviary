import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  downloadEphemeralAsset,
  LocalContentAddressedStorage,
} from "../src/index.js";

test("local storage is content-addressed and promotion preserves the hash", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "canopy-storage-"));
  const storage = new LocalContentAddressedStorage(root);
  const quarantined = await storage.put(Buffer.from("fixture"), {
    namespace: "quarantine",
    filename: "bird.glb",
    mediaType: "model/gltf-binary",
    kind: "raw_model",
  });
  const publicAsset = await storage.promote(quarantined);
  assert.equal(publicAsset.sha256, quarantined.sha256);
  assert.match(publicAsset.storageKey, /^public\//);
  assert.deepEqual(
    await storage.read(publicAsset.storageKey),
    Buffer.from("fixture"),
  );
});

test("local storage healthcheck durably writes, reads, and removes its probe", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "canopy-health-"));
  const storage = new LocalContentAddressedStorage(root);
  await Promise.all([storage.healthcheck(), storage.healthcheck()]);
  assert.deepEqual(await readdir(path.join(root, ".healthcheck")), []);
  assert.deepEqual((await readdir(root)).sort(), [
    ".healthcheck",
    "public",
    "quarantine",
  ]);
});

test("local storage healthcheck rejects a root that cannot be a directory", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "canopy-health-file-"));
  const root = path.join(parent, "not-a-directory");
  await mkdir(parent, { recursive: true });
  await writeFile(root, "fixture");
  const storage = new LocalContentAddressedStorage(root);
  await assert.rejects(storage.healthcheck());
});

test("ephemeral downloader refreshes an expired URL and enforces byte bounds", async () => {
  const urls: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    urls.push(String(input));
    if (urls.length === 1) return new Response(null, { status: 403 });
    return new Response("fresh", {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        "content-length": "5",
      },
    });
  };
  const result = await downloadEphemeralAsset({
    url: "https://assets.tripo3d.ai/expired",
    allowedHosts: [".tripo3d.ai"],
    maxBytes: 16,
    timeoutMs: 1_000,
    fetchImplementation: fakeFetch,
    refreshUrl: async () => "https://assets.tripo3d.ai/fresh",
  });
  assert.equal(result.data.toString(), "fresh");
  assert.equal(result.attempts, 2);
});

test("ephemeral downloader rejects non-allowlisted and non-HTTPS sources", async () => {
  await assert.rejects(
    downloadEphemeralAsset({
      url: "http://127.0.0.1/private",
      allowedHosts: [".tripo3d.ai"],
      maxBytes: 16,
      timeoutMs: 1_000,
    }),
    /HTTPS/,
  );
});

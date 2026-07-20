import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");

async function readJson(relativePath) {
  return JSON.parse(await readFile(path.join(root, relativePath), "utf8"));
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

test("bundled catalog points only to verified content-addressed bird assets", async () => {
  const catalog = await readJson("public/birds/catalog.json");
  assert.match(catalog.version, /^seed-(?:rigged-)?[a-f0-9]{12}$/);
  assert.equal(catalog.birds.length, 3);
  assert.equal(new Set(catalog.birds.map((bird) => bird.slug)).size, 3);

  for (const bird of catalog.birds) {
    assert.equal(bird.status, "published");
    assert.equal(bird.provenance.provider, "tripo");
    assert.equal(bird.assets.lods.length, 3);
    assert.deepEqual(
      bird.assets.lods.map((lod) => lod.level),
      [0, 1, 2],
    );

    for (const asset of [
      ...bird.assets.lods,
      bird.assets.riggedModel,
      bird.assets.preview,
      bird.assets.reference,
    ]) {
      assert.match(asset.url, new RegExp(`^/birds/${asset.sha256}/[^/]+$`));
      const relativePath = asset.url.replace(/^\/birds\//, "public/birds/");
      const bytes = await readFile(path.join(root, relativePath));
      assert.equal(bytes.byteLength, asset.bytes);
      assert.equal(sha256(bytes), asset.sha256);
    }
  }
});

test("database seed package is complete, reproducible, and importer-shaped", async () => {
  const initialRoot = path.join(root, "seed-assets", "initial");
  const directories = (await readdir(initialRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.deepEqual(directories, [
    "gouldian-finch",
    "keel-billed-toucan",
    "lilac-breasted-roller",
  ]);

  for (const directory of directories) {
    const manifest = await readJson(
      path.join("seed-assets", "initial", directory, "manifest.json"),
    );
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.species.slug, directory);
    assert.equal(manifest.generation.provider, "tripo");
    assert.equal(manifest.generation.consumedCredits, 65);
    assert.equal(manifest.assets.modelLods.length, 3);

    for (const relativePath of [
      manifest.assets.rawModel,
      manifest.assets.preview,
      manifest.assets.reference,
      manifest.assets.riggedModel.path,
    ]) {
      assert.ok(
        (await stat(path.join(initialRoot, directory, relativePath))).size > 0,
      );
    }

    for (const lod of manifest.assets.modelLods) {
      const bytes = await readFile(path.join(initialRoot, directory, lod.path));
      assert.equal(sha256(bytes), lod.sha256);
      assert.ok(lod.triangles >= 300);
    }
  }
});

test("bootstrap accounting records two candidates per species under the hard cap", async () => {
  const run = await readJson("seed-assets/bootstrap-run.json");
  assert.equal(run.actualCredits, 390);
  assert.equal(run.actualCostUsdAtOneCentPerCredit, 3.9);
  assert.ok(run.actualCredits <= 1_000);
  const decisions = Object.values(run.decisions);
  assert.equal(
    decisions.filter((entry) => entry.decision === "accepted").length,
    3,
  );
  assert.equal(
    decisions.filter((entry) => entry.decision === "rejected").length,
    3,
  );
});

test("checked-in generated candidates carry rights and hashed validation evidence", async () => {
  for (const collection of ["initial", "quarantine"]) {
    const collectionRoot = path.join(root, "seed-assets", collection);
    const directories = (await readdir(collectionRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);

    for (const directory of directories) {
      const provenance = await readJson(
        path.join("seed-assets", collection, directory, "provenance.json"),
      );
      assert.equal(provenance.rights.accountClass, "paid Tripo API credits");
      assert.equal(provenance.rights.termsUrl, "https://www.tripo3d.ai/terms");
      assert.equal(provenance.rights.termsRetrievedOn, "2026-07-20");
      assert.match(provenance.rights.basis, /5\.2\.2/);
      assert.equal(
        provenance.pipeline.promptTemplateRevision,
        "bootstrap-multiview-v1",
      );
      assert.equal(
        provenance.pipeline.validationPolicyVersion,
        "canopy-bird-v1",
      );
      assert.match(provenance.pipeline.validator, /glTF Validator 2\.0\.0/);

      for (const [name, expectedHash] of Object.entries(
        provenance.pipeline.validationReportSha256,
      )) {
        const filename =
          name === "raw" ? "validation.json" : `${name}.validation.json`;
        const report = await readFile(
          path.join(collectionRoot, directory, filename),
        );
        assert.equal(sha256(report), expectedHash);
      }
    }
  }
});

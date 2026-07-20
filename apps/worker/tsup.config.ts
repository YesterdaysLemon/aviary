import { defineConfig } from "tsup";

export default defineConfig({
  entry: [
    "src/index.ts",
    "src/asset-child.ts",
    "src/bootstrap-cli.ts",
    "src/seed-initial.ts",
  ],
  format: ["esm"],
  platform: "node",
  target: "node22",
  outDir: "dist",
  sourcemap: true,
  clean: true,
  bundle: true,
  skipNodeModulesBundle: true,
  // Sharp ships a native CommonJS loader and must remain a runtime dependency.
  // Bundling it into ESM replaces require() with an unsupported shim.
  external: ["sharp"],
  noExternal: [/^@canopy\//],
});

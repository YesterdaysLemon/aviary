import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/migrate.ts"],
  format: ["esm"],
  platform: "node",
  target: "node22",
  outDir: "dist",
  sourcemap: true,
  clean: true,
  bundle: true,
  // Keep installed runtime dependencies external. This is required for native
  // and CommonJS packages such as pg while still bundling @canopy workspaces.
  skipNodeModulesBundle: true,
  noExternal: [/^@canopy\//],
});

import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts" },
  format: ["esm", "cjs"],
  dts: true,
  target: "node18",
  platform: "node",
  external: ["@playwright/test", "humanless"],
  sourcemap: false,
  clean: true,
});

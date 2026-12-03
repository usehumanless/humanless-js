import { defineConfig } from "@playwright/test";

// The fixture tests run against a mocked Humanless API (no browser, no network).
export default defineConfig({ testDir: "test", reporter: "list", workers: 1 });

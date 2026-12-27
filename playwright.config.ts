import { defineConfig } from "@playwright/test";
import { E2E_PORT } from "./test/e2e/port.ts";

// Assertions stay at the rendered-DOM/user-visible level on purpose: the one
// layer that stays meaningful however the panes are built underneath.
export default defineConfig({
  testDir: "./test/e2e",
  timeout: 30_000,
  // Lets `--shard` split one file's tests: ci.yml runs the suite on several
  // machines, and most of its time is a single file's.
  fullyParallel: true,
  // One worker, not one per file: every test drives the one space
  // globalSetup serves, so two files at once would restore each other's tabs.
  workers: 1,
  reporter: "list",
  use: {
    baseURL: `http://localhost:${E2E_PORT}`,
  },
  globalSetup: "./test/e2e/globalSetup.ts",
});

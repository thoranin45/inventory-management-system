/**
 * UI audit (UI-QA-1): visits every signed-in page in every viewport × theme ×
 * language and writes a findings report. Separate from the P8 smoke suite
 * (playwright.e2e.config.ts) and not run in CI. See e2e/ui-audit/README.md.
 *
 *   npm run test:ui-audit
 */
import { defineConfig, devices } from "@playwright/test";

import { BASE_URL, STATE_FILE } from "./e2e/ui-audit/support/settings";

const executablePath = process.env.E2E_CHROMIUM_PATH || undefined;
const workers = Number.parseInt(process.env.UI_AUDIT_WORKERS ?? "", 10) || 2;

export default defineConfig({
  testDir: "./e2e/ui-audit",
  // The audit only reads pages, so several workers can share one database.
  fullyParallel: true,
  workers,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 90_000,
  reporter: [["list"]],
  outputDir: "e2e-results/ui-audit",
  globalSetup: "./e2e/ui-audit/global-setup.ts",
  globalTeardown: "./e2e/ui-audit/global-teardown.ts",
  use: {
    baseURL: BASE_URL,
    trace: "off",
    screenshot: "off",
    video: "off",
    launchOptions: { executablePath },
  },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    {
      name: "audit",
      testMatch: /\.spec\.ts/,
      dependencies: ["setup"],
      use: { ...devices["Desktop Chrome"], storageState: STATE_FILE },
    },
  ],
});

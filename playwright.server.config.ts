import { defineConfig, devices } from '@playwright/test';
import './tests/server/local-names';

/**
 * The server as it will be (ADR-0073): containers behind the proxy. Started by `pnpm test:server`,
 * with the two tests that use the most files the image could lack: PDF, Excel and the SAF-T check.
 */
export default defineConfig({
  testDir: 'tests',
  testMatch: ['server/*.spec.ts', 'e2e/ledger.spec.ts', 'e2e/saft-monthly.spec.ts'],
  outputDir: 'test-results-server/run',
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: {
    baseURL: 'https://app.kantora.localhost:8443',
    ignoreHTTPSErrors: true, // Its own certificate; on the real server Let's Encrypt.
    ...devices['Desktop Chrome'],
    viewport: { width: 1366, height: 800 },
    locale: 'bg-BG',
  },
  globalSetup: './tests/e2e/global-setup.ts',
});

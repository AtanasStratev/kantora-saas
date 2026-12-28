import { defineConfig, devices } from '@playwright/test';

/** Checks that only the production build can answer: logs, error pages, health (ADR-0069). */
export default defineConfig({
  testDir: process.env.LOAD_TEST ? 'tests/load' : 'tests/prod',
  outputDir: 'test-results-prod/run',
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:3100',
    ...devices['Desktop Chrome'],
    viewport: { width: 1366, height: 800 },
    locale: 'bg-BG',
  },
  webServer: {
    command: 'node tests/prod/server.mjs',
    url: 'http://localhost:3100/health',
    reuseExistingServer: false,
    timeout: 300_000,
  },
});

import { defineConfig, devices } from '@playwright/test';
import { PORT, SERVED_PORTS } from './e2e/site.ts';

/**
 * Browser smoke tests for the combined static site (see e2e/README.md).
 *
 * The suite runs against the production build, not the dev server:
 * `npm run build:e2e` produces dist/CaLab/ with the GitHub Pages base path,
 * and e2e/serve.mjs serves dist/ so the site lives at /CaLab/ as it does on
 * Pages. `npm run test:e2e` does not rebuild; run build:e2e first.
 */
const isCI = Boolean(process.env.CI);

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results/e2e',
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI
    ? [['github'], ['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]]
    : [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  // The WASM solver runs real work in these tests; keep generous headroom on
  // shared CI runners without letting a hung run sit for the default 30 s x N.
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: {
    // An action or navigation that cannot complete fails after these (ms), naming its locator,
    // instead of waiting out the test's own budget.
    actionTimeout: 30_000,
    navigationTimeout: 60_000,
    baseURL: `http://127.0.0.1:${PORT}/CaLab/`,
    trace: 'on-first-retry',
  },
  // One project per engine, so a break that only one browser shows fails the run. WebKit runs
  // each test in a persistent context on an origin of its worker's own (see e2e/fixtures.ts).
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: {
    command: `node e2e/serve.mjs ${SERVED_PORTS.join(' ')}`,
    url: `http://127.0.0.1:${PORT}/CaLab/`,
    reuseExistingServer: !isCI,
    timeout: 10_000,
  },
});

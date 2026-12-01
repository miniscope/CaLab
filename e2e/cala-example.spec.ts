import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from './fixtures.ts';
import { buildAvi } from '../apps/cala/src/__tests__/synth-avi.ts';
import { startRangeServer, type RangeServerRequest } from '../apps/cala/scripts/range-server.mjs';
import { startRun } from './cala-helpers.ts';

/**
 * The example recording, opened from a host that serves byte ranges over CORS
 * (`apps/cala/scripts/range-server.mjs`, on the port `build-site.mjs` bakes
 * into `VITE_CALA_EXAMPLE_URL`), and run through Discover.
 */
const EXAMPLE_PORT = 4179;
const EXAMPLE_ORIGIN = `http://127.0.0.1:${EXAMPLE_PORT}`;

let server: Server;
const requests: RangeServerRequest[] = [];

test.beforeAll(async () => {
  const root = mkdtempSync(join(tmpdir(), 'cala-example-'));
  const dir = join(root, 'example');
  mkdirSync(dir);
  const files: { path: string; size: number }[] = [];
  const put = (path: string, data: Uint8Array | string) => {
    writeFileSync(join(dir, path), data);
    files.push({ path, size: typeof data === 'string' ? Buffer.byteLength(data) : data.length });
  };
  put('metaData.json', '{"frameRate":20}');
  put('0.avi', buildAvi({ width: 24, height: 16, frames: 30, frameOffset: 0 }));
  put('1.avi', buildAvi({ width: 24, height: 16, frames: 30, frameOffset: 30 }));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ name: 'example_v4', files }));
  server = await startRangeServer([root], EXAMPLE_PORT, (r) => requests.push(r));
});

test.afterAll(async () => {
  await new Promise((ok) => server?.close(ok));
});

test('Cala: the example recording opens from its host and runs', async ({ page }) => {
  // The suite blocks other origins (fixtures.ts); this one is the example's host.
  await page.context().route(`${EXAMPLE_ORIGIN}/**`, (route) => route.continue());
  await page.goto('Cala/');
  await page.getByTestId('example-open').click();

  await expect(page.getByTestId('setup-settings')).toBeVisible();
  await expect(page.getByTestId('project-row')).toHaveCount(1);
  await expect(page.getByTestId('fact-fps')).toContainText('from metaData.json');
  await startRun(page);
  await expect(page.getByTestId('streamed-note')).toBeVisible();

  await expect(page.getByTestId('pipeline-status')).toHaveText(/^(Discover done|Done)$/, {
    timeout: 30_000,
  });
  await expect(page.getByTestId('run-step-discover')).toHaveAttribute('title', /60 \/ 60 frames/);

  // Every video byte came through Range requests.
  const avis = requests.filter((r) => r.method === 'GET' && r.path?.endsWith('.avi'));
  expect(avis.length).toBeGreaterThan(0);
  expect(avis.every((r) => /^bytes=\d+-\d+$/.test(r.range ?? ''))).toBe(true);
});

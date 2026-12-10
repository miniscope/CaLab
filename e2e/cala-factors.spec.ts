import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, skipWithoutOpfs } from './fixtures.ts';
import { buildAvi, cellMovie } from '../apps/cala/src/__tests__/synth-avi.ts';
import { exportNpz, hasEntry, metaText, startRun } from './cala-helpers.ts';

// Shorter than one compress window (600 frames): its only window is the last one, so the
// settle reads the factors whatever the machine's speed (slice 3 plan, decision 2).
const FRAMES = 590;

// A recording that reads the file: long enough that Discover finds its cells before the last
// frame. At Max speed a browser without WebGPU (Firefox) can read FRAMES before the slow loop
// has found any cell.
const FILE_FRAMES = 1500;

// In order, in one worker: with three of these runs at once, the run without factors
// (the fastest, nothing compressed) found no cells on a busy 10-core Mac.
test.describe.configure({ mode: 'default' });

function writeMovie(frames = FRAMES): string {
  const folder = join(mkdtempSync(join(tmpdir(), 'cala-factors-e2e-')), 'My_V4_Miniscope');
  mkdirSync(folder);
  const movie = cellMovie(96, 96, frames);
  writeFileSync(
    join(folder, '0.avi'),
    buildAvi({ width: 96, height: 96, frames, payload: (f) => movie.payload(f) }),
  );
  writeFileSync(join(folder, 'metaData.json'), `{"frameRate":"20FPS","framesPerFile":${frames}}`);
  return folder;
}

async function openAndExtract(page: Page, query: string, frames = FRAMES): Promise<void> {
  // The export then downloads instead of asking for a place.
  await page.addInitScript(() => {
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
  await page.goto(`Cala/${query}`);
  await page.getByTestId('folder-input').setInputFiles(writeMovie(frames));
  await startRun(page);
  await expect(page.getByTestId('pass2-status')).toContainText('Extract done', {
    timeout: 180_000,
  });
}

test('Cala: with ?factors=file a recording settles on its factors and extracts from the file', async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.setTimeout(300_000);
  await openAndExtract(page, '?factors=file&debug');
  await expect(page.getByTestId('pass2-status')).toContainText('Extract done (from the file)');
  const settle = await page.evaluate(() => {
    const c = (
      window as unknown as {
        __cala: {
          cells: {
            status(): {
              lookback?: { settle?: { source?: string; fed: number; done: boolean } };
            } | null;
          };
        };
      }
    ).__cala;
    return c.cells.status()?.lookback?.settle;
  });
  expect(settle).toMatchObject({ source: 'factors', done: true });
  expect(settle!.fed).toBeGreaterThan(0);
  const npz = await exportNpz(page);
  expect(hasEntry(npz, 'traces_live.npy')).toBe(false);
  const meta = metaText(npz);
  expect(meta).toContain('"format_version":10');
  expect(meta).toContain('"settle_source":"factors"');
  // Extract's stage record: the file, and why (the run record's `final_settle.source` is the
  // settle's, the factors).
  const extract = (JSON.parse(meta).stages as { stage: string; source?: string }[]).find(
    (s) => s.stage === 'extract',
  );
  expect(extract).toMatchObject({ source: 'file' });
  expect(meta).toContain('"source_reason":"Extract reads the file of a recording');
  expect(meta).toContain('Extract replayed the file');
});

test('Cala: the settle on the factors goes window by window by default', async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.setTimeout(300_000);
  await page.addInitScript(() => {
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
  await page.goto('Cala/?factors=file&debug');
  await page.getByTestId('folder-input').setInputFiles(writeMovie());
  await startRun(page);
  await expect(page.getByTestId('pass2-status')).toContainText('Extract done (from the file)', {
    timeout: 180_000,
  });
  const settle = await page.evaluate(() => {
    const c = (
      window as unknown as {
        __cala: {
          cells: {
            status(): {
              lookback?: {
                settle?: {
                  source?: string;
                  engine?: string;
                  fed: number;
                  total: number;
                  done: boolean;
                  visits?: { rate: number; handed: number; unpaid: number; starved: number };
                  windows?: { refines: number; sweeps: number; sweepsPlanned: number };
                };
              };
            } | null;
          };
        };
      }
    ).__cala;
    return c.cells.status()?.lookback?.settle;
  });
  // The recording is one factor window: the settle fed it whole.
  expect(settle).toMatchObject({ source: 'factors', engine: 'window', done: true, fed: FRAMES });
  expect(settle!.total).toBe(FRAMES);
  // With visit workers, the window's visits: every sweep its budget calls for (the default, one
  // refining visit per tile), no visit rate. Without them (a machine with few cores) the settle
  // steps the slow loop by budget and makes no sweep.
  const v = settle!.visits;
  const w = settle!.windows!;
  test.info().annotations.push({
    type: 'settle-visits',
    description: JSON.stringify({ visits: v ?? null, windows: w }),
  });
  expect(w.refines).toBe(1);
  expect(w.sweeps).toBe(w.sweepsPlanned);
  if (v) {
    expect(v.rate).toBe(0);
    expect(v.unpaid).toBe(0);
    expect(w.sweepsPlanned).toBeGreaterThan(0);
  }
  const run = JSON.parse(metaText(await exportNpz(page))).run;
  expect(run.config.resolved.settle.on_factors.engine).toBe('window');
  expect(run.record.final_settle).toMatchObject({
    engine: 'window',
    frames_fed: FRAMES,
    visit_rate: null,
    window_sweeps: w.sweeps,
    window_sweeps_planned: w.sweepsPlanned,
  });
});

test('Cala: a params file with the frame settle engine settles frame by frame on the factors', async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.setTimeout(300_000);
  // `settle.on_factors.engine` is an internal param: a config file sets it.
  const config = join(mkdtempSync(join(tmpdir(), 'cala-factors-frame-e2e-')), 'frame.json');
  writeFileSync(
    config,
    JSON.stringify({ params: { settle: { on_factors: { engine: 'frame' } } } }),
  );
  await page.addInitScript(() => {
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
  await page.goto('Cala/?factors=file&debug');
  await page.getByTestId('folder-input').setInputFiles(writeMovie());
  const sheet = page.getByTestId('setup-settings');
  await sheet.getByTestId('config-load-input').setInputFiles(config);
  await expect(sheet.getByTestId('config-file')).toContainText('frame.json');
  await startRun(page);
  await expect(page.getByTestId('pass2-status')).toContainText('Extract done (from the file)', {
    timeout: 180_000,
  });
  const run = JSON.parse(metaText(await exportNpz(page))).run;
  expect(run.config.resolved.settle.on_factors.engine).toBe('frame');
  expect(run.record.final_settle).toMatchObject({
    engine: 'frame',
    frames_fed: FRAMES,
    window_sweeps: null,
  });
});

test('Cala: with ?factors=0 a recording has no factors', async ({ page }) => {
  test.setTimeout(300_000);
  await openAndExtract(page, '?factors=0&debug');
  const meta = metaText(await exportNpz(page));
  expect(meta).toContain('"format_version":10');
  // (Other records carry their own `source` keys, e.g. the run history's "run start".)
  for (const key of ['settle_source', 'source_reason', '"source":"factors"', '"source":"file"'])
    expect(meta).not.toContain(key);
  expect(meta).not.toContain("A recording's factor run");
  expect(meta).not.toContain('No factors');
});

test('Cala: a ?factors=file recording compressed by a pool of three settles on its factors', async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.setTimeout(300_000);
  await openAndExtract(page, '?factors=file&debug&cpool=3,3,3');
  await expect(page.getByTestId('pass2-status')).toContainText('Extract done (from the file)');
  await expect(page.getByTestId('compress-readout')).toContainText('3 workers');
  const meta = metaText(await exportNpz(page));
  expect(meta).toContain('"format_version":10');
  expect(meta).toContain('"settle_source":"factors"');
  expect(meta).toContain('"compress_workers":3');
  expect(meta).toContain('"compress_workers_after":3');
  // A recording's Extract replays the file: the factor extractor's pool (X) has no work.
  expect(meta).not.toContain('"extract_workers"');
});

test('Cala: a recording without a switch is a GPU factor run; without WebGPU it reads the file and says why', async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.setTimeout(300_000);
  // No switch: the GPU route (what ?factors=gpu asks for). Headless Chromium and Firefox have no
  // WebGPU adapter: the compressor cannot start, so the settle reads the file (Extract always does).
  // Playwright's WebKit can have one; with a GPU the run may take either way.
  await openAndExtract(page, '?debug', FILE_FRAMES);
  const webgpu = await page.evaluate(async () => {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return gpu !== undefined && (await gpu.requestAdapter()) !== null;
  });
  test.info().annotations.push({ type: 'webgpu', description: String(webgpu) });
  const meta = metaText(await exportNpz(page));
  expect(meta).toContain('"format_version":10');
  if (webgpu) {
    expect(meta).toMatch(/"settle_source":"(factors|file)"/);
    return;
  }
  await expect(page.getByTestId('lookback-readout')).toContainText('re-reads the file');
  await expect(page.getByTestId('lookback-readout')).toContainText(
    'GPU compressor could not start',
  );
  expect(meta).toContain('"settle_source":"file"');
  expect(meta).toContain('GPU compressor could not start');
});

test("Cala: a recording's Discover look-back reads closed windows' factors and the open window, never the file", async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.setTimeout(300_000);
  // 20-frame windows, so many close during Discover; Discover only (an Extract would start a
  // new slow-loop run); paced, so the slow loop births cells before the last frame in every browser.
  // Look-back Standard (`lookback.rate` 1): a recording's default level, Off, reads nothing in Discover.
  const config = join(mkdtempSync(join(tmpdir(), 'cala-lookback-factors-e2e-')), 'lbf.json');
  writeFileSync(
    config,
    JSON.stringify({
      params: {
        factors: { window_frames: 20 },
        stages: { extract: false },
        lookback: { rate: 1 },
      },
    }),
  );
  await page.addInitScript(() => {
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
  await page.goto('Cala/?factors=file&debug&pacefps=40');
  await page.getByTestId('folder-input').setInputFiles(writeMovie());
  await page.getByTestId('setup-settings').getByTestId('config-load-input').setInputFiles(config);
  await startRun(page);
  const source = () =>
    page.evaluate(
      () =>
        (
          window as unknown as {
            __cala: {
              cells: {
                status(): {
                  lookback?: {
                    source?: { written: number; open: number; file: number; fileReason?: string };
                  };
                } | null;
              };
            };
          }
        ).__cala.cells.status()?.lookback?.source ?? null,
    );
  await expect
    .poll(async () => (await source())?.written ?? 0, { timeout: 120_000, intervals: [1000] })
    .toBeGreaterThan(0);
  const s = await source();
  expect(s).toMatchObject({ file: 0 });
  expect(s?.fileReason).toBeUndefined();
});

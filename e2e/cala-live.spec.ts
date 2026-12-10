import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, skipWithoutOpfs } from './fixtures.ts';
import { buildAvi, cellMovie } from '../apps/cala/src/__tests__/synth-avi.ts';
import { exportNpz, hasEntry, metaText } from './cala-helpers.ts';

/**
 * Cala on a live source: the simulator (`apps/cala/scripts/live-sim.mjs`)
 * streams a synthetic folder over a WebSocket at 200 fps; the app connects
 * with `?live=`, runs the pipeline on the unbounded stream (no frame count,
 * no scrubber) and ends when the stream ends.
 */
const PORT = 8790 + Number(process.env.TEST_PARALLEL_INDEX ?? 0);

let sim: ChildProcess | null = null;

test.afterEach(() => {
  sim?.kill();
  sim = null;
});

async function startSim(folder: string, extra: string[] = []): Promise<void> {
  sim = spawn(
    process.execPath,
    [
      join(import.meta.dirname, '../apps/cala/scripts/live-sim.mjs'),
      folder,
      '--port',
      String(PORT),
      // First: the simulator takes the first of a repeated option (a test may set its own --fps).
      ...extra,
      '--fps',
      '200',
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  await new Promise<void>((resolve, reject) => {
    sim!.stdout!.on('data', (d: Buffer) => {
      if (d.toString().includes('listening')) resolve();
    });
    sim!.on('exit', (code) => reject(new Error(`live-sim exited with ${code}`)));
  });
}

test('Cala: a live source streams through the pipeline to the end, as a one-session project', async ({
  page,
  browserName,
}) => {
  // Without OPFS (WebKit on Linux) the run's export is skipped: a live stream re-reads its past
  // frames only through OPFS.
  skipWithoutOpfs(browserName);
  const folder = mkdtempSync(join(tmpdir(), 'cala-live-e2e-'));
  // 450 frames: past the two 200-frame warm-ups, so frames are processed live. One real cell
  // (`cellMovie`'s at (12, 12)): the run's export needs a cell, and a plain noise movie gave one
  // only through false positives, which a run cannot rely on.
  const movie = cellMovie(32, 24, 450);
  writeFileSync(
    join(folder, '0.avi'),
    buildAvi({ width: 32, height: 24, frames: 450, payload: (f) => movie.payload(f) }),
  );
  writeFileSync(join(folder, 'metaData.json'), '{"frameRate":"20FPS"}');
  // Frame 7 is never sent: the stream stays contiguous, the gap is counted.
  await startSim(folder, ['--drop', '7']);

  // A stream has no folder: its run (project file, run file, export) is a zip at the end.
  const download = page.waitForEvent('download', { timeout: 60_000 });
  // `factors=0`: the stream as before the factor default (it ends at Discover's library).
  // `visitrate=off`: the visit rate is per 600 x 600 native px, so this 32 x 24 field would earn
  // under one visit in the whole stream; the cap is off and its one cell is found.
  await page.goto(`Cala/?live=ws://127.0.0.1:${PORT}&factors=0&debug&visitrate=off`);
  const header = page.getByRole('banner');
  await expect(header.getByText('32 × 24')).toBeVisible();
  await expect(header.getByText('live', { exact: true })).toBeVisible();
  // Unbounded: no total, no progress bar, no raw-file scrubber.
  await expect(page.getByTestId('pipeline-readout')).not.toContainText('/');
  await expect(page.getByRole('progressbar')).toHaveCount(0);
  await expect(page.getByTestId('tab-settings')).toBeVisible();
  await page.getByTestId('tab-more').click();
  await expect(page.getByTestId('tab-raw')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pipeline-status')).toHaveText('Done', { timeout: 30_000 });
  await expect(page.getByTestId('pipeline-readout')).toContainText('frame 449');
  await expect(page.getByTestId('live-readout')).toContainText('449 received');
  await expect(page.getByTestId('live-readout')).toContainText('1 missed at the source');
  // No file to re-read: no pass 2; the run simply ends.
  await expect(page.getByTestId('pass2-status')).toContainText('Live run ended');
  await expect(page.getByTestId('pass2-run')).toHaveCount(0);
  const live = await page.evaluate(() => {
    const c = (window as unknown as { __cala: { pipeline: { live(): unknown } } }).__cala;
    return c.pipeline.live() as { received: number; missed: number; dropped: number };
  });
  expect(live).toMatchObject({ received: 449, missed: 1, dropped: 0 });
  const zip = readFileSync((await (await download).path())!);
  const text = (name: string) => {
    const at = zip.indexOf(name);
    expect(at, name).toBeGreaterThan(-1);
    const start = zip.indexOf('{', at);
    return JSON.parse(zip.toString('utf8', start, zip.indexOf('\n}', start) + 2));
  };
  const project = text('calab-project/calab-project.json');
  expect(project.sessions).toMatchObject([{ id: '.', streams: [{ id: '.', role: 'live' }] }]);
  const run = text('/calab-run.json');
  expect(run.run).toMatchObject({ app: 'cala', status: 'finished', project: project.project.id });
  // The live traces are the run's result, at the run folder's root.
  expect(run.inputs).toMatchObject([{ role: 'live', stream: '.', frames: 449 }]);
  expect(run.results).toMatchObject([{ stream: '.', status: 'written', path: 'cala-export.npz' }]);
  expect(zip.indexOf(`runs/${run.run.id}/cala-export.npz`)).toBeGreaterThan(-1);
});

test('Cala: a live run can be stopped, and reconnects on restart', async ({
  page,
  browserName,
}) => {
  // Without OPFS (WebKit on Linux) the Stop control never appears; the cause is not diagnosed.
  skipWithoutOpfs(browserName);
  const folder = mkdtempSync(join(tmpdir(), 'cala-live-stop-e2e-'));
  writeFileSync(join(folder, '0.avi'), buildAvi({ width: 24, height: 16, frames: 4000 }));
  writeFileSync(join(folder, 'metaData.json'), '{"frameRate":"20FPS"}');
  await startSim(folder);

  await page.goto(`Cala/?live=ws://127.0.0.1:${PORT}&factors=0`);
  await expect(page.getByTestId('pipeline-readout')).toContainText('frame 4', { timeout: 30_000 });
  await page.getByTestId('strip-discover-end').click(); // "Stop the live run"
  await expect(page.getByTestId('pipeline-status')).toHaveText('Done', { timeout: 15_000 });
  await expect(page.getByTestId('pass2-status')).toContainText('Live run ended');
  // A restart connects again and streams from the start.
  await page.getByRole('button', { name: 'Restart' }).click();
  await expect(page.getByTestId('pipeline-status')).not.toHaveText('Done');
  await expect(page.getByTestId('pipeline-readout')).toContainText('frame 4', { timeout: 30_000 });
});

test('Cala: an unreachable live source reports an error', async ({ page, health }) => {
  const url = `ws://127.0.0.1:${PORT + 50}`;
  // Firefox and WebKit log the refused connection themselves, as a console error.
  const escaped = `${url}/`.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  health.expected.push(
    new RegExp(`can.t establish a connection to the server at ${escaped}`),
    new RegExp(`WebSocket connection to '${escaped}' failed`),
  );
  await page.goto('Cala/');
  await page.getByTestId('live-url').fill(url);
  await page.getByTestId('live-connect').click();
  // Connecting opens the stream's setup page (its settings, then Run); Run tries the source.
  await expect(page.getByTestId('setup-settings')).toBeVisible();
  // A live stream's Look-back level defaults to Standard before the stream connects.
  await expect(
    page.locator('[data-testid=lookback-level-standard][aria-checked=true]'),
  ).toBeVisible();
  await page.getByTestId('run-start').click();
  await expect(page.getByTestId('run-refused')).toContainText('Could not connect', {
    timeout: 15_000,
  });
  await expect(page.getByTestId('run-start')).toBeEnabled();
  // No run is left going: a recording opened next shows its own setup page.
  await page.getByTestId('project-close').click();
  const folder = mkdtempSync(join(tmpdir(), 'cala-after-live-e2e-'));
  writeFileSync(join(folder, '0.avi'), buildAvi({ width: 24, height: 16, frames: 3 }));
  await page.getByTestId('folder-input').setInputFiles(folder);
  await expect(page.getByTestId('setup-settings')).toBeVisible();
  await expect(page.getByTestId('project-row')).toHaveCount(1);
  // The stream's error is not carried over to the new project.
  await expect(page.getByTestId('run-refused')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test("Cala: a live stream runs Discover's look-back on its factors, then settles and extracts on them, by default", async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.setTimeout(300_000);
  const folder = mkdtempSync(join(tmpdir(), 'cala-live-factors-e2e-'));
  // 1,850 frames: three whole windows of 600 and a last one of 50.
  const movie = cellMovie(96, 96, 1850);
  writeFileSync(
    join(folder, '0.avi'),
    buildAvi({ width: 96, height: 96, frames: 1850, payload: (f) => movie.payload(f) }),
  );
  writeFileSync(join(folder, 'metaData.json'), '{"frameRate":"20FPS"}');
  // Slower than the other live tests: the slow loop must find cells before the stream ends.
  await startSim(folder, ['--fps', '100']);
  // The export then downloads instead of asking for a place.
  await page.addInitScript(() => {
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
  // No switch: a stream with Discover is a factor run by default.
  await page.goto(`Cala/?live=ws://127.0.0.1:${PORT}&debug`);
  await expect(page.getByTestId('pipeline-status')).toHaveText('Done', { timeout: 120_000 });
  await expect(page.getByTestId('live-stage-note')).toContainText('factors');
  // The settle on the factors, then Extract on them, by themselves.
  await expect(page.getByTestId('pass2-status')).toContainText(
    "Extract done (on the stream's factors",
    { timeout: 180_000 },
  );
  const settle = await page.evaluate(() => {
    const c = (
      window as unknown as {
        __cala: {
          cells: {
            status(): {
              final: boolean;
              lookback?: {
                settle?: { source?: string; fed: number; done: boolean };
                error?: string;
              };
            } | null;
          };
          pipeline: {
            live(): { received: number; missed: number; dropped: number } | null;
            processed(): number;
          };
        };
      }
    ).__cala;
    const st = c.cells.status();
    return {
      final: st?.final,
      settle: st?.lookback?.settle,
      error: st?.lookback?.error ?? null,
      live: c.pipeline.live(),
      processed: c.pipeline.processed(),
    };
  });
  expect(settle.final).toBe(true);
  expect(settle.settle).toMatchObject({ source: 'factors', done: true });
  expect(settle.settle!.fed).toBeGreaterThan(0);
  // Look-back ran behind the stream without an error, and held no frame back: every frame sent
  // was taken in.
  expect(settle.error).toBeNull();
  expect(settle.live).toMatchObject({ received: 1850, missed: 0, dropped: 0 });
  // The export: Extract's traces, the live traces, the sources and the note.
  const npz = await exportNpz(page);
  const meta = metaText(npz);
  for (const name of ['traces.npy', 'traces_signed.npy', 'traces_live.npy', 'keep_mask.npy'])
    expect(hasEntry(npz, name), name).toBe(true);
  expect(meta).toContain('"format_version":10');
  // The stream's keep region, and no trace solve met a missing sample in Discover or look-back.
  expect(meta).toMatch(/"keep":\{"mask":"keep_mask","area_px":[1-9]/);
  expect(meta).toMatch(/"frames_with_missing":\{"discover":0,"lookback":(0|null),/);
  expect(meta).toContain('"settle_source":"factors"');
  // Discover's look-back read written factor windows (and maybe the open one), never a file.
  const source = /"lookback_source":(\{[^}]*\})/.exec(meta);
  expect(source, 'lookback_source').not.toBeNull();
  const lb = JSON.parse(source![1]) as {
    written: number;
    open: number;
    file: number;
    file_reason: string | null;
  };
  expect(lb.written).toBeGreaterThan(0);
  expect(lb).toMatchObject({ file: 0, file_reason: null });
  expect(meta).toContain('"source":"factors"');
  expect(meta).toContain('there was no file to re-read');
  // Extract solved the windows from the factors (the factor extractor).
  expect(meta).toContain('"extract_engine":"factors"');
  expect(meta).toMatch(/"factor_windows_projected":[1-9]/);
});

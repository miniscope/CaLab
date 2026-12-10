import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from './fixtures.ts';
import { buildAvi, pixelAt } from '../apps/cala/src/__tests__/synth-avi.ts';
import { noFileSystemAccess, openMoreTab, startRun } from './cala-helpers.ts';

/**
 * Cala is a beta app: a landing card, built at /CaLab/Cala/. This drives
 * the real path: a folder of synthetic AVIs picked through the directory input,
 * parsed by the wasm AviHeader inside the frame worker, frames transferred
 * back and drawn on the canvas.
 */
test('Cala: the landing page lists it as a beta and its start page loads cleanly', async ({
  page,
}) => {
  await page.goto('./');
  const card = page
    .getByRole('link')
    .filter({ has: page.getByRole('heading', { level: 2, name: 'Cala', exact: true }) });
  await expect(card).toContainText('Beta');
  await card.click();
  await expect(page).toHaveURL(/\/CaLab\/Cala\/$/);
  // The start page: the folder picker, no run state (console errors fail the test via fixtures).
  await expect(page.getByRole('button', { name: 'Open a Miniscope folder' })).toBeVisible();
  await expect(page.getByTestId('folder-input')).toBeAttached();
});

test('Cala: a Miniscope folder opens, scrubs and plays from the worker', async ({ page }) => {
  await page.goto('Cala/');
  await expect(page.getByRole('heading', { level: 1, name: 'Cala' })).toBeVisible();

  const width = 24;
  const height = 16;
  // A real directory on disk, so the input's webkitRelativePath grouping is exercised.
  const dir = mkdtempSync(join(tmpdir(), 'cala-e2e-'));
  const folder = join(dir, 'My_V4_Miniscope');
  mkdirSync(folder);
  [
    { frames: 3, frameOffset: 0 },
    { frames: 3, frameOffset: 3 },
  ].forEach((o, i) => {
    writeFileSync(join(folder, `${i}.avi`), buildAvi({ width, height, ...o }));
  });
  writeFileSync(join(folder, 'metaData.json'), '{"frameRate":"20FPS","framesPerFile":3}');
  await page.getByTestId('folder-input').setInputFiles(folder);

  // Opening shows the setup page: the session and the settings; nothing runs before Run.
  await expect(page.getByTestId('setup-settings')).toBeVisible();
  await expect(page.getByTestId('project-row')).toHaveCount(1);
  await expect(page.getByTestId('pipeline-status')).toHaveCount(0);
  // The files' rate is shown; the override is offered, empty and unmarked.
  await expect(page.getByTestId('fact-fps')).toContainText('from metaData.json');
  await expect(page.getByTestId('fps-override-input')).toHaveValue('');
  await expect(page.getByTestId('fps-override')).not.toHaveClass(/--needed/);
  // Run opens the run page, which starts at once.
  await startRun(page);

  // The raw-file player lives in a tab under More; the recording facts in the Settings tab.
  await openMoreTab(page, 'Raw file');
  await expect(page.getByTestId('frame-readout')).toContainText('1 / 6');
  const header = page.getByRole('banner');
  await expect(header.getByText('24 × 16')).toBeVisible();
  await expect(header.getByText('6 frames')).toBeVisible();
  await page.getByTestId('tab-settings').click();
  const info = page.locator('[data-panel-id="info"]');
  await expect(info).toContainText('24 × 16 px, 8-bit (GREY)');
  await expect(info).toContainText('20.00 Hz from metaData.json');
  await expect(info).toContainText('60.0 Hz (declared by the writer, ignored)');

  // Discover finished; Extract may not follow on a recording with no cells.
  await expect(page.getByTestId('pipeline-status')).toHaveText(/^(Discover done|Done)$/, {
    timeout: 20_000,
  });
  // The run rail's Discover segment carries the exact frame count.
  await expect(page.getByTestId('run-step-discover')).toHaveAttribute('title', /6 \/ 6 frames/);
  // The work display is in the Compute tab, with its fixed ranges and honest empty values.
  await page.getByTestId('tab-compute').click();
  await expect(page.getByTestId('work-display')).toBeVisible();
  await expect(page.getByTestId('work-legend')).toContainText('Final settle');
  await page.getByRole('tab', { name: 'Run' }).click();
  await expect(page.getByTestId('step-panel-discover')).toContainText('Discover');
  await expect(page.getByTestId('run-step-discover')).toHaveAttribute('data-state', 'done');
  await page.getByRole('tab', { name: 'History' }).click();
  await page.getByTestId('history-group').getByRole('radio', { name: 'Motion' }).click();
  await expect(page.getByTestId('history-motion')).toBeVisible();
  // Expanding swaps History into the large area; one click restores the field of view.
  await page.getByTestId('history-expand').click();
  await expect(page.getByTestId('history-expanded')).toBeVisible();
  await page.getByTestId('history-expand').first().click();
  await expect(page.getByTestId('history-expanded')).toHaveCount(0);
  // The cells panel is up; six frames are too few for the slow loop to start.
  await expect(page.getByTestId('cells-view')).toBeVisible();
  await expect(page.getByTestId('cells-readout')).toHaveText('0');
  // The Speed block, in the Compute tab: Max by default; Fixed shows the target and persists.
  await page.getByTestId('tab-compute').click();
  const speed = page.getByTestId('speed-control');
  await expect(speed).toHaveAttribute('data-mode', 'max');
  await expect(page.getByTestId('csettle-toggle')).toHaveCount(0);
  await page.getByTestId('speed-mode-fixed').click();
  await expect(speed).toHaveAttribute('data-mode', 'fixed');
  await expect(page.getByTestId('speed-headline')).toContainText('fps');
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('cala.speed.v1')))
    .toContain('"mode":"fixed"');
  // Curve mode: a preset in place of the thumb, the plan drawn over the whole strip, and it persists.
  await page.getByTestId('speed-mode-curve').click();
  await expect(speed).toHaveAttribute('data-mode', 'curve');
  await expect(page.getByTestId('speed-preset')).toHaveValue('find-fast');
  await expect(page.getByTestId('speed-slider')).toHaveCount(0);
  await expect(page.getByTestId('speed-status')).toContainText('Max to 50 %');
  await expect(page.getByTestId('work-plan')).toHaveCount(1);
  await page.getByTestId('speed-preset').selectOption('step-down');
  await expect(page.getByTestId('speed-status')).toContainText('every frame seen');
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('cala.speed.v1')))
    .toContain('"preset":"step-down"');
  await page.getByTestId('speed-mode-max').click();
  await expect(speed).toHaveAttribute('data-mode', 'max');
  await expect(page.getByTestId('work-plan')).toHaveCount(0);
  // Quality control: the convergence strip, the cell table and the overlay modes.
  await expect(page.getByTestId('convergence-status')).toContainText('Waiting for cells');
  await page.getByRole('tab', { name: 'Cell', exact: true }).click();
  await expect(page.getByTestId('cell-empty')).toContainText('Click a cell');
  await page.getByRole('tab', { name: 'QC', exact: true }).click();
  await expect(page.getByTestId('qc-counts')).toContainText('QC starts once');
  // A wide image opens with the overlay legend card open.
  await expect(page.getByTestId('fov-legend-chip')).toHaveAttribute('aria-expanded', 'true');
  await page.getByTestId('color-mode').selectOption('peakSnr');
  await expect(page.getByTestId('color-legend')).toContainText('drives pass/fail');
  await page.getByTestId('residual-toggle').check();
  // One field of view: overlay modes, views, zoom with a minimap, back to Fit.
  // A frame view takes outlines; Max so far takes whole footprints until an overlay is picked.
  const overlay = page.getByTestId('overlay-mode');
  const views = page.getByTestId('view-select');
  await expect(overlay.getByRole('radio', { name: 'Contours' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await views.getByRole('radio', { name: 'Max so far' }).click();
  await expect(page.getByTestId('fov-hud')).toContainText('Max so far');
  await expect(overlay.getByRole('radio', { name: 'Footprints' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await views.getByRole('radio', { name: 'Bg removed' }).click();
  await overlay.getByRole('radio', { name: 'Footprints' }).click();
  await expect(overlay.getByRole('radio', { name: 'Footprints' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await views.getByRole('radio', { name: 'Raw' }).click();
  await expect(page.getByTestId('fov-hud')).toContainText('Raw');
  await views.getByRole('radio', { name: 'Residual' }).click();
  await expect(page.getByTestId('fov-hud')).toContainText('Residual');
  await views.getByRole('radio', { name: 'Bg removed' }).click();
  await expect(page.getByTestId('fov-minimap')).toHaveCount(0);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(page.getByTestId('fov-zoom')).toHaveText('150%');
  await expect(page.getByTestId('fov-minimap')).toBeVisible();
  await page.getByRole('button', { name: 'Fit', exact: true }).click();
  await expect(page.getByTestId('fov-zoom')).toHaveText('100%');
  await expect(page.getByTestId('fov-minimap')).toHaveCount(0);

  // Raw gray levels: fitted range off (full scale), scrub to global frame 4 (file 1).
  await openMoreTab(page, 'Raw file');
  await page.getByLabel('Fixed range (fitted once, held)').uncheck();
  await page.getByRole('slider', { name: 'Frame' }).fill('4');
  await expect(page.getByTestId('frame-readout')).toContainText('5 / 6');
  await expect
    .poll(async () =>
      page.getByTestId('frame-canvas').evaluate((el) => {
        const c = el as HTMLCanvasElement;
        const d = c.getContext('2d')!.getImageData(0, 0, 2, 2).data;
        // (x, y): (0,0) (1,0) (0,1) (1,1), red channel.
        return [d[0], d[4], d[8], d[12]];
      }),
    )
    .toEqual([pixelAt(4, 0, 0), pixelAt(4, 0, 1), pixelAt(4, 1, 0), pixelAt(4, 1, 1)]);

  // Playback runs from frame 0 and stops at the end.
  await page.getByRole('slider', { name: 'Frame' }).fill('0');
  await page.getByRole('button', { name: 'Play' }).click();
  await expect(page.getByTestId('frame-readout')).toContainText('6 / 6', { timeout: 10_000 });
  await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
});

test('Cala: a phone-wide window stacks the rail above the image, with no sideways scroll', async ({
  page,
}) => {
  await page.setViewportSize({ width: 400, height: 860 });
  await page.goto('Cala/');
  const dir = mkdtempSync(join(tmpdir(), 'cala-e2e-'));
  const folder = join(dir, 'My_V4_Miniscope');
  mkdirSync(folder);
  writeFileSync(join(folder, '0.avi'), buildAvi({ width: 24, height: 16, frames: 3 }));
  await page.getByTestId('folder-input').setInputFiles(folder);
  // The files record no frame rate: the override gives the run one.
  await page.getByTestId('fps-override-input').fill('20');
  await page.getByTestId('fps-override-input').press('Tab');
  await expect(page.getByTestId('run-start')).toBeEnabled();
  // The setup page fits the phone width too, with Run reachable.
  await expect(page.getByTestId('setup-settings')).toBeVisible();
  const setup = await page.evaluate(() =>
    ['html', '.cala-project'].map((sel) => {
      const el = document.querySelector(sel)!;
      return { sel, scroll: el.scrollWidth, client: el.clientWidth };
    }),
  );
  for (const w of setup) expect(w.scroll, w.sel).toBeLessThanOrEqual(w.client);
  await startRun(page);

  await expect(page.locator('.cala-main')).toHaveClass(/cala-main--narrow/);
  // The run started: no refusal and no stopped-run error in the rail.
  await expect(page.getByTestId('run-refused')).toHaveCount(0);
  await expect(page.locator('.cala-run .error-card')).toHaveCount(0);
  const rail = (await page.locator('.cala-main__rail').boundingBox())!;
  const fov = (await page.locator('.cala-main__fov').boundingBox())!;
  expect(rail.y + rail.height).toBeLessThanOrEqual(fov.y);
  const widths = await page.evaluate(() =>
    ['html', '.cala-main', '.compact-header', '.cala-side-tabs__bar'].map((sel) => {
      const el = document.querySelector(sel)!;
      return { sel, scroll: el.scrollWidth, client: el.clientWidth };
    }),
  );
  for (const w of widths) expect(w.scroll, w.sel).toBeLessThanOrEqual(w.client);
  // On a phone-wide image the overlay legend starts as its one-line chip, not a card over the image.
  const chip = page.getByTestId('fov-legend-chip');
  await expect(chip).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('color-mode')).toBeHidden();
  await chip.click();
  await expect(page.getByTestId('color-mode')).toBeVisible();
  // Run, Cell, QC, History, Compute and Settings in the row; the diagnostics behind More.
  await expect(page.getByRole('tab')).toHaveText([
    'Run',
    'Cell',
    'QC',
    'History',
    'Compute',
    'Settings',
    /^More/,
  ]);
  await page.getByTestId('tab-settings').click();
  await expect(page.locator('[data-panel-id="info"]')).toContainText('24 × 16 px');
  // The frame rate missing from the files is a warning pair (tint, icon, text) above the facts.
  await expect(page.getByTestId('recording-warnings')).toContainText('No frame rate found');
});

test("Cala: a recording whose files don't record the frame rate runs once the override is set", async ({
  page,
}) => {
  await page.goto('Cala/');
  const dir = mkdtempSync(join(tmpdir(), 'cala-e2e-'));
  const folder = join(dir, 'My_V4_Miniscope');
  mkdirSync(folder);
  writeFileSync(join(folder, '0.avi'), buildAvi({ width: 24, height: 16, frames: 3 }));
  await page.getByTestId('folder-input').setInputFiles(folder);
  await expect(page.getByTestId('setup-settings')).toBeVisible();

  // Run is held, with the reason, and the override sits beside the Frame rate tile.
  await expect(page.getByTestId('fact-fps')).toContainText('unknown');
  await expect(page.getByTestId('run-start')).toBeDisabled();
  await expect(page.getByTestId('run-hold')).toHaveText(
    /Set the frame rate: the files don't record it/,
  );
  const override = page.getByTestId('fps-override-input');
  await expect(override).toBeVisible();
  await expect(page.getByTestId('fps-override')).toHaveClass(/cala-setup__fps-override--needed/);
  await page.getByTestId('run-hold-show').click();
  await expect(override).toBeFocused();

  await override.fill('30');
  await override.press('Tab');
  await expect(page.getByTestId('fact-fps')).toContainText('30');
  await expect(page.getByTestId('fact-fps')).toContainText('override');
  await expect(page.getByTestId('fps-override')).not.toHaveClass(/--needed/);
  await expect(page.getByTestId('run-hold')).toHaveCount(0);
  await expect(page.getByTestId('run-start')).toBeEnabled();
  await startRun(page);
  await expect(page.locator('.cala-main')).toBeVisible();
  await expect(page.getByTestId('run-refused')).toHaveCount(0);
  await expect(page.locator('.cala-run .error-card')).toHaveCount(0);
});

test('Cala: a timeStamps.csv that does not match the frames is a warning on the setup page and in the run record', async ({
  page,
}) => {
  await page.goto('Cala/?debug');
  const folder = mkdtempSync(join(tmpdir(), 'cala-stamps-e2e-'));
  writeFileSync(join(folder, '0.avi'), buildAvi({ width: 24, height: 16, frames: 6 }));
  writeFileSync(join(folder, 'metaData.json'), '{"frameRate":"20FPS"}');
  // Five rows for six frames: a dropped frame.
  const rows = Array.from({ length: 5 }, (_, f) => `${f},${f * 50},0`);
  writeFileSync(
    join(folder, 'timeStamps.csv'),
    `Frame Number,Time Stamp (ms),Buffer Index\n${rows.join('\n')}\n`,
  );
  await page.getByTestId('folder-input').setInputFiles(folder);
  const warning = page.getByTestId('timestamp-fallback');
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('5 rows but the videos have 6 frames');
  await expect(warning).toContainText('frame rate');
  await startRun(page);
  await page.getByTestId('tab-settings').click();
  await expect(page.getByTestId('recording-warnings')).toContainText(
    '5 rows but the videos have 6',
  );
  const record = await page.evaluate(
    () =>
      (
        window as unknown as {
          __cala: { runRecord(): { input: { frame_times_fallback: unknown } } };
        }
      ).__cala.runRecord().input.frame_times_fallback,
  );
  expect(record).toEqual([{ session: null, timestamp_rows: 5, frames: 6, times: 'rate' }]);
});

test('Cala: a target speed chosen on the setup page is what the run starts with', async ({
  page,
}) => {
  await page.goto('Cala/?debug');
  const folder = mkdtempSync(join(tmpdir(), 'cala-setup-speed-e2e-'));
  writeFileSync(join(folder, '0.avi'), buildAvi({ width: 24, height: 16, frames: 6 }));
  writeFileSync(join(folder, 'metaData.json'), '{"frameRate":"20FPS"}');
  await page.getByTestId('folder-input').setInputFiles(folder);
  await page.getByTestId('params-advanced').locator('summary').first().click();
  const speed = page.getByTestId('setup-speed');
  await speed.getByRole('radio', { name: 'Fixed' }).click();
  await startRun(page);
  await expect(page.getByTestId('pipeline-status')).toHaveText(/^(Discover done|Done)$/);
  const first = await page.evaluate(() => {
    const rec = JSON.stringify(
      (window as unknown as { __cala: { runRecord(): unknown } }).__cala.runRecord(),
    );
    return /"target_speed":\{"changes":\[\{[^}]*"fps":([0-9.]+)/.exec(rec)?.[1] ?? null;
  });
  expect(Number(first)).toBeGreaterThan(0);
});

test('Cala: a run with Find new cells off and no seed still ends with its final library and export', async ({
  page,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'cala-no-new-cells-e2e-'));
  writeFileSync(join(folder, '0.avi'), buildAvi({ width: 24, height: 16, frames: 120 }));
  writeFileSync(join(folder, 'metaData.json'), '{"frameRate":"20FPS"}');
  await noFileSystemAccess(page);
  await page.goto('Cala/?debug');
  await page.getByTestId('folder-input').setInputFiles(folder);
  await page.getByTestId('run-more-settings').uncheck();
  // Without a file-system folder, the finished run's results arrive as a download.
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await startRun(page);
  await download;
  expect(
    await page.evaluate(
      () =>
        (
          window as unknown as { __cala: { cells: { status(): { final: boolean } | null } } }
        ).__cala.cells.status()?.final ?? null,
    ),
  ).toBe(true);
});

test('Cala: a folder without Miniscope videos reports an error', async ({ page }) => {
  await page.goto('Cala/');
  await page
    .getByTestId('files-input')
    .setInputFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') }]);
  await expect(page.getByRole('alert')).toContainText('No Miniscope video found');
});

test('Cala: long-session cell overview stays compact and navigates beyond retained detail', async ({
  page,
}) => {
  await page.goto('Cala/?debug');
  const folder = mkdtempSync(join(tmpdir(), 'cala-overview-e2e-'));
  writeFileSync(join(folder, '0.avi'), buildAvi({ width: 24, height: 16, frames: 6 }));
  writeFileSync(join(folder, 'metaData.json'), '{"frameRate":"20FPS"}');
  await page.getByTestId('folder-input').setInputFiles(folder);
  await startRun(page);
  await expect(page.getByTestId('pipeline-status')).toHaveText(/^(Discover done|Done)$/);
  // Seed the display stores, not the solver: this exercises chart rendering and
  // navigation late in a recording without processing a million video frames.
  await page.evaluate(() => {
    const c = (
      window as unknown as {
        __cala: { cells: import('../apps/cala/src/lib/cell-store.ts').CellStore };
      }
    ).__cala.cells;
    c.reset(1000);
    c.history().push(0, 1, [7], [100]);
    c.onBatch(
      999_996,
      4,
      {
        version: 1,
        ids: new Uint32Array([7]),
        traces: new Float32Array([1, 2, 3, 4]),
        swapMs: 0,
        solveMs: 0,
        forwardMs: 0,
        discovering: false,
        forwardedFrames: 0,
        droppedFrames: 0,
        forwardWaits: 0,
        forwardWaitMs: 0,
        slowFrame: 0,
        qcOn: false,
      },
      { readMs: 0, preprocessMs: 0, motionMs: 0, otherMs: 0, traceMs: 0 },
    );
    c.select(7);
  });
  const viewer = page.getByTestId('cell-trace');
  await expect(viewer).toBeVisible();
  await expect(page.getByTestId('cell-trace-history-note')).toContainText('overview only');
  const overview = viewer.locator('.trace-overview canvas');
  await expect(overview).toHaveCSS('height', '24px');
  // The first event remains visible in the summary despite detail eviction.
  expect(
    await page.evaluate(() => {
      const c = (
        window as unknown as {
          __cala: { cells: import('../apps/cala/src/lib/cell-store.ts').CellStore };
        }
      ).__cala.cells;
      return c.history().overview(7).values.includes(100);
    }),
  ).toBe(true);
  await overview.click({ position: { x: 2, y: 12 } });
  await expect(page.getByTestId('cell-trace-range')).not.toContainText('live');
  await expect(viewer.locator('.uplot canvas')).toBeVisible();
});

test('Cala: live peak SNR reads the session so far and says so', async ({ page }) => {
  await page.goto('Cala/?debug');
  const folder = mkdtempSync(join(tmpdir(), 'cala-live-snr-e2e-'));
  writeFileSync(join(folder, '0.avi'), buildAvi({ width: 24, height: 16, frames: 6 }));
  writeFileSync(join(folder, 'metaData.json'), '{"frameRate":"20FPS"}');
  await page.getByTestId('folder-input').setInputFiles(folder);
  await startRun(page);
  await expect(page.getByTestId('pipeline-status')).toHaveText(/^(Discover done|Done)$/);
  // Seed the display stores: a clean cell that fired in the first half of 4000 frames and is
  // quiet in the last minute, with a monitor row that says low SNR (its 60 s window).
  await expect
    .poll(() =>
      page.evaluate(() => {
        const c = (
          window as unknown as {
            __cala: { cells: import('../apps/cala/src/lib/cell-store.ts').CellStore };
          }
        ).__cala.cells;
        c.reset(1000);
        const n = 4000;
        const x = new Float32Array(n);
        let v = 0;
        let s = 1;
        for (let t = 0; t < n; t++) {
          s = (s * 1103515245 + 12345) % 2147483648;
          v *= Math.exp(-1 / 12);
          if (t < 2000 && t % 90 === 7) v += 12;
          x[t] = Math.max(0, v + 1.2 * (s / 2147483648 - 0.5));
        }
        c.history().push(0, n, [7], x);
        const row = {
          id: 7,
          slot: 0,
          ageFrames: n,
          frames: 1200,
          peakSnr: 3,
          eventRate: 0,
          projR: 0.9,
          vif: 1,
          maxOverlap: 0,
          maxNeighbourR: NaN,
          maxNeighbourId: -1,
          fpError: 0,
          motionR2: NaN,
          nNeighbours: 0,
          fpLastR: NaN,
          slowFrac: 0,
          zeroFrac: 0,
          diffSkew: 0,
          fpRadiusPx: 4,
          flags: 1,
          pass: false,
        };
        c.replaceQc({
          frame: n,
          version: 1,
          rows: [row],
          byId: new Map([[7, row]]),
          neighbours: new Map([[7, []]]),
          global: {
            frames: n,
            cells: 1,
            cellsMeasured: 1,
            explained: NaN,
            residualExcess: NaN,
            addsPerMin: NaN,
            removesPerMin: NaN,
            footprintChangesPerMin: NaN,
            snrMedian: 3,
            passFrac: 0,
            pairFrac: NaN,
            stableCells: NaN,
            fpStability: NaN,
            traceSigmaChange: NaN,
            stableFrac: NaN,
          },
          residual: { blocksWide: 0, blocksHigh: 0, blockPx: 1, values: new Float32Array(0) },
          buildMs: 0,
        });
        // The app loads the live statistics with the run's params; settle measures every cell.
        c.settleLiveQc();
        c.select(7);
        return c.qc()?.byId.get(7)?.snrSpan?.scope ?? null;
      }),
    )
    .toBe('live');
  await page.getByRole('tab', { name: 'Cell', exact: true }).click();
  await expect(page.getByTestId('cell-qc-verdict')).toContainText('passes');
  await expect(page.locator('[data-metric="peakSnr"]')).toHaveAttribute(
    'title',
    /session so far, frames 0–3,999 \(Discover traces\); it settles when Extract finishes/,
  );
});

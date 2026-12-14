import type { Page } from '@playwright/test';
import { test, expect, skipWithoutOpfs } from './fixtures.ts';
import { buildAvi, cellMovie } from '../apps/cala/src/__tests__/synth-avi.ts';

/**
 * The factors inspector of a saved result ("Show factors" in the Result tab's Advanced section).
 * Chromium: the folder picker returns a folder of the origin-private file system holding the
 * recording, as a picked folder would be, so the run writes its result there and View results
 * opens it in the same page, whose compress worker still holds the run's factors (`?factors=file`,
 * the CPU route, which runs headless). `fwait` makes the Final settle wait for the compressor's last
 * window: without it a slow machine whose compressor is more than a window behind at Discover's
 * end re-reads the file, and the run keeps no factors. Raw is the replay frame: every frame of the
 * recording re-read and preprocessed by the replay path, compared with the compressor's kept input
 * frames. After a reload the page holds no factors: the toggle is disabled with the reason.
 */

// Two 600-frame windows and a short last one (600, 600, 50), with kept input frames at 150, 450,
// 750, 1050; 100 px: two tiles a side on grid A, three on grid B.
const FRAMES = 1250;
const SIDE = 100;

/**
 * Write `files` (paths relative to the folder, `/`-separated; bytes as base64 or text) into the
 * origin-private folder `rec`, have the picker return it, and open cala at `query`.
 */
async function plantFolder(
  page: Page,
  files: { path: string; base64?: string; text?: string }[],
  query: string,
): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { showDirectoryPicker: () => Promise<unknown> }).showDirectoryPicker =
      async () => (await navigator.storage.getDirectory()).getDirectoryHandle('rec');
  });
  await page.goto(`Cala/${query}`);
  await page.evaluate(async (files) => {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry('rec', { recursive: true }).catch(() => {});
    const rec = await root.getDirectoryHandle('rec', { create: true });
    for (const f of files) {
      const parts = f.path.split('/');
      let dir = rec;
      for (const d of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(d, { create: true });
      const w = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable();
      const data =
        f.base64 !== undefined ? Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0)) : f.text!;
      await w.write(data as FileSystemWriteChunkType);
      await w.close();
    }
  }, files);
}

/** A cell movie of `frames` frames, `side` px a side, as an AVI in base64. */
function aviBase64(side: number, frames: number): string {
  const movie = cellMovie(side, side, frames);
  return Buffer.from(
    buildAvi({ width: side, height: side, frames, payload: (f) => movie.payload(f) }),
  ).toString('base64');
}

/** The recording (one folder) in the origin-private folder `rec`, cala opened at `query`. */
async function plantRecording(page: Page, query = '?factors=file&debug&fwait'): Promise<void> {
  await plantFolder(
    page,
    [
      { path: '0.avi', base64: aviBase64(SIDE, FRAMES) },
      { path: 'metaData.json', text: `{"frameRate":"20FPS","framesPerFile":${FRAMES}}` },
    ],
    query,
  );
}

/** The inspector's page parts that scroll (scroll height past client height), by class. */
async function scrolling(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [
      document.scrollingElement,
      ...document.querySelectorAll('.cala-main, .cala-main__fov, .cala-factors'),
    ]
      .filter((e): e is Element => !!e && e.scrollHeight > e.clientHeight + 1)
      .map((e) => (e === document.scrollingElement ? 'document' : e.className)),
  );
}

/** Records whether the image's placeholder ever appears from now on (`placeholderSeen`). */
async function watchPlaceholder(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __placeholder: boolean };
    w.__placeholder = false;
    const image = document.querySelector('[data-testid="factors-image"]')!;
    new MutationObserver(() => {
      if (image.querySelector('[data-testid="factors-empty"]')) w.__placeholder = true;
    }).observe(image, { childList: true, subtree: true, characterData: true });
  });
}

/** Pixels of the overlay with any opacity inside tile A (0, 0), its border lines left out. */
async function tileInk(page: Page): Promise<number> {
  return page.getByTestId('factors-overlay').evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(3, 3, 58, 58).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return n;
  });
}

const placeholderSeen = (page: Page): Promise<boolean> =>
  page.evaluate(() => (window as unknown as { __placeholder: boolean }).__placeholder);

test('Cala: a saved result shows its run factors, and says why not after a reload', async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.skip(browserName !== 'chromium', 'the origin-private folder stands in for a picked folder');
  test.setTimeout(400_000);
  const errors: Error[] = [];
  page.on('pageerror', (e) => errors.push(e));
  await plantRecording(page);
  await page.getByRole('button', { name: 'Open a Miniscope folder' }).click();
  await expect(page.getByTestId('setup-settings')).toBeVisible();
  await page.getByTestId('run-start').click();
  await expect(page.getByTestId('session-run-status')).toContainText('results written', {
    timeout: 360_000,
  });
  await expect(page.getByTestId('pass2-status')).toContainText('Extract done (from the file)', {
    timeout: 120_000,
  });
  await page.getByTestId('back-to-project').click();
  await page.getByTestId('view-current').click();
  await expect(page.getByTestId('result-view')).toBeVisible();

  await page.getByTestId('result-advanced').locator('summary').click();
  const toggle = page.getByTestId('factors-toggle');
  await expect(toggle).toBeEnabled();
  await page.setViewportSize({ width: 1440, height: 900 });
  await toggle.check();
  const inspector = page.getByTestId('factors-inspector');
  await expect(inspector).toBeVisible();
  // The session's first frame, its difference from the rebuild on the fixed ±3σ scale: Raw is
  // the replay frame, on every frame.
  await expect(page.getByTestId('factors-readout')).toContainText('frame 0 ·');
  await expect(page.getByTestId('factors-legend')).toContainText('purple −3 to orange +3');
  await expect(page.getByTestId('factors-empty')).toHaveCount(0);
  await expect(inspector).toContainText(
    'The Final settle read the factors; Extract replayed the file.',
  );
  await expect(inspector).toContainText('3 windows of up to 600 frames');
  // The replay frames against the compressor's input at the four kept frames.
  await expect(page.getByTestId('factors-raw-source')).toContainText(
    'Raw: replay frames · vs the compress input',
  );
  await expect(page.getByTestId('factors-raw-source')).toContainText('σ median (4/4 kept frames)', {
    timeout: 30_000,
  });
  // The image's box within the inspector (the app shell may scroll a pixel sideways under it).
  const box = async () => {
    const [b, i] = await Promise.all([
      page.getByTestId('factors-image').boundingBox(),
      inspector.boundingBox(),
    ]);
    return b && i ? { ...b, x: b.x - i.x, y: b.y - i.y } : null;
  };
  const startBox = await box();
  for (const mode of ['Raw', 'Rebuilt', 'Leftover']) {
    await page.getByTestId('factors-mode').getByRole('radio', { name: mode }).click();
    await expect(page.getByTestId('factors-empty')).toHaveCount(0);
    expect(await box()).toEqual(startBox);
  }
  // A tile: its components open in the right column in place of the tabs (the image keeps its
  // size), one row per kept component with its spatial image and its time course.
  const plot = page.locator('.cala-run__timeline');
  const plotBox = await plot.boundingBox();
  expect(plotBox?.height).toBeGreaterThan(50);
  await page.getByTestId('factors-overlay').click({ position: { x: 10, y: 10 } });
  await expect(page.getByTestId('factors-tile')).toContainText('Tile A at (0, 0) px');
  await expect(page.getByTestId('factors-spectrum')).toBeVisible();
  await expect(page.getByTestId('factors-tile-hint')).toContainText('components are on the right');
  await expect(page.getByTestId('tab-result')).toBeHidden();
  const rank = Number(await page.getByTestId('factors-panel-rank').textContent());
  expect(rank).toBeGreaterThan(0);
  const rows = page.getByTestId('factors-component-row');
  await expect(rows).toHaveCount(rank);
  await expect(page.getByTestId('factors-component-spatial')).toHaveCount(rank);
  await expect(page.getByTestId('factors-component-trace')).toHaveCount(rank);
  await expect(rows.first().getByTestId('factors-component-rho')).toContainText('/ 0.20');
  // A row click tints its component over the tile on the image; a second click clears it.
  const inkBefore = await tileInk(page);
  await rows.first().click();
  await expect(rows.first().getByTestId('factors-component-pick')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect.poll(() => tileInk(page)).toBeGreaterThan(inkBefore + 100);
  await rows.first().click();
  await expect(rows.first().getByTestId('factors-component-pick')).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect.poll(() => tileInk(page)).toBe(inkBefore);
  await rows.first().click();
  expect(await box()).toEqual(startBox);
  expect(await scrolling(page)).toEqual([]);
  // Close brings the tabs back as they were (the Result tab's plot at its size), and a click on
  // the tile opens the panel again.
  await page.getByTestId('factors-panel-close').click();
  await expect(page.getByTestId('tab-result')).toBeVisible();
  await expect
    .poll(async () => {
      const after = await plot.boundingBox();
      return [after?.width, after?.height];
    })
    .toEqual([plotBox?.width, plotBox?.height]);
  await page.getByTestId('factors-overlay').click({ position: { x: 10, y: 10 } });
  await expect(page.getByTestId('factors-tile')).toContainText('Tile A at (0, 0) px');
  await rows.first().click();

  // Across window boundaries, both ways, in a view without kept-frame snapping: the image never
  // shows a placeholder while the next window is read (the last frame stays up).
  await page.getByTestId('factors-mode').getByRole('radio', { name: 'Rebuilt' }).click();
  await watchPlaceholder(page);
  const slider = page.getByTestId('factors-frame');
  // Out to a window not yet read and straight back: the late read of window 2 is dropped.
  await slider.evaluate((el: HTMLInputElement) => {
    for (const v of ['1249', '10']) {
      el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await expect(page.getByTestId('factors-readout')).toContainText('frame 10 · window 0');
  await expect(page.getByTestId('factors-readout')).toContainText('mean rank');
  await page.waitForTimeout(500);
  await expect(page.getByTestId('factors-readout')).toContainText('frame 10 · window 0');
  await expect(page.getByTestId('factors-readout')).toContainText('mean rank');
  for (const [f, w] of [
    [600, 1],
    [599, 0],
    [600, 1],
    [1200, 2],
    [1199, 1],
    [1249, 2],
  ] as const) {
    await slider.fill(String(f));
    await expect(page.getByTestId('factors-readout')).toContainText(`frame ${f} · window ${w}`);
    await expect(page.getByTestId('factors-readout')).toContainText('mean rank');
  }
  // The panel followed the window: window 2's 50 frames, the marker at the frame on screen.
  await expect(page.getByTestId('factors-tile')).toContainText('Tile A at (0, 0) px');
  await expect(page.getByTestId('factors-panel-summary')).toContainText('window 2 (60.0 s to');
  await expect(page.getByTestId('factors-component-rho').first()).toContainText(
    `/ ${(4 / Math.sqrt(50)).toFixed(2)}`,
  );
  await expect(page.getByTestId('factors-components')).toHaveAttribute('style', /--fc-frame: 1/);

  // Play from just before a window boundary, across it, then pause.
  await slider.fill('580');
  await expect(page.getByTestId('factors-readout')).toContainText('mean rank');
  await page.getByTestId('factors-speed').fill('60');
  await page.getByTestId('factors-speed').press('Enter');
  await expect(page.getByTestId('factors-speed-multiple')).toContainText('3× real time (20 Hz)');
  await page.getByTestId('factors-play').click();
  await expect(page.getByTestId('factors-play')).toHaveAttribute('aria-label', 'Pause');
  await expect(page.getByTestId('factors-readout')).toContainText('window 1', { timeout: 10_000 });
  await expect(page.getByTestId('factors-play-rate')).toContainText('frames/s');
  await page.getByTestId('factors-play').click();
  await expect(page.getByTestId('factors-play')).toHaveAttribute('aria-label', 'Play');
  const paused = await page.getByTestId('factors-readout').textContent();
  await page.waitForTimeout(300);
  await expect(page.getByTestId('factors-readout')).toHaveText(paused!);
  expect(await placeholderSeen(page)).toBe(false);

  // Black and white levels: set by hand, shown in the legend, and back to the export's range.
  const legend = page.getByTestId('factors-legend');
  const declared = await legend.textContent();
  expect(declared).toContain("the export's fixed max-image range");
  await page.getByTestId('factors-levels-hi').fill('50');
  await page.getByTestId('factors-levels-hi').press('Enter');
  await expect(legend).toContainText('(black) to 50 (white), set by hand');
  await page.getByTestId('factors-levels-reset').click();
  await expect(legend).toHaveText(declared!);
  await expect(page.getByTestId('factors-levels-refit')).toHaveCount(0);

  // Raw and Difference on a frame that is not a kept one: no snapping, a picture.
  await slider.fill('1249');
  await page.getByTestId('factors-mode').getByRole('radio', { name: 'Difference' }).click();
  await expect(page.getByTestId('factors-readout')).toContainText('frame 1249 · window 2');
  await expect(page.getByTestId('factors-empty')).toHaveCount(0);
  await page.getByTestId('factors-mode').getByRole('radio', { name: 'Raw' }).click();
  await slider.fill('601');
  await expect(page.getByTestId('factors-readout')).toContainText('frame 601 · window 1');
  await expect(page.getByTestId('factors-empty')).toHaveCount(0);
  await page.getByTestId('factors-mode').getByRole('radio', { name: 'Difference' }).click();
  await expect(page.getByTestId('factors-empty')).toHaveCount(0);
  // Its ±σ range is adjustable.
  await page.getByTestId('factors-diff-levels-hi').fill('5');
  await page.getByTestId('factors-diff-levels-hi').press('Enter');
  await expect(legend).toContainText('purple −3 to orange +5, set by hand');
  // Play in Difference steps every frame.
  await expect(page.getByTestId('factors-speed-multiple')).toContainText('real time');
  await page.getByTestId('factors-speed').fill('4');
  await page.getByTestId('factors-speed').press('Enter');
  await slider.fill('290');
  await expect(page.getByTestId('factors-readout')).toContainText('frame 290 ·');
  await expect(page.getByTestId('factors-empty')).toHaveCount(0);
  await page.evaluate(() => {
    const w = window as unknown as { __frames: number[] };
    w.__frames = [];
    const readout = document.querySelector('[data-testid="factors-readout"]')!;
    new MutationObserver(() => {
      const m = /frame (\d+)/.exec(readout.textContent ?? '');
      const f = m ? Number(m[1]) : NaN;
      if (w.__frames.at(-1) !== f) w.__frames.push(f);
    }).observe(readout, { childList: true, subtree: true, characterData: true });
  });
  const shown = () =>
    page.evaluate(() => (window as unknown as { __frames: number[] }).__frames.length);
  await page.getByTestId('factors-play').click();
  // Play skips frames when a tick comes late, so wait for a count of frames drawn, not a frame.
  await expect.poll(shown, { timeout: 30_000 }).toBeGreaterThanOrEqual(5);
  await page.getByTestId('factors-play').click();
  const played = await page.evaluate(() => (window as unknown as { __frames: number[] }).__frames);
  // Forward from the frame after 290, in single-frame steps (kept-frame snapping would move by
  // SAMPLE_EVERY at least).
  expect(played[0]).toBeGreaterThan(290);
  for (let k = 1; k < played.length; k++) expect(played[k]).toBeGreaterThan(played[k - 1]);
  expect(played.some((f, k) => k > 0 && f - played[k - 1] === 1)).toBe(true);
  expect(await scrolling(page)).toEqual([]);
  await page.getByTestId('factors-scan').click();
  await expect(page.getByTestId('factors-scan')).toHaveText('Scan again');
  await page.getByTestId('factors-mode').getByRole('radio', { name: 'Leftover' }).click();
  await expect(page.getByTestId('factors-play')).toBeDisabled();
  await expect(page.getByTestId('factors-speed-multiple')).toHaveText(
    'Leftover is one image per window: no play',
  );
  await expect(legend).toContainText('Purple −0.500 to orange +0.500, fixed');
  await expect(legend).toContainText('This window: min');
  await page.getByTestId('factors-leftover-levels-hi').fill('1');
  await page.getByTestId('factors-leftover-levels-hi').press('Enter');
  await expect(legend).toContainText('to orange +1, set by hand');
  await page.getByRole('radio', { name: 'Session' }).click();
  await expect(page.getByTestId('factors-empty')).toHaveCount(0);
  await expect(legend).toContainText('This session: min');
  expect(await box()).toEqual(startBox);
  // The Raw view's "?": the gap in σ and the alignment check (clicking it may scroll the page).
  await page.getByTestId('factors-raw-help').click();
  await expect(page.getByTestId('factors-raw-gap')).toContainText(
    'Each lines up best with its input unshifted',
  );
  await page.getByTestId('factors-raw-help').click();
  // A larger window: still no scrolling, with the component panel open.
  await page.setViewportSize({ width: 1920, height: 1200 });
  await expect(page.getByTestId('factors-component-row').first()).toBeVisible();
  await expect.poll(() => scrolling(page)).toEqual([]);
  // Close: the tabs come back.
  await page.getByTestId('factors-panel-close').click();
  await expect(page.getByTestId('factors-tile')).toHaveCount(0);
  await expect(page.getByTestId('tab-result')).toBeVisible();

  // Zoom inside the image's fixed box, in every view; a click still picks the tile under it. At
  // 225 % about the centre, stage point 0.75 is image pixel 61 (tile A at 0, 0; 75 at fit) and
  // stage point 0.88 is image pixel 66 (tile A at 64, 64).
  const image = page.getByTestId('factors-image');
  const zoomBox = await box();
  await image.getByRole('button', { name: 'Zoom in' }).click();
  await image.getByRole('button', { name: 'Zoom in' }).click();
  await expect(page.getByTestId('factors-zoom')).toHaveText('225%');
  const at = async (f: number) => {
    const b = (await image.boundingBox())!;
    await image.click({ position: { x: f * b.width, y: f * b.height } });
  };
  await at(0.75);
  await expect(page.getByTestId('factors-tile')).toContainText('Tile A at (0, 0) px');
  await at(0.88);
  await expect(page.getByTestId('factors-tile')).toContainText('Tile A at (64, 64) px');
  for (const mode of ['Raw', 'Rebuilt', 'Difference', 'Leftover']) {
    await page.getByTestId('factors-mode').getByRole('radio', { name: mode }).click();
    await expect(page.getByTestId('factors-zoom')).toHaveText('225%');
    expect(await box()).toEqual(zoomBox);
  }
  // Play while zoomed: the view stays where it is.
  await page.getByTestId('factors-mode').getByRole('radio', { name: 'Rebuilt' }).click();
  const before = await page.getByTestId('factors-readout').textContent();
  await page.getByTestId('factors-play').click();
  await expect(page.getByTestId('factors-readout')).not.toHaveText(before!);
  await page.getByTestId('factors-play').click();
  await expect(page.getByTestId('factors-zoom')).toHaveText('225%');
  await expect(page.getByTestId('factors-tile')).toContainText('Tile A at (64, 64) px');
  await image.getByRole('button', { name: 'Fit' }).click();
  await expect(page.getByTestId('factors-zoom')).toHaveText('100%');
  await at(0.75);
  await expect(page.getByTestId('factors-tile')).toContainText('Tile A at (64, 64) px');
  await at(0.25);
  await expect(page.getByTestId('factors-tile')).toContainText('Tile A at (0, 0) px');
  expect(await scrolling(page)).toEqual([]);
  await page.getByTestId('factors-panel-close').click();
  await toggle.uncheck();
  await expect(inspector).toHaveCount(0);

  // A reload: the page holds no run's factors.
  await page.reload();
  await page.getByRole('button', { name: 'Open a Miniscope folder' }).click();
  await page.getByTestId('view-current').click();
  await page.getByTestId('result-advanced').locator('summary').click();
  await expect(page.getByTestId('factors-toggle')).toBeDisabled();
  await expect(page.getByTestId('factors-note')).toContainText('newest run');
  expect(errors).toEqual([]);
});

test('Cala: without look-back the inspector falls back to the kept input frames and says why', async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.skip(browserName !== 'chromium', 'the origin-private folder stands in for a picked folder');
  test.setTimeout(600_000);
  await plantRecording(page);
  await page.getByRole('button', { name: 'Open a Miniscope folder' }).click();
  // Every Look-back level has look-back: a run without it is an Apply run (its cells are kept as
  // they are), here of the first run's footprints.
  await page.getByTestId('run-start').click();
  await expect(page.getByTestId('session-run-status')).toContainText('results written', {
    timeout: 360_000,
  });
  await page.getByTestId('back-to-project').click();
  await page.getByTestId('seed-source').selectOption({ index: 1 });
  await expect(page.getByTestId('seed-summary')).toBeVisible();
  await page.getByTestId('seed-mode-apply').click();
  await page.getByTestId('run-start').click();
  // Without look-back there is no Final settle to wait for the compressor: Extract reads the
  // file, and the factors are held once the compressor finishes.
  await expect(page.getByTestId('pass2-status')).toContainText('Extract done', {
    timeout: 360_000,
  });
  // Extract's line can say done before the run's results are written; leaving earlier asks
  // first (the leave guard), and the dismissed dialog keeps the page.
  await expect(page.getByTestId('session-run-status')).toContainText('results written', {
    timeout: 120_000,
  });
  await page.getByTestId('back-to-project').click();
  await page.getByTestId('view-current').click();
  await page.getByTestId('result-advanced').locator('summary').click();
  await expect(page.getByTestId('factors-toggle')).toBeEnabled({ timeout: 60_000 });
  await page.getByTestId('factors-toggle').check();
  await expect(page.getByTestId('factors-raw-source')).toHaveText(
    'Raw: the kept compress input, one frame in 300',
  );
  await page.getByTestId('factors-raw-help').click();
  await expect(page.locator('.cala-factors__help')).toContainText('ran without look-back');
  await page.getByTestId('factors-raw-help').click();
  // The first kept frame; Difference snaps to the nearest kept one and plays those only.
  await expect(page.getByTestId('factors-readout')).toContainText('frame 150 ·');
  await page.getByTestId('factors-frame').fill('1249');
  await expect(page.getByTestId('factors-readout')).toContainText('frame 1050 ·');
  await expect(page.getByTestId('factors-speed-multiple')).toContainText(
    'frames with a raw view only (one in 300)',
  );
});

test("Cala: a Joint run's second session replays its own frames in the inspector", async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.skip(browserName !== 'chromium', 'the origin-private folder stands in for a picked folder');
  test.setTimeout(600_000);
  // Two sessions of 590 frames: the second starts at stream frame 590, its kept frames are 750
  // and 1050 (session frames 160 and 460).
  const frames = 590;
  const avi = aviBase64(96, frames);
  const rows = Array.from({ length: frames }, (_, f) => `${f},${f * 50},0`).join('\n');
  const files = ['2026_11_10', '2026_11_11'].flatMap((day, i) => {
    const scope = `${day}/09_00_00/My_V4_Miniscope`;
    return [
      { path: `${scope}/0.avi`, base64: avi },
      { path: `${scope}/metaData.json`, text: `{"frameRate":"20FPS","framesPerFile":${frames}}` },
      {
        path: `${scope}/timeStamps.csv`,
        text: `Frame Number,Time Stamp (ms),Buffer Index\n${rows}\n`,
      },
      {
        path: `${day}/09_00_00/metaData.json`,
        text: JSON.stringify({
          recordingStartTime: { msecSinceEpoch: Date.UTC(2026, 10, 10 + i, 9) },
        }),
      },
    ];
  });
  await plantFolder(page, files, '?factors=file&debug&fwait');
  await page.getByRole('button', { name: 'Open a Miniscope folder' }).click();
  await expect(page.getByTestId('project-row')).toHaveCount(2);
  for (const i of [0, 1])
    await page.getByTestId('project-row').nth(i).getByTestId('row-select').check();
  await page.getByTestId('plan-chain').click();
  await expect(page.getByTestId('plan-group').nth(0)).toContainText('Joint: 2 sessions');
  await page.getByTestId('plan-start').click();
  await expect(page.getByTestId('pass2-status')).toContainText('Extract done (from the file)', {
    timeout: 500_000,
  });
  // Extract's line can say done before the run's results are written; leaving earlier asks
  // first (the leave guard), and the dismissed dialog keeps the page.
  await expect(page.getByTestId('session-run-status')).toContainText('results written', {
    timeout: 120_000,
  });
  await page.getByTestId('back-to-project').click();
  await expect(page.getByTestId('view-current')).toHaveCount(2, { timeout: 60_000 });
  await page.getByTestId('view-current').nth(1).click();
  await page.getByTestId('result-advanced').locator('summary').click();
  await page.getByTestId('factors-toggle').check();
  const source = page.getByTestId('factors-raw-source');
  await expect(source).toContainText('σ median (2/2 kept frames)', { timeout: 60_000 });
  await page.getByTestId('factors-raw-help').click();
  await expect(page.getByTestId('factors-raw-gap')).toContainText(
    'Each lines up best with its input unshifted',
  );
  const gap = Number(
    /by ([\d.]+) σ/.exec((await page.getByTestId('factors-raw-gap').textContent())!)![1],
  );
  expect(gap).toBeLessThan(1);
  await page.getByTestId('factors-raw-help').click();
  // A frame of the session that is not a kept one: Raw and Difference draw.
  await page.getByTestId('factors-frame').fill(String(590 + 300));
  await expect(page.getByTestId('factors-readout')).toContainText('frame 300 ·');
  await expect(page.getByTestId('factors-empty')).toHaveCount(0);
});

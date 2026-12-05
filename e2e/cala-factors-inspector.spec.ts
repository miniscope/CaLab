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
 * end re-reads the file, and the run keeps no factors. After a reload the page holds no factors: the toggle is
 * disabled with the reason.
 */

// Two 600-frame windows and a short last one (600, 600, 50), with kept input frames at 150, 450,
// 750, 1050; 100 px: two tiles a side on grid A, three on grid B.
const FRAMES = 1250;
const SIDE = 100;

/** Write the recording into the origin-private folder `rec` and have the picker return it. */
async function plantRecording(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { showDirectoryPicker: () => Promise<unknown> }).showDirectoryPicker =
      async () => (await navigator.storage.getDirectory()).getDirectoryHandle('rec');
  });
  const movie = cellMovie(SIDE, SIDE, FRAMES);
  const avi = Buffer.from(
    buildAvi({ width: SIDE, height: SIDE, frames: FRAMES, payload: (f) => movie.payload(f) }),
  ).toString('base64');
  const meta = `{"frameRate":"20FPS","framesPerFile":${FRAMES}}`;
  await page.goto('Cala/?factors=file&debug&fwait');
  await page.evaluate(
    async ({ avi, meta }) => {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry('rec', { recursive: true }).catch(() => {});
      const dir = await root.getDirectoryHandle('rec', { create: true });
      const put = async (name: string, data: Uint8Array | string) => {
        const f = await dir.getFileHandle(name, { create: true });
        const w = await f.createWritable();
        await w.write(data as FileSystemWriteChunkType);
        await w.close();
      };
      await put(
        '0.avi',
        Uint8Array.from(atob(avi), (c) => c.charCodeAt(0)),
      );
      await put('metaData.json', meta);
    },
    { avi, meta },
  );
}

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
  await expect(page.getByTestId('pass2-status')).toContainText('Extract done (on the factors', {
    timeout: 120_000,
  });
  await page.getByTestId('back-to-project').click();
  await page.getByTestId('view-current').click();
  await expect(page.getByTestId('result-view')).toBeVisible();

  await page.getByTestId('result-advanced').locator('summary').click();
  const toggle = page.getByTestId('factors-toggle');
  await expect(toggle).toBeEnabled();
  await toggle.check();
  const inspector = page.getByTestId('factors-inspector');
  await expect(inspector).toBeVisible();
  // The first kept frame, its difference from the rebuild on the fixed ±3σ scale.
  await expect(page.getByTestId('factors-readout')).toContainText('frame 150');
  await expect(page.getByTestId('factors-legend')).toContainText('purple −3 to orange +3');
  await expect(page.getByTestId('factors-empty')).toHaveCount(0);
  await expect(inspector).toContainText('The Final settle read the factors; Extract solved');
  await expect(inspector).toContainText('3 windows of up to 600 frames');
  for (const mode of ['Raw', 'Rebuilt', 'Leftover']) {
    await page.getByTestId('factors-mode').getByRole('radio', { name: mode }).click();
    await expect(page.getByTestId('factors-empty')).toHaveCount(0);
  }
  // A tile: its spectrum and components.
  await page.getByTestId('factors-overlay').click({ position: { x: 10, y: 10 } });
  await expect(page.getByTestId('factors-tile')).toContainText('Tile A at (0, 0) px');
  await expect(page.getByTestId('factors-spectrum')).toBeVisible();
  // Across window boundaries, both ways, in a view without kept-frame snapping.
  await page.getByTestId('factors-mode').getByRole('radio', { name: 'Rebuilt' }).click();
  const slider = page.getByTestId('factors-frame');
  for (const [f, w] of [
    [600, 1],
    [599, 0],
    [1200, 2],
    [1199, 1],
    [1249, 2],
  ] as const) {
    await slider.fill(String(f));
    await expect(page.getByTestId('factors-readout')).toContainText(`frame ${f} · window ${w}`);
    await expect(page.getByTestId('factors-readout')).toContainText('mean rank');
  }
  await expect(page.getByTestId('factors-tile')).toContainText('Tile A at (0, 0) px');
  // The difference view snaps to the nearest kept frame.
  await page.getByTestId('factors-mode').getByRole('radio', { name: 'Difference' }).click();
  await expect(page.getByTestId('factors-readout')).toContainText('frame 1050 · window 1');
  await page.getByTestId('factors-scan').click();
  await expect(page.getByTestId('factors-scan')).toHaveText('Scan again');
  await page.getByTestId('factors-mode').getByRole('radio', { name: 'Leftover' }).click();
  await page.getByRole('radio', { name: 'Session' }).click();
  await expect(page.getByTestId('factors-empty')).toHaveCount(0);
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

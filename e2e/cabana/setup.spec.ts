import { test, expect } from '../fixtures.ts';
import { writeNpy } from '../../packages/io/src/npy-writer.ts';
import { zipFiles } from '../../packages/io/src/zip.ts';
import {
  openExample,
  withRoot,
  openSession,
  openPositionQc,
  FRAMES,
  SESSION_B,
} from './helpers.ts';

test('CaBaNA: the example project opens and its inputs resolve', async ({ page }) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    const rows = page.getByTestId('session-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('cadecon ok');
    await expect(rows.nth(0)).toContainText('ok');
    await expect(rows.nth(1)).toContainText('cala ok');
    await expect(rows.nth(1)).toContainText('missing');
  });
});

test('CaBaNA: a behavior import asks the units and clock, then writes a zip from a read-only folder', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 1);
    await page.getByTestId('behavior-import-open').click();
    const run = page.getByTestId('import-run');
    await expect(page.getByTestId('import-files')).toContainText('position.csv');
    await expect(run).toBeDisabled();
    await expect(page.getByTestId('import-blockers')).toContainText('px or cm');
    await page.getByTestId('ask-units').getByLabel('centimetres (cm)').check();
    await expect(run).toBeDisabled();
    await page.getByTestId('ask-clock').getByLabel('behavior camera').check();
    await expect(run).toBeEnabled();
    await run.click();
    await expect(page.getByTestId('import-result')).toContainText(`${FRAMES} position samples`);
    const download = page.waitForEvent('download');
    await page.getByTestId('import-save').click();
    expect((await download).suggestedFilename()).toMatch(/behavior.*\.zip$/);
    // The import is used in the page at once: the position checks read it.
    await page.getByTestId('import-dialog-close').click();
    await openPositionQc(page);
    await expect(page.getByTestId('qc-fact-lost')).toHaveAttribute('data-value', '0');
  });
});

test('CaBaNA: NumPy arrays map to roles and import with their shapes validated', async ({
  page,
}) => {
  await withRoot(async (root) => {
    const n = 300;
    const ramp = (k: number) => Float64Array.from({ length: n }, (_, i) => 5 + ((i * k) % 30));
    const npz = new Uint8Array(
      zipFiles({
        'x.npy': new Uint8Array(writeNpy(ramp(1), [n])),
        'y.npy': new Uint8Array(writeNpy(ramp(2), [n])),
        'short.npy': new Uint8Array(writeNpy(ramp(1).slice(0, 10), [10])),
      }),
    );
    // A session folder with only the npz (session B's CSV files stay out of the way).
    await openExample(page, root, new Map([[`${SESSION_B}/behav.npz`, npz]]));
    await openSession(page, 1);
    await page.getByTestId('behavior-import-open').click();
    await page.getByTestId('import-mode').getByText('NumPy arrays').click();
    await expect(page.getByTestId('numpy-array')).toHaveCount(3);
    await expect(page.getByTestId('numpy-arrays')).toContainText('300');
    const ref = (name: string) => `${SESSION_B}/behav.npz#${name}`;
    await page.getByTestId('map-position-kind').getByText('x and y arrays').click();
    await page.getByTestId('map-x').selectOption(ref('x'));
    await page.getByTestId('map-y').selectOption(ref('short'));
    await expect(page.getByTestId('import-blockers')).toContainText(
      'x has 300 samples but y has 10',
    );
    await page.getByTestId('map-y').selectOption(ref('y'));
    await page.getByTestId('map-time-kind').getByText('sample rate').click();
    await page.getByTestId('map-rate').fill('30');
    await page.getByTestId('ask-units').getByLabel('centimetres (cm)').check();
    await page.getByTestId('ask-clock').getByLabel('behavior camera').check();
    await expect(page.getByTestId('import-run')).toBeEnabled();
    await page.getByTestId('import-run').click();
    await expect(page.getByTestId('import-result')).toContainText('300 position samples');
  });
});

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.ts';
import {
  FRAMES,
  PLANTED,
  SESSION_B,
  exampleAnimalFiles,
} from '../apps/cabana/src/lib/__tests__/example-project.ts';
import { writeNpy } from '../packages/io/src/npy-writer.ts';
import { zipFiles } from '../packages/io/src/zip.ts';

/** Write the example animal folder (plus `extra` files below it) and open it in CaBaNA. */
async function openExample(
  page: Page,
  root: string,
  extra: Map<string, Uint8Array> = new Map(),
): Promise<void> {
  const animal = join(root, 'mouse1');
  for (const [path, bytes] of [...(await exampleAnimalFiles()), ...extra]) {
    mkdirSync(dirname(join(animal, path)), { recursive: true });
    writeFileSync(join(animal, path), bytes);
  }
  await page.addInitScript(() => {
    delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
  });
  await page.goto('CaBaNA/');
  await page.getByTestId('project-folder-input').setInputFiles(animal);
  await expect(page.getByTestId('project-name')).toHaveText('mouse1');
}

const withRoot = async (fn: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), 'cabana-example-'));
  try {
    await fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const openSession = (page: Page, row: number) => page.getByTestId('open-session').nth(row).click();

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

test('CaBaNA: the position checks flag the planted problems with the expected counts', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await page.getByTestId('tab-qc').click();
    const lost = PLANTED.scattered.length + (PLANTED.dropout[1] - PLANTED.dropout[0] + 1);
    const value = (id: string) => page.getByTestId(`qc-${id}`);
    await expect(value('lost')).toHaveAttribute('data-value', String(lost));
    await expect(value('bridged-runs')).toHaveAttribute(
      'data-value',
      String(PLANTED.scattered.length),
    );
    await expect(value('gaps')).toHaveAttribute('data-value', '1');
    await expect(value('dropped')).toHaveAttribute('data-value', '1');
    await expect(value('jumps')).toHaveAttribute('data-value', String(PLANTED.jumps.length));
    await expect(value('lost')).toHaveAttribute('data-status', 'ok');
    await expect(value('gaps')).toHaveAttribute('data-status', 'flagged');
    await expect(page.getByTestId('qc-event')).not.toHaveCount(0);
    await expect(page.locator('[data-testid="qc-event"][data-kind="jump"]')).toHaveCount(
      PLANTED.jumps.length,
    );
  });
});

test('CaBaNA: the timeline holds its ranges until the user fits them', async ({ page }) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    const range = page.getByTestId('timeline-range');
    await expect(page.getByTestId('timeline-canvas')).toBeVisible();
    await expect(range).toContainText('set at load');
    await page.getByTestId('timeline-start').fill('30');
    await expect(range).toContainText('set at load');
    await page.getByTestId('timeline-fit').click();
    await expect(range).toContainText('fitted by you');
    await page.getByTestId('timeline-reset').click();
    await expect(range).toContainText('set at load');
  });
});

test('CaBaNA: a behaviour import asks the units and clock, then writes a zip from a read-only folder', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 1);
    await page.getByTestId('tab-behavior').click();
    const run = page.getByTestId('import-run');
    await expect(page.getByTestId('import-files')).toContainText('position.csv');
    await expect(run).toBeDisabled();
    await expect(page.getByTestId('import-blockers')).toContainText('px or cm');
    await page.getByTestId('ask-units').getByLabel('centimetres (cm)').check();
    await expect(run).toBeDisabled();
    await page.getByTestId('ask-clock').getByLabel('behaviour camera').check();
    await expect(run).toBeEnabled();
    await run.click();
    await expect(page.getByTestId('import-result')).toContainText(`${FRAMES} position samples`);
    const download = page.waitForEvent('download');
    await page.getByTestId('import-save').click();
    expect((await download).suggestedFilename()).toMatch(/behavior.*\.zip$/);
    // The import is used in the page at once: the position checks read it.
    await page.getByTestId('tab-qc').click();
    await expect(page.getByTestId('qc-lost')).toHaveAttribute('data-value', '0');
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
    await page.getByTestId('tab-behavior').click();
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
    await page.getByTestId('ask-clock').getByLabel('behaviour camera').check();
    await expect(page.getByTestId('import-run')).toBeEnabled();
    await page.getByTestId('import-run').click();
    await expect(page.getByTestId('import-result')).toContainText('300 position samples');
  });
});

test('CaBaNA: settings download as a config file and load back', async ({ page }) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    const field = page.locator('[data-pointer="/preprocess/tracking/smoothing_window_s"] input');
    await field.fill('0.4');
    await field.blur();
    await expect(
      page.locator('[data-pointer="/preprocess/tracking/smoothing_window_s"]'),
    ).toHaveAttribute('data-source', 'ui');
    await expect(page.getByTestId('save-defaults')).toHaveCount(0);
    const download = page.waitForEvent('download');
    await page.getByTestId('config-download').click();
    const file = join(root, 'cabana-config.json');
    await (await download).saveAs(file);
    await page.reload();
    await page.getByTestId('project-folder-input').setInputFiles(join(root, 'mouse1'));
    await expect(page.getByTestId('project-name')).toHaveText('mouse1');
    await page.getByTestId('config-load').setInputFiles(file);
    await expect(
      page.locator('[data-pointer="/preprocess/tracking/smoothing_window_s"]'),
    ).toHaveAttribute('data-source', 'file:cabana-config.json');
    await expect(
      page.locator('[data-pointer="/preprocess/tracking/smoothing_window_s"] input'),
    ).toHaveValue('0.4');
  });
});

test('CaBaNA: the example session runs the place-cell analysis, shows and exports the results', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await page.getByTestId('tab-place').click();
    await expect(page.getByTestId('place-run-start')).toBeEnabled();
    await page.getByTestId('place-run-start').click();
    await expect(page.getByTestId('place-results')).toBeVisible({ timeout: 120_000 });

    // Population: the planted cells are among the place cells, and the scatter has a dot per tested cell.
    await expect(page.getByTestId('place-overview')).toContainText('Place cells');
    await expect(page.getByTestId('place-scatter').locator('circle')).toHaveCount(24);

    // The gallery lists place cells with a stated colour scale; a click opens the cell.
    await expect(page.getByTestId('gallery-scale-note')).toContainText('own peak');
    const cells = page.getByTestId('gallery-cell');
    expect(await cells.count()).toBeGreaterThan(0);
    await cells.first().locator('canvas').click();
    await expect(page.getByTestId('place-inspector')).toContainText('p corrected');

    // The record keeps what makes the run reproducible.
    await expect(page.getByTestId('place-details')).toContainText('Null plan hash');
    await expect(page.getByTestId('place-details')).toContainText('Negative samples read as 0');

    if (process.env.CABANA_SHOTS) {
      await page.setViewportSize({ width: 1280, height: 1400 });
      await page
        .getByTestId('place-view')
        .screenshot({ path: join(process.env.CABANA_SHOTS, 'place-workspace.png') });
    }

    // Exports download real files.
    const csv = page.waitForEvent('download');
    await page.getByTestId('export-csv').click();
    const dl = await csv;
    expect(dl.suggestedFilename()).toMatch(/-cells\.csv$/);
    const path = await dl.path();
    const text = readFileSync(path, 'utf8').trim().split('\n');
    expect(text[0]).toContain('information_p_adj');
    expect(text).toHaveLength(25);

    // A folder picked through a file input is read-only: saving the run downloads a zip.
    const zip = page.waitForEvent('download');
    await page.getByTestId('save-run').click();
    expect((await zip).suggestedFilename()).toMatch(/\.zip$/);
  });
});

test('CaBaNA: the tutorial advances with the user through session, tab and run', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await page.getByTestId('tutorial-start').click();
    const next = page.locator('.driver-popover-next-btn');
    await expect(page.locator('.driver-popover-title')).toHaveText('Place cells in an open field');
    await next.click();
    await expect(page.locator('.driver-popover-title')).toHaveText('The sessions');
    await openSession(page, 0);
    await expect(page.locator('.driver-popover-title')).toHaveText('Check the position first');
    await next.click();
    await expect(page.locator('.driver-popover-title')).toHaveText('Place cells');
    await page.getByTestId('tab-place').click();
    await expect(page.locator('.driver-popover-title')).toHaveText('The settings');
    await next.click();
    await expect(page.locator('.driver-popover-title')).toHaveText('Run');
    await page.getByTestId('place-run-start').click();
    await expect(page.locator('.driver-popover-title')).toHaveText('The population', {
      timeout: 120_000,
    });
  });
});

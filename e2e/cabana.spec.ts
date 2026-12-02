import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.ts';
import {
  FPS,
  FRAMES,
  PLANTED,
  SESSION_B,
  exampleAnimalFiles,
  type ExampleOptions,
} from '../apps/cabana/src/lib/__tests__/example-project.ts';
import { writeNpy } from '../packages/io/src/npy-writer.ts';
import { zipFiles } from '../packages/io/src/zip.ts';

/** Write the example animal folder (plus `extra` files below it) and open it in CaBaNA. */
async function openExample(
  page: Page,
  root: string,
  extra: Map<string, Uint8Array> = new Map(),
  options: ExampleOptions = {},
): Promise<void> {
  const animal = join(root, 'mouse1');
  for (const [path, bytes] of [...(await exampleAnimalFiles(options)), ...extra]) {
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

/** Step 3 (Analysis), then one analysis's tab. */
async function openTab(page: Page, id: 'place' | 'auroc' | 'peth'): Promise<void> {
  await page.getByTestId('step-analysis').click();
  await page.getByTestId(`tab-${id}`).click();
}

/** Step 2 (Data visualization), then the position checks from their pill. */
async function openPositionQc(page: Page): Promise<void> {
  await page.getByTestId('step-viz').click();
  await page.getByTestId('pill-qc-position').click();
}

/** The project's settings, from Manage project. */
async function openProjectSettings(page: Page): Promise<void> {
  await page.getByTestId('manage-project').click();
  await page.getByTestId('manage-settings').click();
}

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
    await openPositionQc(page);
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
    await page.getByTestId('step-viz').click();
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
    await page.getByTestId('behavior-import-open').click();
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
    await page.getByTestId('import-dialog-close').click();
    await openPositionQc(page);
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
    await page.getByTestId('ask-clock').getByLabel('behaviour camera').check();
    await expect(page.getByTestId('import-run')).toBeEnabled();
    await page.getByTestId('import-run').click();
    await expect(page.getByTestId('import-result')).toContainText('300 position samples');
  });
});

test('CaBaNA: settings download as a config file and load back', async ({ page }) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openProjectSettings(page);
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
    await openProjectSettings(page);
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
    await openTab(page, 'place');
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
    await page.getByTestId('place-save-run').click();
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
    await page.getByTestId('step-analysis').click();
    await expect(page.locator('.driver-popover-title')).toHaveText('The settings');
    await next.click();
    await expect(page.locator('.driver-popover-title')).toHaveText('Run');
    await page.getByTestId('place-run-start').click();
    await expect(page.locator('.driver-popover-title')).toHaveText('The population', {
      timeout: 120_000,
    });
  });
});

/** The runs the Python parity fixture holds (place, auROC and PETH of session A), as extra project files. */
function savedRunFiles(): Map<string, Uint8Array> {
  const base = join(import.meta.dirname, '../python/tests/fixtures/ts/cabana-app');
  const out = new Map<string, Uint8Array>();
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (full.includes('_cabana/') || full.includes('_cabana\\'))
        out.set(full.slice(base.length + 1), readFileSync(full));
    }
  };
  walk(join(base, 'calab-project/runs'));
  return out;
}

test('CaBaNA: Cancel stops a running place-cell analysis at once', async ({ page }) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await openTab(page, 'place');
    const shuffles = page.locator('[data-pointer="/null/n_shuffles"] input');
    await shuffles.fill('2000000');
    await shuffles.blur();
    await page.getByTestId('place-run-start').click();
    await expect(page.getByTestId('place-progress')).toBeVisible();
    await page.getByTestId('place-run-cancel').click();
    await expect(page.getByText('The run was cancelled.')).toBeVisible();
    await expect(page.getByTestId('place-progress')).toHaveCount(0);
    await expect(page.getByTestId('place-results')).toHaveCount(0);
    // The page is usable again: a fresh run starts.
    await expect(page.getByTestId('place-run-start')).toBeEnabled();
  });
});

test('CaBaNA: saved runs of the project reopen with their record and results', async ({ page }) => {
  await withRoot(async (root) => {
    await openExample(page, root, savedRunFiles());
    await openSession(page, 0);
    // Place cells.
    await openTab(page, 'place');
    await page.getByTestId('place-open-saved-run').first().click();
    await expect(page.getByTestId('place-results')).toBeVisible();
    await expect(page.getByTestId('place-details')).toContainText('2026-12-03_12-00-00_cabana');
    await expect(page.getByTestId('place-scatter').locator('circle')).toHaveCount(24);
    // auROC.
    await openTab(page, 'auroc');
    await page.getByTestId('auroc-open-saved-run').first().click();
    await expect(page.getByTestId('auroc-results')).toBeVisible();
    await expect(page.getByTestId('auroc-comparison')).toHaveCount(2);
    await expect(page.getByTestId('auroc-details')).toContainText('2026-12-03_12-10-00_cabana');
    // PETH.
    await openTab(page, 'peth');
    await page.getByTestId('peth-open-saved-run').first().click();
    await expect(page.getByTestId('peth-results')).toBeVisible();
    await expect(page.getByTestId('peth-details')).toContainText('2026-12-03_12-20-00_cabana');
  });
});

test('CaBaNA: the auROC workspace runs on the example states, warns and exports', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await openTab(page, 'auroc');
    // The example session is two minutes: the short-session warning is visible before any run.
    await expect(page.getByTestId('auroc-live-warnings')).toContainText('shorter than 600 s');
    await expect(page.getByTestId('auroc-state')).toHaveCount(2);
    await page.getByTestId('auroc-run-start').click();
    await expect(page.getByTestId('auroc-results')).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId('auroc-comparison')).toHaveCount(2);
    await expect(page.getByTestId('auroc-histogram')).toBeVisible();
    await page.getByTestId('auroc-cell').first().click();
    await expect(page.getByTestId('auroc-cell-table')).toContainText('p corrected');
    await expect(page.getByTestId('auroc-split')).toBeVisible();
    await expect(page.getByTestId('auroc-details')).toContainText('Null plan hash');
    await expect(page.getByTestId('auroc-warnings')).toContainText('shorter than 600 s');
    const csv = page.waitForEvent('download');
    await page.getByTestId('auroc-export-csv').click();
    expect((await csv).suggestedFilename()).toMatch(/-auroc-cells\.csv$/);
    if (process.env.CABANA_SHOTS)
      await page
        .getByTestId('auroc-view')
        .screenshot({ path: join(process.env.CABANA_SHOTS, 'auroc-workspace.png') });
  });
});

test('CaBaNA: the PETH workspace runs on epoch onsets and shows curves, counts and warnings', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await openTab(page, 'peth');
    await expect(page.getByTestId('peth-live-warnings')).toContainText('shorter than 600 s');
    await page.getByRole('radio', { name: 'Epoch onsets' }).click();
    await page.getByTestId('peth-value').selectOption('center');
    await page.getByTestId('peth-run-start').click();
    await expect(page.getByTestId('peth-results')).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId('peth-event-counts')).toContainText('Events analysed');
    await expect(page.getByTestId('peth-heatmap')).toBeVisible();
    await page
      .getByTestId('peth-heatmap')
      .locator('canvas')
      .click({ position: { x: 30, y: 4 } });
    await expect(page.getByTestId('peth-curve')).toBeVisible();
    await expect(page.getByTestId('peth-null-band')).toHaveCount(1);
    await expect(page.getByTestId('peth-trials')).toBeVisible();
    await expect(page.getByTestId('peth-details')).toContainText('Dropped: outside, edge, overlap');
    await expect(page.getByTestId('peth-warnings')).toContainText('shorter than 600 s');
    if (process.env.CABANA_SHOTS)
      await page
        .getByTestId('peth-view')
        .screenshot({ path: join(process.env.CABANA_SHOTS, 'peth-workspace.png') });
  });
});

test('CaBaNA: a 15-minute example finds the planted tone, zone and place cells without a short-session warning', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root, new Map(), { frames: 15 * 60 * FPS, rich: true });
    await openSession(page, 0);
    // PETH on the tones: the planted responders (6 excited, 2 suppressed) are called.
    await openTab(page, 'peth');
    await expect(page.getByTestId('peth-live-warnings')).toHaveCount(0);
    await page.getByTestId('peth-run-start').click();
    await expect(page.getByTestId('peth-results')).toBeVisible({ timeout: 120_000 });
    const responsive = await page
      .getByTestId('peth-event-counts')
      .getByText(/^\d+ of 24$/)
      .innerText();
    expect(Number(responsive.split(' ')[0])).toBeGreaterThanOrEqual(5);
    // auROC on the zones: the planted center cells are selective.
    await openTab(page, 'auroc');
    await expect(page.getByTestId('auroc-live-warnings')).toHaveCount(0);
    await page.getByTestId('auroc-run-start').click();
    await expect(page.getByTestId('auroc-results')).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId('auroc-comparisons')).toContainText('center vs rest');
    if (process.env.CABANA_SHOTS) {
      await page.getByTestId('auroc-cell').first().click();
      await page
        .getByTestId('auroc-view')
        .screenshot({ path: join(process.env.CABANA_SHOTS, 'auroc-workspace-15min.png') });
      await openTab(page, 'peth');
      await page
        .getByTestId('peth-heatmap')
        .locator('canvas')
        .click({ position: { x: 30, y: 4 } });
      await page
        .getByTestId('peth-view')
        .screenshot({ path: join(process.env.CABANA_SHOTS, 'peth-workspace-15min.png') });
    }
  });
});

test('CaBaNA: the steps are closed without a session and show the example session’s status', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    for (const id of ['setup', 'viz', 'analysis', 'results'])
      await expect(page.getByTestId(`step-${id}`)).toBeDisabled();
    await expect(page.getByTestId('step-setup')).toContainText('Open a session first');
    await openSession(page, 0);
    await expect(page.getByTestId('data-setup')).toBeVisible();
    await expect(page.getByTestId('step-setup')).toContainText('Complete');
    await expect(page.getByTestId('step-viz')).toContainText('0 of 4 reviewed · 3 flagged');
    await expect(page.getByTestId('step-analysis')).toContainText('3 of 3 ready');
    await expect(page.getByTestId('step-results')).toContainText('No results yet');
    await page.getByTestId('session-next').click();
    await expect(page.getByTestId('step-setup')).toContainText('Behaviour missing');
  });
});

test('CaBaNA: Next walks the four steps', async ({ page }) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    const next = page.getByTestId('next-step');
    await expect(next).toHaveText('Next: Data visualization');
    await next.click();
    await expect(page.getByTestId('data-viz')).toBeVisible();
    await next.click();
    await expect(page.getByTestId('analysis-page')).toBeVisible();
    await next.click();
    await expect(page.getByTestId('results-page')).toBeVisible();
    await expect(next).toHaveCount(0);
    // Open on the Project page always starts the session at Data setup.
    await page.getByTestId('step-project').click();
    await openSession(page, 1);
    await expect(page.getByTestId('data-setup')).toBeVisible();
    await page.getByTestId('step-viz').click();
    await page.getByTestId('review-footprints').click();
    await page.getByTestId('review-arena').click();
    await expect(page.getByTestId('step-viz')).toContainText('2 of 4 reviewed');
  });
});

test('CaBaNA: a flagged pill opens the position checks and closing keeps the window', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await page.getByTestId('step-viz').click();
    await page.getByTestId('timeline-start').fill('30');
    const start = await page.getByTestId('timeline-start').inputValue();
    const pill = page.getByTestId('pill-qc-position');
    await expect(pill).toContainText('3 flagged');
    await pill.click();
    await expect(page.getByTestId('qc-position')).toBeVisible();
    await expect(page.getByTestId('qc-gaps')).toHaveAttribute('data-status', 'flagged');
    await page.getByTestId('qc-position-reviewed').click();
    await expect(page.getByTestId('qc-position')).toHaveCount(0);
    await expect(page.getByTestId('timeline-start')).toHaveValue(start);
    await expect(page.getByTestId('step-viz')).toContainText('1 of 4 reviewed');
  });
});

test('CaBaNA: a preprocessing draft changes nothing until Apply, then shows in Changes', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await page.getByTestId('step-viz').click();
    await expect(page.getByTestId('changes-open')).toHaveText('Changes · 0');
    await page.getByTestId('pill-prep-position').click();
    const win = '[data-pointer="/preprocess/tracking/smoothing_window_s"]';
    const field = page.getByTestId('prep-position').locator(`${win} input`);
    await field.fill('1');
    await field.blur();
    await expect(page.getByTestId('prep-draft-count')).toContainText('1 changed');
    await expect(page.getByTestId('changes-open')).toHaveText('Changes · 0');
    await page.getByTestId('prep-discard').click();
    await expect(page.getByTestId('changes-open')).toHaveText('Changes · 0');
    await page.getByTestId('pill-prep-position').click();
    await field.fill('1');
    await field.blur();
    await page.getByTestId('prep-apply').click();
    await expect(page.getByTestId('changes-open')).toHaveText('Changes · 1');
    await expect(page.getByTestId('pill-prep-position')).toContainText('1 changed');
    await page.getByTestId('changes-open').click();
    await expect(page.getByTestId('change-item')).toContainText('0.25 s → 1 s');
    await page.getByTestId('change-revert').click();
    await expect(page.getByTestId('changes-empty')).toBeVisible();
  });
});

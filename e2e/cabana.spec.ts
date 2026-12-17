import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.ts';
import { runnerImport } from 'vite';
import type { ExampleOptions } from '../apps/cabana/src/lib/examples/example-project.ts';
import { writeNpy } from '../packages/io/src/npy-writer.ts';
import { zipFiles } from '../packages/io/src/zip.ts';
import { ZipArchive } from '../packages/io/src/zip-reader.ts';
import { bytesSource } from '../packages/io/src/__fixtures__/cala-export-fixture.ts';

// Vite's module runner resolves the @calab/* packages the example generator imports; Playwright's
// loader cannot load their JSON-schema imports.
const { module: example } = await runnerImport<
  typeof import('../apps/cabana/src/lib/examples/example-project.ts')
>(fileURLToPath(new URL('../apps/cabana/src/lib/examples/example-project.ts', import.meta.url)), {
  configFile: false,
  logLevel: 'error',
});
const { FRAMES, PLANTED, SESSION_B, exampleAnimalFiles } = example;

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

/**
 * Open a built-in example from "Try example data" on Getting started. Without `keepPicker` the
 * browser has no folder picker (as Firefox and Safari), so saving a copy downloads a zip.
 */
async function openBuiltIn(page: Page, id: string, keepPicker = false): Promise<void> {
  if (!keepPicker)
    await page.addInitScript(() => {
      delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    });
  await page.goto('CaBaNA/');
  await page.getByTestId('example-menu').click();
  await page.getByTestId(`example-${id}`).click();
  await expect(page.getByTestId('project-name')).toHaveText(`example-${id}`, { timeout: 30_000 });
  await expect(page.getByTestId('saved-state')).toHaveText('Example project, not saved');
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

type Analysis = 'place' | 'auroc' | 'peth';

/** Step 3 (Analysis): the analysis cards. */
async function openCards(page: Page): Promise<void> {
  await page.getByTestId('step-analysis').click();
  await expect(page.getByTestId('analysis-page')).toBeVisible();
}

/** One analysis's results page, from View results on its card. */
async function openResultsPage(page: Page, id: Analysis): Promise<void> {
  await openCards(page);
  await page.getByTestId(`view-results-${id}`).click();
  await page.getByTestId(`view-page-${id}`).click();
  await expect(page.getByTestId(`analysis-results-${id}`)).toBeVisible();
}

/** Run one analysis from its card and wait for its last run to show. */
async function runFromCard(page: Page, id: Analysis): Promise<void> {
  await openCards(page);
  await expect(page.getByTestId(`${id}-run-start`)).toBeEnabled();
  await page.getByTestId(`${id}-run-start`).click();
  await expect(page.getByTestId(`last-run-${id}`)).toContainText('Last run', { timeout: 120_000 });
}

/** Open the menu `menu` and choose its entry `item`. */
async function pickFromMenu(page: Page, menu: string, item: string): Promise<void> {
  await page.getByTestId(menu).click();
  await page.getByTestId(item).click();
}

/** Set one setting in the Configure pop-up of `id` (its section `section`) and save. */
async function configure(
  page: Page,
  id: Analysis,
  section: string,
  pointer: string,
  value: string,
): Promise<void> {
  await openCards(page);
  await pickFromMenu(page, `actions-${id}`, `configure-open-${id}`);
  await page.getByTestId(`configure-section-${section}`).click();
  const dialog = page.getByTestId(`configure-${id}`);
  const row = dialog.locator(`[data-pointer="${pointer}"]`);
  if (!(await row.locator('input').isVisible()))
    await dialog.locator('summary', { hasText: 'Advanced' }).click();
  await row.locator('input').fill(value);
  await row.locator('input').blur();
  await pickFromMenu(page, 'configure-actions', 'configure-save');
  await expect(dialog).toHaveCount(0);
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
    const value = (id: string) => page.getByTestId(`qc-fact-${id}`);
    const check = (id: string) => page.getByTestId(`qc-check-${id}`);
    await expect(value('lost')).toHaveAttribute('data-value', String(lost));
    await expect(value('bridged-runs')).toHaveAttribute(
      'data-value',
      String(PLANTED.scattered.length),
    );
    await expect(value('gaps')).toHaveAttribute('data-value', '1');
    await expect(value('dropped')).toHaveAttribute('data-value', '1');
    // A planted jump is one frame away and back: two fast steps, one jump to decide.
    await expect(value('jumps')).toHaveAttribute('data-value', String(2 * PLANTED.jumps.length));
    await expect(check('lost')).toHaveAttribute('data-result', 'pass');
    await expect(check('lost-stretch')).toHaveAttribute('data-result', 'warn');
    await expect(check('jumps')).toHaveAttribute('data-result', 'fail');
    await expect(page.getByTestId('qc-item-count')).toContainText(
      `Jump 1 of ${PLANTED.jumps.length}`,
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
    await runFromCard(page, 'place');
    await expect(page.getByTestId('last-run-place')).toContainText('Full analysis');
    await openResultsPage(page, 'place');
    await expect(page.getByTestId('place-results')).toBeVisible();

    // Population: the planted cells are among the place cells, and the scatter has a dot per tested cell.
    await expect(page.getByTestId('place-overview')).toContainText('Place cells');
    await expect(page.getByTestId('place-scatter').locator('circle')).toHaveCount(24);

    // The gallery lists place cells with a stated color scale; a click opens the cell.
    await expect(page.getByTestId('gallery-scale-note')).toContainText('same range');
    const cells = page.getByTestId('gallery-cell');
    expect(await cells.count()).toBeGreaterThan(0);
    await cells.first().locator('canvas').click();
    await expect(page.getByTestId('place-inspector')).toContainText('p corrected');

    // The record keeps what makes the run reproducible.
    await expect(page.getByTestId('place-details')).toContainText('Null plan hash');
    await expect(page.getByTestId('place-details')).toContainText('Deconvolved events (CaDecon)');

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

test('CaBaNA: the tutorial advances with the user through session, card, run and results', async ({
  page,
}) => {
  await openBuiltIn(page, 'tuned');
  await page.getByTestId('tutorial-start').click();
  const next = page.locator('.driver-popover-next-btn');
  await expect(page.locator('.driver-popover-title')).toHaveText('Place cells in an open field');
  await next.click();
  await expect(page.locator('.driver-popover-title')).toHaveText('The sessions');
  await openSession(page, 0);
  await expect(page.locator('.driver-popover-title')).toHaveText('Check the position first');
  await next.click();
  await expect(page.locator('.driver-popover-title')).toHaveText('The analyses');
  await page.getByTestId('step-analysis').click();
  await expect(page.locator('.driver-popover-title')).toHaveText('Actions');
  await next.click();
  await expect(page.locator('.driver-popover-title')).toHaveText('Run');
  await page.getByTestId('place-run-start').click();
  await expect(page.locator('.driver-popover-title')).toHaveText('View results', {
    timeout: 120_000,
  });
  await page.getByTestId('open-results-place').click();
  await expect(page.locator('.driver-popover-title')).toHaveText('The population');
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
    await configure(page, 'place', 'null', '/null/n_shuffles', '1000000');
    await page.getByTestId('place-run-start').click();
    await expect(page.getByTestId('place-progress')).toBeVisible();
    await page.getByTestId('place-run-cancel').click();
    await expect(page.getByText('The run was cancelled.')).toBeVisible();
    await expect(page.getByTestId('place-progress')).toHaveCount(0);
    await expect(page.getByTestId('last-run-place')).toHaveText('No runs yet');
    // The page is usable again: a fresh run starts.
    await expect(page.getByTestId('place-run-start')).toBeEnabled();
  });
});

test('CaBaNA: saved runs of the project reopen with their record and results', async ({ page }) => {
  await withRoot(async (root) => {
    await openExample(page, root, savedRunFiles());
    await openSession(page, 0);
    // Place cells.
    await openResultsPage(page, 'place');
    await page.getByTestId('place-open-saved-run').first().click();
    await expect(page.getByTestId('place-results')).toBeVisible();
    await expect(page.getByTestId('place-details')).toContainText('2026-12-03_12-00-00_cabana');
    await expect(page.getByTestId('place-scatter').locator('circle')).toHaveCount(24);
    // auROC.
    await openResultsPage(page, 'auroc');
    await page.getByTestId('auroc-open-saved-run').first().click();
    await expect(page.getByTestId('auroc-results')).toBeVisible();
    await expect(page.getByTestId('auroc-comparison')).toHaveCount(2);
    await expect(page.getByTestId('auroc-details')).toContainText('2026-12-03_12-10-00_cabana');
    // PETH.
    await openResultsPage(page, 'peth');
    await page.getByTestId('peth-open-saved-run').first().click();
    await expect(page.getByTestId('peth-results')).toBeVisible();
    await expect(page.getByTestId('peth-details')).toContainText('2026-12-03_12-20-00_cabana');
  });
});

test('CaBaNA: the auROC workspace runs on the example behaviors, warns and exports', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await openCards(page);
    // The example session is two minutes: the short-session warning is visible before any run.
    await expect(page.getByTestId('auroc-live-warnings')).toContainText('shorter than 600 s');
    await pickFromMenu(page, 'actions-auroc', 'configure-open-auroc');
    await expect(page.getByTestId('auroc-state')).toHaveCount(2);
    await page.getByTestId('auroc-state').first().uncheck();
    await pickFromMenu(page, 'configure-actions', 'configure-discard');
    // Discarded: both behaviors are still chosen.
    await expect(page.getByTestId('configure-auroc')).toHaveCount(0);
    await pickFromMenu(page, 'actions-auroc', 'configure-open-auroc');
    await expect(page.getByTestId('auroc-state').first()).toBeChecked();
    await pickFromMenu(page, 'configure-actions', 'configure-discard');
    await runFromCard(page, 'auroc');
    await openResultsPage(page, 'auroc');
    await expect(page.getByTestId('auroc-results')).toBeVisible();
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
    await openCards(page);
    await expect(page.getByTestId('peth-live-warnings')).toContainText('shorter than 600 s');
    await pickFromMenu(page, 'actions-peth', 'configure-open-peth');
    await page.getByRole('radio', { name: 'Epoch onsets' }).click();
    await page.getByTestId('peth-value').selectOption('center');
    // The events table counts each label as a run would take it; a row click chooses it.
    const rows = page.getByTestId('peth-events-row');
    await expect(rows).toHaveCount(3);
    await expect(rows.filter({ hasText: 'center' })).toHaveClass(/is-selected/);
    await expect(rows.filter({ hasText: 'center' })).toContainText(/Ready|Too few/);
    await expect(page.getByTestId('peth-event-summary')).toContainText('analyzed');
    await expect(page.getByTestId('peth-events-timeline').locator('circle').first()).toBeVisible();
    await rows.filter({ hasText: 'periphery' }).click();
    await expect(page.getByTestId('peth-value')).toHaveValue('periphery');
    await rows.filter({ hasText: 'center' }).click();
    await expect(page.getByTestId('peth-value')).toHaveValue('center');
    await pickFromMenu(page, 'configure-actions', 'configure-save');
    await runFromCard(page, 'peth');
    await openResultsPage(page, 'peth');
    await expect(page.getByTestId('peth-results')).toBeVisible();
    await expect(page.getByTestId('peth-event-counts')).toContainText('Time markers analyzed');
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

test('CaBaNA: the built-in tuned example finds the planted tone, zone and place cells without a short-session warning', async ({
  page,
}) => {
  await openBuiltIn(page, 'tuned');
  await openSession(page, 0);
  // PETH on the tones: the planted responders (6 excited, 2 suppressed) are called.
  await openCards(page);
  // The default baseline ends 1 s before onset on purpose: its warning is the only one.
  await expect(page.getByTestId('peth-live-warnings')).toContainText('ends 1.0 s before');
  await expect(page.getByTestId('peth-live-warnings')).not.toContainText('shorter than');
  await runFromCard(page, 'peth');
  await openResultsPage(page, 'peth');
  const responsive = await page
    .getByTestId('peth-event-counts')
    .getByText(/^\d+ of 24$/)
    .innerText();
  expect(Number(responsive.split(' ')[0])).toBeGreaterThanOrEqual(5);
  // auROC on the zones: the planted center cells are selective.
  await openCards(page);
  await expect(page.getByTestId('auroc-live-warnings')).toHaveCount(0);
  await runFromCard(page, 'auroc');
  await openResultsPage(page, 'auroc');
  await expect(page.getByTestId('auroc-comparisons')).toContainText('center vs rest');
  if (process.env.CABANA_SHOTS) {
    await page.getByTestId('auroc-cell').first().click();
    await page
      .getByTestId('auroc-view')
      .screenshot({ path: join(process.env.CABANA_SHOTS, 'auroc-workspace-10min.png') });
    await openResultsPage(page, 'peth');
    await page
      .getByTestId('peth-heatmap')
      .locator('canvas')
      .click({ position: { x: 30, y: 4 } });
    await page
      .getByTestId('peth-view')
      .screenshot({ path: join(process.env.CABANA_SHOTS, 'peth-workspace-10min.png') });
  }
});

for (const id of ['tuned', 'tracking', 'drift', 'late-marker', 'no-position'])
  test(`CaBaNA: the built-in example "${id}" opens and its steps show without errors`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openBuiltIn(page, id);
    await openSession(page, 0);
    await expect(page.getByTestId('step-setup')).toContainText('Complete');
    await page.getByTestId('step-viz').click();
    await expect(page.getByTestId('step-viz')).toContainText('reviewed');
    await openCards(page);
    if (id === 'no-position')
      await expect(page.getByTestId('analysis-page')).toContainText(
        'The behavior has no position.',
      );
    else await expect(page.getByTestId('place-run-start')).toBeEnabled();
    await expect(page.getByTestId('peth-run-start')).toBeEnabled();
    expect(errors).toEqual([]);
  });

test('CaBaNA: an example from the menu runs an analysis in memory and saves a copy', async ({
  page,
  browserName,
}) => {
  // Chromium: the folder picker returns the origin-private folder, as a picked folder would be.
  const picker = browserName === 'chromium';
  if (picker)
    await page.addInitScript(() => {
      (window as unknown as { showDirectoryPicker: () => Promise<unknown> }).showDirectoryPicker =
        () => navigator.storage.getDirectory();
    });
  await openBuiltIn(page, 'tracking', picker);
  await expect(page.getByTestId('example-note')).toContainText('Example project, not saved');
  await openSession(page, 0);
  // The planted tracking problems are flagged on Data visualization.
  await expect(page.getByTestId('step-viz')).toContainText('flagged');
  await runFromCard(page, 'place');
  await openResultsPage(page, 'place');
  await page.getByTestId('place-save-run').click();
  await expect(page.getByText(/Kept as run .*_cabana in the example, in memory/)).toBeVisible();

  await page.getByTestId('step-project').click();
  if (picker) {
    await page.getByTestId('example-save-copy').click();
    await expect(page.getByTestId('saved-state')).toHaveText('Settings save in the project');
    await expect(page.getByTestId('example-note')).toHaveCount(0);
    const runs = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const animal = await root.getDirectoryHandle('example-tracking');
      const project = await animal.getDirectoryHandle('calab-project');
      const runs = await project.getDirectoryHandle('runs');
      const out: string[] = [];
      for await (const k of (runs as unknown as { keys(): AsyncIterable<string> }).keys())
        out.push(k);
      return out.sort();
    });
    expect(runs.some((r) => r.endsWith('_cabana'))).toBe(true);
    expect(runs).toContain('2026-12-01_12-30-00_behavior');
  } else {
    const download = page.waitForEvent('download');
    await page.getByTestId('example-save-copy').click();
    const zip = await download;
    expect(zip.suggestedFilename()).toBe('example-tracking.zip');
    const archive = await ZipArchive.open(
      bytesSource(new Uint8Array(readFileSync((await zip.path())!))),
    );
    const names = archive.entries.map((e) => e.name);
    expect(
      names.some((n) =>
        /^example-tracking\/calab-project\/runs\/.*_cabana\/calab-run\.json$/.test(n),
      ),
    ).toBe(true);
    expect(names).toContain('example-tracking/calab-project/calab-project.json');
  }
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
    await expect(page.getByTestId('step-viz')).toContainText('0 of 4 reviewed · 2 flagged');
    await expect(page.getByTestId('step-analysis')).toContainText('3 of 3 ready');
    await expect(page.getByTestId('step-results')).toContainText('No results yet');
    await page.getByTestId('session-next').click();
    await expect(page.getByTestId('step-setup')).toContainText('Behavior missing');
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
    await expect(pill).toContainText('1 failed · 1 warning');
    await pill.click();
    await expect(page.getByTestId('qc-position')).toBeVisible();
    await expect(page.getByTestId('qc-check-lost-stretch')).toHaveAttribute('data-result', 'warn');
    await pickFromMenu(page, 'qc-position-actions', 'qc-position-reviewed');
    await expect(page.getByTestId('qc-position')).toHaveCount(0);
    await expect(pill).toContainText('reviewed');
    await expect(page.getByTestId('timeline-start')).toHaveValue(start);
    await expect(page.getByTestId('step-viz')).toContainText('1 of 4 reviewed');
  });
});

test('CaBaNA: a jump left out is a draft until Apply, then counts as a correction', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await openPositionQc(page);
    await page.getByTestId('qc-jump-choice').getByLabel('Leave out').check();
    await expect(page.getByTestId('qc-position-status')).toContainText('1 choice not applied');
    await expect(page.getByTestId('qc-jump-totals')).toContainText('1 left out');
    await page.getByTestId('qc-next').click();
    await expect(page.getByTestId('qc-item-count')).toContainText('Jump 2 of');
    await pickFromMenu(page, 'qc-position-actions', 'qc-position-reviewed');
    await expect(page.getByTestId('qc-position')).toHaveCount(0);
    await expect(page.getByTestId('pill-qc-position-corrections')).toContainText('1 correction');
  });
});

test('CaBaNA: the timing checks judge both clocks and are marked reviewed', async ({ page }) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await page.getByTestId('step-viz').click();
    await page.getByTestId('pill-timing').click();
    await expect(page.getByTestId('qc-timing')).toBeVisible();
    await expect(page.getByTestId('qc-check-neural')).toHaveAttribute('data-result', 'pass');
    await expect(page.getByTestId('qc-check-camera')).not.toHaveAttribute(
      'data-result',
      'not_measured',
    );
    await expect(page.getByTestId('qc-recordings').locator('tbody tr')).toHaveCount(2);
    await pickFromMenu(page, 'qc-timing-actions', 'qc-timing-reviewed');
    await expect(page.getByTestId('qc-timing')).toHaveCount(0);
    await expect(page.getByTestId('pill-timing')).toContainText('reviewed');
  });
});

test('CaBaNA: the behavior checks list each annotation file and are marked reviewed', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await page.getByTestId('step-viz').click();
    await page.getByTestId('pill-behavior').click();
    await expect(page.getByTestId('qc-behavior')).toBeVisible();
    await expect(page.getByTestId('qc-check-0:errors')).toBeVisible();
    await expect(page.getByTestId('qc-epochs')).toBeVisible();
    await expect(page.getByTestId('qc-check-names')).not.toHaveAttribute(
      'data-result',
      'not_measured',
    );
    await pickFromMenu(page, 'qc-behavior-actions', 'qc-behavior-reviewed');
    await expect(page.getByTestId('qc-behavior')).toHaveCount(0);
    await expect(page.getByTestId('pill-behavior')).toContainText('reviewed');
  });
});

test('CaBaNA: a bout fix is a draft until Apply, then a setting kept when reopened', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await page.getByTestId('step-viz').click();
    await page.getByTestId('pill-behavior').click();
    const merge = page.getByTestId('qc-fix-merge_gap_s');
    await expect(merge).not.toBeChecked();
    await page.getByTestId('qc-behavior-actions').click();
    await expect(page.getByTestId('qc-behavior-reviewed')).toHaveText('Mark reviewed');
    await page.keyboard.press('Escape');
    await merge.check();
    await page.getByTestId('qc-behavior-actions').click();
    await expect(page.getByTestId('qc-behavior-reviewed')).toHaveText('Apply changes');
    await page.keyboard.press('Escape');
    await pickFromMenu(page, 'qc-behavior-actions', 'qc-behavior-reviewed');
    await expect(page.getByTestId('qc-behavior')).toHaveCount(0);
    await page.getByTestId('pill-behavior').click();
    await expect(page.getByTestId('qc-fix-merge_gap_s')).toBeChecked();
    await expect(page.getByTestId('qc-fix-merge_gap_s-value')).toHaveValue('0.5');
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
    await pickFromMenu(page, 'prep-actions', 'prep-discard');
    await expect(page.getByTestId('changes-open')).toHaveText('Changes · 0');
    await page.getByTestId('pill-prep-position').click();
    await field.fill('1');
    await field.blur();
    await pickFromMenu(page, 'prep-actions', 'prep-apply');
    await expect(page.getByTestId('changes-open')).toHaveText('Changes · 1');
    await expect(page.getByTestId('pill-prep-position')).toContainText('1 changed');
    await page.getByTestId('changes-open').click();
    await expect(page.getByTestId('change-item')).toContainText('0.25 s → 1 s');
    await page.getByTestId('change-revert').click();
    await expect(page.getByTestId('changes-empty')).toBeVisible();
  });
});

test('CaBaNA: a Configure draft changes nothing until Save', async ({ page }) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await openCards(page);
    const sigma = '[data-pointer="/place/smooth_sigma_cm"]';
    await pickFromMenu(page, 'actions-place', 'configure-open-place');
    const dialog = page.getByTestId('configure-place');
    // Sections list their main values with units; "changes the test" marks the settings that do.
    await expect(page.getByTestId('configure-section-place')).toContainText('3 cm');
    await expect(dialog.locator(sigma)).toContainText('changes the test');
    await dialog.locator(`${sigma} input`).fill('7');
    await dialog.locator(`${sigma} input`).blur();
    await expect(page.getByTestId('configure-state')).toContainText('1 unsaved change');
    await expect(page.getByTestId('configure-section-place')).toContainText('7 cm');
    await pickFromMenu(page, 'configure-actions', 'configure-discard');
    // Discarded: the value in force is unchanged.
    await pickFromMenu(page, 'actions-place', 'configure-open-place');
    await expect(dialog.locator(`${sigma} input`)).toHaveValue('3');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    // Saved: the value is in force, set on the page.
    await configure(page, 'place', 'place', '/place/smooth_sigma_cm', '7');
    await pickFromMenu(page, 'actions-place', 'configure-open-place');
    await expect(dialog.locator(`${sigma} input`)).toHaveValue('7');
    await expect(dialog.locator(sigma)).toHaveAttribute('data-source', 'ui');
  });
});

test('CaBaNA: Run selected runs the ticked analyses in order, and Cancel stops the rest', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await openCards(page);
    await expect(page.getByTestId('run-selected')).toBeDisabled();
    await page.getByTestId('select-place').check();
    await page.getByTestId('select-auroc').check();
    await expect(page.getByTestId('run-selected')).toHaveText('Run selected (2)');
    await page.getByTestId('run-selected').click();
    await expect(page.getByTestId('last-run-auroc')).toContainText('Last run', {
      timeout: 120_000,
    });
    await expect(page.getByTestId('last-run-place')).toContainText('Last run');
    await expect(page.getByTestId('run-selected')).toBeEnabled();
    // A slow batch: Cancel stops the running analysis and the next one never starts.
    await configure(page, 'place', 'null', '/null/n_shuffles', '1000000');
    await page.getByTestId('run-selected').click();
    await expect(page.getByTestId('place-progress')).toBeVisible();
    await page.getByTestId('run-selected-cancel').click();
    await expect(page.getByTestId('run-selected')).toBeEnabled();
    await expect(page.getByTestId('analysis-card-place')).toContainText('The run was cancelled.');
    await expect(page.getByTestId('auroc-progress')).toHaveCount(0);
  });
});

test('CaBaNA: a settings change marks the latest run "Needs rerun" with the reason', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await runFromCard(page, 'place');
    await page.getByTestId('step-results').click();
    await expect(page.getByTestId('results-status-place')).toHaveText('Current');
    await expect(page.getByTestId('results-headline-place')).toContainText('are place cells');
    await expect(page.getByTestId('results-status-auroc')).toHaveText('No runs yet');
    await configure(page, 'place', 'place', '/preprocess/grid/bin_cm', '5');
    await expect(page.getByTestId('last-run-place')).toContainText('Needs rerun: Bin size changed');
    await page.getByTestId('step-results').click();
    await expect(page.getByTestId('results-status-place')).toHaveText(
      'Needs rerun: Bin size changed',
    );
  });
});

test('CaBaNA: a quick look is labelled and never saved', async ({ page }) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await openCards(page);
    await pickFromMenu(page, 'actions-place', 'quick-look-place');
    await expect(page.getByTestId('last-run-place')).toContainText('Quick look · 50 shuffles', {
      timeout: 120_000,
    });
    await openResultsPage(page, 'place');
    await expect(page.getByTestId('quick-look-label')).toContainText('never saved');
    await expect(page.getByTestId('place-save-run')).toBeDisabled();
    await page.getByTestId('step-results').click();
    await expect(page.getByTestId('results-status-place')).toHaveText('Quick look');
  });
});

test('CaBaNA: a saved run opens in the Results window, whose views switch and export', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root, savedRunFiles());
    await openSession(page, 0);
    await page.getByTestId('step-results').click();
    await expect(page.getByTestId('results-counters')).toContainText('3');
    // The fixture ran with 199 shuffles and a 10 s shift: the defaults in force differ.
    await expect(page.getByTestId('results-status-place')).toContainText('Needs rerun');
    await page.getByTestId('results-open-place').click();
    await page.getByTestId('results-window-place').click();
    const win = page.getByTestId('results-window');
    await expect(win).toBeVisible();
    await expect(page.getByTestId('rw-headline')).toContainText('are place cells');
    await expect(page.getByTestId('rw-type')).toHaveText('Full analysis · 199 shuffles');
    await expect(page.getByTestId('rw-info')).toContainText('2026-12-03_12-00-00_cabana');
    // Visualizations: the figure with Expand and SVG / PNG / CSV export.
    await page.getByTestId('rw-tab-viz').click();
    await expect(page.getByTestId('rw-figure')).toBeVisible();
    for (const [id, ext] of [
      ['svg', /\.svg$/],
      ['png', /\.png$/],
      ['csv', /\.csv$/],
    ] as const) {
      const dl = page.waitForEvent('download');
      await pickFromMenu(page, 'rw-figure-export', `rw-figure-${id}`);
      const d = await dl;
      expect(d.suggestedFilename()).toMatch(ext);
      if (id === 'svg') expect(readFileSync(await d.path(), 'utf8')).toContain('<svg');
    }
    await page.getByTestId('rw-figure-expand').click();
    await expect(page.getByTestId('rw-figure-expanded')).toBeVisible();
    await page.getByTestId('rw-figure-expanded-close').click();
    await expect(win).toBeVisible();
    // A second figure from the Plot list, with its own export and How to read note.
    await expect(page.getByTestId('rw-plot-type').locator('option')).toHaveCount(2);
    await page.getByTestId('rw-plot-type').selectOption({ label: 'Rate maps of the place cells' });
    await expect(page.getByTestId('place-map-grid')).toBeVisible();
    await page.getByTestId('rw-figure-export').click();
    await expect(page.getByTestId('rw-figure-csv')).toHaveCount(0);
    await page.keyboard.press('Escape');
    const grid = page.waitForEvent('download');
    await pickFromMenu(page, 'rw-figure-export', 'rw-figure-png');
    expect((await grid).suggestedFilename()).toMatch(/-place-maps\.png$/);
    const how = page.getByTestId('rw-figure').getByTestId('how-to-read');
    await how.locator('summary').click();
    await expect(how).toContainText('shares one color range');
    // The Summary's cell list sorts by a column.
    const cells = page.getByTestId('rw-cell-list');
    await expect(page.getByTestId('rw-cell-list-count')).toHaveText('24 rows');
    await cells.locator('thead button', { hasText: 'Information (bits)' }).click();
    await cells.locator('thead button', { hasText: 'Information (bits)' }).click();
    const first = Number(
      await cells.locator('tbody tr').first().locator('td').nth(2).textContent(),
    );
    const second = Number(
      await cells.locator('tbody tr').nth(1).locator('td').nth(2).textContent(),
    );
    expect(first).toBeGreaterThanOrEqual(second);
    // Tables: two files; the filter narrows the rows; the download leads with its notes.
    await page.getByTestId('rw-tab-tables').click();
    await expect(page.getByTestId('rw-table-file')).toHaveCount(2);
    await expect(page.getByTestId('rw-table-count')).toHaveText('24 rows');
    await page.getByTestId('rw-table-filter').fill('zzz-no-such-value');
    await expect(page.getByTestId('rw-table-count')).toHaveText('0 of 24 rows');
    await page.getByTestId('rw-table-filter').fill('');
    await page.getByTestId('rw-table-copy').click();
    await expect(page.getByTestId('rw-table-copied')).toBeVisible();
    // A table with other columns sorts and pages on its own.
    await page.getByTestId('rw-table').locator('thead button').last().click();
    await page.getByTestId('rw-table-file').nth(1).click();
    await expect(page.getByTestId('rw-table')).toBeVisible();
    await expect(page.getByTestId('rw-table-copied')).toHaveCount(0);
    await page.getByTestId('rw-table-file').nth(0).click();
    const table = page.waitForEvent('download');
    await page.getByTestId('rw-table-download').click();
    const lines = readFileSync(await (await table).path(), 'utf8').split('\n');
    expect(lines[0]).toMatch(/^# CaBaNA Place cells/);
    // Statistics: the run record.
    await page.getByTestId('rw-tab-stats').click();
    await expect(page.getByTestId('place-details')).toContainText('Null plan hash');
    // Another saved run of another analysis opens from its row.
    await page.getByTestId('results-window-close').click();
    await page.getByTestId('results-open-peth').click();
    await page.getByTestId('results-window-peth').click();
    await expect(page.getByTestId('rw-info')).toContainText('2026-12-03_12-20-00_cabana');
    // Its second figure: the responsive cells and their latency, exported with the cells' CSV.
    await page.getByTestId('rw-tab-viz').click();
    await page
      .getByTestId('rw-plot-type')
      .selectOption({ label: 'Responsive cells and their latency' });
    await expect(page.getByTestId('peth-latency')).toContainText('not responsive, of 24 cells');
    const lat = page.waitForEvent('download');
    await pickFromMenu(page, 'rw-figure-export', 'rw-figure-csv');
    expect((await lat).suggestedFilename()).toMatch(/-peth-latency\.csv$/);
    await expect(page.getByTestId('rw-cell-list')).toContainText('responsive');
    // The auROC run's second figure: every cell in every comparison.
    await page.getByTestId('results-window-close').click();
    await page.getByTestId('results-open-auroc').click();
    await page.getByTestId('results-window-auroc').click();
    await page.getByTestId('rw-tab-viz').click();
    await page
      .getByTestId('rw-plot-type')
      .selectOption({ label: 'auROC of every cell in every comparison' });
    await expect(page.getByTestId('auroc-matrix').locator('canvas')).toBeVisible();
    await expect(page.getByTestId('rw-cell-list-count')).toHaveText('24 rows');
    if (process.env.CABANA_SHOTS)
      await win.screenshot({ path: join(process.env.CABANA_SHOTS, 'results-window.png') });
  });
});

test('CaBaNA: PETH Configure says when the engine refuses the drafted windows', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await openCards(page);
    await pickFromMenu(page, 'actions-peth', 'configure-open-peth');
    const dialog = page.getByTestId('configure-peth');
    await page.getByTestId('configure-section-events').click();
    await expect(page.getByTestId('peth-events-row').first()).toContainText(/Ready|Too few/);
    // A curve window of 1 s before the event leaves the baseline window outside it.
    await page.getByTestId('configure-section-peth').click();
    const row = dialog.locator('[data-pointer="/peth/pre_s"]');
    await row.locator('input').fill('1');
    await row.locator('input').blur();
    await page.getByTestId('configure-section-events').click();
    await expect(page.getByTestId('peth-events-plan')).toContainText('Time markers not counted');
    await expect(page.getByTestId('peth-events-timeline')).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await pickFromMenu(page, 'configure-actions', 'configure-discard');
    await expect(dialog).toHaveCount(0);
  });
});

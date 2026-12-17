import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './fixtures.ts';
import { ZipArchive } from '../packages/io/src/zip-reader.ts';
import { bytesSource } from '../packages/io/src/__fixtures__/cala-export-fixture.ts';
import { openExample, openBuiltIn, withRoot, openSession, openCards, openResultsPage, runFromCard, pickFromMenu, savedRunFiles } from './cabana/helpers.ts';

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

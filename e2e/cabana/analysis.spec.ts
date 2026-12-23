import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from '../fixtures.ts';
import {
  openExample,
  withRoot,
  openSession,
  openCards,
  openResultsPage,
  runFromCard,
  pickFromMenu,
  configure,
} from './helpers.ts';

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

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from '../fixtures.ts';
import { ZipArchive } from '../../packages/io/src/zip-reader.ts';
import { bytesSource } from '../../packages/io/src/__fixtures__/cala-export-fixture.ts';
import { openBuiltIn, openSession, openCards, openResultsPage, runFromCard } from './helpers.ts';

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

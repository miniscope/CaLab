import { test, expect } from './fixtures.ts';

test('CaTune: demo data loads, the WASM solver pool solves, and traces render', async ({
  page,
}) => {
  await page.goto('CaTune/');
  await expect(page.getByRole('heading', { level: 1, name: 'CaTune' })).toBeVisible();

  // Small synthetic dataset so the solve stays fast on CI runners.
  await page.getByLabel('Cells').fill('20');
  await page.getByLabel('Duration (min)').fill('2');
  await page.getByRole('button', { name: 'Load Demo Data' }).click();

  // Dashboard mounted with the generated dataset and a sized worker pool.
  const header = page.getByRole('banner');
  await expect(header.getByText(/20 cells/)).toBeVisible();
  await expect(header.getByTitle(/^[1-9]\d* solver workers allocated$/)).toBeVisible();

  // Each visible cell card goes stale -> solving -> fresh. Only a fresh
  // card's badge label reads "SNR x.x" (an errored card's label is empty,
  // though its tooltip still describes the measured SNR), so the label
  // proves a solve.
  const cards = page.locator('[data-cell-index]');
  await expect(cards.first()).toBeVisible();
  const cardCount = await cards.count();
  expect(cardCount).toBeGreaterThan(0);
  await expect(page.getByText(/^SNR \d+\.\d$/)).toHaveCount(cardCount);
  await expect(page.getByTitle(/^(Stale|Solving)/)).toHaveCount(0);

  // Once the dataset overview is ready the right sidebar opens on its Dataset
  // tab: the shared SNR cards (all 20 cells, not only the solved ones) above
  // the per-cell table.
  await expect(page.getByRole('tab', { name: 'Dataset' })).toHaveAttribute('aria-selected', 'true');
  const panel = page.getByTestId('dataset-panel');
  const snrCard = panel.getByTestId('overview-snr');
  await expect(snrCard).toBeVisible();
  await expect(snrCard.getByText('N 20', { exact: true })).toBeVisible();
  await expect(panel.getByTestId('flag-summary')).toBeVisible();
  // The in-sidebar chevron closes it; the header button reopens it.
  await page.getByTestId('sidebar-collapse').click();
  await expect(page.locator('.dashboard-shell--sidebar-open')).toHaveCount(0);
  await page.getByRole('button', { name: 'Sidebar', exact: true }).click();
  await expect(page.locator('.dashboard-shell--sidebar-open')).toHaveCount(1);
  await page.getByRole('button', { name: 'Sidebar', exact: true }).click();
  await expect(page.locator('.dashboard-shell--sidebar-open')).toHaveCount(0);

  // "By SNR" selection spreads the displayed cards across the SNR quantiles.
  await page.locator('.cell-selector__mode').selectOption('by-snr');
  await expect(page.getByTestId('by-snr-hint')).toHaveText(/SNR quantiles/);

  // The trace charts drew, and the pool did not report a fatal failure.
  await expect(cards.first().locator('canvas').first()).toBeVisible();
  await expect(page.getByText(/solver workers failed/)).toHaveCount(0);
});

test('CaTune: the title goes back to the import start with the data and rate kept', async ({
  page,
}) => {
  await page.goto('CaTune/');
  await page.getByLabel('Cells').fill('5');
  await page.getByLabel('Duration (min)').fill('1');
  await page.getByRole('button', { name: 'Load Demo Data' }).click();
  const header = page.getByRole('banner');
  await expect(header.getByText(/5 cells/)).toBeVisible();

  // Nothing tuned, so nothing to lose: no question.
  await page.getByRole('button', { name: 'CaTune', exact: true }).click();
  await expect(page.getByText('Step 2 of 4: Confirm Dimensions')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  // The rate is asked again with the previous one filled in, so Confirm goes straight on.
  await expect(page.getByText('Step 3 of 4: Set Sampling Rate')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(header.getByText(/5 cells/)).toBeVisible();
});

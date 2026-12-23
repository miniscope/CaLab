import { join } from 'node:path';
import { test, expect } from '../fixtures.ts';
import { openExample, openBuiltIn, withRoot, openSession, openProjectSettings } from './helpers.ts';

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
    await page.getByTestId('review-neural').click();
    await page.getByTestId('review-behavior').click();
    await expect(page.getByTestId('step-viz')).toContainText('4 of 4 reviewed');
  });
});

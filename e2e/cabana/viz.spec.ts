import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures.ts';
import {
  openExample,
  withRoot,
  openSession,
  pickFromMenu,
  openPositionQc,
  PLANTED,
  windowStart,
} from './helpers.ts';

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
    await (await windowStart(page)).fill('30');
    await page.keyboard.press('Escape');
    await expect(range).toContainText('set at load');
    await page.getByTestId('timeline-fit').click();
    await expect(range).toContainText('fitted by you');
    await page.getByTestId('timeline-reset').click();
    await expect(range).toContainText('set at load');
  });
});

test('CaBaNA: a flagged pill opens the position checks and closing keeps the window', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await page.getByTestId('step-viz').click();
    const slider = await windowStart(page);
    await slider.fill('30');
    const start = await slider.inputValue();
    await page.keyboard.press('Escape');
    const pill = page.getByTestId('pill-qc-position');
    await expect(pill).toContainText('1 failed · 1 warning');
    await pill.click();
    await expect(page.getByTestId('qc-position')).toBeVisible();
    await expect(page.getByTestId('qc-check-lost-stretch')).toHaveAttribute('data-result', 'warn');
    await pickFromMenu(page, 'qc-position-actions', 'qc-position-reviewed');
    await expect(page.getByTestId('qc-position')).toHaveCount(0);
    await expect(pill).toContainText('reviewed');
    await expect(await windowStart(page)).toHaveValue(start);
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
    await pickFromMenu(page, 'behavior-actions', 'behavior-preprocess');
    const win = '[data-pointer="/preprocess/tracking/smoothing_window_s"]';
    const field = page.getByTestId('prep-position').locator(`${win} input`);
    await field.fill('1');
    await field.blur();
    await expect(page.getByTestId('prep-draft-count')).toContainText('1 changed');
    await expect(page.getByTestId('changes-open')).toHaveText('Changes · 0');
    await pickFromMenu(page, 'prep-actions', 'prep-discard');
    await expect(page.getByTestId('changes-open')).toHaveText('Changes · 0');
    await pickFromMenu(page, 'behavior-actions', 'behavior-preprocess');
    await field.fill('1');
    await field.blur();
    await pickFromMenu(page, 'prep-actions', 'prep-apply');
    await expect(page.getByTestId('changes-open')).toHaveText('Changes · 1');
    await page.getByTestId('changes-open').click();
    await expect(page.getByTestId('change-item')).toContainText('0.25 s → 1 s');
    await page.getByTestId('change-revert').click();
    await expect(page.getByTestId('changes-empty')).toBeVisible();
  });
});

test('CaBaNA: Data visualization has four boxes, each with its pills and Actions, and fits the window', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await page.getByTestId('step-viz').click();
    const box = (id: string) => page.getByTestId(`${id}-box`);
    await expect(box('footprints').getByTestId('footprint-qc')).toHaveText('QC in cala');
    await expect(box('neural').getByTestId('neural-signal')).toBeVisible();
    await expect(box('arena').getByTestId('pill-qc-position')).toContainText('1 failed');
    await expect(box('arena').getByTestId('arena-edit')).toContainText('Open arena editor');
    await expect(box('behavior').getByTestId('pill-timing')).toBeVisible();
    await expect(box('behavior').getByTestId('pill-behavior')).toBeVisible();
    // The position flags are not mixed into the behavior box's pills.
    await expect(box('behavior').getByTestId('pill-qc-position')).toHaveCount(0);
    await page.getByTestId('neural-actions').click();
    await page.getByTestId('neural-display').click();
    await page.getByRole('menuitem', { name: /Heat map signal/ }).click();
    // Only the signal this session loaded can be chosen; the others say why not.
    await expect(page.getByRole('menuitemradio', { checked: true })).toHaveCount(1);
    await expect(page.getByRole('menuitemradio', { name: /Raw fluorescence/ })).toContainText(
      'not loaded',
    );
    await page.keyboard.press('Escape');
    // Both time plots are on screen at the laptop sizes without the page scrolling.
    for (const [width, height] of [
      [1440, 800],
      [1280, 720],
    ]) {
      await page.setViewportSize({ width, height });
      await expect(page.getByTestId('timeline-canvas')).toBeVisible();
      await expect(page.getByTestId('behavior-canvas')).toBeVisible();
      const scrolls = await page.evaluate(
        () => document.documentElement.scrollHeight > window.innerHeight + 1,
      );
      expect(scrolls, `${width} x ${height}`).toBe(false);
      // Nothing in a box (a legend, a control) runs past the box and under the Next step bar.
      const spill = await page.evaluate(() =>
        Array.from(document.querySelectorAll('.cabana-viz__box')).flatMap((box) => {
          const bottom = box.getBoundingClientRect().bottom;
          const over = Array.from(box.querySelectorAll('*')).filter(
            (e) => e.getBoundingClientRect().bottom > bottom + 1,
          );
          return over.length ? [box.getAttribute('data-testid')] : [];
        }),
      );
      expect(spill, `${width} x ${height}`).toEqual([]);
    }
  });
});

test('CaBaNA: Expand view shows one box large with the same cell and window, and closes unchanged', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await page.getByTestId('step-viz').click();
    await page.getByTestId('cell-next').click();
    const cell = await page.getByTestId('cell-current').textContent();
    const slider = await windowStart(page);
    await slider.fill('30');
    const start = await slider.inputValue();
    await page.keyboard.press('Escape');
    await pickFromMenu(page, 'neural-actions', 'neural-expand');
    await expect(page.getByTestId('neural-expanded')).toBeVisible();
    await expect(page.getByTestId('neural-expanded').getByTestId('timeline-canvas')).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByTestId('neural-expanded')).toHaveCount(0);
    await expect(page.getByTestId('cell-current')).toHaveText(cell ?? '');
    await expect(await windowStart(page)).toHaveValue(start);
    // The arena opens large too, and its Actions reach the position checks.
    await page.keyboard.press('Escape');
    await pickFromMenu(page, 'arena-actions', 'arena-expand');
    await expect(page.getByTestId('arena-expanded')).toBeVisible();
    await page.keyboard.press('Escape');
    await pickFromMenu(page, 'arena-actions', 'arena-review');
    await expect(page.getByTestId('qc-position')).toBeVisible();
  });
});

/** Open a box's Actions > Display settings > `category`. */
async function openDisplay(page: Page, box: string, category: string): Promise<void> {
  await page.getByTestId(`${box}-actions`).click();
  await page.getByTestId(`${box}-display`).click();
  await page.getByRole('menuitem', { name: new RegExp(`^${category}`) }).click();
}

test('CaBaNA: Display settings hide rows and traces in the behavior plot, and the legend follows the menu', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await page.getByTestId('step-viz').click();
    const legend = page.getByTestId('behavior-legend');
    await expect(legend.getByRole('checkbox', { checked: true })).not.toHaveCount(0);
    // A trace turned off in the menu: the menu stays open and the legend checkbox clears.
    await openDisplay(page, 'behavior', 'Traces');
    await page.getByRole('menuitemcheckbox', { name: /speed/ }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(page.getByRole('menuitemcheckbox', { name: /speed/ })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    await expect(page.getByTestId('legend-trace:speed')).not.toBeChecked();
    // Escape goes Back one level at a time, then closes.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menuitem', { name: /^Shown rows/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    // The legend turns a row off: the menu shows it unchecked.
    const row = legend.getByRole('checkbox').nth(3);
    const key = (await row.getAttribute('data-testid'))!.replace('legend-', '');
    await row.uncheck();
    await openDisplay(page, 'behavior', 'Shown rows');
    await page.getByRole('menuitem', { name: 'Hide all' }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(page.getByTestId(`legend-${key}`)).not.toBeChecked();
    await page.getByRole('menuitem', { name: 'Show all' }).click();
    await expect(page.getByTestId(`legend-${key}`)).toBeChecked();
  });
});

test('CaBaNA: Display settings of Footprints and Arena are view choices that keep the menu open', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await page.getByTestId('step-viz').click();
    await openDisplay(page, 'footprints', 'Color');
    await expect(page.getByRole('menuitemradio', { name: 'By cala label' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await page.getByRole('menuitemradio', { name: 'By cell' }).click();
    await expect(page.getByRole('menuitemradio', { name: 'By cell' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await page.keyboard.press('Escape');
    await page.getByRole('menuitemcheckbox', { name: 'Cell outlines' }).click();
    await expect(page.getByRole('menuitemcheckbox', { name: 'Cell outlines' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await openDisplay(page, 'arena', 'Show');
    await page.getByRole('menuitemcheckbox', { name: 'Cursor' }).click();
    await expect(page.getByRole('menuitemcheckbox', { name: 'Cursor' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menuitem', { name: /^Trajectory/ })).toBeVisible();
  });
});

test('CaBaNA: Restore original data and Reset to defaults only preview until Apply', async ({
  page,
}) => {
  await withRoot(async (root) => {
    await openExample(page, root);
    await openSession(page, 0);
    await openPositionQc(page);
    await expect(page.getByTestId('qc-restore')).toBeDisabled();
    await page.getByTestId('qc-jump-choice').getByLabel('Leave out').check();
    await pickFromMenu(page, 'qc-position-actions', 'qc-position-reviewed');
    await expect(page.getByTestId('pill-qc-position-corrections')).toContainText('1 correction');
    // Ticking previews no corrections; unticking brings the choice back; nothing was saved.
    await page.getByTestId('pill-qc-position').click();
    await page.getByTestId('qc-restore').check();
    await expect(page.getByTestId('qc-jump-totals')).toContainText('0 left out');
    await expect(page.getByTestId('qc-restore-box')).toContainText('applies with Apply changes');
    await page.getByTestId('qc-restore').uncheck();
    await expect(page.getByTestId('qc-jump-totals')).toContainText('1 left out');
    await page.getByTestId('qc-restore').check();
    await pickFromMenu(page, 'qc-position-actions', 'qc-position-reviewed');
    await expect(page.getByTestId('behavior-corrections')).toHaveCount(0);
    // Preprocess: a saved change is previewed away by Reset to defaults, then applied. (The
    // other change counted is the jump frames, which stay listed as set.)
    await pickFromMenu(page, 'behavior-actions', 'behavior-preprocess');
    const field = page
      .getByTestId('prep-position')
      .locator('[data-pointer="/preprocess/tracking/smoothing_window_s"] input');
    await field.fill('1');
    await field.blur();
    await pickFromMenu(page, 'prep-actions', 'prep-apply');
    await expect(page.getByTestId('changes-open')).toHaveText('Changes · 2');
    await pickFromMenu(page, 'behavior-actions', 'behavior-preprocess');
    await page.getByTestId('prep-reset').check();
    await expect(field).toHaveValue('0.25');
    await expect(page.getByTestId('changes-open')).toHaveText('Changes · 2');
    await page.getByTestId('prep-reset').uncheck();
    await expect(field).toHaveValue('1');
    await page.getByTestId('prep-reset').check();
    await pickFromMenu(page, 'prep-actions', 'prep-apply');
    await expect(page.getByTestId('changes-open')).toHaveText('Changes · 1');
  });
});

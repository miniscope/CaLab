import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Locator, Page } from '@playwright/test';
import { expect } from '../fixtures.ts';
import { runnerImport } from 'vite';
import type { ExampleOptions } from '../../apps/cabana/src/lib/examples/example-project.ts';

// Vite's module runner resolves the @calab/* packages the example generator imports; Playwright's
// loader cannot load their JSON-schema imports.
const { module: example } = await runnerImport<
  typeof import('../../apps/cabana/src/lib/examples/example-project.ts')
>(
  fileURLToPath(new URL('../../apps/cabana/src/lib/examples/example-project.ts', import.meta.url)),
  {
    configFile: false,
    logLevel: 'error',
  },
);
export const { FRAMES, PLANTED, SESSION_B, exampleAnimalFiles } = example;

/** Write the example animal folder (plus `extra` files below it) and open it in CaBaNA. */
export async function openExample(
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
export async function openBuiltIn(page: Page, id: string, keepPicker = false): Promise<void> {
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

export const withRoot = async (fn: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), 'cabana-example-'));
  try {
    await fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

export const openSession = (page: Page, row: number) =>
  page.getByTestId('open-session').nth(row).click();

export type Analysis = 'place' | 'auroc' | 'peth';

/** Step 3 (Analysis): the analysis cards. */
export async function openCards(page: Page): Promise<void> {
  await page.getByTestId('step-analysis').click();
  await expect(page.getByTestId('analysis-page')).toBeVisible();
}

/** One analysis's results page, from View results on its card. */
export async function openResultsPage(page: Page, id: Analysis): Promise<void> {
  await openCards(page);
  await page.getByTestId(`view-results-${id}`).click();
  await page.getByTestId(`view-page-${id}`).click();
  await expect(page.getByTestId(`analysis-results-${id}`)).toBeVisible();
}

/** Run one analysis from its card and wait for its last run to show. */
export async function runFromCard(page: Page, id: Analysis): Promise<void> {
  await openCards(page);
  await expect(page.getByTestId(`${id}-run-start`)).toBeEnabled();
  await page.getByTestId(`${id}-run-start`).click();
  await expect(page.getByTestId(`last-run-${id}`)).toContainText('Last run', { timeout: 120_000 });
}

/** Open the menu `menu` and choose its entry `item`. */
export async function pickFromMenu(page: Page, menu: string, item: string): Promise<void> {
  await page.getByTestId(menu).click();
  await page.getByTestId(item).click();
}

/** Set one setting in the Configure pop-up of `id` (its section `section`) and save. */
export async function configure(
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
export async function openPositionQc(page: Page): Promise<void> {
  await page.getByTestId('step-viz').click();
  await page.getByTestId('pill-qc-position').click();
}

/** The shared window's start slider, from the Window menu of Data visualization. */
export async function windowStart(page: Page): Promise<Locator> {
  const slider = page.getByTestId('timeline-start');
  if (!(await slider.isVisible())) await page.getByTestId('window-menu').click();
  return slider;
}

/** The project's settings, from Manage project. */
export async function openProjectSettings(page: Page): Promise<void> {
  await page.getByTestId('manage-project').click();
  await page.getByTestId('manage-settings').click();
}

/** The runs the Python parity fixture holds (place, auROC and PETH of session A), as extra project files. */
export function savedRunFiles(): Map<string, Uint8Array> {
  const base = join(import.meta.dirname, '../../python/tests/fixtures/ts/cabana-app');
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

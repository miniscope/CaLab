import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, expect } from './fixtures.ts';
import {
  animalFiles,
  CALA_RUN,
  CELL_IDS,
  REF,
} from '../apps/cadecon/src/lib/__tests__/project-fixture.ts';

/**
 * CaDecon opens an animal project without the File System Access API (the folder input, read
 * only): it lists the project's streams with cala's results, loads a stream's cala traces with
 * their cell ids, runs, and saves the run as one zip of the project tree (run file, activity and
 * index; never the project file).
 */
test('CaDecon: an animal project opens, a stream loads with its cala ids, a run saves as a zip', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const root = mkdtempSync(join(tmpdir(), 'cadecon-project-'));
  try {
    const animal = join(root, 'mouse1');
    for (const [path, bytes] of await animalFiles()) {
      mkdirSync(dirname(join(animal, path)), { recursive: true });
      writeFileSync(join(animal, path), bytes);
    }
    await page.addInitScript(() => {
      delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    });
    await page.goto('CaDecon/');
    await expect(page.getByTestId('project-open')).toBeVisible();
    await page.getByTestId('project-folder-input').setInputFiles(animal);

    await expect(page.getByTestId('project-name')).toHaveText('mouse1');
    const streams = page.getByTestId('project-stream');
    await expect(streams).toHaveCount(2);
    const scope = streams.filter({ has: page.getByText('miniscope') });
    await expect(scope.getByTestId('stream-cala')).toContainText(CALA_RUN);
    await expect(scope.getByTestId('stream-cala')).toContainText(`${CELL_IDS.length} cells`);
    await scope.getByTestId('stream-load').click();

    // The export knows its rate, so the dashboard opens straight away on the stream's cells.
    const header = page.getByRole('banner');
    await expect(header.getByTestId('project-source')).toContainText(REF);
    await expect(header.getByText(`${CELL_IDS.length} cells`)).toBeVisible();
    await expect(header.getByText('20 Hz')).toBeVisible();
    const options = page.locator('.cell-selector__select option');
    await expect(options).toHaveCount(CELL_IDS.length);
    await expect(options.nth(1)).toHaveText(`Cell 1 · id ${CELL_IDS[1]}`);

    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(page.getByText('Complete', { exact: true })).toBeVisible({ timeout: 150_000 });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('save-to-project').click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^calab-project_.*_cadecon\.zip$/);
    await expect(page.getByTestId('project-saved')).toContainText('a zip to unpack into mouse1/');
    const zip = readFileSync(await download.path());
    const text = zip.toString('latin1');
    expect(text).toContain('calab-project/calab-index.json');
    expect(text).toMatch(/calab-project\/runs\/[^/]+_cadecon\/calab-run\.json/);
    expect(text).toContain(`${REF}/cadecon-activity.npz`);
    expect(text).not.toContain('calab-project/calab-project.json');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

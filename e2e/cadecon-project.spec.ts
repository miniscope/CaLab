import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, expect } from './fixtures.ts';
import {
  animalFiles,
  CALA_RUN,
  CELL_IDS,
  FRAMES,
  REF,
} from '../apps/cadecon/src/lib/__tests__/project-fixture.ts';
import { ZipArchive } from '../packages/io/src/zip-reader.ts';
import { openCadeconActivity } from '../packages/io/src/cadecon-activity.ts';
import { bytesSource } from '../packages/io/src/__fixtures__/cala-export-fixture.ts';

/** The fixture animal folder written below `root`; returns its path. */
async function writeAnimal(root: string, o?: Parameters<typeof animalFiles>[0]): Promise<string> {
  const animal = join(root, 'mouse1');
  for (const [path, bytes] of await animalFiles(o)) {
    mkdirSync(dirname(join(animal, path)), { recursive: true });
    writeFileSync(join(animal, path), bytes);
  }
  return animal;
}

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
    const animal = await writeAnimal(root);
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
    const zip = await ZipArchive.open(
      bytesSource(new Uint8Array(readFileSync(await download.path()))),
    );
    expect(zip.has('calab-project/calab-index.json')).toBe(true);
    expect(zip.has('calab-project/calab-project.json')).toBe(false);
    const runDir = zip.entries
      .map((e) => e.name)
      .find((n) => /^calab-project\/runs\/[^/]+_cadecon\/calab-run\.json$/.test(n))!
      .replace(/\/calab-run\.json$/, '');
    const a = await openCadeconActivity(
      bytesSource(await zip.read(`${runDir}/${REF}/cadecon-activity.npz`)),
    );
    expect(Array.from(a.cellIds)).toEqual(CELL_IDS);
    expect(a.frames).toBe(FRAMES);
    expect(a.samplingRateHz).toBe(20);
    const solved = a.skippedReason.flatMap((r, i) => (r === null ? [i] : []));
    expect(solved.length).toBeGreaterThan(0);
    for (const i of solved) expect(Number.isFinite(a.pve[i])).toBe(true);
    const run = a.run as { links: Record<string, unknown>[] };
    expect(run.links[0]).toMatchObject({
      role: 'traces',
      run: CALA_RUN,
      stream: REF,
      array: 'traces_signed',
      cells: CELL_IDS.length,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CaDecon: a cala export with no frame rate asks for it before the dashboard', async ({
  page,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'cadecon-project-'));
  try {
    const animal = await writeAnimal(root, { fps: 0 });
    await page.addInitScript(() => {
      delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    });
    await page.goto('CaDecon/');
    await page.getByTestId('project-folder-input').setInputFiles(animal);
    const scope = page.getByTestId('project-stream').filter({ has: page.getByText('miniscope') });
    await scope.getByTestId('stream-load').click();
    await expect(page.getByRole('heading', { name: 'Set Sampling Rate' })).toBeVisible();
    await page.getByPlaceholder('Enter Hz').fill('25');
    await page.getByRole('button', { name: 'Confirm' }).click();
    const header = page.getByRole('banner');
    await expect(header.getByTestId('project-source')).toContainText(REF);
    await expect(header.getByText('25 Hz')).toBeVisible();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CaDecon: a project loads only the QC-passing cells unless all are asked for', async ({
  page,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'cadecon-project-'));
  try {
    // Cells 1 (id 17) and 3 (id 58) fail cala's QC.
    const animal = await writeAnimal(root, { qcPass: [1, 0, 1, 0] });
    await page.addInitScript(() => {
      delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    });
    await page.goto('CaDecon/');
    await page.getByTestId('project-folder-input').setInputFiles(animal);
    const toggle = page.getByTestId('qc-only-toggle');
    await expect(toggle).toBeChecked();
    const scope = page.getByTestId('project-stream').filter({ has: page.getByText('miniscope') });
    await scope.getByTestId('stream-load').click();
    await expect(page.getByTestId('project-loaded')).toContainText('QC-passing cells (2 of 4)');
    await expect(page.locator('.cell-selector__select option')).toHaveCount(2);

    // Change Data returns to the import screen, where the project stays open.
    await page.getByRole('button', { name: 'Change Data' }).click();
    await toggle.uncheck();
    await scope.getByTestId('stream-load').click();
    await expect(page.getByTestId('project-loaded')).toContainText('all 4 cells (QC ignored)');
    await expect(page.locator('.cell-selector__select option')).toHaveCount(CELL_IDS.length);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

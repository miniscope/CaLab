import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Download, Page } from '@playwright/test';
import { test, expect } from './fixtures.ts';
import { buildAvi, cellMovie } from '../apps/cala/src/__tests__/synth-avi.ts';
import { CELL_MOVIE_FRAMES, metaText } from './cala-helpers.ts';

/**
 * Seeding and Apply (`apps/cala/docs/stages.md`, "Seeded runs and Apply"), without the File
 * System Access API (each run is a zip of its `calab-project/` tree): a first run of a recording;
 * its export picked on the setup page as the footprints to start from; a seeded run, whose run
 * file links to the source (role `seed`, cells offered and kept, the alignment) and whose zip holds
 * the lineage match `identity/m-0001.json`, listed in the project file; then an Apply run, whose
 * link is a `library` and whose result keeps the source's id space and cells.
 *
 * Screenshots of the picker and the run page's seed line go to
 * ~/Projects/cala-data/runs/seeding/ when that folder exists (evidence only).
 */

const FRAMES = CELL_MOVIE_FRAMES;
const EVIDENCE = join(homedir(), 'Projects/cala-data/runs/seeding');

/** The entries of a zip whose entries are stored (`ZipStreamWriter`, method 0). */
function unzip(buf: Buffer): Map<string, Buffer> {
  let eocd = buf.length - 22;
  while (buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    out.set(name, buf.subarray(start, start + size));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function extract(entries: Map<string, Buffer>, into: string): void {
  for (const [name, bytes] of entries) {
    const path = join(into, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  }
}

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

async function noFileSystemAccess(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as { showDirectoryPicker?: unknown; showSaveFilePicker?: unknown };
    delete w.showDirectoryPicker;
    delete w.showSaveFilePicker;
  });
}

async function shot(page: Page, name: string): Promise<void> {
  if (existsSync(EVIDENCE)) await page.screenshot({ path: join(EVIDENCE, name), fullPage: true });
}

test('Cala: a run seeded from a past export links to it and writes the lineage match; Apply keeps its ids', async ({
  page,
}) => {
  test.setTimeout(900_000);
  const base = mkdtempSync(join(tmpdir(), 'cala-seed-e2e-'));
  const folder = join(base, 'My_V4_Miniscope');
  mkdirSync(folder);
  const movie = cellMovie(96, 96, FRAMES);
  writeFileSync(
    join(folder, '0.avi'),
    buildAvi({ width: 96, height: 96, frames: FRAMES, payload: (f) => movie.payload(f) }),
  );
  writeFileSync(join(folder, 'metaData.json'), `{"frameRate":"20FPS","framesPerFile":${FRAMES}}`);
  await noFileSystemAccess(page);
  const downloads: Download[] = [];
  page.on('download', (d) => downloads.push(d));
  /** Run from the setup page and unzip run `n`'s download; its run file and export meta. */
  const runAndRead = async (n: number) => {
    await page.getByTestId('run-start').click();
    await expect.poll(() => downloads.length, { timeout: 360_000, intervals: [2000] }).toBe(n);
    const out = join(base, `unzipped${n}`);
    extract(unzip(readFileSync((await downloads[n - 1].path())!)), out);
    const tree = join(out, 'calab-project');
    const index = json(join(tree, 'calab-index.json'));
    const r = index.runs.at(-1) as { id: string; folder: string };
    const run = json(join(tree, r.folder, 'calab-run.json'));
    const exportPath = join(tree, r.folder, 'cala-export.npz');
    return { tree, run, exportPath, meta: JSON.parse(metaText(readFileSync(exportPath))) };
  };

  await page.goto('Cala/');
  await page.getByTestId('folder-input').setInputFiles(folder);
  await expect(page.getByTestId('setup-settings')).toBeVisible();
  const first = await runAndRead(1);
  expect(first.run.links).toEqual([]);
  const sourceCells = first.run.results[0].cells as number;
  expect(sourceCells).toBeGreaterThan(0);
  const sourceSpace = first.run.results[0].id_space as string;

  // Back on the setup page: start from the first run's export.
  await page.getByTestId('back-to-project').click();
  await expect(page.getByTestId('seed-picker')).toBeVisible();
  await page.getByTestId('seed-file').setInputFiles(first.exportPath);
  await expect(page.getByTestId('seed-summary')).toBeVisible();
  await expect(page.getByTestId('seed-offered')).toContainText(`${sourceCells} of ${sourceCells}`);
  await shot(page, 'seed-picker.png');
  const seeded = await runAndRead(2);
  await shot(page, 'seed-run-line.png');
  await expect(page.getByTestId('seed-kept')).toContainText(`of ${sourceCells} kept`);
  const link = seeded.run.links[0];
  expect(link).toMatchObject({
    role: 'seed',
    run: first.run.run.id,
    id_space: sourceSpace,
    select: 'all',
    cells_offered: sourceCells,
  });
  expect(link.cells_kept).toBeGreaterThan(0);
  // Its own session: no shift (a 96 px frame may hold no correlation square: then `failed`).
  expect(link.alignment.method).toMatch(/^session-align:(shift|failed)$/);
  expect([link.alignment.dx, link.alignment.dy, link.alignment.rot_deg]).toEqual([0, 0, 0]);
  expect(seeded.run.config.requested.seed.from.file).toBe('cala-export.npz');
  expect(seeded.run.results[0].id_space).not.toBe(sourceSpace);
  // The lineage match, listed in the project file.
  const project = json(join(seeded.tree, 'calab-project.json'));
  expect(project.identity).toEqual(['identity/m-0001.json']);
  const match = json(join(seeded.tree, 'identity/m-0001.json'));
  expect(match).toMatchObject({
    format: 'calab-cell-match',
    method: 'seed',
    made_by: seeded.run.run.id,
    a: sourceSpace,
    b: seeded.run.results[0].id_space,
  });
  expect(match.pairs.length).toBeGreaterThan(0);
  expect(match.pairs.every(([a, b]: [number, number]) => a === b)).toBe(true);

  // Apply the same cells unchanged.
  await page.getByTestId('back-to-project').click();
  await page.getByTestId('seed-mode-apply').click();
  const applied = await runAndRead(3);
  expect(applied.run.links[0]).toMatchObject({ role: 'library', id_space: sourceSpace });
  expect(applied.run.results[0].id_space).toBe(sourceSpace);
  expect(applied.run.results[0].cells).toBe(applied.run.links[0].cells_kept);
  rmSync(base, { recursive: true, force: true });
});

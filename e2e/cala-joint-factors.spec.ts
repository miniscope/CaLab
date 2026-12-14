import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Download, Page } from '@playwright/test';
import { test, expect, skipWithoutOpfs } from './fixtures.ts';
import { extract, metaText, noFileSystemAccess, unzip, writeAnimal } from './cala-helpers.ts';

/**
 * A Joint run of two sessions on the factor route (the default, on the GPU; `?factors=file` is
 * the CPU route, which runs headless; `?factors=0` re-reads the files): its windows are cut at
 * the session start (two sessions of 590 frames, shorter than one 600-frame window, so a window
 * without the cut would hold frames of both), and every session's export says the Final settle
 * read the factors and Extract replayed the file, with Extract's reason (`EXTRACT_FILE_REASON`).
 * On the CPU route `fwait` makes the Final settle wait for the compressor's last window: without
 * it a machine whose compressor is more than a window per worker behind at Discover's end (a
 * 4-thread runner has one) re-reads the files.
 * With the factors given up mid-run (`?debug&cbacklog`, a backlog cap no window fits), every
 * session's export says the settle read the file too, with the reason. With too little browser
 * storage for its factors (`navigator.storage.estimate` stubbed), the run compresses nothing and
 * every session's settle reads the files from the start, with the reason.
 */

/** The start of Extract's reason on the factor route (`EXTRACT_FILE_REASON`). */
const EXTRACT_FILE = 'Extract reads the file of a recording';

const FRAMES = 590;
const DAYS = ['2026_11_10', '2026_11_11'];

// In order, in one worker: two Joint runs at once leave Discover too little CPU to find cells.
test.describe.configure({ mode: 'default' });

type Stage = {
  stage: string;
  settle_source?: string;
  settle_source_reason?: string;
  source?: string;
  source_reason?: string;
};

/**
 * Run the two sessions as one Joint step on `query`: the metas of each session's export, and the
 * run file's Discover and Extract stage records.
 */
async function jointRun(
  page: Page,
  query: string,
): Promise<{ metas: Record<string, unknown>[]; discover: Stage; extract: Stage }> {
  const base = mkdtempSync(join(tmpdir(), 'cala-joint-factors-e2e-'));
  const animal = join(base, 'mouse1');
  writeAnimal(animal, DAYS, FRAMES);
  await noFileSystemAccess(page);
  const downloads: Download[] = [];
  page.on('download', (d) => downloads.push(d));
  await page.goto(`Cala/${query}`);
  await page.getByTestId('folder-input').setInputFiles(animal);
  await expect(page.getByTestId('project-row')).toHaveCount(2);
  for (const i of [0, 1])
    await page.getByTestId('project-row').nth(i).getByTestId('row-select').check();
  await page.getByTestId('plan-chain').click();
  await expect(page.getByTestId('plan-group').nth(0)).toContainText('Joint: 2 sessions');
  await page.getByTestId('plan-start').click();
  await expect.poll(() => downloads.length, { timeout: 500_000, intervals: [2000] }).toBe(1);
  const out = join(base, 'unzipped');
  extract(unzip(readFileSync((await downloads[0].path())!)), out);
  const tree = join(out, 'calab-project');
  const index = JSON.parse(readFileSync(join(tree, 'calab-index.json'), 'utf8'));
  const folder = (index.runs[0] as { folder: string }).folder;
  const run = JSON.parse(readFileSync(join(tree, folder, 'calab-run.json'), 'utf8'));
  expect(run.run.plan.kind).toBe('joint');
  const metas = (run.results as { path: string; status: string }[]).map((r) => {
    expect(r.status).toBe('written');
    const npz = readFileSync(join(tree, folder, r.path));
    // Each session's export holds the same entries on either route: traces, Extract's QC and
    // the FOV images (on the factor route, Discover's).
    const names = [...unzip(npz).keys()];
    for (const n of [
      'traces.npy',
      'traces_signed.npy',
      'qc_pass.npy',
      'qc_peak_snr.npy',
      'fov_mean.npy',
      'fov_max.npy',
    ])
      expect(names).toContain(n);
    expect(JSON.parse(metaText(npz)).qc_basis).toBe('extract');
    return JSON.parse(metaText(npz)) as Record<string, unknown>;
  });
  rmSync(base, { recursive: true, force: true });
  expect(metas).toHaveLength(2);
  const stages = run.stages as Stage[];
  return {
    metas,
    discover: stages.find((s) => s.stage === 'discover')!,
    extract: stages.find((s) => s.stage === 'extract')!,
  };
}

test('Cala: a Joint run with ?factors=file settles every session on its factors and extracts from the files', async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.setTimeout(600_000);
  const { metas, discover, extract: ext } = await jointRun(page, '?factors=file&debug&fwait');
  // The run file: what the measurement counts (the settle on the factors, Extract on the files).
  expect(discover.settle_source).toBe('factors');
  expect(ext.source).toBe('file');
  expect(ext.source_reason).toContain(EXTRACT_FILE);
  for (const meta of metas) {
    const text = JSON.stringify(meta);
    expect(meta.format_version).toBe(10);
    expect(text).toContain('"settle_source":"factors"');
    // Extract's stage record (the run record's `final_settle.source` is the settle's, the factors).
    expect((meta.stages as Stage[]).find((s) => s.stage === 'extract')).toMatchObject({
      source: 'file',
    });
    expect(text).toContain(EXTRACT_FILE);
    expect(text).toContain('the Final settle read the factors; Extract replayed the file');
    // Each session's export holds its own frames.
    expect(meta.frames).toBe(FRAMES);
  }
});

test('Cala: a Joint run without a switch is a GPU factor run; without WebGPU it reads the files and says why', async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.setTimeout(600_000);
  const { metas, discover, extract: ext } = await jointRun(page, '?debug');
  const webgpu = await page.evaluate(async () => {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return gpu !== undefined && (await gpu.requestAdapter()) !== null;
  });
  test.info().annotations.push({ type: 'webgpu', description: String(webgpu) });
  // The run took the factor plan: Extract's stage record names its source, the file, with its
  // reason (Discover's settle source can be missing on a run this short, which ends before the
  // settle reports its source).
  expect(ext.source).toBe('file');
  expect(ext.source_reason).toContain(EXTRACT_FILE);
  if (webgpu) return;
  // Headless Chromium and Firefox have no WebGPU adapter: the compressor cannot start.
  expect(discover.settle_source ?? 'file').toBe('file');
  for (const meta of metas) {
    const text = JSON.stringify(meta);
    expect(text).toContain('"source":"file"');
    expect(text).toContain('GPU compressor could not start');
    expect(meta.frames).toBe(FRAMES);
  }
});

test('Cala: a Joint run with ?factors=0 re-reads the files and records no factor route', async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.setTimeout(600_000);
  const { metas, discover, extract: ext } = await jointRun(page, '?factors=0&debug');
  expect(discover.settle_source).toBeUndefined();
  expect(ext.source).toBeUndefined();
  for (const meta of metas) {
    const text = JSON.stringify(meta);
    expect(text).not.toContain('settle_source');
    expect(text).not.toContain('"source":"factors"');
    expect(meta.frames).toBe(FRAMES);
  }
});

test('Cala: a Joint run whose factors are given up mid-run settles every session on the files, saying why', async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.setTimeout(600_000);
  const {
    metas,
    discover,
    extract: ext,
  } = await jointRun(page, '?factors=file&debug&cbacklog=0.000001');
  expect(discover).toMatchObject({ settle_source: 'file' });
  expect(discover.settle_source_reason).toContain('The windows waiting for compression');
  expect(ext).toMatchObject({ source: 'file' });
  expect(ext.source_reason).toContain(EXTRACT_FILE);
  for (const meta of metas) {
    const text = JSON.stringify(meta);
    expect(text).toContain('"settle_source":"file"');
    expect(text).toContain('"source":"file"');
    expect(text).not.toContain('"source":"factors"');
    expect(text).toContain('The windows waiting for compression would need more than');
    expect(text).toContain('the Final settle re-read the file');
    expect(meta.frames).toBe(FRAMES);
  }
});

test('Cala: a Joint run whose factors would not fit in the browser storage reads the files from its start, saying why', async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.setTimeout(600_000);
  // The page's storage estimate: 1 MB free (the factors of 2 x 590 frames of 96 x 96 px need more).
  await page.addInitScript(() => {
    const storage = navigator.storage as StorageManager & { estimate: () => Promise<unknown> };
    storage.estimate = async () => ({ quota: 2_000_000, usage: 1_000_000 });
  });
  const { metas, discover, extract: ext } = await jointRun(page, '?factors=file&debug');
  expect(discover).toMatchObject({ settle_source: 'file' });
  expect(discover.settle_source_reason).toContain('The factors of this run would need about');
  expect(ext).toMatchObject({ source: 'file' });
  expect(ext.source_reason).toContain(EXTRACT_FILE);
  for (const meta of metas) {
    const text = JSON.stringify(meta);
    expect(text).toContain('"settle_source":"file"');
    expect(text).toContain('"source":"file"');
    expect(text).not.toContain('"source":"factors"');
    expect(text).toContain('The factors of this run would need about');
    expect(meta.frames).toBe(FRAMES);
  }
});

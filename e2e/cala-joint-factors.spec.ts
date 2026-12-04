import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Download, Page } from '@playwright/test';
import { test, expect, skipWithoutOpfs } from './fixtures.ts';
import { extract, metaText, noFileSystemAccess, unzip, writeAnimal } from './cala-helpers.ts';

/**
 * A Joint run of two sessions on the factor route, on the CPU (`?factors=file`, which runs
 * headless): its windows are cut at the session start (two sessions of 590 frames, shorter than
 * one 600-frame window, so a window without the cut would hold frames of both), and every
 * session's export says the Final settle and Extract read the factors. With the factors given up
 * mid-run (`?debug&cbacklog`, a backlog cap no window fits), every session's export says both read
 * the file, with the reason. With too little browser storage for its factors
 * (`navigator.storage.estimate` stubbed), the run compresses nothing and every session reads the
 * files from the start, with the reason.
 */

const FRAMES = 590;
const DAYS = ['2026_11_10', '2026_11_11'];

// In order, in one worker: two Joint runs at once leave Discover too little CPU to find cells.
test.describe.configure({ mode: 'default' });

/** Run the two sessions as one Joint step on `query`; the metas of each session's export. */
async function jointRun(page: Page, query: string): Promise<Record<string, unknown>[]> {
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
    return JSON.parse(metaText(readFileSync(join(tree, folder, r.path)))) as Record<
      string,
      unknown
    >;
  });
  rmSync(base, { recursive: true, force: true });
  expect(metas).toHaveLength(2);
  return metas;
}

test('Cala: a Joint run with ?factors=file settles and extracts every session on its factors', async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.setTimeout(600_000);
  for (const meta of await jointRun(page, '?factors=file&debug')) {
    const text = JSON.stringify(meta);
    expect(meta.format_version).toBe(10);
    expect(text).toContain('"settle_source":"factors"');
    expect(text).toContain('"source":"factors"');
    expect(text).not.toContain('"source":"file"');
    expect(text).toContain('Extract read the factors');
    // Each session's export holds its own frames.
    expect(meta.frames).toBe(FRAMES);
  }
});

test('Cala: a Joint run whose factors are given up mid-run settles and extracts every session on the files, saying why', async ({
  page,
  browserName,
}) => {
  skipWithoutOpfs(browserName);
  test.setTimeout(600_000);
  for (const meta of await jointRun(page, '?factors=file&debug&cbacklog=0.000001')) {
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
  for (const meta of await jointRun(page, '?factors=file&debug')) {
    const text = JSON.stringify(meta);
    expect(text).toContain('"settle_source":"file"');
    expect(text).toContain('"source":"file"');
    expect(text).not.toContain('"source":"factors"');
    expect(text).toContain('The factors of this run would need about');
    expect(meta.frames).toBe(FRAMES);
  }
});

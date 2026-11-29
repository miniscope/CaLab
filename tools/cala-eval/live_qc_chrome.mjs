// Live peak SNR (`apps/cala/src/lib/live-qc.ts`): Discover fps and per-cell QC at Discover end and after
// Extract, one run at Max in headed Chrome (real GPU). Results note: results/2026-11-28-live-snr-span.md.
// Usage: node tools/cala-eval/live_qc_chrome.mjs <served build url> <tag> <recording folder> <out dir>
// Writes <out>/fps.jsonl (fps over frame segments) and <out>/cells-<tag>.json; summarise with live_qc_compare.py.
import { chromium } from '@playwright/test';
import { appendFileSync, writeFileSync } from 'node:fs';

const [URL, TAG, DATA, OUT] = process.argv.slice(2);
const browser = await chromium.launch({
  channel: 'chrome',
  headless: false,
  args: ['--enable-unsafe-webgpu'],
});
const ctx = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
});
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log(`pageerror: ${e.message}`));
await page.addInitScript(() => {
  delete window.showDirectoryPicker;
  delete window.showSaveFilePicker;
});
await page.goto(`${URL}?debug`);
await page.waitForTimeout(1500);
await page.getByTestId('folder-input').setInputFiles(DATA);
await page.waitForTimeout(3000);
await page
  .getByTestId('speed-mode-max')
  .click({ timeout: 5000 })
  .catch((e) => console.log('no max: ' + e.message.split('\n')[0]));
await page.waitForTimeout(300);
await page.getByTestId('run-start').click();
const r = await page.evaluate(async () => {
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const t0 = performance.now();
  while (!globalThis.__cala?.pipeline && performance.now() - t0 < 30_000) await sleep(50);
  const c = globalThis.__cala;
  const marks = [500, 3000, 6000, 9000];
  const at = {};
  let total = 0;
  while (performance.now() - t0 < 900_000) {
    const n = c.pipeline.processed();
    total = n;
    for (const m of marks) if (at[m] === undefined && n >= m) at[m] = performance.now();
    if (at[9000] !== undefined) break;
    await sleep(20);
  }
  const seg = (a, b) => (at[a] && at[b] ? (b - a) / ((at[b] - at[a]) / 1000) : null);
  const dump = () =>
    (c.cells.qc()?.rows ?? []).map((x) => ({
      id: x.id,
      snr: x.peakSnr,
      pass: x.pass,
      flags: x.flags,
      scope: x.snrSpan?.scope ?? 'window',
      start: x.snrSpan?.start ?? null,
      end: x.snrSpan?.end ?? null,
    }));
  while (c.stageLog.last('discover')?.outcome !== 'done' && performance.now() - t0 < 1_500_000)
    await sleep(200);
  await sleep(500);
  const discoverEnd = dump();
  while (c.pass2.status() !== 'done' && performance.now() - t0 < 2_400_000) await sleep(200);
  const t1 = performance.now();
  while (performance.now() - t1 < 30_000) {
    const r = c.cells.qc()?.rows ?? [];
    if (r.length && r.every((x) => x.snrSpan?.scope === 'session')) break;
    await sleep(200);
  }
  await sleep(1000);
  const extractEnd = dump();
  const rows = discoverEnd;
  return {
    discoverEnd,
    extractEnd,
    fps500_3000: seg(500, 3000),
    fps3000_6000: seg(3000, 6000),
    fps6000_9000: seg(6000, 9000),
    fps500_9000: seg(500, 9000),
    cells: rows.length,
    liveRows: rows.filter((x) => x.scope === 'live').length,
    frames: total,
  };
});
const { discoverEnd, extractEnd, ...summary } = r;
console.log(`fps ${JSON.stringify(summary)}`);
appendFileSync(`${OUT}/fps.jsonl`, JSON.stringify({ tag: TAG, url: URL, ...summary }) + '\n');
writeFileSync(`${OUT}/cells-${TAG}.json`, JSON.stringify({ discoverEnd, extractEnd }));
await browser.close();

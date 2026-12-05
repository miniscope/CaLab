/* global window, navigator, atob, process, console */
// Headless Chromium: the minian demo (first N files, 752 x 480, 20 fps), a CPU factor run
// (?factors=file&debug&fwait), then the inspector's Leftover view per window: screenshot, the
// legend (after build: min / median / p99 of the window's map), and the share of dark-grey
// (no data) and near −1 pixels read from the image canvas.
// Usage: node factors_leftover_measure.mjs <playwright index.mjs> <url> <recording dir> <out dir>
//   <nfiles> <label>; <recording dir> holds 0.avi, 1.avi, ... (200 frames each, 20 fps).
// Serve the site first (`npm run build:e2e`, then `node e2e/serve.mjs <port>`); the url is
// http://127.0.0.1:<port>/CaLab/Cala/?factors=file&debug&fwait.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const [pw, url, rec, out, nfiles = '6', label = 'run'] = process.argv.slice(2);
const { chromium } = await import(pw);
mkdirSync(out, { recursive: true });
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const profile = `${out}/profile-${label}`;
const browser = await chromium.launchPersistentContext(profile, {
  headless: true,
  viewport: { width: 1440, height: 900 },
});
const page = await browser.newPage();
page.on('pageerror', (e) => log('PAGEERROR', e.message));
await page.addInitScript(() => {
  window.showDirectoryPicker = async () =>
    (await navigator.storage.getDirectory()).getDirectoryHandle('rec');
});
await page.goto(url);
await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  for await (const k of root.keys()) await root.removeEntry(k, { recursive: true }).catch(() => {});
  await root.getDirectoryHandle('rec', { create: true });
});
const n = Number(nfiles);
for (let i = 0; i < n; i++) {
  const buf = readFileSync(`${rec}/${i}.avi`);
  const CH = 8 << 20;
  for (let o = 0; o < buf.length; o += CH) {
    const b64 = buf.subarray(o, Math.min(buf.length, o + CH)).toString('base64');
    await page.evaluate(
      async ({ name, b64, o }) => {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('rec');
        const f = await dir.getFileHandle(name, { create: true });
        const w = await f.createWritable({ keepExistingData: true });
        await w.write({
          type: 'write',
          position: o,
          data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)),
        });
        await w.close();
      },
      { name: `${i}.avi`, b64, o },
    );
  }
}
await page.evaluate(
  async (meta) => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('rec');
    const w = await (await dir.getFileHandle('metaData.json', { create: true })).createWritable();
    await w.write(meta);
    await w.close();
  },
  JSON.stringify({ frameRate: '20FPS', framesPerFile: 200 }),
);
log('planted', n);
await page.reload();
await page.getByRole('button', { name: 'Open a Miniscope folder' }).click();
await page.getByTestId('run-start').click({ timeout: 120000 });
await page
  .getByTestId('session-run-status')
  .filter({ hasText: 'results written' })
  .waitFor({ timeout: 1800000 });
await page
  .getByTestId('pass2-status')
  .filter({ hasText: 'Extract done' })
  .waitFor({ timeout: 1800000 });
log('extract done', await page.getByTestId('pass2-status').textContent());
await page.getByTestId('back-to-project').click();
await page.getByTestId('view-current').click();
await page.getByTestId('result-advanced').locator('summary').click();
await page.getByTestId('factors-toggle').check();
await page.getByTestId('factors-inspector').waitFor();
await page.getByTestId('factors-mode').getByRole('radio', { name: 'Leftover' }).click();
const rows = [];
const max = Number(await page.getByTestId('factors-frame').getAttribute('max'));
for (let f = 10; f <= max; f += 600) {
  await page.getByTestId('factors-frame').fill(String(f));
  await page.getByTestId('factors-readout').filter({ hasText: 'mean rank' }).waitFor();
  await page.waitForTimeout(1500);
  const legend = await page.getByTestId('factors-legend').textContent();
  const px = await page
    .locator('.cala-factors__canvas')
    .first()
    .evaluate((c) => {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let grey = 0,
        n = 0,
        rimPurple = 0,
        rim = 0;
      const W = c.width,
        H = c.height;
      for (let p = 0; p < W * H; p++) {
        const r = d[4 * p],
          g = d[4 * p + 1],
          b = d[4 * p + 2];
        n++;
        if (r === 40 && g === 40 && b === 40) grey++;
        const x = p % W,
          y = Math.floor(p / W);
        if (x < 8 || y < 8 || x >= W - 8 || y >= H - 8) {
          rim++;
          if (b > r + 20) rimPurple++;
        }
      }
      return { greyShare: grey / n, rimPurpleShare: rimPurple / rim };
    });
  const row = {
    frame: f,
    readout: await page.getByTestId('factors-readout').textContent(),
    legend,
    ...px,
  };
  rows.push(row);
  log(JSON.stringify(row));
  await page
    .getByTestId('factors-image')
    .screenshot({ path: `${out}/${label}-leftover-frame${f}.png` });
}
await page.screenshot({ path: `${out}/${label}-leftover-page.png` });
// The session after a scan.
await page.getByTestId('factors-scan').click();
await page
  .getByTestId('factors-scan')
  .filter({ hasText: 'Scan again' })
  .waitFor({ timeout: 300000 });
await page.getByRole('radio', { name: 'Session' }).click();
await page.waitForTimeout(1500);
rows.push({ session: true, legend: await page.getByTestId('factors-legend').textContent() });
log('session', rows.at(-1).legend);
await page.screenshot({ path: `${out}/${label}-leftover-session-page.png` });
writeFileSync(`${out}/${label}.json`, JSON.stringify(rows, null, 1));
await browser.close();
log('done');

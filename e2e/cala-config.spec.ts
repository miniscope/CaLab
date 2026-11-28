import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from './fixtures.ts';
import { buildAvi, cellMovie } from '../apps/cala/src/__tests__/synth-avi.ts';
import { exportNpz, metaText, startRun } from './cala-helpers.ts';

// As long as the factors spec's runs, so Discover finds the cells and Extract follows.
const FRAMES = 590;

function writeMovie(dir: string): string {
  const folder = join(dir, 'My_V4_Miniscope');
  mkdirSync(folder);
  const movie = cellMovie(96, 96, FRAMES);
  writeFileSync(
    join(folder, '0.avi'),
    buildAvi({ width: 96, height: 96, frames: FRAMES, payload: (f) => movie.payload(f) }),
  );
  writeFileSync(join(folder, 'metaData.json'), `{"frameRate":"20FPS","framesPerFile":${FRAMES}}`);
  return folder;
}

/**
 * A config file sets the footprint the way the sheet leads with: the cell body at the sample
 * through the microscope's optics. This one is an older layout (params version 1, a µm diameter):
 * it loads migrated, as a 24 µm body with no spread. The run then carries it: the export's run
 * file (`meta_json.run`) has the request, where it came from, and the pixels the engine used.
 */
test('Cala: a config file sets the cell diameter, and the run carries it', async ({ page }) => {
  test.setTimeout(240_000);
  const dir = mkdtempSync(join(tmpdir(), 'cala-config-e2e-'));
  const config = join(dir, 'cala-d12.json');
  writeFileSync(
    config,
    `// 2 µm per pixel: 24 µm is 12 px, about the size of the movie's cells.
{
  "format": "calab-config", "version": 1, "app": "cala", "params_version": 1,
  "params": {
    "optics": { "sensor_pixel_um": 4, "magnification": 2 },
    "scales": { "expected_cell_diameter_um": 24 },
    "discover": { "acept_z": 4 },
    "compute": { "repeatable": true }
  }
}`,
  );
  // The export then downloads instead of asking for a place.
  await page.addInitScript(() => {
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
  await page.goto('Cala/');
  await page.getByTestId('folder-input').setInputFiles(writeMovie(dir));
  // The settings are on the setup page, before Run.
  const sheet = page.getByTestId('setup-settings');
  await expect(sheet.getByTestId('footprint-readout')).toContainText('the default');
  // Repeatable sits under Speed, off by default (the schema's default), with its cost.
  const repeatable = sheet.getByTestId('repeatable-toggle');
  await expect(repeatable).not.toBeChecked();
  await expect(sheet.getByTestId('repeatable-note')).toContainText('noticeably slower');

  await sheet.getByTestId('config-load-input').setInputFiles(config);
  // The file turns it on, and says so.
  await expect(repeatable).toBeChecked();
  await expect(sheet.getByTestId('param-source-compute-repeatable')).toHaveText('file');
  await expect(sheet.getByTestId('config-file')).toContainText('cala-d12.json');
  await expect(sheet.getByTestId('footprint-readout')).toContainText('Footprint ≈ 12 px (24 µm)');
  await expect(sheet.getByTestId('cell-body-diameter')).toHaveValue('24');
  await expect(sheet.getByTestId('footprint-spread')).toHaveValue('1');
  await expect(sheet.getByTestId('param-source-scales-cell_body_diameter_um')).toHaveText('file');
  // The misspelt key is named, with the field it probably meant, and not used.
  await expect(sheet.getByTestId('config-warnings')).toContainText('/discover/acept_z');
  await expect(sheet.getByTestId('config-warnings')).toContainText('accept_z');

  await startRun(page);
  await expect(page.getByTestId('pass2-status')).toContainText('Extract done', {
    timeout: 180_000,
  });
  await expect(page.getByTestId('settings-summary')).toContainText('Cell body diameter 24 µm');
  const meta = metaText(await exportNpz(page));
  expect(meta).toContain('"cell_diameter":{"px":12,"source":"optics","um_per_px":2}');
  expect(meta).toContain('"/scales/cell_body_diameter_um":"file:cala-d12.json"');
  expect(meta).toContain('"requested":{"optics":{"sensor_pixel_um":4,"magnification":2}');
  // The misspelt key is kept in the run file's config as ignored, and nowhere else.
  const run = JSON.parse(meta).run;
  expect(run.format).toBe('calab-run');
  expect(run.config.ignored).toEqual(['/discover/acept_z']);
  expect(meta.split('acept_z')).toHaveLength(2);
  // Repeatable came from the file, the run started repeatable, and the record says whether it
  // kept the guarantee.
  expect(run.config.sources['/compute/repeatable']).toBe('file:cala-d12.json');
  expect(run.config.resolved.compute.repeatable).toBe(true);
  expect(run.record.settings.repeatable).toBe(true);
  expect(typeof run.record.settings.repeatable_result.repeatable).toBe('boolean');
});

/**
 * The Miniscope V4 preset on the setup page: it fills the optics and the cell body, the footprint
 * readout follows live, every value stays editable, and the run file records the values' source
 * as `preset:miniscope-v4`. The test movie is 96 px wide, so the V4's binning from its sensor
 * width (608 ÷ 96 → 6) makes the footprint too small; binning 1 (a crop of a full frame) gives
 * the V4's 1.6 µm per pixel.
 */
test('Cala: the Miniscope V4 preset sets the footprint, and the run file records it', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const dir = mkdtempSync(join(tmpdir(), 'cala-preset-e2e-'));
  await page.addInitScript(() => {
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
  await page.goto('Cala/');
  await page.getByTestId('folder-input').setInputFiles(writeMovie(dir));
  const sheet = page.getByTestId('setup-settings');
  const readout = sheet.getByTestId('footprint-readout');
  await expect(readout).toContainText('the default');

  await sheet.getByTestId('scope-preset').selectOption('miniscope-v4');
  await expect(sheet.getByTestId('scope-preset-note')).toContainText('Python480');
  await expect(sheet.getByTestId('param-source-optics-sensor_pixel_um')).toHaveText('preset');
  await expect(sheet.getByTestId('param-source-scales-cell_body_diameter_um')).toHaveText('preset');
  await expect(sheet.getByTestId('cell-body-diameter')).toHaveValue('10');
  // 9.6 µm per pixel on these frames: a footprint out of range.
  await expect(readout).toContainText('must be');
  const binning = sheet.locator('#param-optics-binning');
  await binning.fill('1');
  await binning.press('Tab');
  await expect(readout).toHaveAttribute('data-source', 'optics');
  await expect(readout).toContainText(/Footprint ≈ \d+(\.\d)? px \(\d+ µm\) at 1\.60 µm per pixel/);
  const readoutText = await readout.textContent();

  await startRun(page);
  await expect(page.getByTestId('pass2-status')).toContainText('Extract done', {
    timeout: 180_000,
  });
  const run = JSON.parse(metaText(await exportNpz(page))).run;
  expect(run.format).toBe('calab-run');
  expect(run.config.sources).toEqual({
    '/optics/sensor_pixel_um': 'preset:miniscope-v4',
    '/optics/magnification': 'preset:miniscope-v4',
    '/optics/sensor_width_px': 'preset:miniscope-v4',
    '/optics/binning': 'ui',
    '/scales/cell_body_diameter_um': 'preset:miniscope-v4',
  });
  const d = run.config.resolved.scales;
  expect(d.cell_diameter_px).toBeNull();
  // The engine used what the readout showed: body × spread ÷ 1.6 µm per pixel.
  const px = Math.round(((d.cell_body_diameter_um * d.footprint_spread) / 1.6) * 10) / 10;
  expect(readoutText).toContain(`${px} px`);
});

/**
 * Screenshots of the setup page with each microscope preset (none, V4, V3), light and dark, on a
 * 608 px wide recording (evidence only: CALA_E2E_EVIDENCE), into
 * ~/Projects/cala-data/runs/cleanup-2026-11-27/presets/.
 */
test('Cala: the microscope presets, as screenshots', async ({ page }) => {
  test.skip(!process.env.CALA_E2E_EVIDENCE, 'evidence only (CALA_E2E_EVIDENCE)');
  test.setTimeout(120_000);
  const base = mkdtempSync(join(tmpdir(), 'cala-presets-shots-'));
  const folder = join(base, 'My_V4_Miniscope');
  mkdirSync(folder);
  writeFileSync(join(folder, '0.avi'), buildAvi({ width: 608, height: 608, frames: 3 }));
  writeFileSync(join(folder, 'metaData.json'), '{"frameRate":"20FPS"}');
  const out = join(homedir(), 'Projects/cala-data/runs/cleanup-2026-11-27/presets');
  mkdirSync(out, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const width of [1440, 400]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('Cala/');
      await page.getByTestId('folder-input').setInputFiles(folder);
      const sheet = page.getByTestId('setup-settings');
      await expect(sheet).toBeVisible();
      for (const preset of ['', 'miniscope-v4', 'miniscope-v3']) {
        await sheet.getByTestId('scope-preset').selectOption(preset);
        await expect(sheet.getByTestId('footprint-readout')).toHaveAttribute(
          'data-source',
          preset ? 'optics' : 'default',
        );
        await sheet.screenshot({
          path: join(out, `setup-${preset || 'none'}-${scheme}-${width}.png`),
        });
      }
    }
  }
});

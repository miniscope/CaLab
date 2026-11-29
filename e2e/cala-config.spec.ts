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
  await expect(sheet.getByTestId('footprint-readout')).toContainText('assuming a Miniscope V4');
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
 * The Speed block is part of the settings: a config file sets it on the setup page, and a field
 * the app does not apply is named as not used. A Speed block saved in the browser is restored
 * at start-up.
 */
test('Cala: a config file sets the Speed block; a field the app does not apply is named', async ({
  page,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'cala-speed-config-e2e-'));
  const config = join(dir, 'speed.json');
  writeFileSync(
    config,
    JSON.stringify({
      params: {
        compute: { speed: { mode: 'curve', curve: 'step-down' } },
        export: { pass_qc_only: false },
      },
    }),
  );
  await page.addInitScript(() => {
    localStorage.setItem(
      'cala.speed.v1',
      JSON.stringify({ mode: 'fixed', fixedFps: 60, preset: 'find-fast', autoBudget: 1, cap: 2 }),
    );
  });
  await page.goto('Cala/');
  await page.getByTestId('folder-input').setInputFiles(writeMovie(dir));
  const sheet = page.getByTestId('setup-settings');
  const speed = sheet.getByTestId('speed-control');
  // The saved Speed block, restored.
  await expect(speed).toHaveAttribute('data-mode', 'fixed');
  await sheet.getByTestId('config-load-input').setInputFiles(config);
  await expect(speed).toHaveAttribute('data-mode', 'curve');
  await expect(sheet.getByTestId('speed-preset')).toHaveValue('step-down');
  await expect(sheet.getByTestId('config-app-set')).toContainText('/export/pass_qc_only');
  await expect(sheet.getByTestId('config-app-set')).toContainText('not used');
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
  await expect(readout).toContainText('assuming a Miniscope V4');

  await sheet.getByTestId('scope-preset').selectOption('miniscope-v4');
  await expect(sheet.getByTestId('scope-preset-note')).toContainText('Python480');
  await expect(sheet.getByTestId('param-source-optics-sensor_pixel_um')).toHaveText('preset');
  await expect(sheet.getByTestId('param-source-scales-cell_body_diameter_um')).toHaveText('preset');
  await expect(sheet.getByTestId('cell-body-diameter')).toHaveValue('10');
  // 9.6 µm per pixel on these frames: a footprint out of range.
  await expect(readout).toContainText('must be');
  // Run is held, with the reason beside the button, until the footprint is in range.
  await expect(page.getByTestId('run-start')).toBeDisabled();
  await expect(page.getByTestId('run-hold')).toContainText('must be');
  const binning = sheet.locator('#param-optics-binning');
  await binning.fill('1');
  await binning.press('Tab');
  await expect(readout).toHaveAttribute('data-source', 'optics');
  await expect(page.getByTestId('run-hold')).toHaveCount(0);
  await expect(page.getByTestId('run-start')).toBeEnabled();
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
 * 608 px wide recording that names no microscope (evidence only: CALA_E2E_EVIDENCE), into
 * ~/Projects/cala-data/runs/um-default/.
 */
test('Cala: the microscope presets, as screenshots', async ({ page }) => {
  test.skip(!process.env.CALA_E2E_EVIDENCE, 'evidence only (CALA_E2E_EVIDENCE)');
  test.setTimeout(120_000);
  const base = mkdtempSync(join(tmpdir(), 'cala-presets-shots-'));
  const folder = join(base, 'My_V4_Miniscope');
  mkdirSync(folder);
  writeFileSync(join(folder, '0.avi'), buildAvi({ width: 608, height: 608, frames: 3 }));
  writeFileSync(join(folder, 'metaData.json'), '{"frameRate":"20FPS"}');
  const out = join(homedir(), 'Projects/cala-data/runs/um-default');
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
          preset ? 'optics' : 'assumed',
        );
        await sheet.screenshot({
          path: join(out, `setup-${preset || 'none'}-${scheme}-${width}.png`),
        });
      }
    }
  }
});

/** A recording folder with frames of `width` × `height` and `meta` as its metaData.json. */
function writeScopeRecording(
  base: string,
  name: string,
  width: number,
  height: number,
  meta: string,
) {
  const folder = join(base, name);
  mkdirSync(folder);
  writeFileSync(join(folder, '0.avi'), buildAvi({ width, height, frames: 3 }));
  writeFileSync(join(folder, 'metaData.json'), meta);
  return folder;
}

/**
 * The microscope comes from the recording: a `deviceType` naming a Miniscope picks its preset
 * (`detected:<id>`); a recording that names none assumes a Miniscope V4 and the page says so. A
 * V4 recording sizes the footprint at 10 px; a 752 × 480 V3 one at 16 px (10 µm ×
 * 1.6 at 1 µm per pixel), and assumed as a V4 when its metadata names nothing.
 */
test('Cala: the setup page takes the microscope from the recording, else assumes a V4', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const base = mkdtempSync(join(tmpdir(), 'cala-scope-e2e-'));
  const shots = process.env.CALA_E2E_EVIDENCE
    ? join(homedir(), 'Projects/cala-data/runs/um-default')
    : null;
  const cases = [
    {
      name: 'V4_named',
      size: [608, 608],
      meta: '{"frameRate":"20FPS","deviceType":"Miniscope_V4_BNO","deviceName":"Miniscope"}',
      scope: 'miniscope-v4',
      detected: true,
      px: '10 px',
    },
    {
      name: 'V4_plain',
      size: [608, 608],
      meta: '{"frameRate":"20FPS"}',
      scope: 'miniscope-v4',
      detected: false,
      px: '10 px',
    },
    {
      name: 'V3_named',
      size: [752, 480],
      meta: '{"frameRate":"20FPS","deviceType":"Miniscope_V3"}',
      scope: 'miniscope-v3',
      detected: true,
      px: '16 px',
    },
    {
      name: 'V3_plain',
      size: [752, 480],
      meta: '{"frameRate":"20FPS"}',
      scope: 'miniscope-v4',
      detected: false,
      px: '10 px',
    },
  ];
  for (const c of cases) {
    const folder = writeScopeRecording(base, c.name, c.size[0], c.size[1], c.meta);
    await page.goto('Cala/');
    await page.getByTestId('folder-input').setInputFiles(folder);
    const sheet = page.getByTestId('setup-settings');
    const readout = sheet.getByTestId('footprint-readout');
    await expect(readout).toContainText(`Footprint ≈ ${c.px}`);
    if (c.detected) {
      const note = sheet.getByTestId('scope-detected-note');
      await expect(note).toHaveAttribute('data-scope', c.scope);
      await expect(note).toContainText('deviceType');
      await expect(sheet.getByTestId('scope-assumed-note')).toHaveCount(0);
      await expect(readout).toHaveAttribute('data-source', 'optics');
      await expect(sheet.getByTestId('param-source-optics-sensor_pixel_um')).toHaveText('detected');
    } else {
      await expect(sheet.getByTestId('scope-assumed-note')).toHaveText(
        'Microscope not identified — assuming Miniscope V4. Change it if this is wrong.',
      );
      await expect(sheet.getByTestId('scope-detected-note')).toHaveCount(0);
      await expect(readout).toHaveAttribute('data-source', 'assumed');
    }
    // A preset picked by hand wins over what the recording names.
    if (c.name === 'V3_named') {
      await sheet.getByTestId('scope-preset').selectOption('miniscope-v4');
      await expect(sheet.getByTestId('scope-detected-note')).toHaveCount(0);
      await expect(readout).toContainText('Footprint ≈ 10 px');
      await sheet.getByTestId('scope-preset').selectOption('');
      await expect(readout).toContainText('Footprint ≈ 16 px');
    }
    if (shots) {
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await sheet.getByTestId('scope-preset-row').screenshot({
          path: join(shots, `scope-${c.name}-${scheme}.png`),
        });
      }
    }
  }
});

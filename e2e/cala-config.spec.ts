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
  "format": "calab-config", "version": 2, "app": "cala", "params_version": 12,
  "params": {
    "optics": { "sensor_pixel_um": 4, "magnification": 2 },
    "scales": { "cell_body_diameter_um": 24, "footprint_spread": 1 },
    "discover": { "acept_z": 4 }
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
  // A recording always runs on the frame-indexed schedule: there is no switch for it.
  await expect(sheet.getByTestId('repeatable-toggle')).toHaveCount(0);

  await sheet.getByTestId('config-load-input').setInputFiles(config);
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
  // The recording ran on the frame-indexed schedule, and the record says whether it kept the
  // guarantee.
  expect(run.config.resolved.compute.playback).toBe('off');
  expect(run.record.settings.schedule).toBe('frame-indexed');
  expect(run.record.settings.repeatable).toBe(true);
  expect(run.record.settings.repeatable_result.repeatable).toBe(true);
  expect(run.record.work.per_frame.visit_slots).toBe(16);
  expect(run.record.work.per_frame.visit_apply_lag_frames).toBe(32);
  expect(run.record.work.per_frame.lookback_apply_lag_frames).toBe(16);
});

/**
 * The playback speed is part of the settings: a config file sets it under Advanced, and a field
 * the app does not apply is named as not used. A params version 10 config loads without its
 * Speed block and Repeatable switch.
 */
test('Cala: a config file sets the playback speed; an older one loads without its Speed block', async ({
  page,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'cala-playback-config-e2e-'));
  const config = join(dir, 'playback.json');
  writeFileSync(
    config,
    JSON.stringify({
      params: {
        compute: { playback: '4x' },
        motion: { nonrigid: { enabled: true } },
      },
    }),
  );
  const old = join(dir, 'v10.json');
  writeFileSync(
    old,
    JSON.stringify({
      format: 'calab-config',
      params_version: 10,
      params: {
        compute: { repeatable: true, speed: { mode: 'curve', curve: 'step-down' } },
        motion: { template_tau_s: 30 },
      },
    }),
  );
  await page.goto('Cala/');
  await page.getByTestId('folder-input').setInputFiles(writeMovie(dir));
  const sheet = page.getByTestId('setup-settings');
  await sheet.getByTestId('config-load-input').setInputFiles(config);
  await expect(page.getByTestId('setup-run-playback')).toContainText('4×');
  await sheet.getByTestId('params-advanced').locator('summary').first().click();
  await expect(
    sheet.getByTestId('playback-speed').getByRole('radio', { name: '4×' }),
  ).toBeChecked();
  await expect(sheet.getByTestId('config-app-set')).toContainText('/motion/nonrigid/enabled');
  await expect(sheet.getByTestId('config-app-set')).toContainText('not used');
  // The older config: its other settings load, and nothing of the Speed block is named.
  await sheet.getByTestId('config-load-input').setInputFiles(old);
  await expect(sheet.getByTestId('config-file')).toContainText('v10.json');
  await expect(sheet.getByTestId('param-source-motion-template_tau_s')).toHaveText('file');
  await expect(page.getByTestId('setup-run-playback')).toHaveCount(0);
  await expect(sheet.getByTestId('config-warnings')).toHaveCount(0);
});

/**
 * The Miniscope V4 preset on the setup page: it fills the optics and the cell body, the footprint
 * readout follows live, every value stays editable, and the run file records the values' source
 * as `preset:miniscope-v4`. The test movie is 96 px wide, which is no whole fraction of the V4's 608 px
 * sensor, so it is read as a crop (binning 1) at the V4's 1.6 µm per pixel.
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
  await expect(readout).toHaveAttribute('data-source', 'optics');
  await expect(readout).toContainText('binning 1');
  await expect(readout).toContainText('crop of the 608 px sensor');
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
    '/scales/cell_body_diameter_um': 'preset:miniscope-v4',
    '/scales/psf_sigma_um': 'preset:miniscope-v4',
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

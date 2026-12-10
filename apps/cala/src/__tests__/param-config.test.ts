// @vitest-environment node
/**
 * Config files (`calab-config`) and the setup page's params: load, validation, unknown keys,
 * save with sources, the bound settings, and the µm cell diameter against the engine's own rule.
 */
import { LOOKBACK_LEVELS, lookbackLevelParams, type LookbackLevel } from '../lib/lookback-level.ts';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createRoot } from 'solid-js';
import {
  PARAMS_SCHEMA,
  derivedSettings,
  isRefusal,
  readConfig,
  readConfigFile,
  readConfigJson,
  runConfigText,
  type LoadedConfig,
} from '../lib/config-file.ts';
import {
  binnedFraction,
  createParamLayers,
  diameterPlan,
  layerIssue,
  pixelScale,
  umPerPx,
  umToPx,
} from '../lib/param-layers.ts';
import {
  SCOPE_PRESETS,
  assumedPreset,
  assumedUmPerPx,
  readPreset,
  scopePreset,
} from '../params/presets.ts';
import { CALA_PARAMS_VERSION, schemaDefaults } from '../params/schema.ts';
import { ParamsRefusedError, resolveRunParams } from '../lib/params-handle.ts';
import { runParams, runParamsLayer, type ParamsLayer } from '../lib/run-params.ts';
import { extractAfterDiscover, setExtractAfterDiscover } from '../lib/run-stages.ts';
import { SET_AT_START } from '../lib/sheet-fields.ts';
import { initTestWasm } from './wasm-test.ts';
import { cluesOf, detectScope, sharedScope, type ScopeClues } from '../lib/scope-detect.ts';
import { writeNpy, zipFiles } from '@calab/io';
import { checkLayer } from '@calab/core';

/** A minimal export: `meta_json.npy` holding `meta` (uint8 JSON bytes), stored in a zip. */
async function npzWithMeta(meta: unknown): Promise<File> {
  const bytes = new TextEncoder().encode(JSON.stringify(meta));
  const npy = new Uint8Array(writeNpy(bytes, [bytes.length]));
  const zip = zipFiles({ 'meta_json.npy': npy }, { level: 0 });
  return new File([zip], 'cala-export.npz');
}

beforeAll(initTestWasm);

const FPS = '/time/fps_override';

const EXAMPLE = resolve(import.meta.dirname, '../../docs/example-config.json');

function loaded(text: string, name = 'a.json'): LoadedConfig {
  const r = readConfig(text, name);
  if (isRefusal(r)) throw new Error(r.message);
  return r;
}

/** The engine's resolution of `layer` on a 600 px wide frame at 20 fps. */
const engineOf = (layer: ParamsLayer, width = 600) =>
  runParams(resolveRunParams(layer, { fps: 20, width, height: 600 }));

describe('readConfig', () => {
  it('reads a calab-config with comments; missing keys keep their defaults', () => {
    const c = loaded(`{
      // a partial config
      "format": "calab-config", "version": 2, "app": "cala", "params_version": ${CALA_PARAMS_VERSION},
      "note": "V4 https://example.org",
      "params": { "scales": { "cell_diameter_px": 16 } }
    }`);
    expect(c.kind).toBe('config');
    expect(c.layer).toEqual({ scales: { cell_diameter_px: 16 } });
    expect(c.note).toBe('V4 https://example.org');
    expect(c.unknown).toEqual([]);
  });

  it('warns about unknown keys, keeps them aside, and drops them from the layer', () => {
    const c = loaded(
      JSON.stringify({
        format: 'calab-config',
        params: { discover: { acept_z: 4, accept_z: 6 }, nope: { x: 1 } },
      }),
    );
    expect(c.unknown).toEqual([
      { pointer: '/discover/acept_z', suggestion: 'accept_z' },
      { pointer: '/nope' },
    ]);
    expect(c.layer).toEqual({ discover: { accept_z: 6 } });
    expect(c.ignored).toEqual({ discover: { acept_z: 4 }, nope: { x: 1 } });
  });

  it('loads files that set removed fields (config, run file), listing them as ignored', () => {
    const removed = {
      scales: { adapt: 'off' },
      discover: { cluster: { admit: 'cluster', carry: false, iters: 1, max: 4 } },
    };
    const files = [
      { format: 'calab-config', params_version: CALA_PARAMS_VERSION, params: removed },
      { format: 'calab-run', config: { params_version: CALA_PARAMS_VERSION, requested: removed } },
    ];
    for (const f of files) {
      const c = loaded(JSON.stringify(f));
      expect(c.layer).toEqual({ scales: {}, discover: { cluster: { max: 4 } } });
      expect(c.unknown.map((u) => u.pointer)).toEqual([
        '/scales/adapt',
        '/discover/cluster/admit',
        '/discover/cluster/carry',
        '/discover/cluster/iters',
      ]);
    }
    const own = readConfig(
      JSON.stringify({ params: { discover: { cluster: { sign: 'own' } } } }),
      'own.json',
    );
    expect(isRefusal(own) && own.errors.map((e) => e.pointer)).toEqual(['/discover/cluster/sign']);
  });

  it('refuses values outside the schema, naming each', () => {
    const r = readConfig(
      JSON.stringify({ params: { scales: { cell_diameter_px: 2 }, flat_field: { enabled: 1 } } }),
      'bad.json',
    );
    expect(isRefusal(r)).toBe(true);
    if (!isRefusal(r)) return;
    expect(r.errors.map((e) => e.pointer)).toEqual([
      '/scales/cell_diameter_px',
      '/flat_field/enabled',
    ]);
  });

  it('refuses a field-of-view threshold of 0 or 1 in a config file, before any run starts', () => {
    for (const [value, message] of [
      [0, 'must be greater than 0'],
      [1, 'must be less than 1'],
    ] as const) {
      const r = readConfig(
        JSON.stringify({ params: { preprocess: { fov: { rel_threshold: value } } } }),
        'fov.json',
      );
      expect(isRefusal(r)).toBe(true);
      if (!isRefusal(r)) return;
      expect(r.errors).toEqual([{ pointer: '/preprocess/fov/rel_threshold', message }]);
    }
    expect(
      isRefusal(
        readConfig(
          JSON.stringify({ params: { preprocess: { fov: { rel_threshold: 0.01 } } } }),
          'fov.json',
        ),
      ),
    ).toBe(false);
  });

  it('refuses other formats, other apps, newer versions and files with no settings', () => {
    const msg = (t: string) => {
      const r = readConfig(t, 'x.json');
      return isRefusal(r) ? r.message : 'loaded';
    };
    expect(msg('{"format": "cala-run"}')).toMatch(/not a config file/);
    expect(msg('{"format": "calab-config", "app": "cadecon"}')).toMatch(/cadecon/);
    expect(msg('{"format": "calab-config", "version": 99}')).toMatch(/this cala reads version/);
    expect(msg('{"format": "calab-config", "params_version": 99, "params": {}}')).toMatch(
      /version 99/,
    );
    expect(msg('{"hello": 1}')).toMatch(/No cala settings/);
    expect(msg('not json')).toMatch(/Not JSON/);
  });

  it("takes a run file's request and a bare params object (a qc_eval --params file)", () => {
    const run = loaded(
      JSON.stringify({
        format: 'calab-run',
        config: { requested: { scales: { cell_diameter_px: 12 } } },
      }),
    );
    expect(run.kind).toBe('run');
    expect(run.layer).toEqual({ scales: { cell_diameter_px: 12 } });
    const bare = loaded(
      JSON.stringify({ params_version: CALA_PARAMS_VERSION, motion: { template_tau_s: 30 } }),
    );
    expect(bare.kind).toBe('params');
    expect(bare.layer).toEqual({ motion: { template_tau_s: 30 } });
  });

  it("the docs' example loads and resolves to its 16 px through the optics", () => {
    const c = loaded(readFileSync(EXAMPLE, 'utf8'), 'example-config.json');
    expect(c.unknown).toEqual([]);
    const e = engineOf(c.layer).engine;
    expect(e.cell_diameter).toEqual({ px: 16, source: 'optics', um_per_px: 2 });
    expect(e.preprocess.flatten_cell_diameter_px).toBe(16);
  });
});

describe('the footprint diameter', () => {
  it('matches the engine: body × spread through the optics, binning given or from the sensor width', () => {
    const cases: [ParamsLayer, number][] = [
      [{ optics: { sensor_pixel_um: 2.2, magnification: 3.1 } }, 600],
      [{ optics: { sensor_pixel_um: 4.8, magnification: 2.4, binning: 2 } }, 600],
      [{ optics: { sensor_pixel_um: 2.2, magnification: 3.1, sensor_width_px: 1280 } }, 600],
      [{ optics: { sensor_pixel_um: 2.2, magnification: 3.1, sensor_width_px: 1280 } }, 320],
      [{ optics: { sensor_pixel_um: 1.1, magnification: 0.7, sensor_width_px: 500 } }, 600],
      [{ optics: { sensor_pixel_um: 4.8, magnification: 3, sensor_width_px: 608 } }, 400],
      [{ optics: { sensor_pixel_um: 4.8, magnification: 3, sensor_width_px: 608 } }, 300],
      [{ optics: { sensor_pixel_um: 4.8, magnification: 3, sensor_width_px: 608 } }, 290],
      [{ optics: { sensor_pixel_um: 6, magnification: 6, sensor_width_px: 752 } }, 251],
    ];
    for (const [optics, width] of cases) {
      for (const scales of [{ cell_body_diameter_um: 13.7 }, { footprint_spread: 2.3 }, {}]) {
        const layer: ParamsLayer = { ...optics, scales };
        const e = engineOf(layer, width).engine.cell_diameter;
        const plan = diameterPlan(layer, width);
        expect(plan.source).toBe('optics');
        expect(plan.px).toBe(e.px);
        expect(plan.umPerPx).toBe(e.um_per_px);
        expect(umPerPx(engineOf(layer, width).params.optics, width)).toBe(e.um_per_px);
      }
    }
  });

  it('without the optics: a Miniscope V4 at full frame is assumed; a pixel diameter overrides the rest', () => {
    const v4 = 4.8 / 3;
    expect(assumedPreset().id).toBe('miniscope-v4');
    expect(assumedUmPerPx()).toBe(v4);
    expect(schemaDefaults().scales.cell_diameter_px).toBeNull();
    expect(schemaDefaults().scales.cell_body_diameter_um).toBe(10);
    expect(schemaDefaults().scales.footprint_spread).toBe(1.6);
    // Binning 1 at every width: 10 µm × 1.6 is 10 px whatever the frame width.
    for (const width of [0, 128, 304, 600, 608, 752]) {
      expect(diameterPlan({}, width)).toMatchObject({
        source: 'assumed',
        px: 10,
        umPerPx: v4,
        issues: [],
      });
      expect(engineOf({}, width || 600).engine.cell_diameter).toEqual({
        px: 10,
        source: 'assumed:miniscope-v4',
        um_per_px: v4,
      });
    }
    // Body and spread apply through the assumed optics: 30 × 2 ÷ 1.6.
    const noOptics: ParamsLayer = { scales: { cell_body_diameter_um: 30, footprint_spread: 2 } };
    expect(diameterPlan(noOptics, 600)).toMatchObject({ source: 'assumed', px: 37.5 });
    expect(engineOf(noOptics).engine.cell_diameter.px).toBe(37.5);
    // Partial optics are not used (and said so).
    const partial: ParamsLayer = { optics: { sensor_pixel_um: 2.2 } };
    expect(diameterPlan(partial, 600)).toMatchObject({
      source: 'assumed',
      px: 10,
      partialOptics: true,
    });
    expect(engineOf(partial).engine.cell_diameter).toMatchObject({
      px: 10,
      source: 'assumed:miniscope-v4',
    });
    // A pixel diameter wins, with or without the optics.
    const both: ParamsLayer = {
      optics: { sensor_pixel_um: 2, magnification: 1 },
      scales: { cell_body_diameter_um: 30, cell_diameter_px: 12 },
    };
    expect(diameterPlan(both, 600)).toMatchObject({ source: 'px', px: 12, um: 24 });
    expect(engineOf(both).engine.cell_diameter.px).toBe(12);
    const pxOnly: ParamsLayer = { scales: { cell_diameter_px: 12 } };
    expect(diameterPlan(pxOnly, 752)).toMatchObject({ source: 'px', px: 12, umPerPx: null });
    expect(engineOf(pxOnly).engine.cell_diameter).toEqual({
      px: 12,
      source: 'px',
      um_per_px: null,
    });
  });

  it('one pixel scale turns any physical length into pixels, as the engine does', () => {
    const none = schemaDefaults().optics;
    expect(pixelScale(none, 600)).toEqual({ umPerPx: 4.8 / 3, assumed: true });
    expect(umToPx(16, pixelScale(none, 600))).toBe(10);
    expect(umToPx(8, pixelScale(none, 128))).toBe(5);
    const v3 = { ...none, ...scopePreset('miniscope-v3')!.layer.optics };
    expect(pixelScale(v3, 752)).toEqual({ umPerPx: 1, assumed: false });
    const v4 = { ...none, ...scopePreset('miniscope-v4')!.layer.optics };
    expect(umToPx(16, pixelScale(v4, 304))).toBe(5);
  });

  it('a frame is binned only by a near-whole fraction of the sensor width, and the readout says which', () => {
    expect([304, 300, 152, 400, 405, 600, 608, 700, 0].map((w) => binnedFraction(608, w))).toEqual([
      2,
      2,
      4,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    const v4 = scopePreset('miniscope-v4')!.layer;
    // A hand-picked V4 on a 400 px crop: binning 1, 1.6 µm/px, 10 px footprint.
    expect(diameterPlan(v4, 400)).toMatchObject({
      source: 'optics',
      px: 10,
      binningNote: 'binning 1: the 400 px frame is taken as a crop of the 608 px sensor',
      frameFit: 'cropped',
      sensorMismatch: null,
    });
    expect(diameterPlan(v4, 304)).toMatchObject({
      px: 5,
      binningNote: 'binning 2: the 304 px frame is 1/2 of the 608 px sensor',
      frameFit: 'binned',
    });
    expect(diameterPlan(v4, 608).binningNote).toBeNull();
    expect(diameterPlan(v4, 608).frameFit).toBeNull();
    expect(diameterPlan(v4, 0).binningNote).toBeNull();
    // Binning 1 given (as a detected microscope gives it) on a frame that is 1/2 of the sensor:
    // a crop or a subsampled read-out, which the width cannot tell apart.
    expect(diameterPlan({ optics: { ...v4.optics, binning: 1 } }, 304).binningNote).toBe(
      'binning 1: the 304 px frame is 1/2 of the 608 px sensor, taken as a crop; set Sensor binning to 2 if the sensor was binned or subsampled',
    );
    expect(diameterPlan({ optics: { ...v4.optics, binning: 1 } }, 304).frameFit).toBe('unsure');
    expect(diameterPlan({ optics: { ...v4.optics, binning: 1 } }, 400).binningNote).toBeNull();
    expect(diameterPlan({ optics: { ...v4.optics, binning: 2 } }, 304).binningNote).toBeNull();
  });

  it('the Miniscope Zero preset is binning 1 on a 200 px frame, and a subsampled read-out names its cause', () => {
    const zero = scopePreset('miniscope-zero')!.layer;
    // The width rule alone would take 200 px of 808 for 4 × 4 binning.
    expect(binnedFraction(808, 200)).toBe(4);
    expect(zero.optics?.binning).toBe(1);
    const crop = diameterPlan(zero, 200);
    expect(crop.source).toBe('optics');
    expect(crop.umPerPx).toBeCloseTo(3, 9);
    expect(crop.px).toBeCloseTo(16 / 3, 5);
    expect(crop.issues).toEqual([]);
    expect(crop.binningNote).toMatch(/^binning 1: the 200 px frame is 1\/4 of the 808 px sensor/);
    const sub = diameterPlan({ optics: { ...zero.optics, binning: 2 } }, 200);
    expect(sub.issues[0]?.message).toMatch(/2\.7 px.*sensor binning 2.*6\.000 µm/);
    const binned = diameterPlan({ ...zero, input: { spatial_binning: 2 } }, 200);
    expect(binned.issues[0]?.pointer).toBe('/input/spatial_binning');
  });

  it('with the optics assumed, a frame that does not fit the assumed sensor is warned about', () => {
    for (const w of [608, 600, 400, 0]) expect(diameterPlan({}, w).sensorMismatch).toBeNull();
    expect(diameterPlan({}, 304)).toMatchObject({ source: 'assumed', px: 10 });
    expect(diameterPlan({}, 304).sensorMismatch).toMatch(
      /304 px frame is 1\/2 of the assumed Miniscope V4's 608 px/,
    );
    expect(diameterPlan({}, 752).sensorMismatch).toMatch(/752 px frame is wider than/);
    // Known optics: no warning.
    expect(diameterPlan(scopePreset('miniscope-v3')!.layer, 304).sensorMismatch).toBeNull();
  });

  it('a footprint out of range in pixels is an issue', () => {
    const big: ParamsLayer = {
      optics: { sensor_pixel_um: 1, magnification: 1 },
      scales: { cell_body_diameter_um: 100, footprint_spread: 1 },
    };
    expect(diameterPlan(big, 600).issues[0].message).toMatch(/100\.0 px/);
  });

  it('the binning waits for the frame width when it follows the sensor width', () => {
    const v4 = scopePreset('miniscope-v4')!.layer;
    expect(diameterPlan(v4, 0)).toMatchObject({ binningPending: true, umPerPx: 4.8 / 3 });
    expect(diameterPlan(v4, 608).binningPending).toBe(false);
  });
});

describe('microscope presets', () => {
  it('lists V4, V3 then Zero, each a valid layer', () => {
    expect(SCOPE_PRESETS.map((p) => [p.id, p.label])).toEqual([
      ['miniscope-v4', 'Miniscope V4'],
      ['miniscope-v3', 'Miniscope V3'],
      ['miniscope-zero', 'Miniscope Zero'],
    ]);
    expect(scopePreset('miniscope-v4')!.layer).toEqual({
      optics: { sensor_pixel_um: 4.8, magnification: 3, sensor_width_px: 608 },
      scales: { cell_body_diameter_um: 10, psf_sigma_um: 2.4 },
    });
  });

  it('V4 gives the assumed 10 px at 608 px and half of it 2 × 2 subsampled; V3 1 µm/px', () => {
    const v4 = scopePreset('miniscope-v4')!.layer;
    for (const [width, um, px] of [
      [608, 4.8 / 3, 10],
      [304, (4.8 * 2) / 3, 5],
    ]) {
      const e = engineOf(v4, width).engine.cell_diameter;
      expect(e).toEqual({ px, source: 'optics', um_per_px: um });
      expect(diameterPlan(v4, width)).toMatchObject({ source: 'optics', px, umPerPx: um });
    }
    const v3 = scopePreset('miniscope-v3')!.layer;
    const spread = schemaDefaults().scales.footprint_spread;
    const e = engineOf(v3, 752).engine.cell_diameter;
    expect(e).toEqual({ px: 10 * spread, source: 'optics', um_per_px: 1 });
    expect(diameterPlan(v3, 752)).toMatchObject({ px: 10 * spread, um: 10 * spread });
  });

  it('the point-spread σ is the preset µm through the optics; V4 is 1.5 px at full frame', () => {
    const v4 = scopePreset('miniscope-v4')!.layer;
    expect(engineOf(v4, 608).engine.psf_sigma).toEqual({ px: 1.5, um: 2.4, source: 'um' });
    expect(engineOf({}, 600).engine.psf_sigma).toEqual({ px: 1.5, um: 2.4, source: 'scaled' });
    const v3 = scopePreset('miniscope-v3')!.layer;
    const um = v3.scales!.psf_sigma_um!;
    expect(engineOf(v3, 752).engine.psf_sigma).toEqual({ px: um, um, source: 'um' });
    // Optics without a σ: the V4's 2.4 µm through them.
    const hand = { optics: v3.optics };
    expect(engineOf(hand, 752).engine.psf_sigma).toEqual({ px: 2.4, um: 2.4, source: 'scaled' });
    // A pixel σ wins over the optics.
    const px = { ...v3, scales: { psf_sigma_px: 1.5 } };
    expect(engineOf(px, 752).engine.psf_sigma).toEqual({ px: 1.5, um: null, source: 'px' });
  });

  it('a µm σ under the pixel floor is a layer issue at its pointer, as resolve refuses it', () => {
    // A V4 binned 4 × 4 (152 px frames): 6.4 µm per pixel, so 2.4 µm is 0.375 px.
    const binned = { ...scopePreset('miniscope-v4')!.layer, scales: { cell_body_diameter_um: 20 } };
    expect(layerIssue(binned, 152)?.pointer).toBe('/scales/psf_sigma_um');
    const wider = { ...binned, scales: { cell_body_diameter_um: 20, psf_sigma_um: 4 } };
    expect(layerIssue(wider, 152)).toBeNull();
    expect(engineOf(wider, 152).engine.psf_sigma.px).toBe(0.625);
  });

  it('refuses a preset whose id is not its file name, or with a value out of range', () => {
    const file = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, '../../../../crates/cala/presets/miniscope-v4.json'),
        'utf8',
      ),
    );
    expect(() => readPreset(file, 'x/other.json')).toThrow(/preset.id/);
    const bad = { ...file, params: { optics: { magnification: 0 } } };
    expect(() => readPreset(bad, 'x/miniscope-v4.json')).toThrow(/outside/);
  });

  it('is a layer of its own: tagged preset:<id>, last action wins against a file', () => {
    createRoot((dispose) => {
      const p = createParamLayers();
      const mag = '/optics/magnification';
      const v4 = scopePreset('miniscope-v4')!;
      // A file, then the preset: the preset's values win.
      p.load(
        loaded(
          '{"params": {"optics": {"magnification": 5}, "motion": {"template_tau_s": 30}}}',
          'f.json',
        ),
      );
      p.set('/optics/sensor_pixel_um', 2);
      p.pickPreset(v4);
      expect(p.preset()?.id).toBe('miniscope-v4');
      expect([p.value(mag), p.source(mag)]).toEqual([3, 'preset:miniscope-v4']);
      expect(p.source('/optics/sensor_pixel_um')).toBe('preset:miniscope-v4');
      expect(p.source('/motion/template_tau_s')).toBe('file:f.json');
      // An edit, or a file loaded after it, wins over the preset.
      p.set(mag, 4);
      expect(p.source(mag)).toBe('ui');
      p.load(loaded('{"params": {"optics": {"magnification": 6}}}', 'g.json'));
      expect([p.value(mag), p.source(mag)]).toEqual([6, 'file:g.json']);
      expect(p.source('/scales/cell_body_diameter_um')).toBe('preset:miniscope-v4');
      // None: its values go.
      p.pickPreset(null);
      expect(p.source('/optics/sensor_pixel_um')).toBe('default');
      expect(p.value('/optics/sensor_pixel_um')).toBeNull();
      dispose();
    });
  });

  it('round-trips through Save config and Load config, and into Save as project defaults', () => {
    createRoot((dispose) => {
      const p = createParamLayers();
      p.pickPreset(scopePreset('miniscope-v4')!);
      p.set('/scales/footprint_spread', 2);
      const saved = JSON.parse(p.saveText());
      expect(saved.params).toEqual({
        optics: { sensor_pixel_um: 4.8, magnification: 3, sensor_width_px: 608 },
        scales: { cell_body_diameter_um: 10, psf_sigma_um: 2.4, footprint_spread: 2 },
      });
      expect(saved.sources).toEqual({
        '/optics/sensor_pixel_um': 'preset:miniscope-v4',
        '/optics/magnification': 'preset:miniscope-v4',
        '/optics/sensor_width_px': 'preset:miniscope-v4',
        '/scales/cell_body_diameter_um': 'preset:miniscope-v4',
        '/scales/psf_sigma_um': 'preset:miniscope-v4',
        '/scales/footprint_spread': 'ui',
      });
      expect(p.edits()).toEqual(saved.params);
      const again = createParamLayers();
      again.load(loaded(p.saveText(), 'v4-config.json'));
      expect(again.requested()).toEqual(p.requested());
      expect(engineOf(again.requested(), 608).engine.cell_diameter.px).toBe(12.5);
      // Saved into the project: the preset goes with the edits.
      p.dropEdits();
      expect(p.preset()).toBeNull();
      dispose();
    });
  });
});

describe('the microscope the recording names', () => {
  it('reads deviceType, deviceName or a live name; only a named model counts', () => {
    const id = (c: ScopeClues) => detectScope(c)?.preset.id ?? null;
    expect(id({ device: { deviceType: 'Miniscope_V4_BNO' } })).toBe('miniscope-v4');
    expect(id({ device: { deviceType: 'Miniscope_V3' } })).toBe('miniscope-v3');
    expect(id({ device: { deviceName: 'Miniscope V4' } })).toBe('miniscope-v4');
    expect(id({ device: { deviceType: 'Python480 board' } })).toBe('miniscope-v4');
    expect(id({ device: { deviceType: 'mt9v032' } })).toBe('miniscope-v3');
    expect(id({ liveName: 'miniscope-v4 rig 2', live: true })).toBe('miniscope-v4');
    // The default name, other models and cameras name none.
    for (const deviceType of ['Siminiscope', 'Miniscope_LFOV', 'Miniscope_2P', 'Minicam-Mono-XGA'])
      expect(id({ device: { deviceType, deviceName: 'Miniscope' } })).toBeNull();
    expect(id({ device: { deviceType: 'V4' } })).toBeNull();
    expect(id({})).toBeNull();
    expect(detectScope(null)).toBeNull();
    expect(detectScope({ device: { deviceType: 'Miniscope_V4_BNO' } })?.evidence).toBe(
      'deviceType "Miniscope_V4_BNO" in metaData.json',
    );
    expect(detectScope({ device: { deviceType: 'Miniscope_V3' }, live: true })?.evidence).toMatch(
      /live source's hello/,
    );
    // A project: one microscope for all its recordings, else none.
    const v4 = { device: { deviceType: 'Miniscope_V4_BNO' } };
    const v3 = { device: { deviceType: 'Miniscope_V3' } };
    expect(sharedScope([v4, null, v4])?.preset.id).toBe('miniscope-v4');
    expect(sharedScope([v4, v3])).toBeNull();
    expect(sharedScope([v4, {}])).toBeNull();
    expect(cluesOf({ live: { name: 'x' } })).toEqual({ liveName: 'x', live: true });
  });

  it('is the lowest layer, tagged detected:<id>, in force only while no layer sets the optics, never saved', () => {
    createRoot((dispose) => {
      const p = createParamLayers();
      const mag = '/optics/magnification';
      p.setDetected(detectScope({ device: { deviceType: 'Miniscope_V3' } }));
      expect(p.detectedInForce()?.preset.id).toBe('miniscope-v3');
      expect([p.value(mag), p.source(mag)]).toEqual([6, 'detected:miniscope-v3']);
      expect(p.sources()[mag]).toBe('detected:miniscope-v3');
      expect(p.requested().optics).toEqual({
        sensor_pixel_um: 6,
        magnification: 6,
        sensor_width_px: 752,
        binning: 1,
      });
      // Detected V3 at 752 px: 1 µm/px, the V3 preset's footprint.
      expect(p.diameter(752)).toMatchObject({ source: 'optics', umPerPx: 1, px: 16 });
      expect(engineOf(p.requested(), 752).engine.cell_diameter).toEqual({
        px: 16,
        source: 'optics',
        um_per_px: 1,
      });
      // Never saved, never a project default.
      expect(JSON.parse(p.saveText()).params).toEqual({});
      expect(p.edits()).toEqual({});
      // A preset picked wins; so does any optics value from another layer, whole.
      p.pickPreset(scopePreset('miniscope-v4')!);
      expect(p.detectedInForce()).toBeNull();
      expect(p.source(mag)).toBe('preset:miniscope-v4');
      p.pickPreset(null);
      p.setBase([{ tag: 'project', layer: { optics: { binning: 2 } } }]);
      expect(p.detectedInForce()).toBeNull();
      expect(p.value(mag)).toBeNull();
      expect(p.diameter(600)).toMatchObject({ source: 'assumed', partialOptics: true });
      p.setBase([]);
      expect(p.detectedInForce()?.preset.id).toBe('miniscope-v3');
      // A recording that names none: back to the assumed V4.
      p.setDetected(null);
      expect(p.source(mag)).toBe('default');
      expect(p.diameter(752)).toMatchObject({ source: 'assumed', px: 10, umPerPx: 4.8 / 3 });
      dispose();
    });
  });

  it("a run file's detected values load only when the data's values are pinned", () => {
    const run = JSON.stringify({
      format: 'calab-run',
      config: {
        requested: {
          optics: { sensor_pixel_um: 6, magnification: 6, sensor_width_px: 752, binning: 1 },
          scales: { cell_body_diameter_um: 12 },
        },
        sources: {
          '/optics/sensor_pixel_um': 'detected:miniscope-v3',
          '/optics/magnification': 'detected:miniscope-v3',
          '/optics/sensor_width_px': 'detected:miniscope-v3',
          '/optics/binning': 'detected:miniscope-v3',
          '/scales/cell_body_diameter_um': 'ui',
        },
      },
    });
    const plain = loaded(run, 'calab-run.json');
    expect(plain.layer).toEqual({ scales: { cell_body_diameter_um: 12 } });
    expect(plain.derived).toMatchObject({ '/optics/sensor_pixel_um': 6, '/optics/binning': 1 });
    const r = readConfig(run, 'calab-run.json', { pinDerived: true });
    if (isRefusal(r)) throw new Error(r.message);
    expect(r.layer.optics).toEqual({
      sensor_pixel_um: 6,
      magnification: 6,
      sensor_width_px: 752,
      binning: 1,
    });
    // Export -> Config (.json) writes what the run asked for, without them.
    expect(JSON.parse(runConfigText(JSON.parse(run))!).params).toEqual({
      scales: { cell_body_diameter_um: 12 },
    });
  });

  it('a detected V4 resolves as the assumed one at full frame, and a pixel override still wins', () => {
    createRoot((dispose) => {
      const p = createParamLayers();
      p.setDetected(detectScope({ device: { deviceType: 'Miniscope_V4_BNO' } }));
      // Binning 1 at every width, as for the assumed V4: a narrower frame is a crop.
      for (const w of [96, 200, 304, 600, 608]) {
        const e = engineOf(p.requested(), w).engine;
        const a = engineOf({}, w).engine;
        expect(e.cell_diameter).toEqual({ px: 10, source: 'optics', um_per_px: 4.8 / 3 });
        expect(e.psf_sigma).toEqual({ ...a.psf_sigma, source: 'um' });
        expect({ ...e, cell_diameter: null, psf_sigma: null }).toEqual({
          ...a,
          cell_diameter: null,
          psf_sigma: null,
        });
      }
      // A config file with a pixel diameter resolves to it.
      p.load(loaded('{"params": {"scales": {"cell_diameter_px": 14}}}', 'px.json'));
      expect(engineOf(p.requested(), 608).engine.cell_diameter.px).toBe(14);
      dispose();
    });
  });
});

describe('params versions', () => {
  it("refuses params of any version but this build's and the two before (read without their dropped fields)", () => {
    for (const v of [CALA_PARAMS_VERSION - 1, CALA_PARAMS_VERSION - 2]) {
      const old = readConfig(
        JSON.stringify({ format: 'calab-config', params_version: v, params: {} }),
        'old.json',
      );
      expect(isRefusal(old), String(v)).toBe(false);
    }
    for (const v of [1, CALA_PARAMS_VERSION - 3, CALA_PARAMS_VERSION + 1]) {
      const r = readConfig(
        JSON.stringify({ format: 'calab-config', params_version: v, params: {} }),
        'old.json',
      );
      expect(isRefusal(r) && r.message).toMatch(new RegExp(`Params version ${v};`));
    }
  });
});

describe('params ranges', () => {
  /** The wasm resolve's refusal of `layer`, as `[pointer, message]` (null: resolved). */
  const wasmRefusal = (layer: ParamsLayer): [string, string] | null => {
    try {
      resolveRunParams(layer, { fps: 20, width: 600, height: 600 });
      return null;
    } catch (e) {
      if (!(e instanceof ParamsRefusedError)) throw e;
      const [first] = e.refusals;
      return [first.pointer, first.message];
    }
  };

  it('the engine refuses what the schema check refuses, naming the same field', () => {
    const cases = [
      { scales: { cell_body_diameter_um: 0 } },
      { scales: { cell_diameter_px: 65 } },
      { discover: { tile_px: 4 } },
      { discover: { accept_z: -1 } },
      { compute: { visit_workers: 65 } },
      { motion: { max_shift_um: -1 } },
      { preprocess: { fov: { rel_threshold: 0 } } },
      { preprocess: { fov: { rel_threshold: 1 } } },
      { discover: { support_alpha: 0 } },
      { discover: { cluster: { rho_min: 1 } } },
      { time: { fps_override: 3 } },
    ];
    for (const layer of cases) {
      const ts = checkLayer(PARAMS_SCHEMA, layer).errors;
      expect(ts).toHaveLength(1);
      expect(wasmRefusal(layer as ParamsLayer)).toEqual([ts[0].pointer, ts[0].message]);
    }
    expect(wasmRefusal({ compute: { visit_workers: null } } as ParamsLayer)).toBeNull();
  });

  it('every layer the app writes at a Discover start is in range, at every setting', () => {
    for (const lookback of [false, true])
      for (const factorSettle of [false, true])
        for (const visitMode of ['fixed', 'auto'] as const)
          for (const finalSettleLevel of ['thorough', 'standard', 'quick'] as const)
            for (const extract of [false, true]) {
              const layer = runParamsLayer({
                lookback,
                factorSettle,
                visitMode,
                flatField: true,
                finalSettleLevel,
                findNewCells: true,
                extract,
                qc: true,
              });
              expect(checkLayer(PARAMS_SCHEMA, layer).errors).toEqual([]);
              expect(wasmRefusal(layer)).toBeNull();
            }
    // Every Look-back level's params.
    for (const level of Object.keys(LOOKBACK_LEVELS) as LookbackLevel[]) {
      const p = lookbackLevelParams(level);
      const layer = runParamsLayer({
        lookback: true,
        lookbackRate: p.rate,
        factorSettle: false,
        visitMode: 'fixed',
        flatField: true,
      });
      expect(checkLayer(PARAMS_SCHEMA, layer).errors).toEqual([]);
      expect(wasmRefusal(layer)).toBeNull();
    }
  });

  it('the engine refuses a derived footprint out of range, as the form does', () => {
    for (const layer of [
      { scales: { cell_body_diameter_um: 2 } },
      {
        optics: { sensor_pixel_um: 1, magnification: 1 },
        scales: { cell_body_diameter_um: 100, footprint_spread: 1 },
      },
    ] as ParamsLayer[]) {
      const form = diameterPlan(layer, 600).issues;
      expect(form).toHaveLength(1);
      const r = wasmRefusal(layer);
      expect(r?.[0]).toBe(form[0].pointer);
      expect(r?.[1]).toMatch(/it must be 4–64 px/);
    }
  });
});

describe('createParamLayers', () => {
  it('layers a file under the edits, with sources, and saves only what was asked', () => {
    createRoot((dispose) => {
      const p = createParamLayers();
      expect(p.requested()).toEqual({});
      expect(p.source('/scales/cell_diameter_px')).toBe('default');
      expect(p.value('/scales/cell_diameter_px')).toBeNull();
      p.load(
        loaded(
          JSON.stringify({
            format: 'calab-config',
            params: { scales: { cell_diameter_px: 16 }, motion: { template_tau_s: 30 }, x: 1 },
          }),
          'v4.json',
        ),
      );
      p.set('/motion/template_tau_s', 40);
      expect(p.value('/scales/cell_diameter_px')).toBe(16);
      expect(p.sources()).toEqual({
        '/scales/cell_diameter_px': 'file:v4.json',
        '/motion/template_tau_s': 'ui',
      });
      const saved = JSON.parse(p.saveText());
      expect(saved).toEqual({
        format: 'calab-config',
        version: 2,
        app: 'cala',
        params_version: CALA_PARAMS_VERSION,
        params: { scales: { cell_diameter_px: 16 }, motion: { template_tau_s: 40 }, x: 1 },
        sources: {
          '/scales/cell_diameter_px': 'file:v4.json',
          '/motion/template_tau_s': 'ui',
        },
      });
      // A saved file loads back to the same request.
      const again = createParamLayers();
      again.load(loaded(p.saveText(), 'again.json'));
      expect(again.requested()).toEqual(p.requested());
      p.reset('/scales/cell_diameter_px');
      expect(p.value('/scales/cell_diameter_px')).toBeNull();
      expect(p.source('/scales/cell_diameter_px')).toBe('default');
      p.clear();
      expect(p.requested()).toEqual({});
      dispose();
    });
  });

  it('writes bound fields through to their setting and tags them by where they came from', () => {
    createRoot((dispose) => {
      let on = true;
      const lookback = () => on;
      const setLookback = (v: boolean) => (on = v);
      const p = createParamLayers({
        '/flat_field/enabled': { get: lookback, set: (v) => setLookback(v === true) },
      });
      p.load(loaded('{"params": {"flat_field": {"enabled": false}}}', 'f.json'));
      expect(lookback()).toBe(false);
      expect(p.source('/flat_field/enabled')).toBe('file:f.json');
      expect(p.requested()).toEqual({ flat_field: { enabled: false } });
      // Changed elsewhere in the app: the value is the setting's, set by the user.
      setLookback(true);
      expect(p.source('/flat_field/enabled')).toBe('default');
      expect(p.requested()).toEqual({});
      p.set('/flat_field/enabled', false);
      expect(lookback()).toBe(false);
      expect(p.source('/flat_field/enabled')).toBe('ui');
      p.clear();
      expect(lookback()).toBe(true);
      dispose();
    });
  });

  it('a bound setting with a default of its own is set or unset, whatever its value', () => {
    createRoot((dispose) => {
      let rate: number | null = null;
      let own = 0;
      const p = createParamLayers({
        '/lookback/rate': {
          get: () => rate ?? own,
          set: (v) => (rate = v as number),
          own: { default: () => own, isSet: () => rate !== null, unset: () => (rate = null) },
        },
      });
      // Unset: its own default, read as a default and never saved, whatever the schema's is.
      expect(p.value('/lookback/rate')).toBe(0);
      expect(p.source('/lookback/rate')).toBe('default');
      expect(p.requested()).toEqual({});
      own = 1;
      expect(p.value('/lookback/rate')).toBe(1);
      // A project layer at the schema's default value still sets it.
      p.setBase([{ tag: 'project', layer: { lookback: { rate: 1 } } }]);
      expect(rate).toBe(1);
      expect(p.source('/lookback/rate')).toBe('project');
      p.setBase([]);
      expect(rate).toBeNull();
      // Set elsewhere in the app (no layer): asked for, even at its default value.
      rate = 1;
      expect(p.source('/lookback/rate')).toBe('ui');
      expect(p.requested()).toEqual({ lookback: { rate: 1 } });
      p.reset('/lookback/rate');
      expect(rate).toBeNull();
      p.load(loaded('{"params": {"lookback": {"rate": 1}}}', 'f.json'));
      expect(rate).toBe(1);
      p.clear();
      expect(rate).toBeNull();
      dispose();
    });
  });

  it('layers the project, the step and the stream under a file and the edits', () => {
    createRoot((dispose) => {
      let on = true;
      const p = createParamLayers({
        '/flat_field/enabled': { get: () => on, set: (v) => (on = v === true) },
      });
      // No base: no project values.
      p.setBase([]);
      expect(p.requested()).toEqual({});
      expect(on).toBe(true);
      p.setBase([
        {
          tag: 'project',
          layer: { scales: { cell_diameter_px: 16 }, motion: { template_tau_s: 30 } },
        },
        { tag: 'step', layer: { motion: { template_tau_s: 35 } } },
        { tag: 'stream', layer: { motion: { max_shift_um: 9 }, flat_field: { enabled: false } } },
      ]);
      // A bound setting follows the layers.
      expect(on).toBe(false);
      expect(p.sources()).toEqual({
        '/scales/cell_diameter_px': 'project',
        '/motion/template_tau_s': 'step',
        '/motion/max_shift_um': 'stream',
        '/flat_field/enabled': 'stream',
      });
      expect(p.requested()).toEqual({
        scales: { cell_diameter_px: 16 },
        motion: { template_tau_s: 35, max_shift_um: 9 },
        flat_field: { enabled: false },
      });
      // A file and an edit go over them.
      p.load(loaded('{"params": {"motion": {"template_tau_s": 50}}}', 'f.json'));
      p.set('/scales/cell_diameter_px', 12);
      expect(p.source('/motion/template_tau_s')).toBe('file:f.json');
      expect(p.source('/scales/cell_diameter_px')).toBe('ui');
      expect(p.edits()).toEqual({
        scales: { cell_diameter_px: 12 },
        motion: { template_tau_s: 50 },
      });
      // Reset of a field the project sets: the default, pinned over it.
      p.reset('/scales/cell_diameter_px');
      expect(p.value('/scales/cell_diameter_px')).toBeNull();
      expect(p.source('/scales/cell_diameter_px')).toBe('ui');
      // Clear: back to the layers, not the defaults.
      p.clear();
      expect(p.source('/scales/cell_diameter_px')).toBe('project');
      expect(on).toBe(false);
      // Changed elsewhere in the app, a bound setting is not taken back by new layers.
      on = true;
      p.setBase([{ tag: 'project', layer: { motion: { template_tau_s: 30 } } }]);
      expect(on).toBe(true);
      // Saved into a layer: the edits go, the bound setting stays as it is.
      p.set('/flat_field/enabled', false);
      p.setBase([
        {
          tag: 'project',
          layer: { motion: { template_tau_s: 30 }, flat_field: { enabled: false } },
        },
      ]);
      p.dropEdits();
      expect(on).toBe(false);
      expect(p.source('/flat_field/enabled')).toBe('project');
      // A base removed: a bound setting that followed it goes back to its default.
      p.setBase([]);
      expect(on).toBe(true);
      dispose();
    });
  });
});

describe('an edit made before the sessions are read', () => {
  const mag = '/optics/magnification';
  const binning = '/optics/binning';
  const tau = '/motion/template_tau_s';

  it('wins over every value the read brings: project layers and the detected microscope', () => {
    createRoot((dispose) => {
      const p = createParamLayers();
      p.set(tau, 12);
      p.set(FPS, 25);
      // The project's layers arrive (setupLayers) after the read.
      p.setBase([
        { tag: 'project', layer: { motion: { template_tau_s: 30 }, time: { fps_override: 10 } } },
        { tag: 'stream', layer: { time: { fps_override: 15 } } },
      ]);
      expect([p.value(tau), p.source(tau)]).toEqual([12, 'ui']);
      expect([p.value(FPS), p.source(FPS)]).toEqual([25, 'ui']);
      // The recording names its microscope.
      p.setDetected(detectScope({ device: { deviceType: 'Miniscope_V3' } }));
      expect([p.value(tau), p.value(FPS)]).toEqual([12, 25]);
      dispose();
    });
  });

  it('keeps an edited optics field; the detected microscope then stays out whole', () => {
    createRoot((dispose) => {
      const p = createParamLayers();
      p.set(binning, 2);
      p.setDetected(detectScope({ device: { deviceType: 'Miniscope_V3' } }));
      expect([p.value(binning), p.source(binning)]).toEqual([2, 'ui']);
      expect(p.detectedInForce()).toBeNull();
      expect(p.value(mag)).toBeNull();
      dispose();
    });
  });

  it('keeps a bound setting changed in the app, and one set through the sheet', () => {
    createRoot((dispose) => {
      let on = true;
      let level = 'standard';
      const p = createParamLayers({
        '/flat_field/enabled': { get: () => on, set: (v) => (on = v === true) },
        '/settle/final/level': { get: () => level, set: (v) => (level = String(v)) },
      });
      on = false; // the user's own toggle, outside the sheet
      p.set('/settle/final/level', 'quick');
      p.setBase([
        {
          tag: 'project',
          layer: { flat_field: { enabled: true }, settle: { final: { level: 'thorough' } } },
        },
      ]);
      expect([on, level]).toEqual([false, 'quick']);
      dispose();
    });
  });

  it('lets a project value arrive for a field the user has not touched', () => {
    createRoot((dispose) => {
      let on = true;
      const p = createParamLayers({
        '/flat_field/enabled': { get: () => on, set: (v) => (on = v === true) },
      });
      p.set(tau, 12);
      p.setBase([
        { tag: 'project', layer: { flat_field: { enabled: false }, motion: { max_shift_um: 9 } } },
      ]);
      expect(on).toBe(false);
      expect(p.source('/motion/max_shift_um')).toBe('project');
      expect(p.value(tau)).toBe(12);
      dispose();
    });
  });
});

describe('layer order', () => {
  it('the stream beats the step, the step beats the project, a file and an edit beat them all', () => {
    createRoot((dispose) => {
      const p = createParamLayers();
      const d = '/scales/cell_diameter_px';
      p.setBase([
        { tag: 'project', layer: { scales: { cell_diameter_px: 16 } } },
        { tag: 'step', layer: { scales: { cell_diameter_px: 15 } } },
        { tag: 'stream', layer: { scales: { cell_diameter_px: 14 } } },
      ]);
      expect([p.value(d), p.source(d)]).toEqual([14, 'stream']);
      expect(engineOf(p.requested()).engine.cell_diameter.px).toBe(14);
      p.setBase([
        { tag: 'project', layer: { scales: { cell_diameter_px: 16 } } },
        { tag: 'step', layer: { scales: { cell_diameter_px: 15 } } },
      ]);
      expect([p.value(d), p.source(d)]).toEqual([15, 'step']);
      p.load(loaded('{"params": {"scales": {"cell_diameter_px": 13}}}', 'f.json'));
      expect([p.value(d), p.source(d)]).toEqual([13, 'file:f.json']);
      p.set(d, 12);
      expect([p.value(d), p.source(d)]).toEqual([12, 'ui']);
      dispose();
    });
  });
});

describe('a config from a past run', () => {
  const run = {
    format: 'calab-run',
    run: { id: 'r1' },
    config: {
      params_version: CALA_PARAMS_VERSION,
      requested: { scales: { cell_diameter_px: 16 } },
      sources: { '/scales/cell_diameter_px': 'project' },
    },
    derived: {
      '/time/fps': { value: 30.02, source: 'data' },
      '/scales/cell_diameter_px': { seed: 16, value: 12.4, source: 'data' },
      '/not/a/setting': { value: 1 },
      '/motion/template_tau_s': { value: 'x' },
    },
  };

  it('takes what the run asked for; the data values only when pinned', () => {
    // The frame rate belongs to the recording: never pinned (the app's clocks read the open
    // recording's).
    expect(derivedSettings(run)).toEqual({ '/scales/cell_diameter_px': 12.4 });
    const asked = readConfigJson(run, 'cala-export.npz') as LoadedConfig;
    expect(asked.kind).toBe('run');
    expect(asked.layer).toEqual({ scales: { cell_diameter_px: 16 } });
    expect(asked.derived).toBeDefined();
    expect(asked.pinned).toBeUndefined();
    const pinned = readConfigJson(run, 'cala-export.npz', { pinDerived: true }) as LoadedConfig;
    expect(pinned.layer).toEqual({ scales: { cell_diameter_px: 12.4 } });
    expect(pinned.pinned).toEqual(['/scales/cell_diameter_px']);
    expect(engineOf(pinned.layer).params.time.fps_override).toBeNull();
  });

  it('refuses a run file of another params version (read from its config)', () => {
    const r = readConfigJson({ ...run, config: { ...run.config, params_version: 99 } }, 'x');
    expect(isRefusal(r) && r.message).toContain('Params version 99');
  });

  it("writes a run's request as a config file, with the run's sources", () => {
    const text = runConfigText(run, 'note')!;
    expect(JSON.parse(text)).toMatchObject({
      format: 'calab-config',
      note: 'note',
      params: { scales: { cell_diameter_px: 16 } },
      sources: { '/scales/cell_diameter_px': 'project' },
    });
    expect(runConfigText({ format: 'other' })).toBeNull();
  });

  it('refuses a file that cannot be read instead of rejecting', async () => {
    const file = new File(['{}'], 'config.json');
    file.text = () => Promise.reject(new Error('The file is gone.'));
    const r = await readConfigFile(file);
    expect(isRefusal(r) && r.message).toBe('The file is gone.');
  });

  it('reads it from an export (.npz): its meta_json.run', async () => {
    const npz = await npzWithMeta({ format: 'cala-export', format_version: 10, run });
    const r = (await readConfigFile(npz)) as LoadedConfig;
    expect(r.name).toBe('cala-export.npz');
    expect(r.layer).toEqual({ scales: { cell_diameter_px: 16 } });
    const none = await readConfigFile(
      await npzWithMeta({ format: 'cala-export', format_version: 10 }),
    );
    expect(isRefusal(none) && none.message).toContain('carries no run file');
    const old = await readConfigFile(
      await npzWithMeta({ format: 'cala-export', format_version: 9, run }),
    );
    expect(isRefusal(old) && old.message).toContain('reads version 10 only');
    const notZip = await readConfigFile(new File(['abc'], 'x.npz'));
    expect(isRefusal(notZip) && notZip.message).toContain('not a cala export');
    const json = await readConfigFile(new File([JSON.stringify(run)], 'calab-run.json'));
    expect(isRefusal(json)).toBe(false);
  });
});

describe('Extract after Discover (a Discover-only run)', () => {
  it('round-trips through a config file and reaches the resolved params as set', () => {
    createRoot((dispose) => {
      const binding = {
        '/stages/extract': {
          get: () => extractAfterDiscover(),
          set: (v: unknown) => setExtractAfterDiscover(v === true),
        },
      };
      const p = createParamLayers(binding);
      expect(p.value('/stages/extract')).toBe(true);
      p.set('/stages/extract', false);
      expect(extractAfterDiscover()).toBe(false);
      const text = p.saveText();
      expect(JSON.parse(text).params).toEqual({ stages: { extract: false } });
      // Back to the default, then the saved file loads the choice back.
      p.clear();
      expect(extractAfterDiscover()).toBe(true);
      const again = createParamLayers(binding);
      again.load(loaded(text, 'footprints-only.json'));
      expect(extractAfterDiscover()).toBe(false);
      expect(again.source('/stages/extract')).toBe('file:footprints-only.json');
      // A start sends the setting; nothing overrides it and the engine resolves it.
      const layer = runParamsLayer({
        lookback: true,
        factorSettle: false,
        visitMode: 'fixed',
        flatField: true,
        extract: extractAfterDiscover(),
        base: again.requested(),
      });
      expect(again.overridden(layer)).toEqual({});
      expect(SET_AT_START['/stages/extract']).toBeUndefined();
      expect(engineOf(layer).params.stages.extract).toBe(false);
      // A project default of off is followed the same way.
      again.clear();
      again.setBase([{ tag: 'project', layer: { stages: { extract: false } } }]);
      expect(extractAfterDiscover()).toBe(false);
      expect(again.source('/stages/extract')).toBe('project');
      again.setBase([]);
      expect(extractAfterDiscover()).toBe(true);
      dispose();
    });
  });
});

describe('layerIssue', () => {
  const refused = (p: ReturnType<typeof createParamLayers>): string[] => {
    try {
      resolveRunParams(p.requested() as ParamsLayer, { fps: 30, width: 608, height: 608 });
      return [];
    } catch (e) {
      if (!(e instanceof ParamsRefusedError)) throw e;
      return e.refusals.map((x) => x.pointer);
    }
  };

  it('holds half-entered optics at a field to change, and lets a full set through', () => {
    createRoot((dispose) => {
      const p = createParamLayers();
      expect(p.layerIssue(608)).toBeNull();
      p.set('/optics/sensor_pixel_um', 2);
      expect(p.layerIssue(608)).toMatchObject({ pointer: '/optics/magnification' });
      p.set('/optics/magnification', 4);
      expect(p.layerIssue(608)).toBeNull();
      dispose();
    });
  });

  it('holds a background ring the engine refuses, at the pointer the engine names', () => {
    createRoot((dispose) => {
      const p = createParamLayers();
      p.set('/discover/ring/outer_um', 10);
      const issue = p.layerIssue(608);
      expect(issue?.pointer).toBe('/discover/ring/outer_um');
      expect(refused(p)).toContain(issue?.pointer);
      p.reset('/discover/ring/outer_um');
      p.set('/discover/margin_px', 4);
      const margin = p.layerIssue(608);
      expect(margin?.pointer).toBe('/discover/margin_px');
      expect(refused(p)).toContain(margin?.pointer);
      p.reset('/discover/margin_px');
      expect(p.layerIssue(608)).toBeNull();
      expect(refused(p)).toEqual([]);
      dispose();
    });
  });
});

// @vitest-environment node
/**
 * The run's params from the app's settings to the engine: the layer the pipeline store builds,
 * the frame worker's resolution, the worker init messages, and the WASM objects built from them.
 */
import { setExtractAfterDiscover } from '../lib/run-stages.ts';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  MotionCorrector,
  QcMonitor,
  ResolvedParams,
  SlowLoop,
  VisitWorker,
} from '../lib/cala-wasm.ts';
import { FastLoop, type TraceBackend } from '../lib/fast-loop.ts';
import { paramsHandle, resolveRunParams } from '../lib/params-handle.ts';
import type { PipelineOptions } from '../lib/pipeline-plan.ts';
import { createPipelineStore, type PipelineStore } from '../lib/pipeline-store.ts';
import { fastLoopOptions } from '../lib/run-cells.ts';
import {
  NOT_APPLIED,
  repeatableAsked,
  runParams,
  runParamsLayer,
  type ParamsLayer,
  psfRecord,
} from '../lib/run-params.ts';
import { buildSlowLoop } from '../lib/slow-runner.ts';
import { StageChain } from '../lib/stage-chain.ts';
import type { FastToSlow, SlowInit } from '../workers/slow-types.ts';
import { blobMovie } from './blob-movie.ts';
import {
  acceptingLookbackFeed,
  paramsStore,
  recordingGolden,
  testPlan,
} from './params-fixtures.ts';
import { initTestWasm } from './wasm-test.ts';
import { getAt, schemaFields, setAt, type ParamField } from '@calab/core';
import { PARAMS_SCHEMA } from '../lib/config-file.ts';
import { LOOKBACK_OFF_SETS, SET_AT_START, sheetShows } from '../lib/sheet-fields.ts';

beforeAll(initTestWasm);

/** The pipeline options the store's Discover start sends with `options` (its caller's). */
async function startOptions(
  options: PipelineOptions = {},
  prepare?: (store: PipelineStore) => void,
): Promise<PipelineOptions> {
  return (await startSent(prepare, options)).options;
}

/** The cells settings and options a Discover start sends, after `prepare`. */
async function startSent(
  prepare?: (store: PipelineStore) => void,
  options: PipelineOptions = {},
): Promise<{
  options: PipelineOptions;
  cells: { repeatable?: boolean; repeatableFlat?: boolean };
}> {
  const { store, startPipeline } = paramsStore(options);
  prepare?.(store);
  await store.start();
  const [o, cells] = startPipeline.mock.calls[0] as unknown as [
    PipelineOptions,
    { repeatable?: boolean; repeatableFlat?: boolean },
  ];
  return { options: o, cells };
}

describe('Repeatable follows compute.repeatable (one source of truth)', () => {
  const resolved = (o: PipelineOptions) =>
    runParams(resolveRunParams(o.paramsLayer ?? {}, { fps: 20, width: 600, height: 600 }));

  it('off by default: the schema default, and the run is not repeatable', async () => {
    expect(repeatableAsked({})).toBe(false);
    const { options, cells } = await startSent();
    expect(resolved(options).params.compute.repeatable).toBe(false);
    expect(cells.repeatable).toBeUndefined();
  });

  it('on from the setup page, a config file or the project: the run is repeatable', async () => {
    const asked: [string, (s: PipelineStore) => void][] = [
      ['ui', (s) => s.params.set('/compute/repeatable', true)],
      [
        'file',
        (s) =>
          s.params.load({
            name: 'c.json',
            layer: { compute: { repeatable: true } },
            unknown: [],
            ignored: {},
            kind: 'config',
          }),
      ],
      [
        'project',
        (s) => s.params.setBase([{ tag: 'project', layer: { compute: { repeatable: true } } }]),
      ],
    ];
    for (const [tag, prepare] of asked) {
      const { options, cells } = await startSent(prepare);
      expect(resolved(options).params.compute.repeatable, tag).toBe(true);
      expect(cells.repeatable, tag).toBe(true);
    }
    // The caller's layer (a plan step) counts as well.
    const step = await startSent(undefined, { paramsLayer: { compute: { repeatable: true } } });
    expect(step.cells.repeatable).toBe(true);
  });

  it('the debug override wins over the params', async () => {
    expect(repeatableAsked({ compute: { repeatable: true } }, false)).toBe(false);
    expect(repeatableAsked({}, true)).toBe(true);
    const off = await startSent((s) => {
      s.params.set('/compute/repeatable', true);
      s.setRepeatableDebug(false);
    });
    expect(off.cells.repeatable).toBeUndefined();
    expect(resolved(off.options).params.compute.repeatable).toBe(false);
    const on = await startSent((s) => s.setRepeatableDebug(true));
    expect(on.cells.repeatable).toBe(true);
    expect(resolved(on.options).params.compute.repeatable).toBe(true);
  });
});

describe('the params layer of a Discover start', () => {
  it('look-back on: the defaults, with the settings written out', () => {
    expect(
      runParamsLayer({
        lookback: true,
        factorSettle: false,
        visitMode: 'fixed',
        flatField: true,
        finalSettleLevel: 'thorough',
      }),
    ).toEqual({
      lookback: { enabled: true },
      discover: { visit: { mode: 'fixed' } },
      flat_field: { enabled: true },
      settle: { final: { level: 'thorough' } },
    });
  });

  it('carries Extract after Discover as set: off makes a Discover-only run', () => {
    const l = (extract?: boolean) =>
      runParamsLayer({
        lookback: true,
        factorSettle: false,
        visitMode: 'fixed',
        flatField: true,
        ...(extract !== undefined ? { extract } : {}),
      }).stages;
    expect(l(false)).toEqual({ extract: false });
    expect(l(true)).toEqual({ extract: true });
    expect(l()).toBeUndefined();
    // The setting wins over a layer under it, as every setting does.
    expect(
      runParamsLayer({
        lookback: true,
        factorSettle: false,
        visitMode: 'fixed',
        flatField: true,
        extract: true,
        base: { stages: { extract: false } },
      }).stages,
    ).toEqual({ extract: true });
  });

  it('look-back off drops the cluster replay and the merge guard it runs with', () => {
    const l = runParamsLayer({
      lookback: false,
      factorSettle: false,
      visitMode: 'auto',
      flatField: false,
    });
    expect(l.lookback).toEqual({ enabled: false });
    expect(l.discover).toEqual({
      visit: { mode: 'auto' },
      cluster: { update: 'off' },
      merge: { guard_min_sep_d: null },
    });
  });

  it("a live stream's settle on factors runs the replay of `settle.on_factors`", () => {
    const l = runParamsLayer({
      lookback: false,
      factorSettle: true,
      visitMode: 'fixed',
      flatField: true,
    });
    expect(l.discover?.cluster).toEqual({ update: 'refine' });
    expect(l.discover?.merge).toEqual({ guard_min_sep_d: null });
  });

  it('the settings win over the base layer; the rest of it is kept', () => {
    const base: ParamsLayer = {
      lookback: { enabled: false, rate: 3 },
      scales: { cell_diameter_px: 16 },
    };
    const l = runParamsLayer({
      lookback: true,
      factorSettle: false,
      visitMode: 'fixed',
      flatField: true,
      base,
    });
    expect(l.lookback).toEqual({ enabled: true, rate: 3 });
    expect(l.scales).toEqual({ cell_diameter_px: 16 });
  });
});

describe("the app's params resolved", () => {
  it.each([20, 30])(
    'equal the golden engine view at %i fps with the default settings, Look-back Off',
    async (fps) => {
      const o = await startOptions();
      const json = resolveRunParams(o.paramsLayer!, { fps, width: 600, height: 600 });
      expect(runParams(json).engine).toEqual(recordingGolden(fps));
      expect(JSON.parse(ResolvedParams.fromJson(json).engineJson())).toEqual(recordingGolden(fps));
    },
  );

  it.each([
    ['look-back on', true, false, 'all', 0.6],
    ['look-back off', false, false, 'off', null],
    ['a settle on factors', false, true, 'refine', null],
  ] as const)(
    '%s: the slow loop runs the cluster replay and merge guard of its shape',
    (_, lookback, factorSettle, update, guard) => {
      const layer = runParamsLayer({ lookback, factorSettle, visitMode: 'fixed', flatField: true });
      const e = runParams(resolveRunParams(layer, { fps: 20, width: 64, height: 64 })).engine;
      expect(e.slow_loop.joint_update).toBe(update);
      expect(e.slow_loop.joint_sign_rule).toBe('all');
      expect(e.slow_loop.merge_guard_min_sep).toBe(guard);
      expect(e.lookback.enabled).toBe(lookback);
    },
  );

  it('lookback.enabled off runs as rate 0: the slow loop of the level Off, with look-back for its settle', () => {
    const ctx = { fps: 20, width: 32, height: 32 };
    const disabled = resolveRunParams(
      runParamsLayer({
        lookback: true,
        lookbackEnabled: false,
        lookbackRate: 2,
        factorSettle: false,
        visitMode: 'fixed',
        flatField: true,
      }),
      ctx,
    );
    const off = resolveRunParams(
      runParamsLayer({
        lookback: true,
        lookbackRate: 0,
        factorSettle: false,
        visitMode: 'fixed',
        flatField: true,
      }),
      ctx,
    );
    // The cluster replay and the merge guard are those of every level, Off included.
    expect(runParams(disabled).engine.slow_loop).toEqual(runParams(off).engine.slow_loop);
    expect(runParams(disabled).params.discover).toEqual(runParams(off).params.discover);
    expect(runParams(disabled).engine.lookback.enabled).toBe(false);
    // The engine's slow loop has look-back (its held-out record and the settle need it): a frame
    // without its stream index is refused, and the settle can be turned on.
    const n = ctx.width * ctx.height;
    const loop = new SlowLoop(
      ctx.width,
      ctx.height,
      new Uint8Array(n).fill(1),
      new Float32Array(n).fill(1),
      paramsHandle(disabled),
    );
    expect(() =>
      loop.observe(new Float32Array(n), 0, new Float32Array(0), undefined, undefined),
    ).toThrow(/stream index/);
    expect(loop.observe(new Float32Array(n), 0, new Float32Array(0), undefined, 0)).toBe(true);
    loop.lookbackNote(1, 1);
    expect(loop.lookbackTake(16)).toHaveLength(0);
    expect(() => loop.enableSettle(4)).not.toThrow();
    loop.free();
  });

  it('the look-back workers get the run params of a look-back run', async () => {
    const feed = acceptingLookbackFeed();
    const startPipeline = vi.fn(async () => testPlan(100));
    const store = createPipelineStore(
      { startPipeline, stepPipeline: () => new Promise(() => {}), stopPipeline: async () => {} },
      {},
      undefined,
      undefined,
      undefined,
      undefined,
      {},
      undefined,
      undefined,
      feed,
    );
    await store.start();
    expect(feed.params).toHaveBeenCalledWith(expect.any(Number), testPlan(100).params);
  });

  it('a recording without a frame rate does not resolve until the override is set', () => {
    // Its error is a sentence naming the field, not the wasm's JSON.
    expect(() => resolveRunParams({}, { fps: null, width: 32, height: 32 })).toThrow(
      /^The recording has no frame rate .*\(\/time\/fps_override\)\.$/,
    );
    const json = resolveRunParams(
      { time: { fps_override: 30 } },
      { fps: null, width: 32, height: 32 },
    );
    expect(runParams(json).context.fps).toBeNull();
    expect(runParams(json).engine.fps).toBe(30);
    expect(runParams(json).engine.lookback.max_frames).toBe(4500);
  });

  it('a key that is not a params field is refused with its pointer', () => {
    expect(() =>
      resolveRunParams({ discover: { acept_z: 4 } } as ParamsLayer, {
        fps: 20,
        width: 32,
        height: 32,
      }),
    ).toThrow(/\/discover\/acept_z/);
  });
});

describe('a params field set in the app reaches the engine', () => {
  it('cell_diameter_px: store -> frame worker -> worker inits -> WASM objects', async () => {
    // The app: a layer under the settings (what a config file or the setup page will set).
    const options = await startOptions({ paramsLayer: { scales: { cell_diameter_px: 16 } } });
    expect(options.paramsLayer?.scales?.cell_diameter_px).toBe(16);

    // The frame worker's stage A resolves it once; stage C's fast loop sends the slow loop's init.
    const sent: FastToSlow[] = [];
    const backend: TraceBackend = {
      libraryFromBytes: () => {
        throw new Error('no library in this test');
      },
      newEngine: () => {
        throw new Error('no library in this test');
      },
    };
    let fast: FastLoop | null = null;
    const movie = blobMovie({
      width: 48,
      height: 40,
      frames: 64,
      seed: 3,
      blobs: 6,
      frame: (f, blobs) => (y, x) =>
        20 +
        blobs.reduce(
          (v, b) => v + b.a * Math.exp(-((y - b.y) ** 2 + (x - b.x) ** 2) / 18) * (1 + (f % 5) / 5),
          0,
        ),
    });
    const chain = new StageChain(
      movie,
      { ...options, calibrationFrames: 16, motionWarmupFrames: 16, previewMaxSide: 32 },
      {
        fastLoop: (setup) => {
          fast = new FastLoop(
            {
              ...fastLoopOptions(setup, { session: 1, discover: true }, [], true),
              qc: false,
              startFrame: 8,
            },
            {
              postMessage(m: FastToSlow) {
                sent.push(m);
                if (m.type === 'frames')
                  fast!.handleSlow({
                    type: 'ack',
                    session: 1,
                    frames: m.frames,
                    start: m.start,
                    count: m.count,
                    observed: m.count,
                  });
              },
            },
            backend,
          );
          return fast;
        },
      },
    );
    for (;;) if ((await chain.step()).kind === 'done') break;
    chain.dispose();

    // What every worker is sent: the plan (motion, flat field, look-back, compress, Extract)
    // and the slow loop's init (slow and visit workers) carry the same resolved params.
    const init = sent.find((m) => m.type === 'init') as (SlowInit & { type: 'init' }) | undefined;
    expect(init).toBeDefined();
    expect(init!.params).toBe(chain.plan.params);
    const engine = JSON.parse(ResolvedParams.fromJson(init!.params).engineJson()) as {
      cell_diameter: { px: number };
      preprocess: { flatten_cell_diameter_px: number; flatten_sigma_px: number };
      slow_loop: { cell_diameter_px: number };
    };
    expect(engine.cell_diameter.px).toBe(16);
    expect(engine.preprocess.flatten_cell_diameter_px).toBe(16);
    // The flattener σ is a length of its own (32 µm at the assumed 1.6 µm/px), not 2 d.
    expect(engine.preprocess.flatten_sigma_px).toBe(20);
    expect(engine.slow_loop.cell_diameter_px).toBe(16);

    // The WASM objects of those workers build from it.
    const p = paramsHandle(init!.params);
    const loop = buildSlowLoop(SlowLoop, init!);
    const visit = buildSlowLoop(VisitWorker, init!);
    const motion = new MotionCorrector(48, 40, p);
    const qc = new QcMonitor(48, 40, init!.fov, init!.noise, p);
    for (const o of [loop, visit, motion, qc]) o.free();
  });
});

/**
 * A value of `f` for the tests; the cell body and spread give a footprint in range at 2 µm/px,
 * and each ring radius stays on its side of the other's default.
 */
function sizeValue(f: ParamField): unknown {
  if (f.pointer === '/scales/cell_body_diameter_um') return 30;
  if (f.pointer === '/scales/footprint_spread') return 2.5;
  if (f.pointer === '/discover/ring/inner_um') return 12;
  if (f.pointer === '/discover/ring/outer_um') return 48;
  return nonDefault(f);
}

/** A valid value of `f` other than its default. */
function nonDefault(f: ParamField): unknown {
  if (f.kind === 'boolean') return f.default !== true;
  if (f.kind === 'enum') return f.choices!.find((c) => c.value !== f.default)!.value;
  const min = f.minimum ?? f.exclusiveMinimum ?? 0;
  const max = f.maximum ?? f.exclusiveMaximum ?? min + 100;
  const d = typeof f.default === 'number' ? f.default : null;
  let v = d === null ? min + (max - min) / 4 : d < max ? d + (max - d) / 2 : (min + d) / 2;
  if (f.kind === 'integer') v = Math.round(v);
  return v;
}

describe('every field the setup page renders reaches the run', () => {
  it('a value set in the sheet is in the params the run resolves', async () => {
    // Extract after Discover (`/stages/extract`) is among them: off, the run is Discover only.
    const fields = schemaFields(PARAMS_SCHEMA).filter(
      (f) =>
        (f.level === 'main' || f.level === 'advanced') &&
        sheetShows(f, true) &&
        !SET_AT_START[f.pointer],
    );
    expect(fields).toHaveLength(36);
    expect(fields.some((f) => f.pointer === '/stages/extract')).toBe(true);
    const sized = (ptr: string) =>
      ptr === '/scales/cell_body_diameter_um' || ptr === '/scales/footprint_spread';
    for (const f of fields) {
      // The cell body and spread size the footprint through the optics: 2 µm per pixel here
      // (a 30 µm body: 24 px).
      const v = sizeValue(f);
      const options = await startOptions({}, (store) => {
        if (sized(f.pointer)) {
          store.params.set('/optics/sensor_pixel_um', 2);
          store.params.set('/optics/magnification', 1);
        }
        store.params.set(f.pointer, v);
      });
      const run = runParams(
        resolveRunParams(options.paramsLayer ?? {}, { fps: 20, width: 600, height: 600 }),
      );
      expect(getAt(run.params, f.pointer), f.pointer).toEqual(v);
      if (sized(f.pointer)) {
        const { cell_body_diameter_um: body, footprint_spread: spread } = run.params.scales;
        expect(run.engine.cell_diameter).toEqual({
          px: Math.round(((body * spread) / 2) * 1e6) / 1e6,
          source: 'optics',
          um_per_px: 2,
        });
      }
    }
    // The bound setting is module state: back to its default for the tests after this one.
    setExtractAfterDiscover(true);
  });
});

describe('every field a config file sets reaches the run or is reported as replaced', () => {
  it("is in the resolved params, or the app's own settings set it and the record says so", async () => {
    // The Speed block (a widget) and the fields the app does not apply are among them.
    const fields = schemaFields(PARAMS_SCHEMA).filter(
      (f) =>
        f.kind !== 'other' &&
        ((f.level !== 'internal' && !f.widget) ||
          f.pointer.startsWith('/compute/speed/') ||
          Object.keys(NOT_APPLIED).some((p) => f.pointer === p || f.pointer.startsWith(`${p}/`))),
    );
    for (const f of fields) {
      const v = sizeValue(f);
      let store: PipelineStore | undefined;
      const options = await startOptions({}, (s) => {
        store = s;
        const layer: Record<string, unknown> = {};
        let l = setAt(layer, f.pointer, v);
        if (
          f.pointer === '/scales/cell_body_diameter_um' ||
          f.pointer === '/scales/footprint_spread'
        )
          l = setAt(setAt(l, '/optics/sensor_pixel_um', 2), '/optics/magnification', 1);
        // A Speed mode's own value is used in that mode (another mode only remembers it).
        const mode = { fps: 'fixed', curve: 'curve', auto_budget: 'auto' }[
          f.pointer.replace('/compute/speed/', '')
        ];
        if (mode && f.pointer.startsWith('/compute/speed/'))
          l = setAt(l, '/compute/speed/mode', mode);
        s.params.load({
          name: 'c.json',
          layer: l as ParamsLayer,
          unknown: [],
          ignored: {},
          kind: 'config',
        });
      });
      const run = runParams(
        resolveRunParams(options.paramsLayer ?? {}, { fps: 20, width: 600, height: 600 }),
      );
      const req = store!.runRequest()!;
      if (req.overridden[f.pointer]) {
        // Replaced: named in the sheet when the file loads, and in the record; not a source.
        const lookbackOff = run.params.lookback.enabled === false;
        expect(
          f.pointer in SET_AT_START ||
            Object.keys(NOT_APPLIED).some(
              (p) => f.pointer === p || f.pointer.startsWith(`${p}/`),
            ) ||
            (lookbackOff && LOOKBACK_OFF_SETS.includes(f.pointer)),
          f.pointer,
        ).toBe(true);
        expect(req.sources[f.pointer]).toBeUndefined();
      } else {
        expect(getAt(run.params, f.pointer), f.pointer).toEqual(v);
        expect(req.sources[f.pointer], f.pointer).toBe('file:c.json');
      }
      // The bound settings (e.g. Extract after Discover) are page-wide: back to the defaults.
      store!.params.clear();
    }
  });
});

describe('a footprint out of range refuses the start', () => {
  it('a cell body too large for the optics: the start refuses, and no run starts', async () => {
    const { store, startPipeline } = paramsStore();
    store.params.set('/optics/sensor_pixel_um', 1);
    store.params.set('/optics/magnification', 1);
    store.params.set('/scales/cell_body_diameter_um', 200);
    await store.start();
    expect(startPipeline).not.toHaveBeenCalled();
    expect(store.status()).toBe('error');
    expect(store.error()).toMatch(/footprint is/);
  });
});

describe('the run file goes to disk before the first frame', () => {
  const make = () => paramsStore();

  it('awaits the hook once the params are resolved, and pumps no frame until it is done', async () => {
    const { store, startPipeline, stepPipeline } = make();
    let release!: () => void;
    const seen: { params: boolean; steps: number; status: string }[] = [];
    store.setBeforeFrames(async () => {
      seen.push({
        params: store.runRequest() !== null,
        steps: stepPipeline.mock.calls.length,
        status: store.status(),
      });
      await new Promise<void>((r) => (release = r));
    });
    const started = store.start();
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(startPipeline).toHaveBeenCalledTimes(1);
    expect(seen[0]).toEqual({ params: true, steps: 0, status: 'starting' });
    expect(stepPipeline).not.toHaveBeenCalled();
    release();
    await started;
    expect(store.status()).toBe('running');
    await vi.waitFor(() => expect(stepPipeline).toHaveBeenCalled());
  });

  it('a failed hook stops the start: no frame is read', async () => {
    const { store, stepPipeline } = make();
    store.setBeforeFrames(async () => {
      throw new Error('the run folder could not be written');
    });
    await store.start();
    expect(store.status()).toBe('error');
    expect(store.error()).toContain('could not be written');
    expect(stepPipeline).not.toHaveBeenCalled();
    // Without a hook, frames start at once.
    store.setBeforeFrames(null);
    await store.start();
    expect(store.status()).toBe('running');
  });
});

describe('psfRecord', () => {
  it('names a preset, an override or the scaled V4 σ by the layer that set it', () => {
    const um = { px: 2.5, um: 2.5, source: 'um' as const };
    const ptr = '/scales/psf_sigma_um';
    expect(psfRecord(um, { [ptr]: 'preset:miniscope-v3' })).toEqual({
      ...um,
      source: 'preset',
      set_by: 'preset:miniscope-v3',
    });
    expect(psfRecord(um, { [ptr]: 'detected:miniscope-v3' }).source).toBe('preset');
    for (const tag of ['ui', 'file:a.json', 'project'])
      expect(psfRecord(um, { [ptr]: tag }).source).toBe('override');
    const px = { px: 1.5, um: null, source: 'px' as const };
    expect(psfRecord(px, { '/scales/psf_sigma_px': 'file:old.json' })).toEqual({
      ...px,
      source: 'override',
      set_by: 'file:old.json',
    });
    const scaled = { px: 1.5, um: 2.4, source: 'scaled' as const };
    expect(psfRecord(scaled, {})).toEqual({ ...scaled, source: 'scaled', set_by: null });
  });
});

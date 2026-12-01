/**
 * Stored cala params brought up to this build's layout version: the TS mirror of
 * `crates/cala/src/params/migrate.rs`, so the synchronous readers (config files, the project's
 * defaults) can migrate without the wasm module. A vitest checks each step against the wasm
 * `migrateParams`.
 */
import { CALA_PARAMS_VERSION } from './schema.ts';

type Params = Record<string, unknown>;

const isObject = (v: unknown): v is Params =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Version 2 split the physical cell diameter into the cell body and the footprint spread: a
 * version 1 `scales.expected_cell_diameter_um` (the footprint in µm) becomes
 * `scales.cell_body_diameter_um` with `scales.footprint_spread` 1, so it gives the same pixels.
 */
function v1ToV2(params: Params): Params {
  const scales = params.scales;
  if (scales === undefined) return params;
  if (!isObject(scales)) throw new Error('scales must be an object');
  if (!('expected_cell_diameter_um' in scales)) return params;
  const { expected_cell_diameter_um: um, ...rest } = scales;
  const next: Params =
    um === null ? rest : { ...rest, cell_body_diameter_um: um, footprint_spread: 1 };
  return { ...params, scales: next };
}

/** Version 3 made `seed.from` an object: a version 2 string named the past run (`{run}`). */
function v2ToV3(params: Params): Params {
  const seed = params.seed;
  if (seed === undefined) return params;
  if (!isObject(seed)) throw new Error('seed must be an object');
  if (typeof seed.from !== 'string') return params;
  return { ...params, seed: { ...seed, from: { run: seed.from } } };
}

/** Default cell body (µm) and footprint spread: `DEFAULT_CELL_BODY_UM`, `DEFAULT_FOOTPRINT_SPREAD`. */
const V3_DEFAULT_BODY_UM = 10;
const V3_DEFAULT_SPREAD = 1.6;

/**
 * Version 4 made the flattener σ and the background ring lengths in µm of their own:
 * `scales.flatten_sigma_per_d` becomes `scales.flatten_sigma_um` and `discover.ring.{inner,outer}_per_d`
 * become `{inner,outer}_um`, each the multiple × the layer's footprint diameter in µm (its cell body ×
 * footprint spread, the defaults where it sets neither; a pixel diameter is not a length).
 */
function v3ToV4(params: Params): Params {
  const scales = params.scales;
  if (scales !== undefined && !isObject(scales)) throw new Error('scales must be an object');
  const num = (key: string, dflt: number): number => {
    const x = scales?.[key];
    if (x === undefined || x === null) return dflt;
    if (typeof x !== 'number') throw new Error(`scales.${key} must be a number`);
    return x;
  };
  const dUm =
    num('cell_body_diameter_um', V3_DEFAULT_BODY_UM) * num('footprint_spread', V3_DEFAULT_SPREAD);
  const toUm = (x: unknown, key: string): number => {
    if (typeof x !== 'number') throw new Error(`${key} must be a number`);
    return x * dUm;
  };
  let next = params;
  if (scales !== undefined && 'flatten_sigma_per_d' in scales) {
    const { flatten_sigma_per_d: k, ...rest } = scales;
    next = {
      ...next,
      scales: { ...rest, flatten_sigma_um: toUm(k, 'scales.flatten_sigma_per_d') },
    };
  }
  const discover = params.discover;
  if (discover === undefined) return next;
  if (!isObject(discover)) throw new Error('discover must be an object');
  const ring = discover.ring;
  if (ring === undefined) return next;
  if (!isObject(ring)) throw new Error('discover.ring must be an object');
  const out: Params = {};
  for (const [key, value] of Object.entries(ring)) {
    const side = key === 'inner_per_d' ? 'inner' : key === 'outer_per_d' ? 'outer' : null;
    if (side === null) out[key] = value;
    else out[`${side}_um`] = toUm(value, `discover.ring.${key}`);
  }
  return { ...next, discover: { ...discover, ring: out } };
}

/** `max(1, round(s × 20))` frames, 0 stays 0: `resolve::frames(s, 20)`. */
const framesAt20 = (s: number): number => (s === 0 ? 0 : Math.max(1, Math.round(s * 20)));

/** The version 4 durations that version 5 counts in frames: block path, seconds key, frames key. */
const V4_FRAME_FIELDS: readonly (readonly [readonly string[], string, string])[] = [
  [['preprocess'], 'warmup_s', 'warmup_frames'],
  [['preprocess', 'background'], 'boxcar_s', 'boxcar_frames'],
  [['motion'], 'template_refresh_s', 'template_refresh_frames'],
  [['motion'], 'warmup_s', 'warmup_frames'],
  [['factors'], 'window_s', 'window_frames'],
];

/** `params` with the block at `path` replaced by `f` of a copy of it; unchanged when it is absent. */
function withBlock(
  params: Params,
  path: readonly string[],
  f: (b: Params, name: string) => Params,
): Params {
  const go = (obj: Params, i: number, parent: string): Params => {
    const key = path[i];
    const b = obj[key];
    if (b === undefined) return obj;
    const name = parent === '' ? key : `${parent}.${key}`;
    if (!isObject(b)) throw new Error(`${name} must be an object`);
    return { ...obj, [key]: i + 1 === path.length ? f({ ...b }, name) : go(b, i + 1, name) };
  };
  return go(params, 0, '');
}

/**
 * Version 5 counts sample counts, compute blocks and per-frame sensor effects in frames: the
 * calibration, the background boxcar, the motion template's refresh and warm-up and the factor
 * window. Every other duration stays in seconds and converts at the recording's frame rate.
 * Version 4 converted all of them at a fixed 20 fps whatever the recording's rate, so
 * `max(1, round(s × 20))` frames is what a version 4 run used for these.
 */
function v4ToV5(params: Params): Params {
  let out = params;
  for (const [path, old, now] of V4_FRAME_FIELDS)
    out = withBlock(out, path, (b, name) => {
      if (!(old in b)) return b;
      const s = b[old];
      delete b[old];
      if (s === null) return b;
      if (typeof s !== 'number') throw new Error(`${name}.${old} must be a number`);
      b[now] = framesAt20(s);
      return b;
    });
  return out;
}

/** µm per frame pixel of the microscope version 5 assumed without optics (Miniscope V4, 4.8 µm ÷ 3). */
const V5_ASSUMED_UM_PER_PX = 4.8 / 3;

/** The version 5 motion searches that version 6 gives in µm: block path, px key, µm key. */
const V5_PX_FIELDS: readonly (readonly [readonly string[], string, string])[] = [
  [['motion'], 'max_shift_px', 'max_shift_um'],
  [['motion', 'nonrigid'], 'max_patch_shift_px', 'max_patch_shift_um'],
];

/** µm per frame pixel of a version 5 layer: its own optics when it sets both the sensor pixel and the magnification, else the assumed V4's. */
function v5LayerUmPerPx(params: Params): number {
  const optics = params.optics;
  if (optics === undefined) return V5_ASSUMED_UM_PER_PX;
  if (!isObject(optics)) throw new Error('optics must be an object');
  const num = (key: string): number | null => {
    const x = optics[key];
    if (x === undefined || x === null) return null;
    if (typeof x !== 'number') throw new Error(`optics.${key} must be a number`);
    return x;
  };
  const pixel = num('sensor_pixel_um');
  const mag = num('magnification');
  const binning = num('binning');
  if (pixel === null || mag === null) return V5_ASSUMED_UM_PER_PX;
  return (pixel * (binning ?? 1)) / mag;
}

/**
 * Version 6 gives the motion searches at the sample: `motion.max_shift_px` becomes
 * `motion.max_shift_um` and `motion.nonrigid.max_patch_shift_px` becomes `max_patch_shift_um`, each
 * the px × the layer's µm per pixel (snapped to 1e-6 µm): its sensor pixel × binning (1 when unset)
 * ÷ magnification when it sets both of those, else the Miniscope V4's 1.6 that version 5 assumed.
 * A binning that followed the frame width, or optics set in another layer, are not seen.
 */
function v5ToV6(params: Params): Params {
  const umPerPx = v5LayerUmPerPx(params);
  let out = params;
  for (const [path, old, now] of V5_PX_FIELDS)
    out = withBlock(out, path, (b, name) => {
      if (!(old in b)) return b;
      const px = b[old];
      delete b[old];
      if (px === null) return b;
      if (typeof px !== 'number') throw new Error(`${name}.${old} must be a number`);
      b[now] = Math.round(px * umPerPx * 1e6) / 1e6;
      return b;
    });
  return out;
}

/** Steps by the version they read. */
const STEPS: Record<number, (p: Params) => Params> = {
  1: v1ToV2,
  2: v2ToV3,
  3: v3ToV4,
  4: v4ToV5,
  5: v5ToV6,
};

/** `params`, stored at layout version `from`, at this build's version; throws when it cannot. */
export function migrateParams(params: unknown, from: number): Params {
  if (!isObject(params)) throw new Error('params must be an object');
  if (from > CALA_PARAMS_VERSION)
    throw new Error(
      `params version ${from} is newer than this build's ${CALA_PARAMS_VERSION}; not read`,
    );
  let p = params;
  for (let v = from; v < CALA_PARAMS_VERSION; v++) {
    const step = STEPS[v];
    if (!step) throw new Error(`no migration from params version ${v}`);
    p = step(p);
  }
  return p;
}

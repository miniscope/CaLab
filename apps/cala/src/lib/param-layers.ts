/**
 * The params a user asks for before a run: a microscope preset and a loaded config file under
 * the edits made on the setup page, with the source of each value. The request persists across recordings and is
 * the base layer of every Discover start (single, multi-session and live).
 *
 * Some fields have a setting elsewhere in the app that the run reads directly (look-back, the
 * Final settle level, Find new cells, Extract after Discover). For those, the form and a loaded
 * file write through to that setting (`Bindings`), so there is one value, and the layers only keep
 * where it came from.
 *
 * The footprint diameter (`diameterPlan`, the mirror of `cell_diameter` in
 * `crates/cala/src/params/resolve.rs`): `scales.cell_diameter_px` when set; else the cell body
 * diameter × the footprint spread through the optics when they are known; else the same through
 * the assumed microscope (Miniscope V4 at full frame, `assumedPreset`).
 *
 * A microscope preset (`params/presets.ts`) is a layer of its own, tagged `preset:<id>`, between
 * the project's layers and a loaded file. The last action wins: picking a preset drops the file's
 * values and the edits of the fields it sets; a file loaded after it, or an edit, wins over it.
 *
 * The microscope the open recording names (`scope-detect.ts`) is the lowest layer, tagged
 * `detected:<id>`: its preset's values at binning 1, used only while no other layer sets an
 * optics field. It
 * belongs to the recording, not to the request: it is never saved (Save config, project
 * defaults) and is replaced whenever a recording opens or a session starts.
 */
import { createSignal } from 'solid-js';
import {
  deleteAt,
  getAt,
  layerEntries,
  mergeLayer,
  setAt,
  type ParamIssue,
  type UnknownParam,
} from '@calab/core';
import type { CalaParams } from '../params/cala-params.d.ts';
import { schemaDefaults } from '../params/schema.ts';
import { PARAMS_SCHEMA, configText, type LoadedConfig, type RequestSource } from './config-file.ts';
import { spatialBinningOf, type ParamsLayer } from './run-params.ts';
import {
  assumedPreset,
  assumedPsfSigmaUm,
  assumedUmPerPx,
  type ScopePreset,
} from '../params/presets.ts';
import type { ScopeDetection } from './scope-detect.ts';

/** A setting the app keeps elsewhere, read and written through for one params field. */
export interface BoundSetting {
  get(): unknown;
  set(value: unknown): void;
  /**
   * A setting with a default of its own in place of the schema's (the Look-back level's, by
   * source kind). It holds a value only when one is set (`set`, from a layer or elsewhere in the
   * app); unset, `get` gives `default()`, the field reads as a default, and no save writes it.
   * Wherever nothing sets the field any more, the layers call `unset` (not `set` of the schema's
   * default).
   */
  own?: {
    default(): unknown;
    isSet(): boolean;
    unset(): void;
  };
}

/** JSON pointer → the app setting that holds that field. */
export type Bindings = Record<string, BoundSetting>;

/** How `createParamLayers` treats its bound settings. */
export interface ParamLayersOptions {
  /**
   * Blocks of bound fields that act as one setting (pointer prefixes ending in `/`, e.g. the
   * Speed block). A loaded file that sets any field of a block sets the block's other bound
   * fields to their fallback (the project's value, else the default), as a file's missing keys
   * take their defaults; a file that sets none leaves the block as it is.
   */
  groups?: readonly string[];
}

/** Where a value comes from, as the form shows it. */
export type ParamSource = 'default' | RequestSource;

const OPTICS = '/optics/';

/** The tag of a layer under the sheet's: the project's defaults, the plan step, the stream. */
export type BaseTag = 'project' | 'step' | 'stream';

/**
 * A layer under the loaded file and the sheet's edits (`apps/cala/docs/projects.md`, "Settings layers"): the project file's
 * `defaults`, the plan step's `params`, or the stream's `overrides`. Lowest first.
 */
export interface BaseLayer {
  tag: BaseTag;
  layer: ParamsLayer;
}

const BODY_UM = '/scales/cell_body_diameter_um';

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** `BINNING_RATIO_TOLERANCE` in `crates/cala/src/params/mod.rs`: 3 %. */
const BINNING_RATIO_TOLERANCE = 0.03;

/**
 * The binning a frame `frameWidth` px wide of a sensor `sensorWidth` px wide shows: `n` when the
 * width ratio is within 3 % of a whole number `n` ≥ 2; null otherwise (a full frame, a crop, a
 * frame wider than the sensor) and for an unknown (0) width. `derived_binning` in
 * `crates/cala/src/params/resolve.rs`, the same rule.
 */
export function binnedFraction(sensorWidth: number, frameWidth: number): number | null {
  if (!(frameWidth > 0)) return null;
  const ratio = sensorWidth / frameWidth;
  const n = Math.round(ratio);
  return n >= 2 && Math.abs(ratio / n - 1) <= BINNING_RATIO_TOLERANCE ? n : null;
}

/**
 * The binning in force: `optics.binning` when given, else `binnedFraction` of the sensor width
 * when that is known, else 1. `derived`: it was not given.
 */
function binningOf(
  optics: CalaParams['optics'],
  frameWidth: number,
): { value: number; derived: boolean } {
  if (optics.binning != null) return { value: optics.binning, derived: false };
  const w = optics.sensor_width_px;
  return { value: (w != null ? binnedFraction(w, frameWidth) : null) ?? 1, derived: true };
}

/**
 * µm per pixel at the sample of a recording saved `frameWidth` px wide, its pixels binned `k` × `k`
 * by cala (`input.spatial_binning`; 1: the recording's own pixel): `sensor_pixel_um × binning × k
 * ÷ magnification`, null when the sensor pixel size or the magnification is unknown. Binning, when
 * not given, is `binnedFraction` of the sensor width when that is known, else 1. The same
 * expression as `optics_um_per_px` in `crates/cala/src/params/resolve.rs` (a vitest checks the two
 * agree).
 */
export function umPerPx(optics: CalaParams['optics'], frameWidth: number, k = 1): number | null {
  const { sensor_pixel_um: pixel, magnification: mag } = optics;
  if (pixel == null || mag == null) return null;
  return (pixel * (binningOf(optics, frameWidth).value * k)) / mag;
}

/**
 * The size of one frame pixel at the sample and where it came from: the one place a physical
 * length becomes pixels (`PixelScale` in `crates/cala/src/params/resolve.rs`). `assumed`: the
 * optics are not known (no sensor pixel size or magnification), the assumed microscope's are used
 * at binning 1.
 */
export interface PixelScale {
  umPerPx: number;
  assumed: boolean;
}

/**
 * The pixel scale of a recording saved `frameWidth` px wide (0: unknown) with its pixels binned
 * `k` × `k` (`input.spatial_binning`), as `pixel_scale` in Rust.
 */
export function pixelScale(optics: CalaParams['optics'], frameWidth: number, k = 1): PixelScale {
  const per = umPerPx(optics, frameWidth, k);
  return per === null
    ? { umPerPx: assumedUmPerPx(k), assumed: true }
    : { umPerPx: per, assumed: false };
}

/** `px` pixels of the recording as saved at spatial binning `k`, rounded up (`recorded_px` in Rust). */
function recordedPx(px: number, k: number): number {
  return Math.ceil(px / k);
}

/** `um` at the sample in frame pixels, snapped to a 1e-6 px grid as `PixelScale::px` does. */
export function umToPx(um: number, scale: PixelScale): number {
  return Math.round((um / scale.umPerPx) * 1e6) / 1e6;
}

/** How a frame's width relates to the sensor's (`DiameterPlan.frameFit`). */
export type FrameFit = 'binned' | 'cropped' | 'unsure';

/** How the run's footprint diameter in pixels is found from a requested layer. */
export interface DiameterPlan {
  /**
   * `px`: `scales.cell_diameter_px`, set; `optics`: the cell body × the spread through the
   * optics; `assumed`: the same through the assumed microscope (`assumedPreset`), the optics
   * being unknown.
   */
  source: 'px' | 'optics' | 'assumed';
  /** The footprint diameter, px. */
  px: number;
  /** µm per frame pixel: the optics', or the assumed microscope's (`assumed`); null for a pixel diameter without optics. */
  umPerPx: number | null;
  /** The footprint diameter at the sample, µm (null when `umPerPx` is). */
  um: number | null;
  /** Some optics are set but not the sensor pixel size and the magnification both: they are not used. */
  partialOptics: boolean;
  /** The binning follows the frame width, which is not known yet. */
  binningPending: boolean;
  /**
   * How the binning in force was taken from the frame width, for a note beside the µm per pixel
   * (null: the optics are not known, the binning is given, or the frame width or the sensor width
   * is not known).
   */
  binningNote: string | null;
  /**
   * The frame against the known sensor width, as `binningNote` says (null when it has no note):
   * `binned` (binning taken from the width), `cropped` (binning 1, the frame narrower than the
   * sensor) or `unsure` (binning 1 given on a frame that is a whole fraction of the sensor).
   */
  frameFit: FrameFit | null;
  /**
   * The optics are assumed and the frame width does not fit the assumed microscope's sensor: the
   * frame looks binned, or is wider than the sensor (null: it fits, or the width is not known).
   */
  sensorMismatch: string | null;
  /** The footprint is out of the engine's range (empty: fine). */
  issues: ParamIssue[];
  /** `input.spatial_binning` in force: `px`, `umPerPx` and `um` are of the binned pixel. */
  spatialBinning: number;
}

/** A refusal of binned scales named after the binning when the unbinned ones pass (as `resolve`). */
function binningIssue(issue: ParamIssue, k: number, unbinned: () => boolean): ParamIssue {
  if (k === 1 || !unbinned()) return issue;
  return {
    pointer: SPATIAL_BINNING,
    message: `${k} × ${k} spatial binning is too coarse for this recording: ${issue.message.charAt(0).toLowerCase()}${issue.message.slice(1)}`,
  };
}

/**
 * The clause a too-small footprint from optics gets when the sensor was binned or subsampled at
 * acquisition (`check_footprint` in `crates/cala/src/params/resolve.rs`, the same text); empty
 * otherwise.
 */
function binningCause(
  optics: CalaParams['optics'],
  frameWidth: number,
  tooSmall: boolean,
  umPerPx: number,
): string {
  const b = binningOf(optics, frameWidth).value;
  return tooSmall && b > 1
    ? ` (sensor binning ${b} makes a pixel ${umPerPx.toFixed(3)} µm: too coarse for cells of this size)`
    : '';
}

/**
 * The footprint diameter a requested layer gives on a recording saved `frameWidth` px wide (0:
 * unknown), after its `input.spatial_binning`.
 */
export function diameterPlan(requested: ParamsLayer, frameWidth: number): DiameterPlan {
  const p = mergeLayer(
    schemaDefaults() as unknown as Record<string, unknown>,
    requested,
  ) as unknown as CalaParams;
  const k = spatialBinningOf(p);
  const per = umPerPx(p.optics, frameWidth, k);
  const binningPending =
    per !== null &&
    p.optics.binning == null &&
    p.optics.sensor_width_px != null &&
    !(frameWidth > 0);
  const o = p.optics;
  const partialOptics =
    per === null &&
    (o.sensor_pixel_um != null ||
      o.magnification != null ||
      o.binning != null ||
      o.sensor_width_px != null);
  const fit = per !== null ? frameVsSensor(o, frameWidth) : null;
  const notes = {
    binningNote: fit?.note ?? null,
    frameFit: fit?.fit ?? null,
    sensorMismatch: per === null ? sensorMismatch(frameWidth) : null,
  };
  const issues: ParamIssue[] = [];
  const f = PARAMS_SCHEMA.$defs?.Scales?.properties?.cell_diameter_px;
  const min = f?.minimum ?? 0;
  const max = f?.maximum ?? Infinity;
  const inRange = (v: number) => v >= min && v <= max;
  const set = p.scales.cell_diameter_px;
  if (set != null) {
    const px = set / k;
    if (!inRange(px))
      issues.push(
        binningIssue(
          {
            pointer: '/scales/cell_diameter_px',
            message: `The footprint is ${px.toFixed(1)} px; it must be ${min}–${max} px.`,
          },
          k,
          () => inRange(set),
        ),
      );
    return {
      source: 'px',
      px,
      umPerPx: per,
      um: per !== null ? px * per : null,
      binningPending,
      ...notes,
      partialOptics,
      issues,
      spatialBinning: k,
    };
  }
  const scale = pixelScale(p.optics, frameWidth, k);
  const um = p.scales.cell_body_diameter_um * p.scales.footprint_spread;
  const px = umToPx(um, scale);
  if (!inRange(px)) {
    issues.push(
      binningIssue(
        {
          pointer: BODY_UM,
          message: `The footprint is ${px.toFixed(1)} px; it must be ${min}–${max} px${binningCause(p.optics, frameWidth, px < min, scale.umPerPx)}.`,
        },
        k,
        () => inRange(umToPx(um, pixelScale(p.optics, frameWidth))),
      ),
    );
  }
  return {
    source: scale.assumed ? 'assumed' : 'optics',
    px,
    umPerPx: scale.umPerPx,
    um,
    binningPending,
    ...notes,
    partialOptics,
    issues,
    spatialBinning: k,
  };
}

/**
 * `DiameterPlan.binningNote` and `frameFit` of known optics on frames `frameWidth` px wide. Binning
 * 1 given (a detected microscope gives it) on a frame that is a whole fraction of the sensor gets
 * a note too: the frame may be binned or subsampled at acquisition, which the width alone cannot
 * tell from a crop.
 */
function frameVsSensor(
  optics: CalaParams['optics'],
  frameWidth: number,
): { note: string; fit: FrameFit } | null {
  const sensor = optics.sensor_width_px;
  if (sensor == null || !(frameWidth > 0) || frameWidth === sensor) return null;
  if (optics.binning === 1) {
    const n = binnedFraction(sensor, frameWidth);
    return n === null
      ? null
      : {
          note: `binning 1: the ${frameWidth} px frame is 1/${n} of the ${sensor} px sensor, taken as a crop; set Sensor binning to ${n} if the sensor was binned or subsampled`,
          fit: 'unsure',
        };
  }
  if (optics.binning != null) return null;
  const b = binningOf(optics, frameWidth).value;
  return b > 1
    ? {
        note: `binning ${b}: the ${frameWidth} px frame is 1/${b} of the ${sensor} px sensor`,
        fit: 'binned',
      }
    : {
        note: `binning 1: the ${frameWidth} px frame is taken as a crop of the ${sensor} px sensor`,
        fit: 'cropped',
      };
}

/** `DiameterPlan.sensorMismatch` on frames `frameWidth` px wide. */
function sensorMismatch(frameWidth: number): string | null {
  const preset = assumedPreset();
  const sensor = preset.layer.optics?.sensor_width_px;
  if (typeof sensor !== 'number' || !(frameWidth > 0)) return null;
  const binned = binnedFraction(sensor, frameWidth);
  if (binned === null && frameWidth <= sensor * (1 + BINNING_RATIO_TOLERANCE)) return null;
  const how = binned !== null ? `is 1/${binned} of` : 'is wider than';
  return `The ${frameWidth} px frame ${how} the assumed ${preset.label}'s ${sensor} px sensor width, so the µm per pixel may be wrong: pick the microscope.`;
}

const RING_OUTER = '/discover/ring/outer_um';
const PSF_UM = '/scales/psf_sigma_um';
const SPATIAL_BINNING = '/input/spatial_binning';

/**
 * The first request the run cannot start with other than a footprint out of range (`null`:
 * none), on frames `frameWidth` px wide (0: unknown): optics with a sensor pixel size or a
 * magnification but not both, which the run ignores; a point-spread σ in µm that comes to a
 * pixel σ out of range (`psf_sigma` in `crates/cala/src/params/resolve.rs`); a background ring
 * whose outer radius does not exceed its inner one, or that the tile margin does not cover
 * (`ring_and_margin` there, same arithmetic).
 */
export function layerIssue(requested: ParamsLayer, frameWidth: number): ParamIssue | null {
  const d = diameterPlan(requested, frameWidth);
  if (d.partialOptics && d.source !== 'px')
    return {
      pointer: `${OPTICS}magnification`,
      message:
        'The optics need both the sensor pixel size and the magnification: set both, or clear them to use the assumed microscope.',
    };
  if (d.issues.length > 0) return null;
  const p = mergeLayer(
    schemaDefaults() as unknown as Record<string, unknown>,
    requested,
  ) as unknown as CalaParams;
  const k = spatialBinningOf(p);
  const issue = binnedLayerIssue(p, frameWidth, k);
  return issue && binningIssue(issue, k, () => binnedLayerIssue(p, frameWidth, 1) === null);
}

/** `layerIssue`'s checks past the footprint, at spatial binning `k`. */
function binnedLayerIssue(p: CalaParams, frameWidth: number, k: number): ParamIssue | null {
  const scale = pixelScale(p.optics, frameWidth, k);
  const f = PARAMS_SCHEMA.$defs?.Scales?.properties?.psf_sigma_px;
  const min = f?.minimum ?? 0;
  const max = f?.maximum ?? Infinity;
  if (p.scales.psf_sigma_px == null) {
    const psf = umToPx(p.scales.psf_sigma_um ?? assumedPsfSigmaUm(), scale);
    if (psf < min || psf > max)
      return {
        pointer: PSF_UM,
        message: `The point-spread σ is ${psf.toFixed(2)} px at ${scale.umPerPx.toFixed(3)} µm per pixel; it must be ${min}–${max} px.`,
      };
  } else if (p.scales.psf_sigma_px / k < min) {
    return {
      pointer: '/scales/psf_sigma_px',
      message: `The point-spread σ is ${(p.scales.psf_sigma_px / k).toFixed(2)} px; it must be ${min}–${max} px.`,
    };
  }
  const dis = p.discover;
  if (dis.background !== 'ring') return null;
  const inner = umToPx(dis.ring.inner_um, scale);
  const outer = umToPx(dis.ring.outer_um, scale);
  if (!(outer > inner))
    return {
      pointer: RING_OUTER,
      message: `The background ring's outer radius (${outer.toFixed(1)} px) must exceed its inner radius (${inner.toFixed(1)} px).`,
    };
  const margin =
    dis.margin_px != null
      ? recordedPx(dis.margin_px, k)
      : Math.max(recordedPx(24, k), Math.ceil(Math.round(1.2 * outer * 1e6) / 1e6));
  if (margin < Math.ceil(outer))
    return {
      pointer: dis.margin_px != null ? '/discover/margin_px' : RING_OUTER,
      message: `The tile margin (${margin} px) must cover the background ring's outer radius (${outer.toFixed(1)} px).`,
    };
  return null;
}

/** The label of the microscope assumed when nothing names one. */
export function assumedScopeLabel(): string {
  return assumedPreset().label;
}

/**
 * The sheet's params: the project's layers (`setBase`), a loaded file over them, the edits over
 * that, and where each value comes from.
 *
 * Edit-wins rule: a value that arrives from the project's layers (`setBase`), the detected
 * microscope (`setDetected`) or a preset may only update a field the user has not touched; an
 * edit (`set`) stays whatever arrives later. The same rule holds for the text of a field being
 * typed (`ParamForm`).
 */
export function createParamLayers(bindings: Bindings = {}, opts: ParamLayersOptions = {}) {
  const [file, setFile] = createSignal<LoadedConfig | null>(null);
  const [ui, setUi] = createSignal<ParamsLayer>({});
  const [base, setBaseSig] = createSignal<readonly BaseLayer[]>([]);
  const [preset, setPresetSig] = createSignal<ScopePreset | null>(null);
  const [detected, setDetectedSig] = createSignal<ScopeDetection | null>(null);
  const defaults = schemaDefaults();
  const defaultAt = (ptr: string): unknown => getAt(defaults, ptr);

  /** The value of the highest base layer that sets `ptr` (null: none does). */
  const baseAt = (
    ptr: string,
    layers: readonly BaseLayer[] = base(),
  ): { value: unknown; tag: BaseTag } | null => {
    for (let i = layers.length - 1; i >= 0; i--) {
      const v = getAt(layers[i].layer, ptr);
      if (v !== undefined) return { value: v, tag: layers[i].tag };
    }
    return null;
  };
  /** What a field falls back to without a file or an edit: its base value, else its default. */
  const fallback = (ptr: string, layers: readonly BaseLayer[] = base()): unknown => {
    const b = baseAt(ptr, layers);
    return b ? b.value : defaultAt(ptr);
  };
  /** A bound setting back to its fallback: its base value, else its default (unset, for `own`). */
  const follow = (ptr: string, b: BoundSetting, layers: readonly BaseLayer[] = base()): void => {
    const v = baseAt(ptr, layers);
    if (v) b.set(v.value);
    else if (b.own) b.own.unset();
    else b.set(defaultAt(ptr));
  };
  /** A field's default: a bound setting's own (`BoundSetting.own`), else the schema's. */
  const defaultOf = (ptr: string): unknown => {
    const own = bindings[ptr]?.own;
    return own ? own.default() : defaultAt(ptr);
  };
  /** The file's or the edits' value at `ptr` (undefined: neither sets it). */
  const edited = (ptr: string): unknown => {
    const u = getAt(ui(), ptr);
    if (u !== undefined) return u;
    const f = file();
    return f ? getAt(f.layer, ptr) : undefined;
  };

  /** The layered value and its tag (null: no layer sets it). */
  const layered = (ptr: string): { value: unknown; tag: RequestSource } | null => {
    const u = getAt(ui(), ptr);
    if (u !== undefined) return { value: u, tag: 'ui' };
    const f = file();
    const fv = f ? getAt(f.layer, ptr) : undefined;
    if (f && fv !== undefined) return { value: fv, tag: `file:${f.name}` };
    const pr = preset();
    const pv = pr ? getAt(pr.layer, ptr) : undefined;
    if (pr && pv !== undefined) return { value: pv, tag: `preset:${pr.id}` };
    const b = baseAt(ptr);
    if (b) return b;
    const d = detectedInForce();
    const dv = d ? getAt(d.layer, ptr) : undefined;
    if (d && dv !== undefined) return { value: dv, tag: `detected:${d.preset.id}` };
    return null;
  };

  /** Every value asked for above the detected microscope (project layers, preset, file, edits). */
  function own(): Record<string, unknown> {
    let out: Record<string, unknown> = {};
    for (const l of base()) out = mergeLayer(out, l.layer as Record<string, unknown>);
    out = mergeLayer(out, (preset()?.layer ?? {}) as Record<string, unknown>);
    out = mergeLayer(out, (file()?.layer ?? {}) as Record<string, unknown>);
    out = mergeLayer(out, ui() as Record<string, unknown>);
    return out;
  }

  /** The detected microscope, while no other layer sets an optics field (null: not in force). */
  function detectedInForce(): ScopeDetection | null {
    const d = detected();
    if (!d) return null;
    for (const ptr of layerEntries(PARAMS_SCHEMA, own() as ParamsLayer).keys()) {
      if (ptr.startsWith(OPTICS)) return null;
    }
    return d;
  }

  function value(ptr: string): unknown {
    const b = bindings[ptr];
    if (b) return b.get();
    const l = layered(ptr);
    return l ? l.value : defaultAt(ptr);
  }

  function source(ptr: string): ParamSource {
    const b = bindings[ptr];
    const l = layered(ptr);
    if (b) {
      const v = b.get();
      if (l && same(l.value, v)) return l.tag;
      if (b.own) return b.own.isSet() ? 'ui' : 'default';
      return same(v, defaultAt(ptr)) ? 'default' : 'ui';
    }
    return l ? l.tag : 'default';
  }

  function set(ptr: string, v: unknown): void {
    setUi((u) => setAt(u as Record<string, unknown>, ptr, v) as ParamsLayer);
    bindings[ptr]?.set(v);
  }

  /**
   * Back to the default: the edit and the file's value go. When the preset or a project layer
   * sets the field to something else, the default is set here, over it (an explicit pin).
   */
  function reset(ptr: string): void {
    setUi((u) => deleteAt(u as Record<string, unknown>, ptr) as ParamsLayer);
    const f = file();
    if (f && getAt(f.layer, ptr) !== undefined) {
      setFile({ ...f, layer: deleteAt(f.layer as Record<string, unknown>, ptr) as ParamsLayer });
    }
    const pr = preset();
    const pv = pr ? getAt(pr.layer, ptr) : undefined;
    const d = detectedInForce();
    const dv = d ? getAt(d.layer, ptr) : undefined;
    const b =
      pv !== undefined ? { value: pv } : (baseAt(ptr) ?? (dv !== undefined ? { value: dv } : null));
    if (b && !same(b.value, defaultOf(ptr))) {
      set(ptr, defaultOf(ptr));
      return;
    }
    const bound = bindings[ptr];
    if (bound) follow(ptr, bound);
  }

  /** Use a loaded file: its values replace earlier edits of the same fields. */
  function load(cfg: LoadedConfig): void {
    // The outgoing file's bound settings that neither the new file nor an edit sets go back to
    // their defaults, like its other values.
    const prev = file();
    if (prev) {
      for (const ptr of layerEntries(PARAMS_SCHEMA, prev.layer).keys()) {
        if (bindings[ptr] && getAt(cfg.layer, ptr) === undefined && getAt(ui(), ptr) === undefined)
          follow(ptr, bindings[ptr]);
      }
    }
    const set = [...layerEntries(PARAMS_SCHEMA, cfg.layer).keys()];
    for (const g of opts.groups ?? []) {
      if (!set.some((ptr) => ptr.startsWith(g))) continue;
      for (const [ptr, b] of Object.entries(bindings)) {
        if (
          ptr.startsWith(g) &&
          getAt(cfg.layer, ptr) === undefined &&
          getAt(ui(), ptr) === undefined
        )
          follow(ptr, b);
      }
    }
    let u = ui() as Record<string, unknown>;
    for (const [ptr, v] of layerEntries(PARAMS_SCHEMA, cfg.layer)) {
      u = deleteAt(u, ptr);
      bindings[ptr]?.set(v);
    }
    setUi(u as ParamsLayer);
    setFile(cfg);
  }

  /**
   * Use a microscope preset (null: none). Its values replace the loaded file's and the edits of
   * the same fields: the last action wins.
   */
  function pickPreset(next: ScopePreset | null): void {
    if (next) {
      let u = ui() as Record<string, unknown>;
      const f = file();
      let fl = (f?.layer ?? {}) as Record<string, unknown>;
      for (const [ptr, v] of layerEntries(PARAMS_SCHEMA, next.layer)) {
        u = deleteAt(u, ptr);
        fl = deleteAt(fl, ptr);
        bindings[ptr]?.set(v);
      }
      setUi(u as ParamsLayer);
      if (f) setFile({ ...f, layer: fl as ParamsLayer });
    }
    setPresetSig(next);
  }

  /** Back to the project's values (the defaults when it sets none): no preset, file or edits. */
  function clear(): void {
    setPresetSig(null);
    setFile(null);
    setUi({});
    for (const [ptr, b] of Object.entries(bindings)) follow(ptr, b);
  }

  /**
   * Use the project's layers for the run that starts next (empty: none). A bound setting that
   * no file or edit sets follows them, unless it was changed elsewhere in the app since.
   */
  function setBase(layers: readonly BaseLayer[]): void {
    const before = base();
    for (const [ptr, b] of Object.entries(bindings)) {
      if (edited(ptr) !== undefined) continue;
      if (b.own) {
        // An own-default setting follows whether a layer sets it, not only the value.
        const was = baseAt(ptr, before);
        const now = baseAt(ptr, layers);
        const changed = was ? !now || !same(was.value, now.value) : now !== null;
        const atWas = was ? b.own.isSet() && same(b.get(), was.value) : !b.own.isSet();
        if (changed && atWas) follow(ptr, b, layers);
        continue;
      }
      const was = fallback(ptr, before);
      const now = fallback(ptr, layers);
      // Unchanged layers leave the setting alone (a remembered value it does not show stays).
      if (!same(was, now) && same(b.get(), was)) b.set(now);
    }
    setBaseSig(layers);
  }

  /**
   * The preset's, the file's and the edits' values (with the bound settings changed from the
   * project's values), for Save as project defaults.
   */
  function edits(): ParamsLayer {
    let out: Record<string, unknown> = {};
    for (const [ptr, v] of layerEntries(PARAMS_SCHEMA, requested())) {
      const s = source(ptr);
      if (s === 'ui' || s.startsWith('file:') || s.startsWith('preset:')) out = setAt(out, ptr, v);
    }
    return out as ParamsLayer;
  }

  /**
   * Forget the preset, the file and the edits, keeping every bound setting as it is: called after
   * they were saved into a project layer, which now gives the same values.
   */
  function dropEdits(): void {
    setPresetSig(null);
    setFile(null);
    setUi({});
  }

  /**
   * Every value asked for (the detected microscope, project layers, preset, file, then edits),
   * with the bound settings that differ from default. `withDetected: false` leaves the detected
   * microscope out (what Save config writes).
   */
  function requested(withDetected = true): ParamsLayer {
    const d = withDetected ? detectedInForce() : null;
    let out = mergeLayer((d?.layer ?? {}) as Record<string, unknown>, own());
    for (const [ptr, b] of Object.entries(bindings)) {
      out = source(ptr) === 'default' ? deleteAt(out, ptr) : setAt(out, ptr, b.get());
    }
    return out as ParamsLayer;
  }

  /** JSON pointer → source of every value in `requested` (`withDetected` as there). */
  function sources(withDetected = true): Record<string, RequestSource> {
    const out: Record<string, RequestSource> = {};
    for (const ptr of layerEntries(PARAMS_SCHEMA, requested(withDetected)).keys()) {
      const s = source(ptr);
      if (s !== 'default') out[ptr] = s;
    }
    return out;
  }

  /**
   * The requested values that `sent` (the layer a start sends) does not carry: the app's own
   * settings set those fields at each start. Pointer → the value asked for and the value used.
   */
  function overridden(sent: ParamsLayer): Record<string, { asked: unknown; used: unknown }> {
    const out: Record<string, { asked: unknown; used: unknown }> = {};
    for (const [ptr, asked] of layerEntries(PARAMS_SCHEMA, requested())) {
      const used = getAt(sent, ptr);
      if (!same(asked, used))
        out[ptr] = { asked, used: used === undefined ? defaultAt(ptr) : used };
    }
    return out;
  }

  return {
    file,
    /** The microscope preset in use (null: none). */
    preset,
    pickPreset,
    /** The microscope the open recording names (null: none, or no recording). */
    detected,
    /** The detected microscope while it is in force: no other layer sets an optics field. */
    detectedInForce,
    /** Set the microscope the recording names (each open and each session start). */
    setDetected: (d: ScopeDetection | null) => setDetectedSig(d),
    /** The project's layers in force (lowest first). */
    base,
    setBase,
    edits,
    dropEdits,
    value,
    overridden,
    source,
    set,
    reset,
    load,
    clear,
    requested,
    sources,
    /** The footprint diameter the request gives on frames `frameWidth` px wide. */
    diameter: (frameWidth: number) => diameterPlan(requested(), frameWidth),
    /** What else holds the run on frames `frameWidth` px wide (`layerIssue`). */
    layerIssue: (frameWidth: number) => layerIssue(requested(), frameWidth),
    /** Keys of the loaded file that are not params fields. */
    unknown: (): UnknownParam[] => file()?.unknown ?? [],
    /** The config file text of the request (Save config). */
    saveText: (note?: string) =>
      configText(requested(false), sources(false), {
        ...(note ? { note } : {}),
        ...(file()?.ignored ? { ignored: file()!.ignored } : {}),
      }),
  };
}

/** The sheet's params store. */
export type ParamLayers = ReturnType<typeof createParamLayers>;

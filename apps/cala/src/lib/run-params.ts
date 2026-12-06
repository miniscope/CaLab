/**
 * A run's params (`CalaParams`, `src/params`): the one place the app turns its settings into a
 * params layer, and the resolved params every worker builds its engine objects from.
 *
 * The frame worker resolves the layer once per run against the recording (`resolveRunParams`,
 * in `FrontStage`); the resolved JSON (`ResolvedParams.toJson`, `crates/cala/src/params/js.rs`)
 * then travels in every worker's init message, and each worker rebuilds its wasm handle from it
 * (`params-handle.ts`). TS code reads engine values from its `engine` view, never from copies.
 */
import type {
  CalaParams,
  ClusterUpdate,
  FinalSettleLevel,
  Flicker,
  SettleEngine,
  VisitMode,
} from '../params/cala-params.d.ts';
import { schemaDefaults } from '../params/schema.ts';
import { deleteAt } from '@calab/core';

/** Any subset of `T`'s keys, at any depth. */
export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object | null ? DeepPartial<T[K]> | null : T[K];
};

/** `settle.background.cap`'s choices. */
export type BackgroundCap = CalaParams['settle']['background']['cap'];

/** True for a value `settle.background.cap` takes. */
export function isBackgroundCap(v: number): v is BackgroundCap {
  return v === 0 || v === 0.5 || v === 1 || v === 2;
}

/** A partial params object: the keys it leaves out keep their default. */
export type ParamsLayer = DeepPartial<CalaParams>;

/**
 * Params fields the app does not apply, pointer → why. A Discover start sends their defaults
 * whatever a layer asks (`runParamsLayer`), so a run's params never name a value that did not
 * run; a loaded file's value for one is named in the sheet as not used, and the run record lists
 * it under `overridden`.
 */
export const NOT_APPLIED: Record<string, string> = {
  '/compute/visit_workers': 'the visit workers are counted from the machine when the page loads',
  '/compute/settle_pool': 'the settle pool is sized from the machine when the page loads',
  '/export/pass_qc_only': 'chosen in the Export menu',
  '/input/crop': 'no crop is applied',
  '/motion/nonrigid': "the app's motion correction is rigid",
  '/factors/mode': 'the factor run plan (`?factors`) decides it',
};

/** What a Discover start's settings say about the params. */
export interface RunParamsSettings {
  /**
   * Look-back for this run (`lookback.enabled`). Off, Discover's slow loop also runs without the
   * cluster history replay and the merge guard (`discover.cluster.update`,
   * `discover.merge.guard_min_sep_d`): those are the options look-back is validated with.
   */
  lookback: boolean;
  /**
   * A live stream's Final settle on factors (never with look-back): the slow loop runs the
   * cluster replay and merge guard of `settle.on_factors`, which act in refine-scope visits only.
   */
  factorSettle: boolean;
  /** The Discover visit rate's schedule (`discover.visit.mode`). */
  visitMode: VisitMode;
  /** The online sensor flat field (`flat_field.enabled`). */
  flatField: boolean;
  /** The Final settle's level (`settle.final.level`). */
  finalSettleLevel?: FinalSettleLevel;
  /** Find new cells (`stages.find_new_cells`; absent: the default). */
  findNewCells?: boolean;
  /**
   * Extract after Discover (`stages.extract`; absent: the default, on). Off: the run stops
   * after Discover and writes the footprints with Discover's traces.
   */
  extract?: boolean;
  /** Online QC of the traces (`qc.enabled`; absent: the default). */
  qc?: boolean;
  /** A repeatable run (`compute.repeatable`; absent: the default). */
  repeatable?: boolean;
  /** Background settle's cap (`settle.background.cap`; absent: the default). */
  settleCap?: BackgroundCap;
  /** Global flicker correction (`preprocess.flicker`; absent: the default). */
  flicker?: Flicker;
  /** The Speed block as the start paces it (`compute.speed`; absent: the default). */
  speed?: CalaParams['compute']['speed'];
  /** A layer under the settings (absent: none): its keys apply unless a setting sets them. */
  base?: ParamsLayer;
}

/** `layer` over `base`, key by key: objects merge, everything else replaces. */
export function mergeLayers(base: ParamsLayer, layer: ParamsLayer): ParamsLayer {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(layer as Record<string, unknown>)) {
    const b = out[k];
    out[k] =
      isObject(v) && isObject(b) ? mergeLayers(b as ParamsLayer, v as ParamsLayer) : (v as unknown);
  }
  return out as ParamsLayer;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The params layer of a Discover start: the settings over `s.base`, without `NOT_APPLIED`. */
export function runParamsLayer(s: RunParamsSettings): ParamsLayer {
  const onFactors = schemaDefaults().settle.on_factors;
  const replay: { update: ClusterUpdate; guard: number | null } | null = s.lookback
    ? null
    : s.factorSettle
      ? { update: onFactors.cluster_update, guard: onFactors.guard_min_sep_d ?? null }
      : { update: 'off', guard: null };
  const settings: ParamsLayer = {
    lookback: { enabled: s.lookback },
    discover: {
      visit: { mode: s.visitMode },
      ...(replay
        ? { cluster: { update: replay.update }, merge: { guard_min_sep_d: replay.guard } }
        : {}),
    },
    flat_field: { enabled: s.flatField },
    ...(s.finalSettleLevel || s.settleCap !== undefined
      ? {
          settle: {
            ...(s.finalSettleLevel ? { final: { level: s.finalSettleLevel } } : {}),
            ...(s.settleCap !== undefined ? { background: { cap: s.settleCap } } : {}),
          },
        }
      : {}),
    ...(s.findNewCells !== undefined || s.extract !== undefined
      ? {
          stages: {
            ...(s.findNewCells !== undefined ? { find_new_cells: s.findNewCells } : {}),
            ...(s.extract !== undefined ? { extract: s.extract } : {}),
          },
        }
      : {}),
    ...(s.qc !== undefined ? { qc: { enabled: s.qc } } : {}),
    ...(s.repeatable !== undefined || s.speed
      ? {
          compute: {
            ...(s.repeatable !== undefined ? { repeatable: s.repeatable } : {}),
            ...(s.speed ? { speed: { ...s.speed } } : {}),
          },
        }
      : {}),
    ...(s.flicker ? { preprocess: { flicker: s.flicker } } : {}),
  };
  let base = (s.base ?? {}) as Record<string, unknown>;
  for (const ptr of Object.keys(NOT_APPLIED)) base = deleteAt(base, ptr);
  return mergeLayers(base as ParamsLayer, settings);
}

/**
 * Whether a start asks for a repeatable run: `compute.repeatable` of the layers under its
 * settings, else the schema default (off). A debug override (non-null) wins.
 */
export function repeatableAsked(base: ParamsLayer, debug: boolean | null = null): boolean {
  if (debug !== null) return debug;
  return (base.compute?.repeatable ?? schemaDefaults().compute.repeatable) === true;
}

/** What `resolveParams` needs of the recording. */
export interface ParamsContext {
  /**
   * The recording's frames per second; null when it has none (resolving then fails unless
   * `time.fps_override` is set).
   */
  fps: number | null;
  /** Frame width and height, px. */
  frame: [number, number];
}

/** The recording's context: its frame rate when it has a usable one, else null. */
export function paramsContext(info: {
  fps?: number | null;
  width: number;
  height: number;
}): ParamsContext {
  const fps =
    typeof info.fps === 'number' && Number.isFinite(info.fps) && info.fps > 0 ? info.fps : null;
  return { fps, frame: [info.width, info.height] };
}

/** Where a frame rate in force came from: `time.fps_override`, or the recording's own files. */
export type FpsOrigin = 'override' | 'data';

/**
 * The frame rate in force for a session's data, Hz: the run's `time.fps_override` when set (it
 * replaces every session's rate, as the engine's `fps_override.or(fps)` does), else the session's
 * detected rate. Null when neither is a positive finite number.
 */
export function effectiveFps(
  override: number | null | undefined,
  detected: number | null | undefined,
): { fps: number; origin: FpsOrigin } | null {
  const ok = (v: number | null | undefined): v is number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0;
  if (ok(override)) return { fps: override, origin: 'override' };
  if (ok(detected)) return { fps: detected, origin: 'data' };
  return null;
}

/**
 * The fields of the engine view (`params::resolve::EngineView`: every engine value the params
 * set, in frames and pixels) that the app's TS reads.
 */
export interface EngineView {
  /** The frame rate in force, Hz. */
  fps: number;
  frame: [number, number];
  /**
   * The footprint diameter in force: `scales.cell_diameter_px` (`px`), the cell body × the spread
   * through the optics (`optics`), or the same through the assumed Miniscope V4 without optics
   * (`assumed:miniscope-v4`; `um_per_px` is then the V4's).
   */
  cell_diameter: {
    px: number;
    source: 'px' | 'optics' | 'assumed:miniscope-v4';
    um_per_px: number | null;
  };
  /**
   * The point-spread σ in force: `scales.psf_sigma_px` (`px`; `um` null), `scales.psf_sigma_um`
   * through the optics (`um`), or the assumed Miniscope V4's 2.4 µm through them (`scaled`).
   */
  psf_sigma: { px: number; um: number | null; source: 'px' | 'um' | 'scaled' };
  preprocess: { warmup_frames: number; flatten_cell_diameter_px: number };
  motion: { warmup_frames: number; session_fix: boolean };
  flat_field: { enabled: boolean; first_frames: number; refine_every_frames: number };
  slow_loop: {
    cell_diameter_px: number;
    budget: number;
    joint_update: ClusterUpdate;
    joint_sign_rule: string;
    merge_guard_min_sep: number | null;
  };
  visit: { auto: boolean; target: number };
  lookback: { enabled: boolean; rate: number; max_frames: number };
  /**
   * `on_factors_engine`: how a Final settle on factors feeds the slow loop (`settle.on_factors.engine`);
   * `on_factors_window_sweeps`: the window engine's sweeps per window, which give every tile
   * `settle.on_factors.window_refines` refining visits.
   */
  settle: {
    final_max_frames: number;
    on_factors_engine: SettleEngine;
    on_factors_window_sweeps: number;
  };
  qc: { enabled: boolean; min_snr: number; pair_r: number; motion_r2_flag: number };
  /** `history_review`: the history review runs (`factors.history_review`). */
  factors: { window_frames: number; history_review: boolean };
}

/** A run's resolved params: `ResolvedParams.toJson`'s text and what it holds. */
export interface RunParams {
  /** The text every worker init carries (`ResolvedParams.fromJson` rebuilds the handle). */
  json: string;
  params: CalaParams;
  context: ParamsContext;
  /** SHA-256 of the params' results fields, hex. */
  fingerprint: string;
  engine: EngineView;
}

/** Parse the resolved params' text. */
export function runParams(json: string): RunParams {
  const v = JSON.parse(json) as Omit<RunParams, 'json'>;
  return {
    json,
    params: v.params,
    context: v.context,
    fingerprint: v.fingerprint,
    engine: v.engine,
  };
}

/**
 * The run record's `psf_sigma`: the point-spread σ in force (`px`, and `um` unless it was set in
 * pixels) and its `source`: `preset` when a microscope preset or the detected microscope set
 * `scales.psf_sigma_um`, `override` when anything else set it (an edit, a config file, a project
 * layer) or a pixel σ was set, `scaled` when nothing did (the assumed Miniscope V4's 2.4 µm
 * through the run's optics). `set_by` is the layer tag of the field that decided it (null for
 * `scaled`, or when the run has no request).
 */
export function psfRecord(
  psf: EngineView['psf_sigma'],
  sources: Record<string, string> | undefined,
): {
  px: number;
  um: number | null;
  source: 'preset' | 'override' | 'scaled';
  set_by: string | null;
} {
  const { px, um } = psf;
  if (psf.source === 'scaled') return { px, um, source: 'scaled', set_by: null };
  const ptr = psf.source === 'px' ? '/scales/psf_sigma_px' : '/scales/psf_sigma_um';
  const tag = sources?.[ptr] ?? null;
  const fromPreset =
    psf.source === 'um' &&
    tag !== null &&
    (tag.startsWith('preset:') || tag.startsWith('detected:'));
  return { px, um, source: fromPreset ? 'preset' : 'override', set_by: tag };
}

/**
 * The spatial binning a params object asks for (`input.spatial_binning`; 1 when absent: a layer
 * that leaves it out, or params older than the field).
 */
export function spatialBinningOf(params: {
  input?: { spatial_binning?: number | null } | null;
}): number {
  const k = params.input?.spatial_binning;
  return typeof k === 'number' && Number.isInteger(k) && k >= 1 ? k : 1;
}

/** The binned size of a `width × height` frame at factor `k`. */
export function binnedSize(width: number, height: number, k: number): [number, number] {
  return [Math.floor(width / k), Math.floor(height / k)];
}

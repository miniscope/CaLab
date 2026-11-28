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
 * diameter × the footprint spread through the optics when they are known; else the schema's
 * fallback (`x-fallback`, `DEFAULT_FOOTPRINT_PX` in Rust).
 *
 * A microscope preset (`params/presets.ts`) is a layer of its own, tagged `preset:<id>`, between
 * the project's layers and a loaded file. The last action wins: picking a preset drops the file's
 * values and the edits of the fields it sets; a file loaded after it, or an edit, wins over it.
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
import type { ParamsLayer } from './run-params.ts';
import type { ScopePreset } from '../params/presets.ts';

/** A setting the app keeps elsewhere, read and written through for one params field. */
export interface BoundSetting {
  get(): unknown;
  set(value: unknown): void;
}

/** JSON pointer → the app setting that holds that field. */
export type Bindings = Record<string, BoundSetting>;

/** Where a value comes from, as the form shows it. */
export type ParamSource = 'default' | RequestSource;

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

/**
 * µm per frame pixel at the sample: `sensor_pixel_um × binning ÷ magnification`, null when the
 * sensor pixel size or the magnification is unknown. Binning, when not given, is the sensor width
 * over the frame width (rounded, at least 1) when the sensor width is known, else 1. The same
 * expression as `um_per_px` in `crates/cala/src/params/resolve.rs` (a vitest checks the two agree).
 */
export function umPerPx(optics: CalaParams['optics'], frameWidth: number): number | null {
  const { sensor_pixel_um: pixel, magnification: mag } = optics;
  if (pixel == null || mag == null) return null;
  const binning =
    optics.binning != null
      ? optics.binning
      : optics.sensor_width_px != null && frameWidth > 0
        ? Math.max(1, Math.round(optics.sensor_width_px / frameWidth))
        : 1;
  return (pixel * binning) / mag;
}

/** The footprint diameter a run uses when nothing sets it and the optics are unknown, px. */
export function defaultFootprintPx(): number {
  const f = PARAMS_SCHEMA.$defs?.Scales?.properties?.cell_diameter_px;
  const v = f?.['x-fallback'];
  if (typeof v !== 'number') throw new Error('the params schema has no footprint fallback');
  return v;
}

/** How the run's footprint diameter in pixels is found from a requested layer. */
export interface DiameterPlan {
  /**
   * `px`: `scales.cell_diameter_px`, set; `optics`: the cell body × the spread through the
   * optics; `default`: the default footprint, the optics being unknown.
   */
  source: 'px' | 'optics' | 'default';
  /** The footprint diameter, px. */
  px: number;
  /** µm per frame pixel when the optics give it. */
  umPerPx: number | null;
  /** The footprint diameter at the sample, µm, when the optics give it. */
  um: number | null;
  /** The binning follows the frame width, which is not known yet. */
  binningPending: boolean;
  /** The footprint is out of the engine's range (empty: fine). */
  issues: ParamIssue[];
}

/** The footprint diameter a requested layer gives on frames `frameWidth` px wide (0: unknown). */
export function diameterPlan(requested: ParamsLayer, frameWidth: number): DiameterPlan {
  const p = mergeLayer(
    schemaDefaults() as unknown as Record<string, unknown>,
    requested,
  ) as unknown as CalaParams;
  const per = umPerPx(p.optics, frameWidth);
  const binningPending =
    per !== null &&
    p.optics.binning == null &&
    p.optics.sensor_width_px != null &&
    !(frameWidth > 0);
  const issues: ParamIssue[] = [];
  const set = p.scales.cell_diameter_px;
  if (set != null)
    return {
      source: 'px',
      px: set,
      umPerPx: per,
      um: per !== null ? set * per : null,
      binningPending,
      issues,
    };
  if (per === null)
    return {
      source: 'default',
      px: defaultFootprintPx(),
      umPerPx: null,
      um: null,
      binningPending,
      issues,
    };
  const um = p.scales.cell_body_diameter_um * p.scales.footprint_spread;
  // Snapped to 1e-6 px as `cell_diameter` does.
  const px = Math.round((um / per) * 1e6) / 1e6;
  const f = PARAMS_SCHEMA.$defs?.Scales?.properties?.cell_diameter_px;
  const min = f?.minimum ?? 0;
  const max = f?.maximum ?? Infinity;
  if (px < min || px > max) {
    issues.push({
      pointer: BODY_UM,
      message: `The footprint is ${px.toFixed(1)} px; it must be ${min}–${max} px.`,
    });
  }
  return { source: 'optics', px, umPerPx: per, um, binningPending, issues };
}

/**
 * The sheet's params: the project's layers (`setBase`), a loaded file over them, the edits over
 * that, and where each value comes from.
 */
export function createParamLayers(bindings: Bindings = {}) {
  const [file, setFile] = createSignal<LoadedConfig | null>(null);
  const [ui, setUi] = createSignal<ParamsLayer>({});
  const [base, setBaseSig] = createSignal<readonly BaseLayer[]>([]);
  const [preset, setPresetSig] = createSignal<ScopePreset | null>(null);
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
    return baseAt(ptr);
  };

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
    const b = pv !== undefined ? { value: pv } : baseAt(ptr);
    if (b && !same(b.value, defaultAt(ptr))) {
      set(ptr, defaultAt(ptr));
      return;
    }
    bindings[ptr]?.set(defaultAt(ptr));
  }

  /** Use a loaded file: its values replace earlier edits of the same fields. */
  function load(cfg: LoadedConfig): void {
    // The outgoing file's bound settings that neither the new file nor an edit sets go back to
    // their defaults, like its other values.
    const prev = file();
    if (prev) {
      for (const ptr of layerEntries(PARAMS_SCHEMA, prev.layer).keys()) {
        if (bindings[ptr] && getAt(cfg.layer, ptr) === undefined && getAt(ui(), ptr) === undefined)
          bindings[ptr].set(fallback(ptr));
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
    for (const [ptr, b] of Object.entries(bindings)) b.set(fallback(ptr));
  }

  /**
   * Use the project's layers for the run that starts next (empty: none). A bound setting that
   * no file or edit sets follows them, unless it was changed elsewhere in the app since.
   */
  function setBase(layers: readonly BaseLayer[]): void {
    const before = base();
    for (const [ptr, b] of Object.entries(bindings)) {
      if (edited(ptr) !== undefined) continue;
      const was = fallback(ptr, before);
      if (same(b.get(), was)) b.set(fallback(ptr, layers));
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

  /** Every value asked for (project layers, preset, file, then edits), with the bound settings that differ from default. */
  function requested(): ParamsLayer {
    let out: Record<string, unknown> = {};
    for (const l of base()) out = mergeLayer(out, l.layer as Record<string, unknown>);
    out = mergeLayer(out, (preset()?.layer ?? {}) as Record<string, unknown>);
    out = mergeLayer(out, (file()?.layer ?? {}) as Record<string, unknown>);
    out = mergeLayer(out, ui() as Record<string, unknown>);
    for (const [ptr, b] of Object.entries(bindings)) {
      out = source(ptr) === 'default' ? deleteAt(out, ptr) : setAt(out, ptr, b.get());
    }
    return out as ParamsLayer;
  }

  /** JSON pointer → source of every value in `requested`. */
  function sources(): Record<string, RequestSource> {
    const out: Record<string, RequestSource> = {};
    for (const ptr of layerEntries(PARAMS_SCHEMA, requested()).keys()) {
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
    /** Keys of the loaded file that are not params fields. */
    unknown: (): UnknownParam[] => file()?.unknown ?? [],
    /** The config file text of the request (Save config). */
    saveText: (note?: string) =>
      configText(requested(), sources(), {
        ...(note ? { note } : {}),
        ...(file()?.ignored ? { ignored: file()!.ignored } : {}),
      }),
  };
}

/** The sheet's params store. */
export type ParamLayers = ReturnType<typeof createParamLayers>;

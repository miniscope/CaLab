import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  onMount,
  Show,
  untrack,
  type JSX,
} from 'solid-js';
import { createThemeVersion, DashboardPanel, SegmentedControl } from '@calab/ui';
import { OKABE_ITO, viridisRGB } from '@calab/ui/chart';
import {
  pickCell,
  drawDeparted,
  renderOverlay,
  type CellGeometry,
  type OverlayMode,
  type PixelFill,
  type Rgb,
} from '../lib/cell-overlay.ts';
import { NEW_CELL_FRAMES, type CellStore } from '../lib/cell-store.ts';
import { BG_REMOVED_HEADROOM, grayToImageData, toGray8 } from '../lib/frame-display.ts';
import {
  FIT_VIEW,
  legendStartsOpen,
  MAX_ZOOM,
  oneToOneZoom,
  panBy,
  centreOn,
  viewTransform,
  visibleRect,
  zoomAt,
  type FovView,
} from '../lib/fov-view.ts';
import { scaleBar, scaleOfCellDiameter, type BarScale } from '../lib/scale-bar.ts';
import type { BatchPreviews } from '../lib/pipeline-types.ts';
import type { FrameView } from '../lib/preview.ts';
import type { PreviewImage } from '../lib/preview.ts';
import type { DisplayRange } from '../lib/frame-display.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import {
  COLOR_MODES,
  ESTABLISHED_RGB,
  FAIL_RGB,
  FAIL_PROVISIONAL_RGB,
  heatCss,
  modeScale,
  PASS_RGB,
  PROBATION_RGB,
  qcColor,
  residualMax,
  residualRgba,
  rgbCss,
  UNKNOWN_RGB,
  type ColorMode,
} from '../lib/qc-colors.ts';
import { createHeldRange, RangeControl, type HeldRange } from './RangeControl.tsx';
import { createActivity } from '../lib/activity.ts';
import {
  BirthQueue,
  MAX_BLOOMS,
  mostActive,
  countOnsetsChunked,
  portraitDue,
  newIds,
  shapeCentre,
  soul,
  type PortraitStats,
} from '../lib/soul.ts';
import { ActivityRibbon } from './ActivityRibbon.tsx';
import { SessionPortrait } from './SessionPortrait.tsx';
import { pageChoir } from '../lib/choir.ts';
import { delight } from '../lib/delight.ts';
import { NeuronSketch } from './NeuronSketch.tsx';
import {
  schemeGlows,
  ACTIVITY_RANGE_VIEW,
  activityAlpha,
  activityColor,
  activityPeakLevel,
  activityRange,
  candyColor,
  FUN_MODES,
  funKey,
  isFunMode,
  neonColor,
  rainbowColor,
  type FunMode,
} from '../lib/fun-colors.ts';

/** What the overlay is coloured by: a QC mode, or a display scheme (`fun-colors.ts`). */
type Scheme = ColorMode | FunMode;
const schemeInfo = (m: Scheme) => (isFunMode(m) ? FUN_MODES[m] : COLOR_MODES[m]);

/** localStorage key of the colour scheme the user picked (absent: the default per stage). */
export const SCHEME_KEY = 'cala-fov-scheme';

function readScheme(): Scheme | null {
  try {
    const v = localStorage.getItem(SCHEME_KEY);
    return v !== null && (v in COLOR_MODES || isFunMode(v)) ? (v as Scheme) : null;
  } catch {
    return null;
  }
}

function writeScheme(m: Scheme): void {
  try {
    localStorage.setItem(SCHEME_KEY, m);
  } catch {
    /* storage blocked: the pick holds for this page */
  }
}

/** The view of the run's max image (`PipelineStore.maxSoFar`): the live pipeline's first view. */
const MAX_VIEW = 'max';

const PLAYABLE: ReadonlySet<string> = new Set(['raw', 'preprocessed', 'corrected', 'output']);

export type FovViewName = keyof Omit<BatchPreviews, 'frame' | 'frames' | 'fit'>;

const VIEWS: FovViewOption[] = [
  { value: 'raw', label: 'Raw', title: 'The frame as recorded.' },
  {
    value: 'preprocessed',
    label: 'Preprocessed',
    title: 'After hot pixels, flicker, glow flattening and line removal, before motion.',
  },
  { value: 'corrected', label: 'Motion-corrected', title: 'Registered to the motion template.' },
  {
    value: 'output',
    label: 'Bg removed',
    title: 'Motion-corrected with the background floor removed: what the cell model fits.',
  },
  {
    value: MAX_VIEW,
    label: 'Max so far',
    title:
      'The brightest each pixel has been in Bg removed since the run started: every cell that has fired so far stays lit. Light without a footprint over it is activity no cell has claimed yet.',
  },
  {
    value: 'residual',
    label: 'Residual',
    title:
      'What the cell model leaves unexplained in the background-removed frame (the frame minus every footprint times its trace). Light without a cell shows here.',
  },
];

/** A view the FOV toolbar offers. */
export interface FovViewOption {
  value: string;
  label: string;
  title: string;
}

/**
 * What the field of view shows: the live pipeline's previews
 * (`pipelineFovSource`), or a saved result's images (the result viewer).
 */
export interface FovSource {
  views: readonly FovViewOption[];
  initial: string;
  /** The image of a view (reactive; null: none yet). */
  image(view: string): PreviewImage | null;
  /**
   * The image the display range is fitted from (and Refit's recent window): one per batch, so smooth
   * playback's extra frames are drawn but never change the held contrast. Absent: the image shown.
   */
  fitImage?(view: string): PreviewImage | null;
  /** Frame the images show, for the readout (null: none, or not one frame). */
  frame(): number | null;
  /** A fixed display range per view; absent or null: fit to the first images, then held. */
  fixedRange?(view: string): DisplayRange | null;
  /** Ask for the residual frame while that view is shown (the live pipeline). */
  setResidual?(on: boolean): void;
  /** The view shown, for smooth playback of the live pipeline (null: one that cannot be played). */
  setPlayView?(view: FrameView | null): void;
  /** Text over a view without an image. */
  emptyText?(view: string): string | null;
  /**
   * µm per recording pixel at the sample, and whether it is the assumed microscope's (reactive;
   * null or absent: not known, so the scale bar is in pixels).
   */
  pixelScale?(): BarScale | null;
}

/** The live pipeline's previews as an FOV source; `frameWidth` (px) settles a binning that follows it. */
export function pipelineFovSource(store: PipelineStore, frameWidth = 0): FovSource {
  return {
    pixelScale: () => {
      const run = scaleOfCellDiameter(store.runParams()?.engine.cell_diameter);
      if (run) return run;
      const plan = store.params.diameter(frameWidth);
      return plan.umPerPx === null
        ? null
        : { umPerPx: plan.umPerPx, assumed: plan.source === 'assumed' };
    },
    views: VIEWS,
    initial: MAX_VIEW,
    image: (v) =>
      v === MAX_VIEW ? store.maxSoFar() : (store.previews()?.[v as FovViewName] ?? null),
    fitImage: (v) =>
      v === MAX_VIEW
        ? store.maxSoFar()
        : (store.previews()?.fit?.[v as FrameView] ?? store.previews()?.[v as FovViewName] ?? null),
    frame: () => store.previews()?.frame ?? null,
    setResidual: (on) => store.setResidual(on),
    setPlayView: (v) => store.setPlayView(v),
    emptyText: (v) =>
      store.status() === 'idle'
        ? 'The frames show here once the run starts: pick the settings in the Run tab, then Run.'
        : store.status() === 'starting'
          ? 'Warming up: the first frames show in a moment.'
          : v === 'residual'
            ? 'The residual comes with the frames processed while the model has cells: it shows from the next batch of a running pass.'
            : v === MAX_VIEW && store.status() !== 'done'
              ? 'The max builds up from the first frames: it shows in a moment.'
              : null,
  };
}

const OVERLAYS: { value: OverlayMode; label: string; title: string }[] = [
  { value: 'off', label: 'Off', title: 'No cells drawn (the selected cell keeps its outline).' },
  { value: 'contours', label: 'Contours', title: 'Outline of each cell at 35% of its peak.' },
  {
    value: 'footprints',
    label: 'Footprints',
    title:
      'Each footprint over its full extent, opacity = value over its own peak (no threshold); with Live activity, lit by the light its cell adds, so a quiet cell is not drawn.',
  },
  { value: 'both', label: 'Both', title: 'Filled footprints with their outlines.' },
];

const NEW_COLOR: Rgb = [0xf0, 0xe4, 0x42]; // Okabe-Ito yellow
/** Dotted outline of a cell that just left the library (deleted or merged). */
const DEPARTED_COLOR: Rgb = [0xd5, 0x5e, 0x00]; // Okabe-Ito vermillion
const WHEEL_ZOOM = 0.0015;
/** A press that moves less than this (px) is a click, not a drag. */
const CLICK_SLOP = 4;

/** Outline colour by when the cell was found: early blue to late green (viridis .2-.7). */
function foundColor(firstSeen: number | undefined, frame: number): Rgb {
  const t = firstSeen === undefined || frame <= 0 ? 1 : firstSeen / frame;
  return viridisRGB(0.2 + 0.5 * Math.min(1, Math.max(0, t)));
}

const swatch = (t: number) => `rgb(${viridisRGB(t).join(',')})`;
const fmtScale = (v: number) => (Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(2));

/** The chip's key: the colour-by mode's own marks, small (dots, or the ramp of a continuous mode). */
function LegendKey(props: { mode: Scheme; provisional?: boolean }): JSX.Element {
  const dots = (): string[] | null => {
    if (isFunMode(props.mode)) return props.mode === 'activity' ? null : funKey(props.mode);
    switch (props.mode) {
      case 'pass':
        return [PASS_RGB, props.provisional ? FAIL_PROVISIONAL_RGB : FAIL_RGB, UNKNOWN_RGB].map(
          rgbCss,
        );
      case 'status':
        return [ESTABLISHED_RGB, PROBATION_RGB, UNKNOWN_RGB].map(rgbCss);
      case 'found':
        return [OKABE_ITO.yellow, swatch(0.2), swatch(0.7)];
      default:
        return null;
    }
  };
  return (
    <span class="cala-fov__chip-key" aria-hidden="true">
      <Show
        when={dots()}
        fallback={
          <span
            class="cala-fov__chip-ramp"
            style={{
              background: `linear-gradient(90deg, ${(props.mode === 'activity'
                ? funKey('activity')
                : [0, 0.5, 1].map(swatch)
              ).join(',')})`,
            }}
          />
        }
      >
        {(d) => (
          <For each={d()}>
            {(c) => <span class="cala-fov__chip-dot" style={{ background: c }} />}
          </For>
        )}
      </Show>
    </span>
  );
}

/** The colour-by legend, on a fixed scale per mode. */
function ColorLegend(props: { cells: CellStore; mode: Scheme; residual: boolean }): JSX.Element {
  const provisional = () => props.cells.qcBasis() === 'provisional';
  const qcMode = (): ColorMode => (isFunMode(props.mode) ? 'pass' : props.mode);
  const scale = createMemo(() => modeScale(qcMode(), props.cells.qc()?.rows ?? []));
  const residualTop = createMemo(() => {
    const m = props.cells.qc()?.residual;
    return m ? residualMax(m) : 1;
  });
  /** The run's removals so far (null: none, so the legend line is not shown). */
  const gone = createMemo(() => {
    const c = props.cells.status()?.counters;
    return c && c.deletes + c.merges > 0 ? { deletes: c.deletes, merges: c.merges } : null;
  });
  return (
    <div class="cala-legend cala-legend--row" data-testid="color-legend">
      <Show when={props.mode === 'found'}>
        <span class="cala-legend__swatch" style={{ background: OKABE_ITO.yellow }} />
        new
        <span class="cala-legend__swatch" style={{ background: swatch(0.2) }} />
        early
        <span
          class="cala-legend__ramp"
          style={{ background: `linear-gradient(90deg, ${swatch(0.2)}, ${swatch(0.7)})` }}
        />
        late
      </Show>
      <Show when={props.mode === 'pass'}>
        <span class="cala-legend__swatch" style={{ background: rgbCss(PASS_RGB) }} />
        passes
        <span
          class="cala-legend__swatch"
          style={{ background: rgbCss(provisional() ? FAIL_PROVISIONAL_RGB : FAIL_RGB) }}
        />
        {provisional() ? 'fails (provisional, final after Extract)' : 'fails'}
        <span class="cala-legend__swatch" style={{ background: rgbCss(UNKNOWN_RGB) }} />
        not measured
      </Show>
      <Show when={props.mode === 'status'}>
        <span class="cala-legend__swatch" style={{ background: rgbCss(ESTABLISHED_RGB) }} />
        established
        <span class="cala-legend__swatch" style={{ background: rgbCss(PROBATION_RGB) }} />
        probation
        <span class="cala-legend__swatch" style={{ background: rgbCss(UNKNOWN_RGB) }} />
        unknown
      </Show>
      <Show when={props.mode === 'activity'}>
        <span title="What each cell adds to a pixel (trace × footprint), on the Bg-removed view's display range whatever view is shown: 0 adds nothing, the right end adds that range's full black-to-white span.">
          added light: 0
        </span>
        <span
          class="cala-legend__ramp"
          style={{ background: `linear-gradient(90deg, ${funKey('activity').join(',')})` }}
        />
        Bg-removed range
      </Show>
      <Show when={props.mode === 'rainbow' || props.mode === 'neon' || props.mode === 'candy'}>
        <For each={funKey(props.mode as FunMode)}>
          {(c) => <span class="cala-legend__swatch" style={{ background: c }} />}
        </For>
        one colour per cell ID
      </Show>
      <Show
        when={
          !isFunMode(props.mode) &&
          props.mode !== 'found' &&
          props.mode !== 'pass' &&
          props.mode !== 'status'
        }
      >
        {fmtScale(scale().lo)}
        <span
          class="cala-legend__ramp"
          style={{
            background: `linear-gradient(90deg, ${[0, 0.25, 0.5, 0.75, 1].map(swatch).join(',')})`,
          }}
        />
        {fmtScale(scale().hi)}
        <span class="cala-legend__swatch" style={{ background: rgbCss(UNKNOWN_RGB) }} />
        n/a
      </Show>
      <Show when={schemeInfo(props.mode).note}>
        <span class="cala-legend__note">({schemeInfo(props.mode).note})</span>
      </Show>
      <Show when={gone()}>
        {(g) => (
          <span
            class="cala-legend__break"
            data-testid="legend-departed"
            title={`A dotted outline marks a cell that left the library in the last ${NEW_CELL_FRAMES} frames: deleted, or merged into another cell. The counts are the run's totals.`}
          >
            <span
              class="cala-legend__swatch"
              style={{ height: '0', 'border-top': `3px dotted ${rgbCss(DEPARTED_COLOR)}` }}
            />
            just removed or merged ({g().deletes.toLocaleString('en-US')} removed,{' '}
            {g().merges.toLocaleString('en-US')} merged so far)
          </span>
        )}
      </Show>
      <Show when={props.residual}>
        <span class="cala-legend__break">
          residual map 0
          <span
            class="cala-legend__ramp"
            style={{
              background: `linear-gradient(90deg, ${heatCss(0.1)}, ${heatCss(0.5)}, ${heatCss(1)})`,
            }}
          />
          {residualTop().toFixed(1)} (log, noise var above 1)
        </span>
      </Show>
    </div>
  );
}

/**
 * The field of view: one image (a pipeline stage picked in the toolbar) with
 * the cells drawn over it, zoom (wheel, buttons, Fit, 1:1), drag-to-pan and
 * a minimap while zoomed. Zoom and pan are a CSS transform of the layers, so
 * they cost nothing per pipeline frame; the canvases redraw only when a new
 * preview or library arrives, as before.
 */
export function FovPanel(props: {
  source: FovSource;
  cells: CellStore;
  width: number;
  height: number;
  fps: number;
  /** The recording's name (the session portrait). */
  name?: string;
  /** Show the Onsets strip (default true; a saved result has no playback to read). */
  onsets?: boolean;
}): JSX.Element {
  // The source is fixed for the panel's life (the live pipeline, or one saved result).
  // eslint-disable-next-line solid/reactivity
  const src = props.source;
  const label = (v: string) => src.views.find((x) => x.value === v)?.label ?? v;
  const [view, setView] = createSignal<string>(src.initial);
  /**
   * How the cells are drawn: the user's pick, else whole footprints over the max image (where the
   * question is which light a cell covers) and outlines over a frame.
   */
  const [overlayPick, setOverlay] = createSignal<OverlayMode | null>(null);
  const overlay = (): OverlayMode =>
    overlayPick() ?? (view() === MAX_VIEW ? 'footprints' : 'contours');
  const fun = delight();
  const life = soul();
  /**
   * The colour scheme: the user's own pick (kept in this browser), else by when each cell was
   * found over the max image (Live activity would hide the quiet cells there), Live activity over
   * a frame while Discover runs and QC pass / fail otherwise (Live activity has nothing to show
   * once playback stops).
   */
  const [chosen, setChosen] = createSignal<Scheme | null>(readScheme());
  const mode = (): Scheme =>
    chosen() ??
    (life.stage() === 'discover' ? (view() === MAX_VIEW ? 'found' : 'activity') : 'pass');
  const setMode = (m: Scheme) => {
    setChosen(m);
    writeScheme(m);
  };
  // The switch off hides the playful schemes; one in use falls back to QC pass / fail.
  createEffect(() => {
    const m = mode();
    if (!fun.on() && isFunMode(m) && FUN_MODES[m].playful) setMode('pass');
  });
  createEffect(() => life.setFps(props.fps));
  const themeVersion = createThemeVersion();
  /** Cell id to its shape slot, per geometry (the choir's positions). */
  const slotOf = createMemo(() => {
    const g = props.cells.geometry();
    return new Map(g ? g.shapes.map((sh, i) => [sh.id, i] as const) : []);
  });
  // Live activity and the choir: one 2 Hz reading of the traces around the shown frame.
  const activity = createActivity(
    {
      ids: () => props.cells.library()?.ids ?? null,
      range: (id, a, b) => props.cells.history().range(id, a, b),
      frame: () => src.frame() ?? props.cells.frame(),
    },
    // Always on while there are frames: the ribbon and the heartbeat read it too.
    () => true,
    (fired) => {
      if (!fun.choir()) return;
      const g = props.cells.geometry();
      if (!g) return;
      const slots = slotOf();
      const notes = [];
      for (const id of fired) {
        const sh = g.shapes[slots.get(id) ?? -1];
        if (!sh) continue;
        notes.push({
          xRel: (sh.x0 + sh.x1) / 2 / g.width,
          yRel: (sh.y0 + sh.y1) / 2 / g.height,
          strength: activity.level(id),
        });
      }
      pageChoir().play(notes);
    },
    (t) => life.tick(t),
  );
  const [residualMap, setResidualMap] = createSignal(false);
  /** The overlay legend card is open (else its one-line chip); first set from the image's width. */
  const [card, setCard] = createSignal(true);
  const legendBodyId = createUniqueId();
  const [fov, setFov] = createSignal<FovView>(FIT_VIEW);
  // One fixed display range per view: switching views never re-fits. A source
  // with a fixed range per view (a saved result) is drawn with it, never fitted.
  const held = Object.fromEntries(
    src.views.map((v) => [
      v.value,
      createHeldRange(v.value === 'output' || v.value === MAX_VIEW ? BG_REMOVED_HEADROOM : 1),
    ]),
  ) as Record<string, HeldRange>;
  const applyFixed = () => {
    for (const v of src.views) {
      const r = src.fixedRange?.(v.value);
      if (r) held[v.value].setManual(r);
    }
  };
  applyFixed();

  // The residual frame is computed in the worker only while it is shown.
  createEffect(() => src.setResidual?.(view() === 'residual'));
  onCleanup(() => src.setResidual?.(false));
  createEffect(() => {
    const v = view();
    src.setPlayView?.(PLAYABLE.has(v) ? (v as FrameView) : null);
  });
  onCleanup(() => src.setPlayView?.(null));

  let stage!: HTMLDivElement;
  let video!: HTMLCanvasElement;
  let overlayCanvas!: HTMLCanvasElement;
  let heat!: HTMLCanvasElement;
  let minimap!: HTMLCanvasElement;

  const image = () => src.image(view());
  const zoomed = () => fov().zoom > 1.0001;
  /** The scale bar for the part of the recording in view. */
  const bar = createMemo(() => scaleBar(props.width / fov().zoom, src.pixelScale?.() ?? null));

  // Video layer: the picked view, with its own held range.
  let fitted: PreviewImage | null = null;
  createEffect(() => {
    const frame = src.frame();
    const v = view();
    const h = held[v];
    h.revision();
    const img = src.image(v);
    if (frame === null && !img) {
      // A new run: every view fits afresh.
      for (const r of Object.values(held)) r.reset();
      fitted = null;
      applyFixed();
    }
    const ctx = video.getContext('2d');
    if (!ctx) return;
    if (!img) {
      ctx.clearRect(0, 0, video.width, video.height);
      return;
    }
    // One observation per batch: the batch's own last-frame image (the images shown between come from
    // the same batch and are only drawn).
    const fit = src.fitImage?.(v) ?? img;
    let range: DisplayRange | null;
    const current = untrack(h.range);
    if (fit !== fitted || current === null) {
      fitted = fit;
      range = h.observe(fit.data);
    } else range = current;
    if (!range) return;
    if (video.width !== img.width) video.width = img.width;
    if (video.height !== img.height) video.height = img.height;
    ctx.putImageData(grayToImageData(toGray8(img.data, 0, range), img.width, img.height), 0, 0);
    if (zoomed()) drawMinimap();
  });

  // Live activity's scale is the Bg-removed range: fit it from that view's batch images while
  // another view is shown too (an observation of a held range only feeds Refit's recent window).
  let fittedActivity: PreviewImage | null = null;
  createEffect(() => {
    const h = held[ACTIVITY_RANGE_VIEW];
    if (!h || view() === ACTIVITY_RANGE_VIEW) return;
    const fit = src.fitImage?.(ACTIVITY_RANGE_VIEW) ?? src.image(ACTIVITY_RANGE_VIEW);
    if (!fit || fit === fittedActivity) return;
    fittedActivity = fit;
    h.observe(fit.data);
  });

  function drawMinimap(): void {
    const ctx = minimap?.getContext('2d');
    if (!ctx || video.width === 0) return;
    if (minimap.width !== video.width) minimap.width = video.width;
    if (minimap.height !== video.height) minimap.height = video.height;
    ctx.drawImage(video, 0, 0);
  }
  createEffect(() => {
    if (zoomed()) queueMicrotask(drawMinimap);
  });

  // Residual heat map: one pixel per block, stretched over the field of view.
  createEffect(() => {
    const m = residualMap() ? (props.cells.qc()?.residual ?? null) : null;
    const ctx = heat.getContext('2d');
    if (!ctx) return;
    if (!m || m.blocksWide === 0) {
      ctx.clearRect(0, 0, heat.width, heat.height);
      return;
    }
    if (heat.width !== m.blocksWide) heat.width = m.blocksWide;
    if (heat.height !== m.blocksHigh) heat.height = m.blocksHigh;
    const rgba = residualRgba(m);
    ctx.putImageData(
      new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, m.blocksWide, m.blocksHigh),
      0,
      0,
    );
  });
  const heatStyle = () => {
    const m = props.cells.qc()?.residual;
    if (!m || m.blocksWide === 0) return {};
    return {
      width: `${((m.blocksWide * m.blockPx) / props.width) * 100}%`,
      height: `${((m.blocksHigh * m.blockPx) / props.height) * 100}%`,
    };
  };

  /**
   * The overlay colours of the scheme in use (reactive: reads what the scheme depends on). The
   * births, the hover halo and the session portrait use the same colours as the overlay.
   */
  const schemeStyle = (): {
    color: (id: number) => Rgb;
    fill: (id: number) => number;
    pixelFill?: PixelFill;
    glow: boolean;
  } => {
    // A snapshot of the scheme for one drawing (callers re-read it when it changes).
    // eslint-disable-next-line solid/reactivity
    const sc = mode();
    themeVersion();
    if (sc === 'activity') {
      activity.version();
      // The Bg-removed view's held range in every view: its Refit or a typed range redraws the cells.
      const range = activityRange((v) => held[v]?.range() ?? null);
      const g = props.cells.geometry();
      const slots = slotOf();
      const level = (id: number) =>
        activityPeakLevel(activity.amplitude(id), g?.shapes[slots.get(id) ?? -1]?.peak ?? 0, range);
      return {
        glow: schemeGlows(sc),
        color: (id) => activityColor(level(id)),
        fill: () => 0,
        pixelFill: { level, color: activityColor, alpha: activityAlpha },
      };
    }
    if (isFunMode(sc)) {
      return {
        glow: schemeGlows(sc),
        color: (id) =>
          sc === 'neon' ? neonColor(id) : sc === 'candy' ? candyColor(id) : rainbowColor(id),
        fill: () => 0,
      };
    }
    const m = sc;
    const qc = m === 'found' ? null : props.cells.qc();
    const prov = props.cells.qcBasis() === 'provisional';
    const est = m === 'status' ? props.cells.established() : null;
    const mov = m === 'stillMoving' ? props.cells.stillMoving() : null;
    const scale = m === 'found' ? { lo: 0, hi: 1 } : modeScale(m, qc?.rows ?? []);
    return {
      glow: schemeGlows(m),
      color: (id) => {
        if (m !== 'found')
          return qcColor(m, qc?.byId.get(id), est?.get(id), scale, viridisRGB, mov?.get(id), prov);
        return props.cells.age(id) < NEW_CELL_FRAMES
          ? NEW_COLOR
          : foundColor(props.cells.firstSeen(id), untrack(props.cells.frame));
      },
      fill: (id) => {
        if (m !== 'found') return 0;
        const age = props.cells.age(id);
        return age < NEW_CELL_FRAMES ? 0.3 * (1 - age / NEW_CELL_FRAMES) + 0.08 : 0;
      },
    };
  };

  // Cells: redraw on a new library, selection, mode, or every 50 frames (new-cell fade).
  const fadeTick = createMemo(() => Math.floor(props.cells.frame() / 50));
  createEffect(() => {
    const g = props.cells.geometry();
    const selected = props.cells.selected();
    const show = overlay();
    fadeTick();
    const ctx = overlayCanvas.getContext('2d');
    if (!ctx) return;
    if (overlayCanvas.width !== props.width) overlayCanvas.width = props.width;
    if (overlayCanvas.height !== props.height) overlayCanvas.height = props.height;
    if (!g) {
      ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
      return;
    }
    const style = schemeStyle();
    const rgba = renderOverlay(g, { selected, mode: show, ...style });
    if (show !== 'off') {
      const now = untrack(props.cells.frame);
      for (const d of props.cells.departed()) {
        drawDeparted(
          rgba,
          d.contour,
          DEPARTED_COLOR,
          1 - 0.7 * ((now - d.frame) / NEW_CELL_FRAMES),
        );
      }
    }
    ctx.putImageData(
      new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, g.width, g.height),
      0,
      0,
    );
  });

  // ---- Births: every new cell arrives with a bloom at its centre (Fun touches) ----
  interface Bloom {
    key: number;
    x: number;
    y: number;
    d: number;
    color: string;
  }
  const [blooms, setBlooms] = createSignal<Bloom[]>([]);
  const births = new BirthQueue<{ id: number; x: number; y: number; r: number }>();
  /** The newest birth's place (a milestone blooms there), in recording pixels. */
  let newest: { x: number; y: number; r: number } | null = null;
  let bloomKey = 0;
  let pump: ReturnType<typeof setInterval> | undefined;
  /** Ids of the last geometry seen (undefined: not primed yet, so a remount never blooms). */
  let prevIds: number[] | null | undefined;
  const BLOOM_MS = 1200;
  const releaseBlooms = () => {
    const free = Math.min(4, MAX_BLOOMS - untrack(blooms).length);
    const next = births.take(free);
    if (next.length === 0) {
      if (births.size === 0) {
        clearInterval(pump);
        pump = undefined;
      }
      return;
    }
    const color = untrack(schemeStyle).color;
    const w = props.width;
    const add = next.map((b) => ({
      key: ++bloomKey,
      x: (b.x / w) * 100,
      y: (b.y / props.height) * 100,
      d: ((b.r * 2.4) / w) * 100,
      color: rgbCss(color(b.id)),
    }));
    setBlooms((v) => [...v, ...add]);
    const keys = new Set(add.map((a) => a.key));
    setTimeout(() => setBlooms((v) => v.filter((x) => !keys.has(x.key))), BLOOM_MS);
  };
  createEffect(() => {
    const g = props.cells.geometry();
    const ids = g ? g.shapes.map((sh) => sh.id) : null;
    const prev = prevIds;
    prevIds = ids;
    if (prev === undefined || !g || untrack(props.cells.saved) || !untrack(fun.on)) return;
    const born = new Set(newIds(prev, ids ?? []));
    if (born.size === 0) return;
    const items = [];
    for (const sh of g.shapes) {
      if (!born.has(sh.id)) continue;
      const c = shapeCentre(sh, g.width);
      items.push({ id: sh.id, ...c });
    }
    newest = items.at(-1) ?? newest;
    births.push(items);
    releaseBlooms();
    pump ??= setInterval(releaseBlooms, 160);
  });
  onCleanup(() => clearInterval(pump));

  // ---- The run's moments over the field of view (milestones, convergence) ----
  const [shownMoment, setShownMoment] = createSignal<{
    seq: number;
    kind: string;
    title: string;
    note: string;
    at: { x: number; y: number; d: number } | null;
  } | null>(null);
  let momentTimer: ReturnType<typeof setTimeout> | undefined;
  /** Moments waiting: several in a moment (a fast run) each get at least `MOMENT_MIN_MS`. */
  const waiting: NonNullable<ReturnType<typeof shownMoment>>[] = [];
  let shownAt = 0;
  const MOMENT_MS = 2800;
  const MOMENT_MIN_MS = 1300;
  const showNext = () => {
    clearTimeout(momentTimer);
    const m = waiting.shift();
    if (!m) {
      setShownMoment(null);
      return;
    }
    setShownMoment(m);
    shownAt = performance.now();
    momentTimer = setTimeout(showNext, waiting.length > 0 ? MOMENT_MIN_MS : MOMENT_MS);
  };
  /** A moment said before this panel mounted is not replayed (a remount, e.g. back from a result). */
  let seenSeq = untrack(life.moment)?.seq ?? 0;
  createEffect(() => {
    const m = life.moment();
    if (m && m.seq <= seenSeq) return;
    if (m) seenSeq = m.seq;
    if (!m) {
      waiting.length = 0;
      clearTimeout(momentTimer);
      setShownMoment(null);
      return;
    }
    if (!untrack(fun.on)) return;
    const at =
      m.kind === 'milestone' && newest
        ? {
            x: (newest.x / props.width) * 100,
            y: (newest.y / props.height) * 100,
            d: ((newest.r * 7) / props.width) * 100,
          }
        : null;
    waiting.push({ ...m, at });
    if (waiting.length > 3) waiting.splice(0, waiting.length - 3);
    const current = untrack(shownMoment);
    if (!current) return showNext();
    // One is showing: cut it short to the minimum, then the next.
    clearTimeout(momentTimer);
    momentTimer = setTimeout(showNext, Math.max(0, MOMENT_MIN_MS - (performance.now() - shownAt)));
  });
  onCleanup(() => clearTimeout(momentTimer));

  // ---- Hover halo: the footprint under the cursor (Fun touches) ----
  const [halo, setHalo] = createSignal<{ id: number; x: number; y: number; d: number } | null>(
    null,
  );
  let hoverRaf = 0;
  let hoverAt: { clientX: number; clientY: number } | null = null;
  const hoverCell = () => {
    hoverRaf = 0;
    const g = props.cells.geometry();
    if (!hoverAt || !g || !fun.on() || press) return setHalo(null);
    const rect = overlayCanvas.getBoundingClientRect();
    const x = ((hoverAt.clientX - rect.left) / rect.width) * g.width;
    const y = ((hoverAt.clientY - rect.top) / rect.height) * g.height;
    const id = pickCell(g, x, y);
    if (id === null) return setHalo(null);
    if (untrack(halo)?.id === id) return;
    const sh = g.shapes[slotOf().get(id) ?? -1];
    if (!sh) return setHalo(null);
    const c = shapeCentre(sh, g.width);
    setHalo({
      id,
      x: (c.x / g.width) * 100,
      y: (c.y / g.height) * 100,
      d: ((c.r * 2.3) / g.width) * 100,
    });
  };
  const onHover = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    hoverAt = { clientX: e.clientX, clientY: e.clientY };
    if (!hoverRaf) hoverRaf = requestAnimationFrame(hoverCell);
  };
  onCleanup(() => cancelAnimationFrame(hoverRaf));

  // ---- The session portrait at the end of a run (Fun touches) ----
  const [portrait, setPortrait] = createSignal<{
    geometry: CellGeometry;
    color: (id: number) => Rgb;
    fill: (id: number) => number;
    glow: boolean;
    scheme: string;
    stats: PortraitStats;
  } | null>(null);
  // A portrait said before this panel mounted is not shown (a remount); a saved result never gets
  // one (it would carry the last run's figures); leaving the run page closes it.
  let seenPortrait = untrack(life.portrait)?.seq ?? 0;
  let portraitJob = 0;
  onCleanup(() => {
    portraitJob++;
    if (!untrack(props.cells.saved)) life.closePortrait();
  });
  createEffect(() => {
    const p = life.portrait();
    const job = ++portraitJob;
    if (!p) return setPortrait(null);
    if (!portraitDue(p, seenPortrait, untrack(props.cells.saved))) return;
    seenPortrait = p.seq;
    if (!untrack(fun.on)) return;
    const g = untrack(props.cells.geometry);
    if (!g || g.shapes.length === 0) return;
    // Onsets over each cell's whole live trace, read once (not the 2 Hz live ticks), a slice of
    // cells per task so the page stays responsive.
    const end = untrack(props.cells.frame);
    const hist = untrack(props.cells.history);
    void countOnsetsChunked(
      g.shapes.map((sh) => sh.id),
      (id) => hist.range(id, 0, end),
      () => job !== portraitJob,
    ).then((counts) => {
      if (!counts) return;
      const top = Math.max(1, ...counts.values());
      // Live activity (picked, or the run's default) has gone dark by now: the portrait colours
      // each cell by its onsets over the run instead. A scheme the user picked is kept.
      const sc = untrack(mode);
      const byActivity = sc === 'activity' || untrack(chosen) === null;
      const style = untrack(schemeStyle);
      const color = byActivity
        ? (id: number) => activityColor((counts.get(id) ?? 0) / top)
        : style.color;
      setPortrait({
        geometry: g,
        color,
        fill: byActivity ? (id: number) => 0.12 + 0.5 * ((counts.get(id) ?? 0) / top) : () => 0.3,
        glow: byActivity || style.glow,
        scheme: byActivity ? 'activity over the run' : schemeInfo(sc).label,
        stats: {
          cells: g.shapes.length,
          runMs: p.runMs,
          recordingS: props.fps > 0 && end > 0 ? end / props.fps : null,
          mostActive: mostActive(counts),
        },
      });
    });
  });

  // ---- zoom and pan ----
  const stagePoint = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = stage.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };
  const zoomBy = (factor: number, px = 0.5, py = 0.5) => setFov((v) => zoomAt(v, factor, px, py));
  onMount(() => setCard(legendStartsOpen(stage.getBoundingClientRect().width)));
  onMount(() => {
    // Not passive: the wheel zooms the image instead of scrolling the page.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const [px, py] = stagePoint(e);
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoomBy(Math.exp(-dy * WHEEL_ZOOM), px, py);
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    onCleanup(() => stage.removeEventListener('wheel', onWheel));
  });

  let press: { x: number; y: number; id: number; moved: boolean } | null = null;
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    press = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
  };
  const onPointerMove = (e: PointerEvent) => {
    onHover(e);
    if (!press || press.id !== e.pointerId) return;
    const dx = e.clientX - press.x;
    const dy = e.clientY - press.y;
    if (!press.moved && Math.hypot(dx, dy) < CLICK_SLOP) return;
    if (!press.moved) {
      press.moved = true;
      stage.setPointerCapture?.(e.pointerId);
    }
    const r = stage.getBoundingClientRect();
    setFov((v) => panBy(v, dx / r.width, dy / r.height));
    press.x = e.clientX;
    press.y = e.clientY;
  };
  const onPointerUp = (e: PointerEvent) => {
    const p = press;
    press = null;
    if (!p || p.id !== e.pointerId) return;
    stage.releasePointerCapture?.(e.pointerId);
    if (p.moved) return;
    // A click: pick the cell under it (the overlay's rect already includes the zoom).
    const g = props.cells.geometry();
    if (!g) return;
    const rect = overlayCanvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * g.width;
    const y = ((e.clientY - rect.top) / rect.height) * g.height;
    props.cells.select(pickCell(g, x, y));
  };
  const onMinimap = (e: MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setFov((v) => centreOn(v, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height));
  };
  const oneToOne = () => {
    const z = oneToOneZoom(props.width, stage.getBoundingClientRect().width);
    setFov((v) => zoomAt({ ...v, zoom: 1 }, z, 0.5, 0.5));
  };

  const minutes = () => {
    const f = src.frame();
    if (f === null || !(props.fps > 0)) return null;
    return (f + 1) / props.fps / 60;
  };

  return (
    <DashboardPanel id="video" variant="data" class="cala-fov-panel">
      <div class="cala-fov__toolbar">
        <SegmentedControl
          options={[...src.views]}
          value={view()}
          onChange={setView}
          aria-label="View"
          size="sm"
          testid="view-select"
        />
        <RangeControl held={held[view()]} label={label(view())} />
      </div>
      <div class="cala-fov__area">
        <div
          ref={stage}
          class="cala-fov__stage"
          classList={{ 'cala-fov__stage--zoomed': zoomed() }}
          style={{
            'aspect-ratio': `${props.width} / ${props.height}`,
            '--cala-aspect': String(props.width / Math.max(1, props.height)),
          }}
          data-testid="cells-view"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => (press = null)}
          onPointerLeave={() => {
            hoverAt = null;
            setHalo(null);
          }}
        >
          <div class="cala-fov__world" style={{ transform: viewTransform(fov()) }}>
            <canvas ref={video} class="cala-fov__layer" aria-label={label(view())} />
            <canvas
              ref={heat}
              class="cala-heat-layer"
              aria-label="Residual map"
              data-testid="residual-layer"
              style={heatStyle()}
              hidden={!residualMap()}
            />
            <canvas
              ref={overlayCanvas}
              class="cala-fov__layer cala-cells-overlay"
              aria-label="Cells (click one)"
              data-testid="cells-overlay"
            />
            {/* Fun touches over the cells, in the image's own coordinates (they follow zoom). */}
            <div class="cala-fov__fx" aria-hidden="true">
              <For each={blooms()}>
                {(b) => (
                  <span
                    class="cala-bloom"
                    data-testid="cell-bloom"
                    style={{
                      left: `${b.x}%`,
                      top: `${b.y}%`,
                      width: `${b.d}%`,
                      '--bloom-color': b.color,
                    }}
                  />
                )}
              </For>
              <Show when={halo()}>
                {(h) => (
                  <span
                    class="cala-halo"
                    style={{ left: `${h().x}%`, top: `${h().y}%`, width: `${h().d}%` }}
                  />
                )}
              </Show>
              <Show when={shownMoment()?.at} keyed>
                {(a) => (
                  <span
                    class="cala-moment-ring"
                    style={{ left: `${a.x}%`, top: `${a.y}%`, width: `${a.d}%` }}
                  />
                )}
              </Show>
            </div>
          </div>
          <Show when={shownMoment()} keyed>
            {(m) => (
              <div
                class="cala-fov__moment"
                data-kind={m.kind}
                data-testid="fov-milestone"
                aria-hidden="true"
              >
                <span class="cala-fov__moment-title">{m.title}</span>
                <Show when={m.note}>
                  <span class="cala-fov__moment-note">{m.note}</span>
                </Show>
              </div>
            )}
          </Show>
          <Show when={portrait()}>
            {(p) => (
              <SessionPortrait
                geometry={p().geometry}
                color={p().color}
                fill={p().fill}
                glow={p().glow}
                scheme={p().scheme}
                stats={p().stats}
                name={props.name ?? 'Cala session'}
                onClose={() => life.closePortrait()}
              />
            )}
          </Show>
          <Show when={!image() && src.emptyText?.(view())}>
            {(text) => (
              <div class="cala-fov__empty">
                <NeuronSketch size={56} />
                <p>{text()}</p>
              </div>
            )}
          </Show>
          <div
            class="cala-fov__card"
            classList={{ 'cala-fov__card--closed': !card() }}
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              class="cala-fov__chip"
              aria-expanded={card()}
              aria-controls={legendBodyId}
              title={card() ? 'Hide the overlay settings' : 'Show the overlay legend and settings'}
              onClick={() => setCard((v) => !v)}
              data-testid="fov-legend-chip"
            >
              <LegendKey mode={mode()} provisional={props.cells.qcBasis() === 'provisional'} />
              <span class="cala-fov__chip-label">{schemeInfo(mode()).label}</span>
              <span class="cala-fov__chip-caret" aria-hidden="true">
                {card() ? '▴' : '▾'}
              </span>
            </button>
            <div class="cala-fov__card-body" id={legendBodyId} hidden={!card()}>
              <SegmentedControl
                options={OVERLAYS}
                value={overlay()}
                onChange={setOverlay}
                aria-label="Cell overlay"
                size="sm"
                testid="overlay-mode"
              />
              <label class="cala-fov__card-row">
                <span class="cala-fov__card-label">Colour by</span>
                <select
                  class="cala-view-select"
                  aria-label="Colour cells by"
                  data-testid="color-mode"
                  value={mode()}
                  onChange={(e) => setMode(e.currentTarget.value as Scheme)}
                >
                  <For each={Object.keys(COLOR_MODES) as ColorMode[]}>
                    {(m) => <option value={m}>{COLOR_MODES[m].label}</option>}
                  </For>
                  <optgroup label="Display">
                    <For
                      each={(Object.keys(FUN_MODES) as FunMode[]).filter(
                        (m) => fun.on() || !FUN_MODES[m].playful,
                      )}
                    >
                      {(m) => <option value={m}>{FUN_MODES[m].label}</option>}
                    </For>
                  </optgroup>
                </select>
              </label>
              <ColorLegend cells={props.cells} mode={mode()} residual={residualMap()} />
              <label
                class="cala-check cala-fov__card-row"
                title="Residual left after the model, in noise units, per block: hot blocks without an outline are signal no cell explains yet."
              >
                <input
                  type="checkbox"
                  data-testid="residual-toggle"
                  checked={residualMap()}
                  onChange={(e) => setResidualMap(e.currentTarget.checked)}
                />
                Residual heat map
              </label>
            </div>
          </div>
          <Show when={zoomed()}>
            <div
              class="cala-fov__minimap"
              data-testid="fov-minimap"
              title="Click to move the view"
              onPointerDown={(e) => e.stopPropagation()}
              onPointerUp={(e) => e.stopPropagation()}
              onClick={onMinimap}
              style={{ 'aspect-ratio': `${props.width} / ${props.height}` }}
            >
              <canvas ref={minimap} class="cala-fov__layer" aria-hidden="true" />
              <div
                class="cala-fov__minimap-box"
                style={(() => {
                  const [x, y, w, h] = visibleRect(fov());
                  return {
                    left: `${x * 100}%`,
                    top: `${y * 100}%`,
                    width: `${w * 100}%`,
                    height: `${h * 100}%`,
                  };
                })()}
              />
            </div>
          </Show>
          <div class="cala-fov__hud" data-testid="fov-hud">
            {label(view())}
            <Show when={src.frame() !== null}>
              <> &middot; frame {((src.frame() ?? 0) + 1).toLocaleString()}</>
            </Show>
            <Show when={minutes()}>{(m) => <> &middot; {m().toFixed(1)} min</>}</Show>
          </div>
          <Show when={bar()}>
            {(b) => (
              <div class="cala-fov__scale" data-testid="fov-scale-bar" aria-label="Scale bar">
                <span class="cala-fov__scale-label" data-testid="fov-scale-label">
                  {b().label}
                </span>
                <span
                  class="cala-fov__scale-bar"
                  style={{ width: `${(b().fraction * 100).toFixed(3)}cqw` }}
                />
              </div>
            )}
          </Show>
          <div
            class="cala-fov__zoom"
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              aria-label="Zoom out"
              disabled={!zoomed()}
              onClick={() => zoomBy(1 / 1.5)}
            >
              &minus;
            </button>
            <span class="cala-fov__zoom-level" data-testid="fov-zoom">
              {Math.round(fov().zoom * 100)}%
            </span>
            <button
              type="button"
              aria-label="Zoom in"
              disabled={fov().zoom >= MAX_ZOOM}
              onClick={() => zoomBy(1.5)}
            >
              +
            </button>
            <button
              type="button"
              title="Fit the whole field of view"
              onClick={() => setFov(FIT_VIEW)}
            >
              Fit
            </button>
            <button type="button" title="One recording pixel per screen pixel" onClick={oneToOne}>
              1:1
            </button>
          </div>
        </div>
      </div>
      <Show when={props.onsets !== false}>
        <ActivityRibbon activityOn={mode() === 'activity'} onActivity={() => setMode('activity')} />
      </Show>
    </DashboardPanel>
  );
}

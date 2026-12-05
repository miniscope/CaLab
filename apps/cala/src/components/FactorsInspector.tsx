/**
 * The factors inspector of a saved result ("Show factors" in the Result tab's Advanced section;
 * docs/projects.md, "View results"): the session's frames as the compress input kept beside the
 * factors (raw), rebuilt from the factors, and their difference in units of Discover's noise;
 * the leftover-structure map; the two offset tile grids with each tile's rank or explained
 * variance; a window timeline; and, for a clicked tile, its spectrum and components. Every image
 * and chart is on a fixed, declared range.
 */
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  on,
  Show,
  type JSX,
} from 'solid-js';
import { createThemeVersion, resolveCssColor, SegmentedControl } from '@calab/ui';
import { ORANGE_PURPLE_LUT, VIRIDIS_LUT } from '@calab/ui/chart';
import {
  droppedNorm,
  explainedOf,
  finiteMean,
  GREY_LUT,
  LeftoverMean,
  leftoverOf,
  lutToRgba,
  meanRank,
  sampleFramesIn,
  sigmaDiff,
  singularValues,
  tileAt,
  windowAt,
  windowsIn,
  type TileStat,
} from '../lib/factor-inspect.ts';
import type { FactorSource } from '../lib/factor-source.ts';
import type { CellGeometry } from '../lib/cell-overlay.ts';
import type { DisplayRange } from '../lib/frame-display.ts';
import { errMsg } from '../lib/errors.ts';

/** The difference view's fixed range: ± this many σ of Discover's noise map. */
export const DIFF_LIMIT = 3;
/** The leftover map's fixed range: ± this much excess of `(difference / σ)²` over noise. */
export const LEFTOVER_LIMIT = 3;
/** Rank shading's fixed range, components (a tile with more is drawn as this). */
export const RANK_SCALE_MAX = 64;
/** The spectrum's floor: a log axis from this share of the tile's energy up to 1. */
export const SPECTRUM_FLOOR = 1e-4;
/** Components drawn per clicked tile. */
const SHOW_COMPONENTS = 6;

/** The FOV overlay's colours: fixed, like the cell overlay's (they do not follow the theme). */
const GRID_COLOR = ['rgba(255,255,255,0.75)', 'rgba(255,255,255,0.45)'] as const;
const CELL_COLOR = 'rgba(255,255,255,0.9)';
const MISSING_RGBA = [40, 40, 40, 255] as const;

type Mode = 'raw' | 'rebuilt' | 'diff' | 'leftover';
type Shade = 'none' | 'rank' | 'explained';
type Scope = 'window' | 'run';

/** The session the result holds, on the run's frame axis. */
export interface InspectedSession {
  /** The session's first frame on the run's axis (`meta_json.session.start_frame`; 0: one session). */
  start: number;
  frames: number;
  /** The session's index in the run (its noise map). */
  index: number;
}

/** What a scan over every window of the session found. */
interface Scan {
  /** Per window index: its mean rank and mean leftover. */
  windows: Map<number, { rank: number; leftover: number }>;
  /** The frame-weighted mean leftover map of the session. */
  leftover: Float32Array | null;
}

function lutColor(lut: Uint8Array, t: number, alpha = 1): string {
  const i = Math.max(0, Math.min(255, Math.round(t * 255))) * 3;
  return `rgba(${lut[i]},${lut[i + 1]},${lut[i + 2]},${alpha})`;
}

export function FactorsInspector(props: {
  source: FactorSource;
  width: number;
  height: number;
  session: InspectedSession;
  /** The fixed range of raw and rebuilt frames (the export's `fov_max` range: the same domain). */
  range: DisplayRange | null;
  /** Cell outlines, drawn over a clicked tile (null: none). */
  geometry: CellGeometry | null;
  /** What read the rebuilt frames (Extract and the settle, or neither), for the timeline's caption. */
  rebuiltNote: string;
}): JSX.Element {
  /* eslint-disable solid/reactivity */
  const src = props.source;
  const { width, height } = props;
  const px = width * height;
  const sess = props.session;
  /* eslint-enable solid/reactivity */
  const windows = windowsIn(src.info.windows, sess.start, sess.frames);
  const samples = sampleFramesIn(sess.start, sess.start + sess.frames);
  const theme = createThemeVersion();

  const [mode, setMode] = createSignal<Mode>(samples.length > 0 ? 'diff' : 'rebuilt');
  const [frame, setFrame] = createSignal(samples[0] ?? sess.start);
  const [grids, setGrids] = createSignal<[boolean, boolean]>([true, false]);
  const [shade, setShade] = createSignal<Shade>('none');
  const [shadeGrid, setShadeGrid] = createSignal<0 | 1>(0);
  const [scope, setScope] = createSignal<Scope>('window');
  const [picked, setPicked] = createSignal<TileStat | null>(null);
  const [scan, setScan] = createSignal<Scan | null>(null);
  const [scanning, setScanning] = createSignal<number | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  const needsRaw = () => mode() === 'raw' || mode() === 'diff';
  /** In raw and difference views the frame snaps to the nearest kept one. */
  const snap = (f: number): number => {
    if (!needsRaw() || samples.length === 0) return f;
    let best = samples[0];
    for (const s of samples) if (Math.abs(s - f) < Math.abs(best - f)) best = s;
    return best;
  };
  createEffect(on(mode, () => setFrame((f) => snap(f))));

  const current = () => windowAt(windows, frame());
  const [loaded] = createResource(current, async (w) => {
    try {
      setError(null);
      return await src.window(w);
    } catch (err) {
      setError(errMsg(err));
      return undefined;
    }
  });
  /** The decoded window of the current frame (undefined while another one is still shown). */
  const win = createMemo(() => {
    const w = loaded();
    return w && w.window === current() ? w : undefined;
  });
  const [sigma] = createResource(() => src.noiseMap(sess.index, px));
  const [raw] = createResource(
    () => (needsRaw() ? frame() : null),
    (f) => src.sample(f, px),
  );

  /** What the image shows now and why it may be empty. */
  const view = (): { values: Float32Array; lo: number; hi: number; lut: Uint8Array } | string => {
    const w = win();
    const s = sigma();
    const m = mode();
    if (m === 'leftover') {
      if (!s) return "Discover's noise map was not kept for this session.";
      if (scope() === 'run') {
        const l = scan()?.leftover;
        return l
          ? { values: l, lo: -LEFTOVER_LIMIT, hi: LEFTOVER_LIMIT, lut: ORANGE_PURPLE_LUT }
          : 'Scan the windows for the leftover map of the whole session.';
      }
      if (!w) return 'Reading the window…';
      return {
        values: leftoverOf(w.discarded(), s),
        lo: -LEFTOVER_LIMIT,
        hi: LEFTOVER_LIMIT,
        lut: ORANGE_PURPLE_LUT,
      };
    }
    const range = props.range;
    if (m === 'rebuilt') {
      if (!w) return 'Reading the window…';
      if (!range) return 'This export holds no display range for frames.';
      return { values: w.rebuild(frame()), lo: range.lo, hi: range.hi, lut: GREY_LUT };
    }
    const r = raw();
    if (raw.loading) return 'Reading the kept frame…';
    if (!r) return 'This frame was not kept: the run keeps one input frame in 300.';
    if (m === 'raw') {
      if (!range) return 'This export holds no display range for frames.';
      return { values: r, lo: range.lo, hi: range.hi, lut: GREY_LUT };
    }
    if (!s) return "Discover's noise map was not kept for this session.";
    if (!w) return 'Reading the window…';
    return {
      values: sigmaDiff(r, w.rebuild(frame()), s),
      lo: -DIFF_LIMIT,
      hi: DIFF_LIMIT,
      lut: ORANGE_PURPLE_LUT,
    };
  };

  let image!: HTMLCanvasElement;
  let overlay!: HTMLCanvasElement;
  const [empty, setEmpty] = createSignal<string | null>(null);
  createEffect(() => {
    const v = view();
    const ctx = image?.getContext('2d');
    if (!ctx) return;
    if (typeof v === 'string') {
      setEmpty(v);
      ctx.clearRect(0, 0, width, height);
      return;
    }
    setEmpty(null);
    const rgba = lutToRgba(v.values, v.lo, v.hi, v.lut, MISSING_RGBA);
    ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
  });

  createEffect(() => {
    theme();
    const ctx = overlay?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    const w = win();
    if (!w) return;
    const sh = shade();
    const sg = shadeGrid();
    ctx.font = `${Math.max(9, Math.round(w.tile / 5))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const t of w.tiles) {
      if (sh !== 'none' && t.grid === sg) {
        const v = sh === 'rank' ? t.rank / RANK_SCALE_MAX : explainedOf(t);
        if (Number.isFinite(v)) {
          ctx.fillStyle = lutColor(VIRIDIS_LUT, v, 0.35);
          ctx.fillRect(t.x0, t.y0, t.w, t.h);
          ctx.fillStyle = CELL_COLOR;
          const label = sh === 'rank' ? String(t.rank) : `${Math.round(100 * explainedOf(t))}%`;
          ctx.fillText(label, t.x0 + t.w / 2, t.y0 + t.h / 2);
        }
      }
    }
    ctx.lineWidth = 1;
    for (const g of [0, 1] as const) {
      if (!grids()[g]) continue;
      ctx.strokeStyle = GRID_COLOR[g];
      ctx.setLineDash(g === 1 ? [4, 3] : []);
      for (const t of w.tiles)
        if (t.grid === g) ctx.strokeRect(t.x0 + 0.5, t.y0 + 0.5, t.w - 1, t.h - 1);
    }
    ctx.setLineDash([]);
    const p = picked();
    if (p) {
      const geo = props.geometry;
      if (geo) {
        ctx.fillStyle = CELL_COLOR;
        for (const c of geo.shapes) {
          if (c.x1 <= p.x0 || c.x0 >= p.x0 + p.w || c.y1 <= p.y0 || c.y0 >= p.y0 + p.h) continue;
          for (const q of c.contour) ctx.fillRect(q % width, Math.floor(q / width), 1, 1);
        }
      }
      ctx.strokeStyle = resolveCssColor(overlay, 'var(--accent)');
      ctx.lineWidth = 2;
      ctx.strokeRect(p.x0 + 1, p.y0 + 1, p.w - 2, p.h - 2);
    }
  });

  // A picked tile follows the window: the same place on the same grid.
  createEffect(
    on(win, (w) => {
      const p = picked();
      if (!w || !p) return;
      setPicked(w.tiles.find((t) => t.grid === p.grid && t.x0 === p.x0 && t.y0 === p.y0) ?? null);
    }),
  );

  const pick = (e: MouseEvent) => {
    const w = win();
    if (!w) return;
    const r = overlay.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * width);
    const y = Math.floor(((e.clientY - r.top) / r.height) * height);
    setPicked(tileAt(w.tiles, shadeGrid(), x, y));
  };

  async function runScan(): Promise<void> {
    const s = sigma();
    const acc = s ? new LeftoverMean(px) : null;
    const out = new Map<number, { rank: number; leftover: number }>();
    setScanning(0);
    try {
      for (const [i, w] of windows.entries()) {
        const { tiles, discarded } = await src.summary(w);
        const frames =
          Math.min(w.start + w.frames, sess.start + sess.frames) - Math.max(w.start, sess.start);
        const left = s ? leftoverOf(discarded, s) : null;
        if (left && acc) acc.add(left, frames);
        out.set(w.index, { rank: meanRank(tiles), leftover: left ? finiteMean(left) : NaN });
        setScanning(i + 1);
      }
      setScan({ windows: out, leftover: acc?.result() ?? null });
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setScanning(null);
    }
  }

  // The window timeline: the session's windows, its kept frames and the current frame.
  type Colour = 'none' | 'rank' | 'leftover';
  const [colour, setColour] = createSignal<Colour>('none');
  let timeline!: HTMLCanvasElement;
  const TL_H = 28;
  createEffect(() => {
    theme();
    const ctx = timeline?.getContext('2d');
    if (!ctx) return;
    const W = timeline.clientWidth || 600;
    timeline.width = W;
    timeline.height = TL_H;
    const xOf = (f: number) => ((f - sess.start) / Math.max(1, sess.frames)) * W;
    const c = colour();
    const sc = scan();
    const a = resolveCssColor(timeline, 'var(--border-default)');
    const b = resolveCssColor(timeline, 'var(--border-subtle)');
    ctx.clearRect(0, 0, W, TL_H);
    windows.forEach((w, i) => {
      const x0 = xOf(Math.max(w.start, sess.start));
      const x1 = xOf(Math.min(w.start + w.frames, sess.start + sess.frames));
      const st = sc?.windows.get(w.index);
      ctx.fillStyle =
        c === 'rank' && st && Number.isFinite(st.rank)
          ? lutColor(VIRIDIS_LUT, st.rank / RANK_SCALE_MAX)
          : c === 'leftover' && st && Number.isFinite(st.leftover)
            ? lutColor(ORANGE_PURPLE_LUT, (st.leftover / LEFTOVER_LIMIT + 1) / 2)
            : i % 2
              ? a
              : b;
      ctx.fillRect(x0, 6, Math.max(1, x1 - x0 - 1), TL_H - 12);
    });
    ctx.fillStyle = resolveCssColor(timeline, 'var(--text-secondary)');
    for (const f of samples) ctx.fillRect(Math.round(xOf(f)), TL_H - 5, 1, 5);
    ctx.fillRect(0, 0, 2, TL_H);
    ctx.fillStyle = resolveCssColor(timeline, 'var(--accent)');
    ctx.fillRect(Math.round(xOf(frame())) - 1, 0, 2, TL_H);
  });
  const timelinePick = (e: MouseEvent) => {
    const r = timeline.getBoundingClientRect();
    const f = sess.start + Math.round(((e.clientX - r.left) / r.width) * (sess.frames - 1));
    setFrame(snap(Math.max(sess.start, Math.min(sess.start + sess.frames - 1, f))));
  };

  const legend = () => {
    switch (mode()) {
      case 'raw':
      case 'rebuilt':
        return props.range
          ? `Grey ${props.range.lo} (black) to ${props.range.hi} (white), the export's fixed max-image range.`
          : '';
      case 'diff':
        return `(raw − rebuilt) / σ, purple −${DIFF_LIMIT} to orange +${DIFF_LIMIT}, fixed. σ: Discover's per-pixel noise map, the newest of this session.`;
      default:
        return `mean of (difference / σ)² − 1 over the ${scope() === 'run' ? 'session' : 'window'}: 0 is noise only, orange is signal the rank cut dropped (fixed ±${LEFTOVER_LIMIT}).`;
    }
  };

  return (
    <div class="cala-factors" data-testid="factors-inspector">
      <div class="cala-factors__bar">
        <SegmentedControl
          options={[
            {
              value: 'raw',
              label: 'Raw',
              title:
                'The compress input as kept beside the factors: the frame Discover solved (registered, flat field, background floor removed). One frame in 300 is kept.',
            },
            { value: 'rebuilt', label: 'Rebuilt', title: 'The frame rebuilt from the factors.' },
            {
              value: 'diff',
              label: 'Difference',
              title: "(raw − rebuilt) / σ with Discover's noise map, on a fixed ±3σ scale.",
            },
            {
              value: 'leftover',
              label: 'Leftover',
              title:
                'Per pixel, the variance the rank cut removed over σ², minus 1: where compression drops real signal.',
            },
          ]}
          value={mode()}
          onChange={setMode}
          aria-label="Factors view"
          size="sm"
          testid="factors-mode"
        />
        <Show when={mode() === 'leftover'}>
          <SegmentedControl
            options={[
              { value: 'window', label: 'Window', title: 'The current window' },
              {
                value: 'run',
                label: 'Session',
                title: 'Every window of the session, weighted by frames (needs a scan)',
              },
            ]}
            value={scope()}
            onChange={setScope}
            aria-label="Leftover scope"
            size="sm"
          />
        </Show>
      </div>
      <div class="cala-factors__bar">
        <label>
          <input
            type="checkbox"
            checked={grids()[0]}
            onChange={(e) => setGrids([e.currentTarget.checked, grids()[1]])}
          />{' '}
          Grid A
        </label>
        <label>
          <input
            type="checkbox"
            checked={grids()[1]}
            onChange={(e) => setGrids([grids()[0], e.currentTarget.checked])}
          />{' '}
          Grid B (offset half a tile, dashed)
        </label>
        <SegmentedControl
          options={[
            { value: 'none', label: 'No shade' },
            { value: 'rank', label: 'Rank', title: `Components kept, 0 to ${RANK_SCALE_MAX}` },
            {
              value: 'explained',
              label: 'Explained',
              title: "Share of the tile's mean-removed energy the kept components carry, 0 to 100%",
            },
          ]}
          value={shade()}
          onChange={setShade}
          aria-label="Tile shading"
          size="sm"
          testid="factors-shade"
        />
        <SegmentedControl
          options={[
            { value: '0', label: 'A', title: 'Shade and click the tiles of grid A' },
            { value: '1', label: 'B', title: 'Shade and click the tiles of grid B' },
          ]}
          value={String(shadeGrid())}
          onChange={(v) => {
            setShadeGrid(v === '1' ? 1 : 0);
            setPicked(null);
          }}
          aria-label="Tile grid"
          size="sm"
        />
      </div>
      <div
        class="cala-factors__image"
        style={{ 'aspect-ratio': `${width} / ${height}` }}
        data-testid="factors-image"
      >
        <canvas ref={image} width={width} height={height} class="cala-factors__canvas" />
        <canvas
          ref={overlay}
          width={width}
          height={height}
          class="cala-factors__canvas cala-factors__overlay"
          onClick={pick}
          aria-label="Factor tiles: click one for its spectrum and components"
          data-testid="factors-overlay"
        />
        <Show when={empty()}>
          {(t) => (
            <p class="cala-factors__empty cala-muted" data-testid="factors-empty">
              {t()}
            </p>
          )}
        </Show>
      </div>
      <p class="cala-muted cala-factors__legend" data-testid="factors-legend">
        {legend()}
      </p>
      <div class="cala-factors__time">
        <input
          type="range"
          min={sess.start}
          max={sess.start + sess.frames - 1}
          value={frame()}
          onInput={(e) => setFrame(snap(Number(e.currentTarget.value)))}
          aria-label="Frame"
          data-testid="factors-frame"
        />
        <span class="cala-readout" data-testid="factors-readout">
          frame {frame() - sess.start}
          <Show when={current()}>
            {(w) => (
              <>
                {' '}
                · window {w().index} ({w().start - sess.start}–
                {w().start - sess.start + w().frames - 1})
                <Show when={win()}>
                  {(v) => <> · mean rank {meanRank(v().tiles).toFixed(1)}</>}
                </Show>
              </>
            )}
          </Show>
        </span>
      </div>
      <canvas
        ref={timeline}
        class="cala-factors__timeline"
        height={TL_H}
        onClick={timelinePick}
        aria-label="Window timeline"
        data-testid="factors-timeline"
      />
      <div class="cala-factors__bar">
        <span class="cala-muted">Windows coloured by</span>
        <SegmentedControl
          options={[
            { value: 'none', label: 'None' },
            { value: 'rank', label: 'Mean rank', title: `0 to ${RANK_SCALE_MAX}` },
            {
              value: 'leftover',
              label: 'Leftover',
              title: `mean over the pixels, ±${LEFTOVER_LIMIT}`,
            },
          ]}
          value={colour()}
          onChange={setColour}
          aria-label="Timeline colour"
          size="sm"
        />
        <button
          type="button"
          class="btn-secondary btn-small"
          disabled={scanning() !== null}
          onClick={() => void runScan()}
          data-testid="factors-scan"
        >
          {scanning() !== null
            ? `Scanning ${scanning()} / ${windows.length}`
            : scan()
              ? 'Scan again'
              : `Scan ${windows.length} windows`}
        </button>
      </div>
      <p class="cala-muted">
        {windows.length} window{windows.length === 1 ? '' : 's'} of up to{' '}
        {Math.max(0, ...windows.map((w) => w.frames))} frames, cut at the session start; ticks are
        the kept input frames. {props.rebuiltNote}
      </p>
      <Show when={error()}>
        {(e) => (
          <p class="cala-warning" role="alert">
            {e()}
          </p>
        )}
      </Show>
      <Show when={picked() && win() ? { t: picked()!, w: win()! } : null}>
        {(p) => <TileDetail tile={p().t} window={p().w} frame={frame()} />}
      </Show>
    </div>
  );
}

/** A clicked tile: its spectrum with the rank cut, and its spatial and temporal components. */
function TileDetail(props: {
  tile: TileStat;
  window: Awaited<ReturnType<FactorSource['window']>>;
  frame: number;
}): JSX.Element {
  const theme = createThemeVersion();
  const comps = createMemo(() => props.window.components(props.tile.index));
  let spectrum!: HTMLCanvasElement;
  let temporal!: HTMLCanvasElement;
  const SP_W = 280;
  const SP_H = 120;
  createEffect(() => {
    theme();
    const ctx = spectrum?.getContext('2d');
    if (!ctx) return;
    const t = props.tile;
    const c = comps();
    const s = singularValues(c.spatial, t.w * t.h, c.rank);
    const e = t.energy > 0 ? t.energy : 1;
    const bars = [...s].map((v) => (v * v) / e);
    const dropped = droppedNorm(t) ** 2 / e;
    const n = bars.length + 1;
    const bw = SP_W / Math.max(1, n);
    const yOf = (share: number) => {
      const l = Math.log10(Math.max(SPECTRUM_FLOOR, Math.min(1, share)));
      return SP_H - ((l - Math.log10(SPECTRUM_FLOOR)) / -Math.log10(SPECTRUM_FLOOR)) * SP_H;
    };
    ctx.clearRect(0, 0, SP_W, SP_H);
    ctx.fillStyle = resolveCssColor(spectrum, 'var(--stage-discover)');
    bars.forEach((v, i) => ctx.fillRect(i * bw, yOf(v), Math.max(1, bw - 1), SP_H - yOf(v)));
    ctx.fillStyle = resolveCssColor(spectrum, 'var(--text-tertiary)');
    ctx.fillRect(bars.length * bw, yOf(dropped), Math.max(1, bw - 1), SP_H - yOf(dropped));
    ctx.fillStyle = resolveCssColor(spectrum, 'var(--accent)');
    ctx.fillRect(Math.round(bars.length * bw) - 1, 0, 2, SP_H);
  });
  const shown = () => Math.min(SHOW_COMPONENTS, comps().rank);
  const TP_W = 280;
  const TP_ROW = 22;
  createEffect(() => {
    theme();
    const ctx = temporal?.getContext('2d');
    if (!ctx) return;
    const c = comps();
    const k = shown();
    const T = props.window.window.frames;
    const lim = 4 / Math.sqrt(Math.max(1, T));
    temporal.height = Math.max(1, k) * TP_ROW;
    ctx.clearRect(0, 0, TP_W, temporal.height);
    ctx.strokeStyle = resolveCssColor(temporal, 'var(--stage-discover)');
    ctx.lineWidth = 1;
    for (let j = 0; j < k; j++) {
      const mid = j * TP_ROW + TP_ROW / 2;
      ctx.beginPath();
      for (let t = 0; t < T; t++) {
        const v = Math.max(-lim, Math.min(lim, c.temporal[t * c.rank + j]));
        const x = (t / Math.max(1, T - 1)) * TP_W;
        const y = mid - (v / lim) * (TP_ROW / 2 - 1);
        if (t === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.fillStyle = resolveCssColor(temporal, 'var(--accent)');
    const x = ((props.frame - props.window.window.start) / Math.max(1, T - 1)) * TP_W;
    ctx.fillRect(Math.round(x) - 1, 0, 2, temporal.height);
  });
  return (
    <div class="cala-factors__tile" data-testid="factors-tile">
      <h4 class="panel-label">
        Tile {props.tile.grid === 0 ? 'A' : 'B'} at ({props.tile.x0}, {props.tile.y0}) px,{' '}
        {props.tile.w} x {props.tile.h}: rank {props.tile.rank} of {props.tile.svdRank} computed,{' '}
        {Math.round(100 * explainedOf(props.tile))}% of the energy kept
      </h4>
      <canvas
        ref={spectrum}
        width={SP_W}
        height={SP_H}
        aria-label="Singular-value spectrum"
        data-testid="factors-spectrum"
      />
      <p class="cala-muted">
        Spectrum: each kept component's share of the tile's mean-removed energy (s² / energy, log
        axis from {SPECTRUM_FLOOR} to 1); the grey bar right of the cut (accent line) is everything
        the rank cut dropped, together.
      </p>
      <div class="cala-factors__comps" data-testid="factors-spatial">
        <For each={Array.from({ length: shown() }, (_, j) => j)}>
          {(j) => <SpatialComponent tile={props.tile} comps={comps()} j={j} />}
        </For>
      </div>
      <p class="cala-muted">
        Spatial components (unit vectors, purple −4 to orange +4 times 1/√pixels, fixed), largest
        first.
      </p>
      <canvas
        ref={temporal}
        width={TP_W}
        aria-label="Temporal components"
        data-testid="factors-temporal"
      />
      <p class="cala-muted">
        Temporal components of the window (unit vectors, ±4/√frames, fixed); the accent line is the
        current frame.
      </p>
    </div>
  );
}

function SpatialComponent(props: {
  tile: TileStat;
  comps: { rank: number; spatial: Float32Array };
  j: number;
}): JSX.Element {
  let canvas!: HTMLCanvasElement;
  createEffect(() => {
    const ctx = canvas?.getContext('2d');
    if (!ctx) return;
    const { w, h } = props.tile;
    const { rank, spatial } = props.comps;
    const j = props.j;
    const P = w * h;
    let norm = 0;
    for (let p = 0; p < P; p++) norm += spatial[p * rank + j] ** 2;
    norm = Math.sqrt(norm) || 1;
    const unit = new Float32Array(P);
    for (let p = 0; p < P; p++) unit[p] = spatial[p * rank + j] / norm;
    const lim = 4 / Math.sqrt(P);
    ctx.putImageData(new ImageData(lutToRgba(unit, -lim, lim, ORANGE_PURPLE_LUT), w, h), 0, 0);
  });
  return (
    <canvas
      ref={canvas}
      width={props.tile.w}
      height={props.tile.h}
      class="cala-factors__comp"
      aria-label={`Spatial component ${props.j + 1}`}
    />
  );
}

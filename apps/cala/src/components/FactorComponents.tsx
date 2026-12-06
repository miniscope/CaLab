/**
 * The factors inspector's component panel: for the clicked tile of the shown window, its spectrum
 * with the rank cut and one row per kept component (largest first) with its share of the tile's
 * energy, its spatial component, its time course over the window and its lag-1 autocorrelation
 * against the keep rule's cut. Every image and trace is a unit vector on a fixed range; nothing
 * is fitted from the data. The rows are drawn once per window, tile and theme: the current frame
 * moves one marker shared by every row (a CSS variable on the list).
 */
import { createEffect, For, Show, type JSX } from 'solid-js';
import { createThemeVersion, DashboardPanel, Meter, resolveCssColor } from '@calab/ui';
import { ORANGE_PURPLE_LUT } from '@calab/ui/chart';
import {
  droppedNorm,
  explainedOf,
  keepThreshold,
  lutToRgba,
  type ComponentRow,
  type TileStat,
} from '../lib/factor-inspect.ts';
import type { CompressedWindow } from '../workers/compress-types.ts';

/** The spectrum's floor: a log axis from this share of the tile's energy up to 1. */
export const SPECTRUM_FLOOR = 1e-4;
/** Unit-vector display ranges: ± this many times 1/√length (pixels or frames), fixed. */
export const UNIT_LIMIT = 4;

/** A tile's kept components in one window, as the panel draws them. */
export interface TileComponents {
  tile: TileStat;
  window: CompressedWindow;
  rows: ComponentRow[];
  /** Frames of the window (the time courses' length). */
  frames: number;
}

/** A unit vector's fixed display limit: `UNIT_LIMIT / √n`. */
export const unitLimit = (n: number): number => UNIT_LIMIT / Math.sqrt(Math.max(1, n));

/** A share of the tile's energy as a percentage to two significant digits ("—": no energy). */
const fmtShare = (v: number): string =>
  Number.isFinite(v) ? `${Number((100 * v).toPrecision(2))}%` : '—';

const SP_W = 320;
const SP_H = 72;
const TR_W = 240;
const TR_H = 30;

/** The component panel of one tile (see the module comment). */
export function ComponentPanel(props: {
  data: TileComponents;
  /** The frame on screen, on the run's axis (the marker shows when it falls in the window). */
  frame: number;
  /** The slider has moved to another window, still being read: the panel shows the last one. */
  reading: boolean;
  /** The session's first frame on the run's axis: times are from the session start. */
  sessionStart: number;
  /** The recording's frame rate, Hz (NaN: unknown, the axis shows frames). */
  fps: number;
  /** The highlighted component's column (null: none). */
  chosen: number | null;
  onChoose: (j: number | null) => void;
  onClose: () => void;
}): JSX.Element {
  const theme = createThemeVersion();
  const d = () => props.data;
  const cut = () => keepThreshold(d().frames);
  const label = (f: number): string => {
    const rel = f - props.sessionStart;
    return Number.isFinite(props.fps) && props.fps > 0
      ? `${(rel / props.fps).toFixed(1)} s`
      : `frame ${rel}`;
  };
  /** Where the frame marker sits along the time courses, in [0, 1] (null: not in the window). */
  const at = (): number | null => {
    const t = props.frame - d().window.start;
    const T = d().frames;
    return t >= 0 && t < T ? t / Math.max(1, T - 1) : null;
  };

  let spectrum!: HTMLCanvasElement;
  createEffect(() => {
    theme();
    const ctx = spectrum?.getContext('2d');
    if (!ctx) return;
    const { tile, rows } = d();
    const e = tile.energy > 0 ? tile.energy : 1;
    const dropped = droppedNorm(tile) ** 2 / e;
    const n = rows.length + 1;
    const bw = SP_W / n;
    const yOf = (share: number) => {
      const l = Math.log10(Math.max(SPECTRUM_FLOOR, Math.min(1, share)));
      return SP_H - ((l - Math.log10(SPECTRUM_FLOOR)) / -Math.log10(SPECTRUM_FLOOR)) * SP_H;
    };
    const kept = resolveCssColor(spectrum, 'var(--stage-discover)');
    const picked = resolveCssColor(spectrum, 'var(--accent)');
    ctx.clearRect(0, 0, SP_W, SP_H);
    rows.forEach((r, i) => {
      const v = Number.isFinite(r.share) ? r.share : 0;
      ctx.fillStyle = r.j === props.chosen ? picked : kept;
      ctx.fillRect(i * bw, yOf(v), Math.max(1, bw - 1), SP_H - yOf(v));
    });
    ctx.fillStyle = resolveCssColor(spectrum, 'var(--text-tertiary)');
    ctx.fillRect(rows.length * bw, yOf(dropped), Math.max(1, bw - 1), SP_H - yOf(dropped));
    ctx.fillStyle = resolveCssColor(spectrum, 'var(--text-secondary)');
    ctx.fillRect(Math.round(rows.length * bw) - 1, 0, 2, SP_H);
  });

  return (
    <DashboardPanel id="factors-components" variant="data" class="cala-fcomp">
      <div class="cala-fcomp__head" data-testid="factors-tile">
        <h3 class="panel-label cala-fcomp__title">
          Tile {d().tile.grid === 0 ? 'A' : 'B'} at ({d().tile.x0}, {d().tile.y0}) px, {d().tile.w}{' '}
          x {d().tile.h}
        </h3>
        <button
          type="button"
          class="btn-secondary btn-small"
          onClick={() => props.onClose()}
          title="Close the components and show the tabs again"
          data-testid="factors-panel-close"
        >
          Close
        </button>
      </div>
      <p
        class="cala-readout cala-fcomp__summary"
        classList={{ 'cala-fcomp--reading': props.reading }}
        data-testid="factors-panel-summary"
      >
        window {d().window.index} ({label(d().window.start)} to{' '}
        {label(d().window.start + d().frames - 1)}) · rank{' '}
        <span data-testid="factors-panel-rank">{d().tile.rank}</span> of {d().tile.svdRank} computed
        · {Math.round(100 * explainedOf(d().tile))}% explained
        <Show when={props.reading}> · reading the next window</Show>
      </p>
      <figure
        class="cala-fcomp__fig"
        title={`Each kept component's share of the tile's mean-removed energy (s² / energy), log axis from ${SPECTRUM_FLOOR} to 1; the grey bar right of the cut line is everything the rank cut dropped, together.`}
      >
        <canvas
          ref={spectrum}
          width={SP_W}
          height={SP_H}
          class="cala-fcomp__spectrum"
          aria-label="Singular-value spectrum"
          data-testid="factors-spectrum"
        />
        <figcaption class="cala-muted">
          Spectrum: s² / energy, log {SPECTRUM_FLOOR} to 1; grey: dropped
        </figcaption>
      </figure>
      <div class="cala-fcomp__cols cala-muted" aria-hidden="true">
        <span>#</span>
        <span>Spatial</span>
        <span class="cala-fcomp__axis">
          <span>{label(d().window.start)}</span>
          <span>{label(d().window.start + d().frames - 1)}</span>
        </span>
        <span>Share · lag-1</span>
      </div>
      <div
        class="cala-fcomp__list"
        classList={{ 'cala-fcomp__list--off': at() === null }}
        style={{ '--fc-frame': String(at() ?? 0) }}
        data-testid="factors-components"
      >
        <Show
          when={d().rows.length > 0}
          fallback={
            <p class="cala-muted cala-fcomp__none">
              No component kept: the tile is stored as its mean over the window.
            </p>
          }
        >
          <For each={d().rows}>
            {(row) => (
              <ComponentRowView
                row={row}
                tile={d().tile}
                cut={cut()}
                theme={theme()}
                chosen={props.chosen === row.j}
                onClick={() => props.onChoose(props.chosen === row.j ? null : row.j)}
              />
            )}
          </For>
        </Show>
      </div>
      <p class="cala-muted cala-fcomp__note">
        Unit vectors on fixed ranges: spatial purple −{UNIT_LIMIT} to orange +{UNIT_LIMIT} ×
        1/√pixels, time ±{UNIT_LIMIT}/√frames; the line is the frame on screen. Kept when lag-1 &gt;{' '}
        {cut().toFixed(2)} (max of 0.2 and 4/√frames). Click a row to tint it on the image.
      </p>
    </DashboardPanel>
  );
}

function ComponentRowView(props: {
  row: ComponentRow;
  tile: TileStat;
  cut: number;
  theme: number;
  chosen: boolean;
  onClick: () => void;
}): JSX.Element {
  let spatial!: HTMLCanvasElement;
  let trace!: HTMLCanvasElement;
  createEffect(() => {
    const ctx = spatial?.getContext('2d');
    if (!ctx) return;
    const { w, h } = props.tile;
    const lim = unitLimit(w * h);
    ctx.putImageData(
      new ImageData(lutToRgba(props.row.spatial, -lim, lim, ORANGE_PURPLE_LUT), w, h),
      0,
      0,
    );
  });
  createEffect(() => {
    void props.theme;
    const ctx = trace?.getContext('2d');
    if (!ctx) return;
    const v = props.row.temporal;
    const T = v.length;
    const lim = unitLimit(T);
    const mid = TR_H / 2;
    ctx.clearRect(0, 0, TR_W, TR_H);
    ctx.fillStyle = resolveCssColor(trace, 'var(--border-subtle)');
    ctx.fillRect(0, Math.round(mid), TR_W, 1);
    ctx.strokeStyle = resolveCssColor(trace, 'var(--stage-discover)');
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let t = 0; t < T; t++) {
      const x = (t / Math.max(1, T - 1)) * TR_W;
      const y = mid - (Math.max(-lim, Math.min(lim, v[t])) / lim) * (mid - 1);
      if (t === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  });
  const n = () => props.row.j + 1;
  return (
    // The whole row takes the click; its number is the button keyboards and screen readers use.
    <div
      class="cala-fcomp__row"
      classList={{ 'cala-fcomp__row--chosen': props.chosen }}
      onClick={() => props.onClick()}
      title={`Component ${n()}: click to tint its spatial component over the tile on the image`}
      data-testid="factors-component-row"
    >
      <button
        type="button"
        class="cala-fcomp__num num"
        aria-pressed={props.chosen}
        aria-label={`Tint component ${n()} over the tile on the image`}
        data-testid="factors-component-pick"
      >
        {n()}
      </button>
      <canvas
        ref={spatial}
        width={props.tile.w}
        height={props.tile.h}
        class="cala-fcomp__spatial"
        aria-label={`Spatial component ${n()}`}
        data-testid="factors-component-spatial"
      />
      <span class="cala-fcomp__trace">
        <canvas
          ref={trace}
          width={TR_W}
          height={TR_H}
          aria-label={`Time course of component ${n()}`}
          data-testid="factors-component-trace"
        />
        <span class="cala-fcomp__marker" />
      </span>
      <span class="cala-fcomp__stats">
        <span class="num" data-testid="factors-component-share">
          {fmtShare(props.row.share)}
        </span>
        <Meter
          value={props.row.rho}
          min={0}
          max={1}
          target={props.cut}
          targetTitle={`kept above ${props.cut.toFixed(2)}`}
          size="sm"
          label={`Lag-1 autocorrelation of component ${n()}`}
          format={(v) => v.toFixed(2)}
        />
        <span class="num cala-muted" data-testid="factors-component-rho">
          {props.row.rho.toFixed(2)} / {props.cut.toFixed(2)}
        </span>
      </span>
    </div>
  );
}

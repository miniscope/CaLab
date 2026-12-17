/**
 * Layout shared by the two time plots of Data visualization (neural data; behavior and position):
 * the same left gutter and right padding put their time axes in line, one cursor line shows the
 * hovered time in both, and the helpers here size a canvas, split its height into lanes and draw
 * the axis. Each plot draws its own lanes.
 */
import { onCleanup } from 'solid-js';
import { resolveCssColor } from '@calab/ui';
import { OKABE_ITO } from '@calab/ui/palette';
import type { TimeWindow } from './timeline-model.ts';

/** Space left of the plots for lane names; right padding keeps the last axis label inside. */
export const GUTTER = 120;
export const PAD_R = 8;
export const AXIS_H = 20;
const LANE_GAP = 4;

/** One color per picked cell, in pick order; the heat map's side ticks use the same colors. */
export const SERIES = [
  OKABE_ITO.blue,
  OKABE_ITO.vermillion,
  OKABE_ITO.bluishGreen,
  OKABE_ITO.reddishPurple,
  OKABE_ITO.orange,
  OKABE_ITO.skyBlue,
];

/** Ticks at a round step: about `n` of them in `[a, b]`. */
export function ticks(a: number, b: number, n: number): number[] {
  const raw = (b - a) / n;
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
  const step = steps.find((s) => s >= raw) ?? steps[steps.length - 1];
  const out: number[] = [];
  for (let t = Math.ceil(a / step) * step; t <= b + 1e-9; t += step) out.push(t);
  return out;
}

export const fmt = (v: number): string =>
  Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toPrecision(2);

/** The text cut to `maxPx` wide with an ellipsis, as little as it takes; whole when it fits. */
export function fitText(ctx: CanvasRenderingContext2D, text: string, maxPx: number): string {
  if (ctx.measureText(text).width <= maxPx) return text;
  let n = text.length - 1;
  while (n > 1 && ctx.measureText(`${text.slice(0, n)}…`).width > maxPx) n--;
  return `${text.slice(0, n)}…`;
}

/** A lane's share of the height: a fixed number of px, or a weight of what the fixed lanes leave. */
export interface LaneSpec {
  px?: number;
  weight?: number;
}

/**
 * The `[top, bottom]` of each lane, stacked from `top` with a small gap, in a canvas `height` px
 * tall that ends with the time axis. Weighted lanes share what the fixed ones and the axis leave
 * (at least 12 px each); the second value is the y of the axis.
 */
export function splitLanes(
  height: number,
  lanes: readonly LaneSpec[],
): { lanes: [number, number][]; axis: number } {
  const fixed = lanes.reduce((s, l) => s + (l.px ?? 0), 0);
  const weights = lanes.reduce((s, l) => s + (l.px === undefined ? (l.weight ?? 1) : 0), 0);
  const free = height - 4 - AXIS_H - 6 - fixed - LANE_GAP * lanes.length;
  const out: [number, number][] = [];
  let y = 4;
  for (const l of lanes) {
    const h = l.px ?? Math.max(12, (free * (l.weight ?? 1)) / (weights || 1));
    out.push([y, y + h]);
    y += h + LANE_GAP;
  }
  return { lanes: out, axis: y + 2 };
}

/** What a plot's draw needs: a sized canvas context and the time-to-x map every plot shares. */
export interface PlotFrame {
  ctx: CanvasRenderingContext2D;
  cssW: number;
  cssH: number;
  plotW: number;
  xOf: (t: number) => number;
  col: (cssVar: string) => string;
  ink2: string;
  line: string;
}

/** Size the canvas to its box (at the screen's pixel ratio), clear it and give the shared map. */
export function beginPlot(canvas: HTMLCanvasElement, w: TimeWindow): PlotFrame | null {
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 800;
  const cssH = canvas.clientHeight || 200;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const col = (v: string) => resolveCssColor(canvas, v);
  ctx.fillStyle = col('var(--surface, #ffffff)');
  ctx.fillRect(0, 0, cssW, cssH);
  ctx.font = '11px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  const plotW = Math.max(10, Math.floor(cssW - GUTTER - PAD_R));
  return {
    ctx,
    cssW,
    cssH,
    plotW,
    xOf: (t) => GUTTER + ((t - w.t0) / (w.t1 - w.t0)) * plotW,
    col,
    ink2: col('var(--ink-2, #5c5c5c)'),
    line: col('var(--line, #e6e6e6)'),
  };
}

/** A lane's frame and its name in the gutter. */
export function laneFrame(f: PlotFrame, y0: number, y1: number, name?: string): void {
  f.ctx.strokeStyle = f.line;
  f.ctx.lineWidth = 1;
  f.ctx.strokeRect(GUTTER + 0.5, y0 + 0.5, f.plotW - 1, y1 - y0 - 1);
  if (name) laneLabel(f, name, y0, y1);
}

export function laneLabel(f: PlotFrame, text: string, y0: number, y1: number): void {
  f.ctx.fillStyle = f.ink2;
  f.ctx.textAlign = 'right';
  f.ctx.fillText(fitText(f.ctx, text, GUTTER - 10), GUTTER - 6, (y0 + y1) / 2);
}

/** The time axis at `axisY`, in seconds from `origin` (the first neural frame). */
export function drawAxis(f: PlotFrame, w: TimeWindow, origin: number, axisY: number): void {
  const { ctx } = f;
  ctx.fillStyle = f.ink2;
  ctx.strokeStyle = f.line;
  ctx.lineWidth = 1;
  for (const t of ticks(w.t0 - origin, w.t1 - origin, Math.max(3, Math.floor(f.plotW / 90)))) {
    const x = f.xOf(t + origin);
    ctx.beginPath();
    ctx.moveTo(x + 0.5, axisY);
    ctx.lineTo(x + 0.5, axisY + 4);
    ctx.stroke();
    ctx.textAlign = x > GUTTER + f.plotW - 24 ? 'right' : 'center';
    ctx.fillText(`${fmt(t)} s`, x, axisY + 12);
  }
}

/** The hover line, drawn the same way in every plot. */
export function drawCursor(f: PlotFrame, hover: number | null, y0: number, y1: number): void {
  if (hover === null) return;
  f.ctx.strokeStyle = f.ink2;
  f.ctx.lineWidth = 1;
  f.ctx.beginPath();
  f.ctx.moveTo(f.xOf(hover) + 0.5, y0);
  f.ctx.lineTo(f.xOf(hover) + 0.5, y1);
  f.ctx.stroke();
}

/** The time under a pointer event on a plot canvas, for a window `w`. */
export function timeAt(e: PointerEvent, canvas: HTMLCanvasElement, w: TimeWindow): number {
  const r = canvas.getBoundingClientRect();
  const plotW = r.width - GUTTER - PAD_R;
  return w.t0 + ((e.clientX - r.left - GUTTER) / plotW) * (w.t1 - w.t0);
}

/** Call `draw` when the canvas's box changes size (the grid, the expanded view, the window). */
export function redrawOnResize(canvas: HTMLCanvasElement, draw: () => void): void {
  if (typeof ResizeObserver === 'undefined') return;
  const ro = new ResizeObserver(draw);
  ro.observe(canvas);
  onCleanup(() => ro.disconnect());
}

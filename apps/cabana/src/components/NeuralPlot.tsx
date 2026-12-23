import type { Component } from 'solid-js';
import { createEffect, createMemo, createSignal, For, on, Show, untrack } from 'solid-js';
import { StatusNote, createThemeVersion } from '@calab/ui';
import { VIRIDIS_LUT, viridisCss } from '@calab/ui/chart';
import { load } from '../lib/project-store.ts';
import {
  columnMeans,
  defaultValueRange,
  fitRange,
  framesIn,
  unit,
  type TimeWindow,
  type ValueRange,
} from '../lib/timeline-model.ts';
import { hover, picked, sessionWindow, setHover, toggleCell } from '../lib/viz-window.ts';
import {
  GUTTER,
  SERIES,
  beginPlot,
  drawAxis,
  drawCursor,
  fmt,
  laneFrame,
  redrawOnResize,
  splitLanes,
  timeAt,
} from '../lib/time-plot.ts';

const LANES = [{ weight: 3 }, { weight: 2 }];

/**
 * The neural data on the shared time window: a heat map of every cell on one fixed range and the
 * traces of the picked cells on the same range. The range is set at load and changes only by
 * "Fit" (to the window on screen) or "Reset". Clicking a heat map row picks that cell.
 */
export const NeuralPlot: Component = () => {
  let canvas: HTMLCanvasElement | undefined;
  const theme = createThemeVersion();
  const activity = () => {
    const l = load();
    return l.state === 'ready' ? l.activity : null;
  };
  const inputProblem = (): string => {
    const l = load();
    if (l.state === 'loading') return 'Reading the session...';
    if (l.state === 'ready') return l.activityError ?? 'The session has no neural data.';
    return '';
  };
  const span = createMemo(() => {
    const a = activity();
    return a ? { lo: a.frameTimes[0], hi: a.frameTimes[a.frames - 1] } : { lo: 0, hi: 1 };
  });
  const win = createMemo<TimeWindow>(() => sessionWindow(span().lo, span().hi));
  const [fitted, setFitted] = createSignal<ValueRange | null>(null);
  const loadRange = createMemo<ValueRange | null>(() => {
    const a = activity();
    return a ? defaultValueRange(a.values) : null;
  });
  const range = (): ValueRange => fitted() ?? loadRange() ?? { lo: 0, hi: 1 };
  createEffect(on(activity, () => setFitted(null)));
  const fit = () => {
    const a = activity();
    if (a)
      setFitted(
        fitRange(a.values, (r) => r, a.cellIds.length, a.frames, a.frameTimes, win(), range()),
      );
  };

  const draw = () => {
    theme();
    const a = activity();
    const w = win();
    const r = range();
    if (!canvas) return;
    const f = beginPlot(canvas, w);
    if (!f || !a) return;
    const { ctx, plotW } = f;
    const L = splitLanes(f.cssH, LANES);
    const [heat, trace] = L.lanes;

    // Heat map: one row per cell, columns are the mean of the frames in each pixel column.
    const cells = a.cellIds.length;
    const img = new ImageData(plotW, cells);
    for (let row = 0; row < cells; row++) {
      const means = columnMeans(a.values, row, a.frames, a.frameTimes, w, plotW);
      for (let c = 0; c < plotW; c++) {
        const o = (row * plotW + c) * 4;
        if (Number.isNaN(means[c])) {
          img.data[o + 3] = 0;
          continue;
        }
        const i = Math.round(unit(means[c], r) * 255);
        img.data[o] = VIRIDIS_LUT[i * 3];
        img.data[o + 1] = VIRIDIS_LUT[i * 3 + 1];
        img.data[o + 2] = VIRIDIS_LUT[i * 3 + 2];
        img.data[o + 3] = 255;
      }
    }
    const off = document.createElement('canvas');
    off.width = plotW;
    off.height = cells;
    off.getContext('2d')?.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(off, GUTTER, heat[0], plotW, heat[1] - heat[0]);
    laneFrame(f, heat[0], heat[1], `${cells} cells`);
    const rowH = (heat[1] - heat[0]) / cells;
    picked().forEach((row, i) => {
      ctx.fillStyle = SERIES[i % SERIES.length];
      ctx.fillRect(GUTTER - 4, heat[0] + row * rowH, 3, Math.max(2, rowH));
    });

    // Traces of the picked cells on the heat map's range.
    laneFrame(f, trace[0], trace[1], 'traces');
    const [f0, f1] = framesIn(a.frameTimes, w);
    const yOf = (v: number) => trace[1] - 1 - unit(v, r) * (trace[1] - trace[0] - 2);
    const stride = Math.max(1, Math.floor((f1 - f0) / (plotW * 2)));
    picked().forEach((row, i) => {
      ctx.strokeStyle = SERIES[i % SERIES.length];
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      let pen = false;
      for (let k = f0; k < f1; k += stride) {
        const v = a.values[row * a.frames + k];
        if (!Number.isFinite(v)) {
          pen = false;
          continue;
        }
        const x = f.xOf(a.frameTimes[k]);
        if (pen) ctx.lineTo(x, yOf(v));
        else ctx.moveTo(x, yOf(v));
        pen = true;
      }
      ctx.stroke();
    });
    ctx.fillStyle = f.ink2;
    ctx.textAlign = 'left';
    ctx.fillText(fmt(r.hi), GUTTER + 3, trace[0] + 6);
    ctx.fillText(fmt(r.lo), GUTTER + 3, trace[1] - 6);

    drawAxis(f, w, span().lo, L.axis);
    drawCursor(f, hover(), heat[0], L.axis);
  };
  createEffect(draw);

  const onClick = (e: MouseEvent) => {
    const a = activity();
    if (!a || !canvas) return;
    const b = canvas.getBoundingClientRect();
    const [heat] = splitLanes(b.height, LANES).lanes;
    const y = e.clientY - b.top;
    if (y < heat[0] || y > heat[1] || e.clientX - b.left < GUTTER) return;
    const row = Math.floor(((y - heat[0]) / (heat[1] - heat[0])) * a.cellIds.length);
    toggleCell(Math.min(a.cellIds.length - 1, row));
  };
  const onMove = (e: PointerEvent) => {
    if (!canvas) return;
    const t = timeAt(e, canvas, win());
    setHover(t >= win().t0 && t <= win().t1 ? t : null);
  };

  const readout = createMemo(() => {
    const a = activity();
    const h = hover();
    if (!a || h === null) return null;
    const [first] = framesIn(a.frameTimes, { t0: h, t1: h + 1 });
    const fi = Math.min(first, a.frames - 1);
    return {
      t: h - span().lo,
      cells: picked().map((row) => ({ id: a.cellIds[row], v: a.values[row * a.frames + fi] })),
    };
  });
  const gradient = `linear-gradient(to right, ${[0, 0.25, 0.5, 0.75, 1].map(viridisCss).join(', ')})`;

  return (
    <div class="viz-plot" data-testid="timeline">
      <Show when={activity()} fallback={<StatusNote tone="warning">{inputProblem()}</StatusNote>}>
        <div class="viz-plot__bar" data-testid="timeline-range">
          <span class="viz-plot__scale" style={{ background: gradient }} aria-hidden="true" />
          <span>
            {fmt(range().lo)} to {fmt(range().hi)} ({fitted() ? 'fitted by you' : 'set at load'})
          </span>
          <button
            type="button"
            class="btn-secondary btn-small"
            data-testid="timeline-fit"
            onClick={fit}
          >
            Fit range to window
          </button>
          <button
            type="button"
            class="btn-secondary btn-small"
            data-testid="timeline-reset"
            disabled={!fitted()}
            onClick={() => setFitted(null)}
          >
            Reset range
          </button>
          <span class="viz-plot__readout" aria-live="off">
            <Show
              when={readout()}
              fallback={
                <span class="viz-plot__muted">
                  Hover for values. Click a heat map row to show its trace.
                </span>
              }
            >
              {(r) => (
                <>
                  <span>{r().t.toFixed(2)} s</span>
                  <For each={r().cells}>
                    {(c, i) => (
                      <span style={{ color: SERIES[i() % SERIES.length] }}>
                        cell {c.id}: {fmt(c.v)}
                      </span>
                    )}
                  </For>
                </>
              )}
            </Show>
          </span>
        </div>
        <div class="viz-plot__canvas">
          <canvas
            ref={(el) => {
              canvas = el;
              redrawOnResize(el, () => untrack(draw));
            }}
            data-testid="timeline-canvas"
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
            onClick={onClick}
          />
        </div>
      </Show>
    </div>
  );
};

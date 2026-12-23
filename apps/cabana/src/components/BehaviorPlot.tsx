import type { Component } from 'solid-js';
import { createEffect, createMemo, createSignal, on, Show, untrack } from 'solid-js';
import type { PreprocessedArrays } from '../workers/cabana-types.ts';
import { StatusNote, createThemeVersion } from '@calab/ui';
import { OKABE_ITO } from '@calab/ui/palette';
import {
  MARKER_COLOR,
  TRACE_COLOR,
  plotRows,
  boutColor,
  frameLabelLanes,
} from '../lib/behavior-rows.ts';
import { isShown, rowKey } from '../lib/viz-display.ts';
import type { NeuralEpochSet } from '../lib/prepare-behavior.ts';
import { load, prepared } from '../lib/project-store.ts';
import { params } from '../lib/settings-store.ts';
import {
  defaultSpeedMax,
  fitRange,
  framesIn,
  unit,
  type TimeWindow,
  type ValueRange,
} from '../lib/timeline-model.ts';
import { hover, sessionWindow, setHover } from '../lib/viz-window.ts';
import {
  GUTTER,
  beginPlot,
  drawAxis,
  drawCursor,
  fmt,
  laneFrame,
  laneLabel,
  redrawOnResize,
  splitLanes,
  timeAt,
  type LaneSpec,
  type PlotFrame,
} from '../lib/time-plot.ts';
import { annotationSpans } from '../lib/viz-flags.ts';
import { BehaviorLegend } from './BehaviorLegend.tsx';
import { Note } from './Note.tsx';

const SET_PX = 14;
const MARKER_PX = 18;

/** Draw `values` over the lane `[y0, y1]` on `r` as a line, breaking it at untracked samples. */
function drawLine(
  f: PlotFrame,
  lane: readonly [number, number],
  r: ValueRange,
  values: ArrayLike<number>,
  times: ArrayLike<number>,
  w: TimeWindow,
  color: string,
): void {
  const { ctx } = f;
  const [f0, f1] = framesIn(times, w);
  const stride = Math.max(1, Math.floor((f1 - f0) / (f.plotW * 2)));
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  let pen = false;
  for (let k = f0; k < f1; k += stride) {
    const v = values[k];
    if (!Number.isFinite(v)) {
      pen = false;
      continue;
    }
    const y = lane[1] - 1 - unit(v, r) * (lane[1] - lane[0] - 2);
    if (pen) ctx.lineTo(f.xOf(times[k]), y);
    else ctx.moveTo(f.xOf(times[k]), y);
    pen = true;
  }
  ctx.stroke();
}

type Lane = readonly [number, number];

/** The position lane: x and y (each when shown) with untracked frames shaded. */
function drawPosition(
  f: PlotFrame,
  a: { frames: number; frameTimes: ArrayLike<number> },
  pre: PreprocessedArrays,
  pos: Lane,
  w: TimeWindow,
  show: { x: boolean; y: boolean },
): void {
  const { ctx } = f;
  const e = pre.info.extent_cm;
  // Untracked frames are shaded in the position lane.
  ctx.fillStyle = f.col('var(--status-warning-mark, #e09800)');
  ctx.globalAlpha = 0.25;
  const [f0, f1] = framesIn(a.frameTimes, w);
  let run = -1;
  for (let k = f0; k <= f1; k++) {
    const off = k < f1 && pre.tracked[k] === 0;
    if (off && run < 0) run = k;
    if (!off && run >= 0) {
      const x0 = f.xOf(a.frameTimes[run]);
      ctx.fillRect(x0, pos[0], Math.max(1, f.xOf(a.frameTimes[k - 1]) - x0), pos[1] - pos[0]);
      run = -1;
    }
  }
  ctx.globalAlpha = 1;
  laneFrame(f, pos[0], pos[1], 'x, y (cm)');
  // x and y share the lane, each on its own declared range.
  if (show.x) drawLine(f, pos, { lo: e[0], hi: e[1] }, pre.xCm, a.frameTimes, w, TRACE_COLOR.x);
  if (show.y) drawLine(f, pos, { lo: e[2], hi: e[3] }, pre.yCm, a.frameTimes, w, TRACE_COLOR.y);
}

/** The speed lane with the floor of "moving". */
function drawSpeed(
  f: PlotFrame,
  a: { frameTimes: ArrayLike<number> },
  pre: PreprocessedArrays,
  sp: Lane,
  w: TimeWindow,
  speed: ValueRange,
): void {
  const { ctx, plotW } = f;
  laneFrame(f, sp[0], sp[1], 'speed (cm/s)');
  drawLine(f, sp, speed, pre.speedCmS, a.frameTimes, w, TRACE_COLOR.speed);
  ctx.fillStyle = f.ink2;
  ctx.textAlign = 'left';
  ctx.fillText(fmt(speed.hi), GUTTER + 3, sp[0] + 6);
  ctx.fillText(fmt(speed.lo), GUTTER + 3, sp[1] - 6);
  // The speed floor of "moving".
  const floorY = sp[1] - 1 - unit(params().preprocess.speed.min_cm_s, speed) * (sp[1] - sp[0] - 2);
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = f.ink2;
  ctx.beginPath();
  ctx.moveTo(GUTTER, floorY);
  ctx.lineTo(GUTTER + plotW, floorY);
  ctx.stroke();
  ctx.setLineDash([]);
}

/** Shade the flagged times of the window over `[y0, y1]`, amber, under the lanes' own drawing. */
function shadeFlags(
  f: PlotFrame,
  spans: readonly { start_s: number; stop_s: number }[],
  w: TimeWindow,
  y0: number,
  y1: number,
): void {
  f.ctx.fillStyle = f.col('var(--status-warning-mark, #e09800)');
  f.ctx.globalAlpha = 0.18;
  for (const s of spans) {
    if (s.stop_s < w.t0 || s.start_s > w.t1) continue;
    const x0 = Math.max(GUTTER, f.xOf(Math.min(s.start_s, s.stop_s)));
    const x1 = Math.min(GUTTER + f.plotW, f.xOf(Math.max(s.start_s, s.stop_s)));
    f.ctx.fillRect(x0, y0, Math.max(2, x1 - x0), y1 - y0);
  }
  f.ctx.globalAlpha = 1;
}

/**
 * Behavior and position on the shared time window: x and y, speed with its "moving" floor, one
 * lane per epoch set and the time markers. Untracked frames are shaded in the position lane.
 */
export const BehaviorPlot: Component = () => {
  let canvas: HTMLCanvasElement | undefined;
  const theme = createThemeVersion();
  const activity = () => {
    const l = load();
    return l.state === 'ready' ? l.activity : null;
  };
  const span = createMemo(() => {
    const a = activity();
    return a ? { lo: a.frameTimes[0], hi: a.frameTimes[a.frames - 1] } : { lo: 0, hi: 1 };
  });
  const win = createMemo<TimeWindow>(() => sessionWindow(span().lo, span().hi));
  const [fitted, setFitted] = createSignal<ValueRange | null>(null);
  const speed = (): ValueRange => fitted() ?? { lo: 0, hi: defaultSpeedMax(params()) };
  createEffect(on(activity, () => setFitted(null)));
  const fit = () => {
    const a = activity();
    const sp = prepared()?.pre?.speedCmS;
    if (!a || !sp) return;
    const r = fitRange(sp, () => 0, 1, a.frames, a.frameTimes, win(), speed());
    setFitted({ lo: 0, hi: r.hi });
  };

  /** Epoch sets then frame label columns, each drawn as one lane when its row is shown. */
  const lanes = createMemo(() => [
    ...(prepared()?.epochs ?? []).map((set) => ({ key: rowKey('epoch', set.name), set })),
    ...frameLabelLanes(prepared()).map((set) => ({ key: rowKey('label', set.name), set })),
  ]);
  const shownLanes = (): NeuralEpochSet[] =>
    lanes()
      .filter((l) => isShown(l.key))
      .map((l) => l.set);
  const markers = () =>
    (prepared()?.markers ?? []).filter((m) => isShown(rowKey('marker', m.name)));
  const hasPosition = () => !!prepared()?.pre;
  const hasBehavior = () => plotRows(prepared()).length > 0;
  const trace = (name: 'x' | 'y' | 'speed') => hasPosition() && isShown(rowKey('trace', name));
  const posLane = () => trace('x') || trace('y');
  const laneSpecs = (): LaneSpec[] => [
    ...(posLane() ? [{ weight: 2 }] : []),
    ...(trace('speed') ? [{ weight: 1.4 }] : []),
    ...shownLanes().map(() => ({ px: SET_PX })),
    ...(markers().length > 0 ? [{ px: MARKER_PX }] : []),
  ];

  const draw = () => {
    theme();
    const a = activity();
    const w = win();
    const pre = prepared()?.pre;
    if (!canvas) return;
    const f = beginPlot(canvas, w);
    if (!f || !a) return;
    const { ctx, plotW } = f;
    const L = splitLanes(f.cssH, laneSpecs());
    const nTrace = Number(posLane()) + Number(trace('speed'));
    const rest = L.lanes.slice(nTrace);
    const laneSets = shownLanes();
    const sets = rest.slice(0, laneSets.length);
    const mk = markers().length > 0 ? rest[laneSets.length] : null;
    const top = L.lanes.length > 0 ? L.lanes[0][0] : 0;
    const flagged = [
      ...(prepared()?.qcSpans ?? []),
      ...annotationSpans(prepared()?.annotatedEpochs ?? [], prepared()?.behaviorQc ?? null),
    ];
    shadeFlags(f, flagged, w, top, L.axis - 2);
    if (pre && posLane()) drawPosition(f, a, pre, L.lanes[0], w, { x: trace('x'), y: trace('y') });
    if (pre && trace('speed')) drawSpeed(f, a, pre, L.lanes[Number(posLane())], w, speed());
    // Epoch sets and frame labels: one lane each, a rectangle per bout colored by label.
    laneSets.forEach((set, i) => {
      const [y0, y1] = sets[i];
      laneLabel(f, set.name, y0, y1);
      const names = [...new Set(set.bouts.map((b) => b.label))];
      for (const b of set.bouts) {
        if (b.stop_s < w.t0 || b.start_s > w.t1) continue;
        const x0 = Math.max(GUTTER, f.xOf(b.start_s));
        const x1 = Math.min(GUTTER + plotW, f.xOf(b.stop_s));
        ctx.fillStyle = boutColor(names.indexOf(b.label));
        ctx.globalAlpha = 0.85;
        ctx.fillRect(x0, y0, Math.max(1, x1 - x0), y1 - y0);
        ctx.globalAlpha = 1;
        if (x1 - x0 > 40) {
          ctx.fillStyle = OKABE_ITO.black;
          ctx.textAlign = 'left';
          ctx.fillText(b.label, x0 + 3, (y0 + y1) / 2);
        }
      }
    });
    // Markers: a line through every lane and the label in the marker lane.
    for (const set of markers()) {
      for (const ev of set.events) {
        if (ev.time_s < w.t0 || ev.time_s > w.t1) continue;
        const x = f.xOf(ev.time_s);
        ctx.strokeStyle = MARKER_COLOR;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + 0.5, top);
        ctx.lineTo(x + 0.5, L.axis);
        ctx.stroke();
        if (mk) {
          ctx.fillStyle = f.ink2;
          ctx.textAlign = 'left';
          ctx.fillText(`${set.name}: ${ev.label}`, x + 3, (mk[0] + mk[1]) / 2);
        }
      }
    }
    if (mk) laneLabel(f, 'markers', mk[0], mk[1]);

    drawAxis(f, w, span().lo, L.axis);
    drawCursor(f, hover(), top, L.axis);
  };
  createEffect(draw);

  const onMove = (e: PointerEvent) => {
    if (!canvas) return;
    const t = timeAt(e, canvas, win());
    setHover(t >= win().t0 && t <= win().t1 ? t : null);
  };
  const readout = createMemo(() => {
    const a = activity();
    const pre = prepared()?.pre;
    const h = hover();
    if (!a || !pre || h === null) return null;
    const [first] = framesIn(a.frameTimes, { t0: h, t1: h + 1 });
    const fi = Math.min(first, a.frames - 1);
    return { t: h - span().lo, x: pre.xCm[fi], y: pre.yCm[fi], speed: pre.speedCmS[fi] };
  });

  return (
    <div class="viz-plot" data-testid="behavior-plot">
      <Show
        when={hasBehavior()}
        fallback={
          <>
            <Note>No behavior for this session yet. Import it in Data setup.</Note>
            <Show when={prepared()?.preError}>
              {(m) => <StatusNote tone="critical">{m()}</StatusNote>}
            </Show>
          </>
        }
      >
        <Show when={hasPosition()}>
          <div class="viz-plot__bar">
            <span>
              speed 0 to {fmt(speed().hi)} cm/s ({fitted() ? 'fitted by you' : 'set at load'})
            </span>
            <button
              type="button"
              class="btn-secondary btn-small"
              data-testid="behavior-fit"
              onClick={fit}
            >
              Fit speed range to window
            </button>
            <button
              type="button"
              class="btn-secondary btn-small"
              data-testid="behavior-reset"
              disabled={!fitted()}
              onClick={() => setFitted(null)}
            >
              Reset range
            </button>
            <span class="viz-plot__readout" aria-live="off">
              <Show
                when={readout()}
                fallback={<span class="viz-plot__muted">Hover for position and speed.</span>}
              >
                {(r) => (
                  <>
                    <span>{r().t.toFixed(2)} s</span>
                    <Show when={Number.isFinite(r().x) && Number.isFinite(r().y)}>
                      <span>
                        x {fmt(r().x)}, y {fmt(r().y)} cm
                      </span>
                    </Show>
                    <Show when={Number.isFinite(r().speed)}>
                      <span>{fmt(r().speed)} cm/s</span>
                    </Show>
                  </>
                )}
              </Show>
            </span>
          </div>
        </Show>
        <div class="viz-plot__canvas">
          <canvas
            ref={(el) => {
              canvas = el;
              redrawOnResize(el, () => untrack(draw));
            }}
            data-testid="behavior-canvas"
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
          />
        </div>
        <BehaviorLegend />
        <Show when={prepared()?.preError}>
          {(m) => <StatusNote tone="critical">{m()}</StatusNote>}
        </Show>
      </Show>
    </div>
  );
};

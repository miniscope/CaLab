import type { Component } from 'solid-js';
import { For, Show, createMemo } from 'solid-js';
import { QC_FLAG, type PositionSeries, type QcEvent } from '../../workers/cabana-types.ts';
import { PlotCard } from './QcFrame.tsx';

/** At most this many points are drawn per plot; longer windows are thinned evenly. */
const MAX_POINTS = 1500;
/** The window shows at least this much time around the selected item (s). */
const MIN_PAD_S = 5;

export interface PlotWindow {
  t0: number;
  t1: number;
}

/** The time window around an item: its span padded by at least 5 s each side. */
export function windowAround(e: QcEvent | null, series: PositionSeries): PlotWindow {
  const t = series.cameraT;
  if (!e) return { t0: t[0], t1: t[t.length - 1] };
  const pad = Math.max(MIN_PAD_S, (e.stop_s - e.start_s) * 0.5);
  return { t0: e.start_s - pad, t1: e.stop_s + pad };
}

/** Row indices inside the window, thinned to at most MAX_POINTS (selected rows always kept). */
function rowsIn(series: PositionSeries, w: PlotWindow, keep: ReadonlySet<number>): number[] {
  const t = series.cameraT;
  const all: number[] = [];
  for (let i = 0; i < t.length; i++) if (t[i] >= w.t0 && t[i] <= w.t1) all.push(i);
  const step = Math.ceil(all.length / MAX_POINTS);
  return step <= 1 ? all : all.filter((i, k) => k % step === 0 || keep.has(i));
}

const W = 600;
const H_TRAJ = 260;
const H_SPEED = 140;
const PAD = 28;

/**
 * Trajectory and speed of the raw position samples in a window, with the selected item marked.
 * `scale` is cm per unit of the series (1 for cm; null when pixels have no scale).
 */
export const PositionPlots: Component<{
  series: PositionSeries;
  flags: Uint8Array;
  selected: QcEvent | null;
  scale: number | null;
  maxSpeed: number;
}> = (p) => {
  const win = createMemo(() => windowAround(p.selected, p.series));
  const marked = createMemo(() => {
    const e = p.selected;
    const s = new Set<number>();
    if (e) for (let i = e.first_sample; i <= e.last_sample; i++) s.add(i);
    return s;
  });
  const rows = createMemo(() => rowsIn(p.series, win(), marked()));
  const units = () => (p.scale === null ? p.series.units : 'cm');
  const sc = () => p.scale ?? 1;
  const ok = (i: number) => Number.isFinite(p.series.x[i]) && Number.isFinite(p.series.y[i]);

  const traj = createMemo(() => {
    const r = rows().filter(ok);
    const xs = r.map((i) => p.series.x[i] * sc());
    const ys = r.map((i) => p.series.y[i] * sc());
    const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
    const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
    const span = Math.max(x1 - x0, y1 - y0, 1e-9);
    const k = Math.min((W - 2 * PAD) / span, (H_TRAJ - 2 * PAD) / span);
    const px = (i: number) => PAD + (p.series.x[i] * sc() - x0) * k;
    const py = (i: number) => H_TRAJ - PAD - (p.series.y[i] * sc() - y0) * k;
    const segs: { a: number; b: number; fast: boolean }[] = [];
    for (let j = 1; j < r.length; j++)
      segs.push({ a: r[j - 1], b: r[j], fast: (p.flags[r[j]] & QC_FLAG.jump) !== 0 });
    return { px, py, segs, x0, x1, y0, y1 };
  });

  const speed = createMemo(() => {
    const r = rows().filter(ok);
    const t = p.series.cameraT;
    const pts: { t: number; v: number }[] = [];
    for (let j = 1; j < r.length; j++) {
      const [a, b] = [r[j - 1], r[j]];
      const d = Math.hypot(p.series.x[b] - p.series.x[a], p.series.y[b] - p.series.y[a]) * sc();
      if (t[b] > t[a]) pts.push({ t: t[b], v: d / (t[b] - t[a]) });
    }
    const vmax = Math.max(p.maxSpeed * 1.3, ...pts.map((q) => q.v), 1);
    const x = (tt: number) => PAD + ((tt - win().t0) / (win().t1 - win().t0)) * (W - 2 * PAD);
    const y = (v: number) => H_SPEED - PAD - (Math.min(v, vmax) / vmax) * (H_SPEED - 2 * PAD);
    return { pts, x, y, vmax };
  });

  const mid = () => {
    const e = p.selected;
    return e ? Math.round((e.first_sample + e.last_sample) / 2) : null;
  };
  const sessionT = () => [p.series.cameraT[0], p.series.cameraT[p.series.cameraT.length - 1]];

  return (
    <div class="qc-plots">
      <PlotCard
        title={`Trajectory (${units()})`}
        testid="qc-trajectory"
        help={
          <>
            <p>
              The raw tracked positions in the time window shown under the speed plot, drawn at
              equal scale on both axes. Blue: steps at a plausible speed. Red: steps faster than{' '}
              {p.maxSpeed} cm/s, the jump limit.
            </p>
            <p>
              The circle marks the selected item. Lost samples are not drawn. Smoothing and gap
              filling come later, in Preprocess, and are not shown here.
            </p>
          </>
        }
      >
        <svg viewBox={`0 0 ${W} ${H_TRAJ}`} class="qc-svg" role="img" aria-label="Trajectory">
          <For each={traj().segs}>
            {(s) => (
              <line
                x1={traj().px(s.a)}
                y1={traj().py(s.a)}
                x2={traj().px(s.b)}
                y2={traj().py(s.b)}
                class={s.fast ? 'qc-svg__fast' : 'qc-svg__path'}
              />
            )}
          </For>
          <Show when={mid() !== null && ok(mid()!)}>
            <circle cx={traj().px(mid()!)} cy={traj().py(mid()!)} r="14" class="qc-svg__ring" />
          </Show>
          <text x={W / 2} y={H_TRAJ - 6} class="qc-svg__label" text-anchor="middle">
            x ({units()})
          </text>
          <text x="10" y={H_TRAJ / 2} class="qc-svg__label">
            y
          </text>
        </svg>
      </PlotCard>
      <PlotCard
        title={`Speed (${units()}/s)`}
        testid="qc-speed"
        help={
          <>
            <p>
              Speed between neighboring tracked samples over the window, on the camera clock. The
              red dashed line is the jump limit ({p.maxSpeed} cm/s); the shaded band is the selected
              item.
            </p>
            <p>The bar below shows where the window lies in the whole session.</p>
          </>
        }
      >
        <svg viewBox={`0 0 ${W} ${H_SPEED}`} class="qc-svg" role="img" aria-label="Speed">
          <Show when={p.selected}>
            {(e) => (
              <rect
                x={speed().x(e().start_s)}
                y={PAD}
                width={Math.max(3, speed().x(e().stop_s) - speed().x(e().start_s))}
                height={H_SPEED - 2 * PAD}
                class={e().kind === 'jump' ? 'qc-svg__band-jump' : 'qc-svg__band'}
              />
            )}
          </Show>
          <Show when={p.scale !== null}>
            <line
              x1={PAD}
              x2={W - PAD}
              y1={speed().y(p.maxSpeed)}
              y2={speed().y(p.maxSpeed)}
              class="qc-svg__limit"
            />
          </Show>
          <polyline
            class="qc-svg__path"
            points={speed()
              .pts.map((q) => `${speed().x(q.t)},${speed().y(q.v)}`)
              .join(' ')}
          />
          <text x={PAD} y={H_SPEED - 8} class="qc-svg__label">
            {win().t0.toFixed(1)} s
          </text>
          <text x={W - PAD} y={H_SPEED - 8} class="qc-svg__label" text-anchor="end">
            {win().t1.toFixed(1)} s
          </text>
        </svg>
        <div class="qc-where" aria-label="Window within the session">
          <span
            class="qc-where__window"
            style={{
              left: `${((win().t0 - sessionT()[0]) / (sessionT()[1] - sessionT()[0])) * 100}%`,
              width: `${Math.max(0.5, ((win().t1 - win().t0) / (sessionT()[1] - sessionT()[0])) * 100)}%`,
            }}
          />
        </div>
      </PlotCard>
    </div>
  );
};

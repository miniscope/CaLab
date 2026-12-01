import type { Component } from 'solid-js';
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from 'solid-js';
import { SegmentedControl, createThemeVersion, resolveCssColor, StatusNote } from '@calab/ui';
import { VIRIDIS_LUT, viridisCss } from '@calab/ui/chart';
import { OKABE_ITO } from '@calab/ui/palette';
import { load, prepared } from '../lib/project-store.ts';
import { params } from '../lib/settings-store.ts';
import {
  WINDOW_LENGTHS_S,
  columnMeans,
  defaultValueRange,
  fitRange,
  framesIn,
  placeWindow,
  unit,
  type TimeWindow,
  type ValueRange,
  defaultSpeedMax,
} from '../lib/timeline-model.ts';
import { Note } from './Note.tsx';

const GUTTER = 120;
const PAD_R = 8;
const AXIS_H = 20;
const LANE = { heat: 170, trace: 90, pos: 64, speed: 54, set: 16, marker: 18 } as const;
const SERIES = [
  OKABE_ITO.blue,
  OKABE_ITO.vermillion,
  OKABE_ITO.bluishGreen,
  OKABE_ITO.reddishPurple,
  OKABE_ITO.orange,
  OKABE_ITO.skyBlue,
];
const MAX_SELECTED = SERIES.length;

/** Ticks at a round step: about `n` of them in `[a, b]`. */
function ticks(a: number, b: number, n: number): number[] {
  const raw = (b - a) / n;
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
  const step = steps.find((s) => s >= raw) ?? steps[steps.length - 1];
  const out: number[] = [];
  for (let t = Math.ceil(a / step) * step; t <= b + 1e-9; t += step) out.push(t);
  return out;
}

const fmt = (v: number): string =>
  Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toPrecision(2);

/** The text cut to `maxPx` wide with an ellipsis, as little as it takes; whole when it fits. */
function fitText(ctx: CanvasRenderingContext2D, text: string, maxPx: number): string {
  if (ctx.measureText(text).width <= maxPx) return text;
  let n = text.length - 1;
  while (n > 1 && ctx.measureText(`${text.slice(0, n)}…`).width > maxPx) n--;
  return `${text.slice(0, n)}…`;
}

/**
 * The session on the neural clock: heatmap of every cell, the selected cells' traces, position,
 * speed, epochs and markers over one time window. Value axes are declared ranges: the heatmap and
 * trace range is set at load and changes only by "Fit" (to the window on screen) or "Reset".
 */
export const Timeline: Component = () => {
  let canvas!: HTMLCanvasElement;
  const theme = createThemeVersion();
  const activity = () => {
    const l = load();
    return l.state === 'ready' ? l.activity : null;
  };
  const inputProblem = (): string => {
    const l = load();
    if (l.state === 'loading') return 'Reading the session...';
    if (l.state === 'ready') return l.activityError ?? 'The session has no neural activity.';
    return '';
  };
  const span = createMemo(() => {
    const a = activity();
    return a ? { lo: a.frameTimes[0], hi: a.frameTimes[a.frames - 1] } : { lo: 0, hi: 1 };
  });
  const [lenS, setLenS] = createSignal<number | 'all'>(60);
  const [start, setStart] = createSignal(0);
  const win = createMemo<TimeWindow>(() => {
    const s = span();
    const len = lenS() === 'all' ? s.hi - s.lo : (lenS() as number);
    return placeWindow(len, start() || s.lo, s.lo, s.hi);
  });
  const [fitted, setFitted] = createSignal<{ hm: ValueRange; speed: ValueRange } | null>(null);
  const loadHm = createMemo<ValueRange | null>(() => {
    const a = activity();
    return a ? defaultValueRange(a.values) : null;
  });
  const hm = (): ValueRange => fitted()?.hm ?? loadHm() ?? { lo: 0, hi: 1 };
  const loadSpeed = (): ValueRange => ({ lo: 0, hi: defaultSpeedMax(params()) });
  const speed = (): ValueRange => fitted()?.speed ?? loadSpeed();
  const [picked, setPicked] = createSignal<number[]>([0, 1, 2]);
  const [hover, setHover] = createSignal<number | null>(null);

  createEffect(
    on(activity, () => {
      setFitted(null);
      setStart(0);
      setPicked([0, 1, 2]);
    }),
  );

  const fit = () => {
    const a = activity();
    if (!a) return;
    const w = win();
    const hmFit = fitRange(a.values, (r) => r, a.cellIds.length, a.frames, a.frameTimes, w, hm());
    const sp = prepared()?.pre?.speedCmS;
    const spFit = sp ? fitRange(sp, () => 0, 1, a.frames, a.frameTimes, w, speed()) : speed();
    setFitted({ hm: hmFit, speed: { lo: 0, hi: spFit.hi } });
  };

  const epochs = () => prepared()?.epochs ?? [];
  const markers = () => prepared()?.markers ?? [];
  const hasBehavior = () => !!prepared()?.pre;
  const height = () =>
    LANE.heat +
    LANE.trace +
    (hasBehavior() ? LANE.pos + LANE.speed : 0) +
    epochs().length * LANE.set +
    (markers().length > 0 ? LANE.marker : 0) +
    AXIS_H +
    16;

  const layout = () => {
    let y = 4;
    const heat = [y, y + LANE.heat] as const;
    y = heat[1] + 4;
    const trace = [y, y + LANE.trace] as const;
    y = trace[1] + 4;
    const pos = hasBehavior() ? ([y, y + LANE.pos] as const) : null;
    if (pos) y = pos[1] + 4;
    const sp = hasBehavior() ? ([y, y + LANE.speed] as const) : null;
    if (sp) y = sp[1] + 4;
    const sets = epochs().map(() => {
      const r = [y, y + LANE.set - 2] as const;
      y += LANE.set;
      return r;
    });
    const mk = markers().length > 0 ? ([y, y + LANE.marker] as const) : null;
    if (mk) y += LANE.marker;
    return { heat, trace, pos, sp, sets, mk, axis: y + 2 };
  };

  const draw = () => {
    theme();
    const a = activity();
    const w = win();
    const hmR = hm();
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || 800;
    const cssH = height();
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.height = `${cssH}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx || !a) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const col = (v: string) => resolveCssColor(canvas, v);
    const ink2 = col('var(--ink-2, #5c5c5c)');
    const line = col('var(--line, #e6e6e6)');
    const warn = col('var(--status-warning-mark, #e09800)');
    const surface = col('var(--surface, #ffffff)');
    ctx.fillStyle = surface;
    ctx.fillRect(0, 0, cssW, cssH);
    const plotW = Math.max(10, Math.floor(cssW - GUTTER - PAD_R));
    const xOf = (t: number) => GUTTER + ((t - w.t0) / (w.t1 - w.t0)) * plotW;
    const L = layout();
    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    const label = (text: string, y0: number, y1: number) => {
      ctx.fillStyle = ink2;
      ctx.textAlign = 'right';
      ctx.fillText(fitText(ctx, text, GUTTER - 10), GUTTER - 6, (y0 + y1) / 2);
    };
    const frame = (y0: number, y1: number) => {
      ctx.strokeStyle = line;
      ctx.strokeRect(GUTTER + 0.5, y0 + 0.5, plotW - 1, y1 - y0 - 1);
    };

    // Heatmap: one row per cell, columns are the mean of the frames in each pixel column.
    const cells = a.cellIds.length;
    const img = new ImageData(plotW, cells);
    for (let r = 0; r < cells; r++) {
      const row = columnMeans(a.values, r, a.frames, a.frameTimes, w, plotW);
      for (let c = 0; c < plotW; c++) {
        const o = (r * plotW + c) * 4;
        const v = row[c];
        if (Number.isNaN(v)) {
          img.data[o + 3] = 0;
          continue;
        }
        const i = Math.round(unit(v, hmR) * 255);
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
    ctx.drawImage(off, GUTTER, L.heat[0], plotW, L.heat[1] - L.heat[0]);
    frame(L.heat[0], L.heat[1]);
    label(`${cells} cells`, L.heat[0], L.heat[1]);
    const rowH = (L.heat[1] - L.heat[0]) / cells;
    for (const r of picked()) {
      ctx.fillStyle = SERIES[picked().indexOf(r) % SERIES.length];
      ctx.fillRect(GUTTER - 4, L.heat[0] + r * rowH, 3, Math.max(2, rowH));
    }

    // Traces of the picked cells on the heatmap's range.
    const lane = (
      rng: readonly [number, number],
      r: ValueRange,
      series: { v: ArrayLike<number>; color: string }[],
      t: ArrayLike<number>,
      name: string,
    ) => {
      frame(rng[0], rng[1]);
      label(name, rng[0], rng[1]);
      const [f0, f1] = framesIn(t, w);
      const yOf = (v: number) => rng[1] - 1 - unit(v, r) * (rng[1] - rng[0] - 2);
      for (const s of series) {
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        let pen = false;
        const stride = Math.max(1, Math.floor((f1 - f0) / (plotW * 2)));
        for (let f = f0; f < f1; f += stride) {
          const v = s.v[f];
          if (!Number.isFinite(v)) {
            pen = false;
            continue;
          }
          const x = xOf(t[f]);
          if (pen) ctx.lineTo(x, yOf(v));
          else {
            ctx.moveTo(x, yOf(v));
            pen = true;
          }
        }
        ctx.stroke();
      }
      ctx.fillStyle = ink2;
      ctx.textAlign = 'left';
      ctx.fillText(fmt(r.hi), GUTTER + 3, rng[0] + 6);
      ctx.fillText(fmt(r.lo), GUTTER + 3, rng[1] - 6);
    };
    lane(
      L.trace,
      hmR,
      picked().map((r, i) => ({
        v: Float32Array.from({ length: a.frames }, (_, f) => a.values[r * a.frames + f]),
        color: SERIES[i % SERIES.length],
      })),
      a.frameTimes,
      'traces',
    );
    const pre = prepared()?.pre;
    if (pre && L.pos && L.sp) {
      const e = pre.info.extent_cm;
      // Untracked frames are shaded in the position lane.
      ctx.fillStyle = warn;
      ctx.globalAlpha = 0.25;
      let run = -1;
      const [f0, f1] = framesIn(a.frameTimes, w);
      for (let f = f0; f <= f1; f++) {
        const off = f < f1 && pre.tracked[f] === 0;
        if (off && run < 0) run = f;
        if (!off && run >= 0) {
          const x0 = xOf(a.frameTimes[run]);
          ctx.fillRect(
            x0,
            L.pos[0],
            Math.max(1, xOf(a.frameTimes[f - 1]) - x0),
            L.pos[1] - L.pos[0],
          );
          run = -1;
        }
      }
      ctx.globalAlpha = 1;
      lane(
        L.pos,
        { lo: e[0], hi: e[1] },
        [{ v: pre.xCm, color: OKABE_ITO.blue }],
        a.frameTimes,
        'x, y (cm)',
      );
      // y shares the lane on its own declared range.
      const yr = { lo: e[2], hi: e[3] };
      const [g0, g1] = framesIn(a.frameTimes, w);
      ctx.strokeStyle = OKABE_ITO.vermillion;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      let pen = false;
      for (let f = g0; f < g1; f++) {
        const v = pre.yCm[f];
        if (!Number.isFinite(v)) {
          pen = false;
          continue;
        }
        const x = xOf(a.frameTimes[f]);
        const y = L.pos[1] - 1 - unit(v, yr) * (L.pos[1] - L.pos[0] - 2);
        if (pen) ctx.lineTo(x, y);
        else {
          ctx.moveTo(x, y);
          pen = true;
        }
      }
      ctx.stroke();
      lane(
        L.sp,
        speed(),
        [{ v: pre.speedCmS, color: OKABE_ITO.bluishGreen }],
        a.frameTimes,
        'speed (cm/s)',
      );
      // The speed floor of "moving".
      const floorY =
        L.sp[1] - 1 - unit(params().preprocess.speed.min_cm_s, speed()) * (L.sp[1] - L.sp[0] - 2);
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = ink2;
      ctx.beginPath();
      ctx.moveTo(GUTTER, floorY);
      ctx.lineTo(GUTTER + plotW, floorY);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Epoch sets: one lane each, a rectangle per bout coloured by label.
    epochs().forEach((set, i) => {
      const [y0, y1] = L.sets[i];
      label(set.name, y0, y1);
      const names = [...new Set(set.bouts.map((b) => b.label))];
      for (const b of set.bouts) {
        if (b.stop_s < w.t0 || b.start_s > w.t1) continue;
        const x0 = Math.max(GUTTER, xOf(b.start_s));
        const x1 = Math.min(GUTTER + plotW, xOf(b.stop_s));
        const color = Object.values(OKABE_ITO)[1 + (names.indexOf(b.label) % 7)];
        ctx.fillStyle = color;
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
    markers().forEach((set) => {
      for (const ev of set.events) {
        if (ev.time_s < w.t0 || ev.time_s > w.t1) continue;
        const x = xOf(ev.time_s);
        ctx.strokeStyle = OKABE_ITO.reddishPurple;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + 0.5, L.heat[0]);
        ctx.lineTo(x + 0.5, L.axis);
        ctx.stroke();
        if (L.mk) {
          ctx.fillStyle = ink2;
          ctx.textAlign = 'left';
          ctx.fillText(`${set.name}: ${ev.label}`, x + 3, (L.mk[0] + L.mk[1]) / 2);
        }
      }
    });
    if (L.mk) label('markers', L.mk[0], L.mk[1]);

    // Time axis, seconds from the first neural frame.
    ctx.fillStyle = ink2;
    ctx.textAlign = 'center';
    ctx.strokeStyle = line;
    const t0 = span().lo;
    for (const t of ticks(w.t0 - t0, w.t1 - t0, Math.max(3, Math.floor(plotW / 90)))) {
      const x = xOf(t + t0);
      ctx.beginPath();
      ctx.moveTo(x + 0.5, L.axis);
      ctx.lineTo(x + 0.5, L.axis + 4);
      ctx.stroke();
      ctx.textAlign = x > GUTTER + plotW - 24 ? 'right' : 'center';
      ctx.fillText(`${fmt(t)} s`, x, L.axis + 12);
    }
    const h = hover();
    if (h !== null) {
      ctx.strokeStyle = ink2;
      ctx.beginPath();
      ctx.moveTo(xOf(h) + 0.5, L.heat[0]);
      ctx.lineTo(xOf(h) + 0.5, L.axis);
      ctx.stroke();
    }
  };

  createEffect(() => {
    draw();
  });
  onCleanup(() => {
    window.removeEventListener('resize', draw);
  });
  window.addEventListener('resize', draw);

  const timeAt = (e: PointerEvent): number => {
    const r = canvas.getBoundingClientRect();
    const plotW = r.width - GUTTER - PAD_R;
    const w = win();
    return w.t0 + ((e.clientX - r.left - GUTTER) / plotW) * (w.t1 - w.t0);
  };
  const onMove = (e: PointerEvent) => {
    const t = timeAt(e);
    setHover(t >= win().t0 && t <= win().t1 ? t : null);
  };
  const onClick = (e: MouseEvent) => {
    const a = activity();
    if (!a) return;
    const r = canvas.getBoundingClientRect();
    const y = e.clientY - r.top;
    const L = layout();
    if (y < L.heat[0] || y > L.heat[1] || e.clientX - r.left < GUTTER) return;
    const row = Math.min(
      a.cellIds.length - 1,
      Math.floor(((y - L.heat[0]) / (L.heat[1] - L.heat[0])) * a.cellIds.length),
    );
    setPicked((p) =>
      p.includes(row)
        ? p.filter((x) => x !== row)
        : p.length < MAX_SELECTED
          ? [...p, row]
          : [...p.slice(1), row],
    );
  };

  const readout = createMemo(() => {
    const a = activity();
    const h = hover();
    if (!a || h === null) return null;
    const [f] = framesIn(a.frameTimes, { t0: h, t1: h + 1 });
    const fi = Math.min(f, a.frames - 1);
    const pre = prepared()?.pre;
    return {
      t: h - span().lo,
      cells: picked().map((r) => ({ id: a.cellIds[r], v: a.values[r * a.frames + fi] })),
      speed: pre ? pre.speedCmS[fi] : null,
    };
  });
  const gradient = `linear-gradient(to right, ${[0, 0.25, 0.5, 0.75, 1].map(viridisCss).join(', ')})`;

  return (
    <div class="timeline" data-testid="timeline">
      <Show when={activity()} fallback={<StatusNote tone="warning">{inputProblem()}</StatusNote>}>
        <div class="timeline__controls">
          <SegmentedControl
            size="sm"
            aria-label="Window length"
            value={String(lenS())}
            options={[
              ...WINDOW_LENGTHS_S.map((s) => ({ value: String(s), label: `${s} s` })),
              { value: 'all', label: 'All' },
            ]}
            onChange={(v) => setLenS(v === 'all' ? 'all' : Number(v))}
          />
          <button
            type="button"
            class="btn-secondary"
            onClick={() => setStart(win().t0 - (win().t1 - win().t0) / 2)}
          >
            ◀
          </button>
          <input
            type="range"
            aria-label="Window start"
            data-testid="timeline-start"
            min={span().lo}
            max={Math.max(span().lo, span().hi - (win().t1 - win().t0))}
            step="any"
            value={win().t0}
            onInput={(e) => setStart(Number(e.currentTarget.value))}
          />
          <button
            type="button"
            class="btn-secondary"
            onClick={() => setStart(win().t0 + (win().t1 - win().t0) / 2)}
          >
            ▶
          </button>
          <button type="button" class="btn-secondary" data-testid="timeline-fit" onClick={fit}>
            Fit ranges to window
          </button>
          <button
            type="button"
            class="btn-secondary"
            data-testid="timeline-reset"
            disabled={!fitted()}
            onClick={() => setFitted(null)}
          >
            Reset ranges
          </button>
        </div>
        <div class="timeline__range" data-testid="timeline-range">
          <span class="timeline__bar" style={{ background: gradient }} aria-hidden="true" />
          <span>
            {fmt(hm().lo)} to {fmt(hm().hi)} ({fitted() ? 'fitted by you' : 'set at load'})
          </span>
          <span class="timeline__muted">
            speed 0 to {fmt(speed().hi)} cm/s. Click a heatmap row to show its trace.
          </span>
        </div>
        <canvas
          ref={canvas}
          class="timeline__canvas"
          data-testid="timeline-canvas"
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
          onClick={onClick}
        />
        <div class="timeline__readout" aria-live="off">
          <Show
            when={readout()}
            fallback={<span class="timeline__muted">Hover the timeline for values.</span>}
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
                <Show when={r().speed !== null && Number.isFinite(r().speed)}>
                  <span>{fmt(r().speed as number)} cm/s</span>
                </Show>
              </>
            )}
          </Show>
        </div>
        <Show when={!hasBehavior()}>
          <Note>No behaviour for this session yet. Import it in the Behaviour tab.</Note>
        </Show>
        <Show when={prepared()?.preError}>
          {(m) => <StatusNote tone="critical">{m()}</StatusNote>}
        </Show>
      </Show>
    </div>
  );
};

import type { Component } from 'solid-js';
import { Show, createEffect, createSignal, untrack } from 'solid-js';
import { Dialog, StatusNote, createThemeVersion, resolveCssColor } from '@calab/ui';
import { prepared, sessionActivity } from '../lib/project-store.ts';
import { params } from '../lib/settings-store.ts';
import { framesIn } from '../lib/timeline-model.ts';
import { setPopup } from '../lib/viz-popups.ts';
import { hover, lenS, start } from '../lib/viz-window.ts';
import { insideFraction, pathBounds } from '../lib/arena-geometry.ts';
import { binRect, framesPerBin } from '../lib/arena-occupancy.ts';
import { arenaShow, trajMode } from '../lib/viz-display.ts';
import { arenaDisplay } from '../lib/viz-menus.ts';
import { ringFrames } from '../lib/viz-flags.ts';
import { ArenaView } from './ArenaView.tsx';
import { positionCorrections, positionRows } from './qc/PositionChecks.tsx';
import { QcPill } from './qc/QcPill.tsx';
import { VizBox } from './VizBox.tsx';
import { redrawOnResize } from '../lib/time-plot.ts';

/**
 * The tracked path in arena cm: the whole session in gray, the timeline's window in blue and the
 * hovered moment as a red dot. "Edit arena" opens the arena editor (scale, origin, size).
 */
export const ArenaBox: Component<{
  window: () => { t0: number; t1: number };
  expanded?: boolean;
}> = (p) => {
  let canvas: HTMLCanvasElement | undefined;
  const theme = createThemeVersion();
  const [editing, setEditing] = createSignal(false);
  const activity = sessionActivity;
  const arena = () => params().preprocess.arena;
  /** Whether the arena outline has a real size, which the bin grid and the outline need. */
  const arenaSet = () => !!(arena().width_cm && arena().height_cm);

  const draw = () => {
    theme();
    lenS();
    start();
    const pre = prepared()?.pre;
    const a = activity();
    if (!canvas || !pre || !a) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = canvas.clientWidth || 300;
    const H = canvas.clientHeight || 200;
    canvas.width = cw * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cw, H);
    const b = pathBounds(pre.xCm, pre.yCm, arena().width_cm, arena().height_cm);
    const pad = 8;
    const k = Math.min((cw - 2 * pad) / (b.x1 - b.x0), (H - 2 * pad) / (b.y1 - b.y0));
    const X = (x: number) => pad + (x - b.x0) * k;
    // Arena y grows upward; the canvas grows downward.
    const Y = (y: number) => H - pad - (y - b.y0) * k;
    if (arenaShow.excluded && arenaSet()) {
      // The area outside the arena outline is excluded: tracked positions there are not counted.
      ctx.fillStyle = resolveCssColor(canvas, 'var(--status-warning-mark)');
      ctx.globalAlpha = 0.12;
      ctx.beginPath();
      ctx.rect(0, 0, cw, H);
      ctx.rect(X(0), Y(arena().height_cm!), arena().width_cm! * k, arena().height_cm! * k);
      ctx.fill('evenodd');
      ctx.globalAlpha = 1;
    }
    if (trajMode() === 'time') {
      const { bins_x: bx, bins_y: by, extent_cm: ext } = pre.info;
      const counts = framesPerBin(pre.bin, bx * by);
      const top = Math.max(1, ...counts);
      ctx.fillStyle = resolveCssColor(canvas, 'var(--accent)');
      counts.forEach((n, b) => {
        if (n === 0) return;
        const r = binRect(b, bx, by, ext);
        ctx.globalAlpha = 0.1 + 0.8 * (n / top);
        ctx.fillRect(X(r.x0), Y(r.y0 + r.h), r.w * k, r.h * k);
      });
      ctx.globalAlpha = 1;
    }
    if (arenaSet()) {
      ctx.strokeStyle = resolveCssColor(canvas, 'var(--line-control)');
      ctx.strokeRect(X(0), Y(arena().height_cm!), arena().width_cm! * k, arena().height_cm! * k);
    }
    const line = (i0: number, i1: number, color: string, width: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      let pen = false;
      const step = Math.max(1, Math.floor((i1 - i0) / 4000));
      for (let i = i0; i < i1; i += step) {
        const x = pre.xCm[i];
        const y = pre.yCm[i];
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          pen = false;
          continue;
        }
        if (pen) ctx.lineTo(X(x), Y(y));
        else ctx.moveTo(X(x), Y(y));
        pen = true;
      }
      ctx.stroke();
    };
    if (arenaShow.full && trajMode() === 'path')
      line(0, a.frames, resolveCssColor(canvas, 'var(--track)'), 1);
    const [w0, w1] = framesIn(a.frameTimes, p.window());
    if (arenaShow.window) line(w0, w1, resolveCssColor(canvas, 'var(--accent)'), 1.5);
    // Amber rings where the position checks flagged the track.
    ctx.strokeStyle = resolveCssColor(canvas, 'var(--status-warning-mark)');
    ctx.lineWidth = 2;
    for (const i of ringFrames(prepared()?.qcSpans ?? [], a.frameTimes, pre.xCm, pre.yCm)) {
      ctx.beginPath();
      ctx.arc(X(pre.xCm[i]), Y(pre.yCm[i]), 7, 0, 2 * Math.PI);
      ctx.stroke();
    }
    const h = hover();
    if (h !== null && arenaShow.cursor) {
      const [f] = framesIn(a.frameTimes, { t0: h, t1: h + 1 });
      const i = Math.min(f, a.frames - 1);
      if (Number.isFinite(pre.xCm[i]) && Number.isFinite(pre.yCm[i])) {
        ctx.fillStyle = resolveCssColor(canvas, 'var(--status-critical)');
        ctx.beginPath();
        ctx.arc(X(pre.xCm[i]), Y(pre.yCm[i]), 4, 0, 2 * Math.PI);
        ctx.fill();
      }
    }
  };
  createEffect(draw);

  const inside = () => {
    const pre = prepared()?.pre;
    return pre ? insideFraction(pre.tracked, pre.info.n_positioned) : null;
  };
  const summary = () => {
    const ar = arena();
    const size =
      ar.width_cm && ar.height_cm ? `${ar.width_cm} × ${ar.height_cm} cm` : 'size not set';
    const scale = ar.cm_per_px ? `${(1 / ar.cm_per_px).toFixed(2)} px/cm` : 'positions in cm';
    const share = inside();
    return (
      `${size} · ${scale}` +
      (share === null ? '' : ` · ${(share * 100).toFixed(0)} % of tracked positions inside`)
    );
  };
  const noPosition = (why: string) => (prepared()?.series ? null : why);
  return (
    <>
      <VizBox
        box="arena"
        expanded={p.expanded}
        help="The arena outline in the position units, the region the tracked positions are measured in. The share of tracked positions inside it is in the line under the title; positions outside can mean a wrong outline or tracking errors. Open arena editor changes the outline and its real size. Amber rings mark positions flagged by the position checks. Display settings switch between the path and the time spent in each bin of the grid, and choose which layers are drawn."
        summary={summary()}
        pills={
          <Show when={prepared()?.series}>
            <QcPill
              group="position"
              label="QC position"
              rows={prepared()?.qc ? positionRows(prepared()!.qc!) : []}
              corrections={positionCorrections()}
              onOpen={() => setPopup('qc')}
              testid="pill-qc-position"
            />
          </Show>
        }
        items={[
          {
            label: 'Review QC issues',
            onSelect: () => setPopup('qc'),
            disabled: noPosition('No position to check'),
            testid: 'arena-review',
          },
          {
            label: 'Preprocess',
            onSelect: () => setPopup('prep'),
            disabled: noPosition('No position to preprocess'),
            testid: 'arena-preprocess',
          },
          arenaDisplay(arenaSet()),
        ]}
      >
        <button
          type="button"
          class="btn-primary btn-small cabana-arena-edit"
          data-testid="arena-edit"
          onClick={() => setEditing(true)}
        >
          ✎ Open arena editor
        </button>
        <Show
          when={prepared()?.pre}
          fallback={
            <StatusNote tone="warning">
              No position: the path is drawn once behavior is imported.
            </StatusNote>
          }
        >
          <div class="cabana-arena-wrap">
            <canvas
              ref={(el) => {
                canvas = el;
                redrawOnResize(el, () => untrack(draw));
              }}
              class="cabana-arena-canvas"
            />
          </div>
          <p class="cabana-legend-line">
            <span class="cabana-swatch cabana-swatch--track" /> whole session{' '}
            <span class="cabana-swatch cabana-swatch--accent" /> window{' '}
            <span class="cabana-swatch cabana-swatch--cursor" /> cursor{' '}
            <span class="cabana-swatch cabana-swatch--flag" /> flagged
          </p>
        </Show>
      </VizBox>
      <Show when={editing()}>
        <Dialog
          closeIcon
          title="Arena editor"
          size="wide"
          testid="arena-dialog"
          onClose={() => setEditing(false)}
        >
          <ArenaView />
        </Dialog>
      </Show>
    </>
  );
};

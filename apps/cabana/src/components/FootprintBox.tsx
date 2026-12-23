import type { Component } from 'solid-js';
import { Show, createEffect, createMemo, createResource, untrack } from 'solid-js';
import { openCalaExport } from '@calab/io';
import { projectFile } from '@calab/project';
import { Badge, StatusNote, createThemeVersion, resolveCssColor } from '@calab/ui';
import { opened, session, sessionActivity } from '../lib/project-store.ts';
import { focusCell, picked } from '../lib/viz-window.ts';
import { footprintMap, nearestCell, qcCounts, type FootprintMap } from '../lib/footprint-map.ts';
import { cellDrawn, cellVisibility, footprintColor, footprintShow } from '../lib/viz-display.ts';
import { footprintDisplay } from '../lib/viz-menus.ts';
import { SERIES, redrawOnResize } from '../lib/time-plot.ts';
import { VizBox } from './VizBox.tsx';

/** The QC labels' color tokens: cala's own verdicts, shown as read. */
const QC_COLOR = {
  pass: '--status-ok',
  fail: '--status-warning-mark',
  'not measured': '--mark-neutral',
};

/**
 * The cala footprints of the session on one image (one fixed intensity range for all cells),
 * each cell's center ringed in the color of cala's QC label. A click picks the nearest cell for
 * the traces; the picked cells are ringed in the accent color.
 */
export const FootprintBox: Component<{ expanded?: boolean }> = (props) => {
  let canvas!: HTMLCanvasElement;
  let wrap!: HTMLDivElement;
  const theme = createThemeVersion();
  const [map] = createResource(
    () => {
      const p = opened();
      const r = session()?.footprints.result;
      return p && r ? { folder: p.folder, path: r.path, stream: r.stream } : null;
    },
    async (k): Promise<FootprintMap> =>
      footprintMap(await openCalaExport(await projectFile(k.folder, k.path), k.stream)),
  );
  const activity = sessionActivity;
  /** Footprint index of each activity row (by cell id); -1 when cala has no footprint for it. */
  const rowToCell = createMemo(() => {
    const m = map();
    const a = activity();
    if (!m || !a) return [];
    const byId = new Map(Array.from(m.ids, (id, i) => [id, i]));
    return Array.from(a.cellIds, (id) => byId.get(id) ?? -1);
  });

  /** Whether cala gave any cell a pass or fail label (else there is nothing to color or hide by). */
  const hasCalaLabels = () => !!map()?.qc.some((q) => q !== 'not measured');
  /** The cells whose footprints and rings are drawn: all, or without the rejected ones. */
  const drawn = (i: number): boolean => {
    const m = map();
    const isPicked = picked().some((row) => rowToCell()[row] === i);
    return !m || !hasCalaLabels() || cellDrawn(m.qc[i], cellVisibility(), isPicked);
  };
  /** Internal resolution of the map image, px (its longest side); CSS scales it to the box. */
  const SIZE = 640;
  const draw = () => {
    theme();
    const m = map();
    if (!canvas || !m) return;
    const dpr = window.devicePixelRatio || 1;
    const k = SIZE / Math.max(m.width, m.height);
    const cw = Math.round(m.width * k);
    const ch = Math.round(m.height * k);
    canvas.width = cw * dpr;
    canvas.height = ch * dpr;
    // Display size: the largest that fits the box at the image's aspect.
    const fit = Math.min(wrap.clientWidth / cw, wrap.clientHeight / ch);
    canvas.style.width = `${Math.floor(cw * fit)}px`;
    canvas.style.height = `${Math.floor(ch * fit)}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const src = document.createElement('canvas');
    src.width = m.width;
    src.height = m.height;
    const sctx = src.getContext('2d');
    if (!sctx) return;
    const img = sctx.createImageData(m.width, m.height);
    const sum = new Float32Array(m.width * m.height);
    for (let i = 0; i < m.ids.length; i++)
      if (drawn(i))
        for (let q = m.starts[i]; q < m.starts[i + 1]; q++) sum[m.pixels[q]] += m.values[q];
    const top = m.maxWeight > 0 ? m.maxWeight : 1;
    for (let q = 0; q < sum.length; q++) {
      const g = Math.round(255 * Math.min(1, sum[q] / top));
      img.data[4 * q] = g;
      img.data[4 * q + 1] = g;
      img.data[4 * q + 2] = g;
      img.data[4 * q + 3] = 255;
    }
    sctx.putImageData(img, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, 0, 0, cw, ch);
    // Centers are pixel indices: the pixel's middle is at index + 0.5.
    const at = (c: { x: number; y: number }) => ({ x: (c.x + 0.5) * k, y: (c.y + 0.5) * k });
    const colors = Object.fromEntries(
      Object.entries(QC_COLOR).map(([key, t]) => [key, resolveCssColor(canvas, `var(${t})`)]),
    );
    ctx.lineWidth = 3;
    const byCala = footprintColor() === 'cala' && hasCalaLabels();
    if (footprintShow.outlines)
      m.centres.forEach((c, i) => {
        if (!drawn(i)) return;
        const p = at(c);
        ctx.strokeStyle = byCala ? colors[m.qc[i]] : SERIES[i % SERIES.length];
        ctx.beginPath();
        ctx.arc(p.x, p.y, 10, 0, 2 * Math.PI);
        ctx.stroke();
      });
    ctx.strokeStyle = resolveCssColor(canvas, 'var(--accent)');
    ctx.lineWidth = 5;
    for (const row of footprintShow.selected ? picked() : []) {
      const i = rowToCell()[row];
      if (i === undefined || i < 0) continue;
      const p = at(m.centres[i]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 18, 0, 2 * Math.PI);
      ctx.stroke();
    }
  };
  createEffect(draw);

  const onClick = (e: MouseEvent) => {
    const m = map();
    if (!m) return;
    const b = canvas.getBoundingClientRect();
    const x = ((e.clientX - b.left) / b.width) * m.width;
    const y = ((e.clientY - b.top) / b.height) * m.height;
    const i = nearestCell(m, x, y, m.width / 20);
    const row = i < 0 ? -1 : rowToCell().indexOf(i);
    if (row >= 0) focusCell(row);
  };

  const counts = () => (map() ? qcCounts(map()!) : null);
  const summary = () => {
    const c = counts();
    return c
      ? `${map()!.ids.length} cells · cala labels: ${c.pass} pass · ${c.fail} fail` +
          (c['not measured'] > 0 ? ` · ${c['not measured']} not measured` : '') +
          ' · click a cell to pick it'
      : undefined;
  };
  return (
    <VizBox
      box="footprints"
      expanded={props.expanded}
      help="cala's footprints, summed on one image with one fixed range for all cells (black: 0, white: the largest weight of the export). Rings: cala's QC label of each cell (green pass, amber fail, gray not measured), or a color per cell; the picked cells are ringed in blue. Display settings choose the ring color, hide rejected cells and turn the rings off. CaBaNA runs no QC on footprints: the labels are cala's, read only."
      pills={
        <Badge tone="neutral" testid="footprint-qc">
          QC in cala
        </Badge>
      }
      summary={summary()}
      items={[footprintDisplay(hasCalaLabels())]}
    >
      <Show
        when={!map.error}
        fallback={
          <StatusNote tone="warning">
            The footprints could not be read: {String(map.error)}
          </StatusNote>
        }
      >
        <Show
          when={map() && map()!.values.length > 0}
          fallback={
            <p class="cabana-hint" data-testid="footprint-empty">
              {map()
                ? 'The cala result holds no footprint pixels.'
                : session()?.footprints.result
                  ? 'Reading the footprints...'
                  : 'The session has no cala footprints.'}
            </p>
          }
        >
          <div ref={wrap} class="cabana-footprints-wrap">
            <canvas
              ref={(el) => {
                canvas = el;
                redrawOnResize(wrap, () => untrack(draw));
              }}
              class="cabana-footprints"
              data-testid="footprint-canvas"
              onClick={onClick}
            />
          </div>
        </Show>
      </Show>
    </VizBox>
  );
};

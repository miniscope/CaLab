/**
 * The population figures of the Results window beside each analysis's main figure. Display only:
 * they draw arrays of the run's results on fixed ranges; nothing here is a statistic.
 */
import type { Component } from 'solid-js';
import { For, Show, createEffect, createMemo } from 'solid-js';
import { VIRIDIS_LUT, orangePurpleRGB } from '@calab/ui/chart';
import type { PlaceRunView } from '../lib/place-store.ts';
import type { AurocRunView } from '../lib/auroc-store.ts';
import type { PethRunView } from '../lib/peth-store.ts';
import { mapOf } from '../lib/place-results.ts';
import { cellOrder, mapPixels } from '../lib/place-view-model.ts';
import { rateMapTop } from './PlaceGallery.tsx';
import { HowToRead } from './HowToRead.tsx';

/** Paint `px` (RGBA, `w` by `h`) into `canvas` at its native size. */
function paint(
  canvas: HTMLCanvasElement,
  px: Uint8ClampedArray<ArrayBuffer>,
  w: number,
  h: number,
) {
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')?.putImageData(new ImageData(px, w, h), 0, 0);
}

/** The rate maps of every place cell in one image, most informative first, on one color range. */
export const PlaceMapGrid: Component<{ run: PlaceRunView }> = (p) => {
  let canvas: HTMLCanvasElement | undefined;
  const r = () => p.run.results;
  const cells = createMemo(() => cellOrder(r(), 'information', true));
  const cols = () => Math.max(1, Math.ceil(Math.sqrt(cells().length)));
  const top = () => rateMapTop(r());
  createEffect(() => {
    const n = cells().length;
    if (!canvas || n === 0) return;
    const { gridNx: nx, gridNy: ny } = r();
    const c = cols();
    const rows = Math.ceil(n / c);
    const w = c * (nx + 1) - 1;
    const h = rows * (ny + 1) - 1;
    const px = new Uint8ClampedArray(w * h * 4);
    px.fill(255);
    cells().forEach((cell, k) => {
      const tile = mapPixels(mapOf(r(), r().rateMaps, cell), nx, ny, 0, top(), VIRIDIS_LUT);
      const x0 = (k % c) * (nx + 1);
      const y0 = Math.floor(k / c) * (ny + 1);
      for (let y = 0; y < ny; y++)
        px.set(tile.subarray(y * nx * 4, (y + 1) * nx * 4), ((y0 + y) * w + x0) * 4);
    });
    paint(canvas, px, w, h);
  });
  return (
    <div class="results-figure" data-testid="place-map-grid">
      <Show when={cells().length > 0} fallback={<p>No cell passed the place-cell rule.</p>}>
        <canvas
          ref={canvas}
          role="img"
          aria-label="Rate maps of the place cells"
          class="results-figure__image"
          style={{ 'image-rendering': 'pixelated' }}
        />
        <p class="results-figure__scale">
          {cells().length} place cells · color 0 to {top().toPrecision(3)} neural signal per second
        </p>
      </Show>
      <HowToRead>
        One rate map per place cell, in order of spatial information, most informative at the top
        left, read across. Every map shares one color range, 0 to {top().toPrecision(3)} neural
        signal per second (the range set in the rate-map gallery); a map above it saturates, and
        gray bins were not visited long enough to give a rate.
      </HowToRead>
    </div>
  );
};

/** auROC of every cell (rows) in every comparison (columns), 0 to 1 around 0.5. */
export const AurocMatrix: Component<{ run: AurocRunView }> = (p) => {
  let canvas: HTMLCanvasElement | undefined;
  const cmps = () => p.run.results.comparisons;
  const order = createMemo(() => {
    const first = cmps().find((c) => c.defined) ?? cmps()[0];
    const v = (i: number) => (first && Number.isFinite(first.auroc[i]) ? first.auroc[i] : -1);
    return Array.from({ length: p.run.record.cells }, (_, i) => i).sort((a, b) => v(b) - v(a));
  });
  createEffect(() => {
    if (!canvas) return;
    const w = cmps().length;
    const o = order();
    const px = new Uint8ClampedArray(w * o.length * 4);
    o.forEach((cell, y) =>
      cmps().forEach((c, x) => {
        const a = c.auroc[cell];
        const [r, g, b] = Number.isFinite(a) ? orangePurpleRGB((a - 0.5) / 0.5) : [128, 128, 128];
        px.set([r, g, b, 255], (y * w + x) * 4);
      }),
    );
    paint(canvas, px, w, o.length);
  });
  return (
    <div class="results-figure" data-testid="auroc-matrix">
      <div class="results-figure__matrix">
        <canvas
          ref={canvas}
          role="img"
          aria-label="auROC of every cell in every comparison"
          class="results-figure__image"
          style={{
            'image-rendering': 'pixelated',
            width: `${Math.min(480, cmps().length * 96)}px`,
            height: `${Math.min(480, Math.max(120, order().length * 3))}px`,
          }}
        />
        <div
          class="results-figure__columns"
          style={{ width: `${Math.min(480, cmps().length * 96)}px` }}
        >
          <For each={cmps()}>{(c) => <span>{c.name}</span>}</For>
        </div>
      </div>
      <HowToRead>
        One row per cell, sorted by its auROC in the first comparison; one column per comparison.
        Orange: the cell is more active in the first group (auROC above 0.5), purple: less active;
        near white is chance. The color range is fixed at 0 to 1. Gray: no auROC (a group too
        short). Whether a cell is called selective is in the cell list and the Tables view.
      </HowToRead>
    </div>
  );
};

const LW = 480;
const LH = 170;
const LBINS = 20;

/** Responsive cells by direction, and when the responses start (latency) after the event. */
export const PethLatency: Component<{ run: PethRunView }> = (p) => {
  const r = () => p.run.results;
  const split = createMemo(() => {
    let up = 0;
    let down = 0;
    const res = r();
    for (let c = 0; c < res.response.length; c++)
      if (res.responsive[c]) {
        if (res.response[c] > 0) up++;
        else down++;
      }
    return { up, down, none: res.response.length - up - down };
  });
  /** The latency axis: the curve's part after the event, s. */
  const end = () => {
    const t = r().binTimesS;
    return t[t.length - 1] + (t.length > 1 ? t[1] - t[0] : 0);
  };
  const hist = createMemo(() => {
    const res = r();
    const out = Array.from({ length: LBINS }, () => ({ up: 0, down: 0 }));
    for (let c = 0; c < res.latencyS.length; c++) {
      const l = res.latencyS[c];
      if (!res.responsive[c] || !Number.isFinite(l)) continue;
      const b = out[Math.min(LBINS - 1, Math.max(0, Math.floor((l / end()) * LBINS)))];
      if (res.latencySign[c] > 0) b.up++;
      else b.down++;
    }
    return out;
  });
  const top = () => Math.max(1, ...hist().map((h) => h.up + h.down));
  const UP = `rgb(${orangePurpleRGB(1).join(',')})`;
  const DOWN = `rgb(${orangePurpleRGB(-1).join(',')})`;
  const total = () => Math.max(1, r().response.length);
  const bw = (LW - 30) / LBINS;
  return (
    <div class="results-figure" data-testid="peth-latency">
      <svg
        viewBox={`0 0 ${LW} ${LH + 40}`}
        role="img"
        aria-label="Responsive cells by direction and their latency after the time marker"
        class="results-figure__svg"
      >
        <rect x={20} y={4} width={(split().up / total()) * (LW - 30)} height={14} fill={UP} />
        <rect
          x={20 + (split().up / total()) * (LW - 30)}
          y={4}
          width={(split().down / total()) * (LW - 30)}
          height={14}
          fill={DOWN}
        />
        <rect
          x={20 + ((split().up + split().down) / total()) * (LW - 30)}
          y={4}
          width={(split().none / total()) * (LW - 30)}
          height={14}
          fill="var(--chart-dim, #ccc)"
        />
        <text x={20} y={32} class="axis-label">
          {split().up} excited · {split().down} inhibited · {split().none} not responsive, of{' '}
          {r().response.length} cells
        </text>
        <line x1={20} y1={LH + 20} x2={LW - 10} y2={LH + 20} stroke="var(--border-default)" />
        <For each={hist()}>
          {(h, i) => {
            const y = (n: number) => ((n / top()) * (LH - 30)) as number;
            return (
              <>
                <rect
                  x={20 + i() * bw + 1}
                  width={bw - 2}
                  y={LH + 20 - y(h.up)}
                  height={y(h.up)}
                  fill={UP}
                />
                <rect
                  x={20 + i() * bw + 1}
                  width={bw - 2}
                  y={LH + 20 - y(h.up + h.down)}
                  height={y(h.down)}
                  fill={DOWN}
                />
              </>
            );
          }}
        </For>
        <text x={LW / 2} y={LH + 36} text-anchor="middle" class="axis-label">
          latency after the time marker, 0 to {end().toFixed(1)} s; cells per bin up to {top()}
        </text>
      </svg>
      <HowToRead>
        The bar on top splits every cell into excited (orange), inhibited (purple) and not
        responsive (gray) at the corrected significance level. Below, the latencies of the
        responsive cells: the start of the first excursion of the cell's mean curve outside its
        simultaneous null band that lasts at least the latency hold, on a fixed axis from the time
        marker to the end of the window. A responsive cell with no such excursion has no latency and
        is not drawn.
      </HowToRead>
    </div>
  );
};

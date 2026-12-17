import type { Component } from 'solid-js';
import { For, createMemo } from 'solid-js';
import { MetricTile } from '@calab/ui';
import type { PlaceRunView } from '../lib/place-store.ts';
import { scatterPoints, summarize } from '../lib/place-view-model.ts';
import { setSelectedCell } from '../lib/place-store.ts';
import { Help } from './Help.tsx';
import { HowToRead } from './HowToRead.tsx';

const W = 360;
const H = 240;
const PAD = 34;

/** The nice upper end of an axis starting at 0: the next 1, 2 or 5 times a power of ten. */
function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 5, 10].map((m) => m * p).find((m) => m >= v) ?? v;
}

/** Counts of the run and every tested cell's information against its stability. */
export const PlaceOverview: Component<{ run: PlaceRunView }> = (props) => {
  const alpha = () => (props.run.params as { inference: { alpha: number } }).inference.alpha;
  const sum = createMemo(() => summarize(props.run.results, alpha()));
  const pts = createMemo(() => scatterPoints(props.run.results));
  const xMax = createMemo(() => niceMax(Math.max(0, ...pts().map((p) => p.information))));
  const yRange = createMemo<[number, number]>(() => {
    const lo = Math.min(0, ...pts().map((p) => p.stability));
    return [Math.floor(lo * 10) / 10, 1];
  });
  const sx = (v: number) => PAD + (v / xMax()) * (W - PAD - 8);
  const sy = (v: number) => {
    const [lo, hi] = yRange();
    return H - PAD - ((v - lo) / (hi - lo)) * (H - PAD - 8);
  };
  return (
    <div class="place-overview" data-testid="place-overview">
      <div class="place-overview__tiles">
        <MetricTile title="Place cells" value={`${sum().placeCells} of ${sum().cells}`} />
        <MetricTile title="With a place field" value={String(sum().withFields)} />
        <MetricTile title="Information significant" value={String(sum().informationSignificant)} />
        <MetricTile title="Stability significant" value={String(sum().stabilitySignificant)} />
        <MetricTile title="Field test significant" value={String(sum().fieldSignificant)} />
        <MetricTile title="Not tested" value={String(sum().notTested)} />
      </div>
      <p class="place-overview__title">
        Spatial information against stability
        <Help label="About the information and stability plot">
          One dot per cell. Spatial information (x) is how much the cell's neural signal says about
          position; stability (y) is how similar its map is in the two halves of the session. Place
          cells are significant on both, each tested against shifted copies of the cell's signal.
        </Help>
      </p>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        class="place-overview__scatter"
        role="img"
        aria-label="Spatial information against map stability, one dot per cell"
        data-testid="place-scatter"
      >
        <line x1={PAD} y1={H - PAD} x2={W - 8} y2={H - PAD} stroke="var(--border)" />
        <line x1={PAD} y1={8} x2={PAD} y2={H - PAD} stroke="var(--border)" />
        <text x={W / 2} y={H - 6} text-anchor="middle" class="axis-label">
          spatial information (bits per unit of neural signal), 0 to {xMax()}
        </text>
        <text
          x={12}
          y={H / 2}
          class="axis-label"
          transform={`rotate(-90 12 ${H / 2})`}
          text-anchor="middle"
        >
          stability, {yRange()[0]} to 1
        </text>
        <For each={pts()}>
          {(p) => (
            <circle
              cx={sx(p.information)}
              cy={sy(p.stability)}
              r={p.place ? 4 : 2.5}
              fill={p.place ? 'var(--accent)' : 'var(--text-secondary)'}
              fill-opacity={p.place ? 0.9 : 0.5}
              class="place-overview__dot"
              onClick={() => setSelectedCell(p.cell)}
            >
              <title>{`cell ${props.run.cellIds[p.cell]}`}</title>
            </circle>
          )}
        </For>
      </svg>
      <HowToRead>
        Large dots are place cells; click a dot to inspect that cell. Axes are fixed from 0 (the
        information axis ends at the next round number above the highest cell).
      </HowToRead>
    </div>
  );
};

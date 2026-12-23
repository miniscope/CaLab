import type { Component } from 'solid-js';
import { For, Show, createSignal } from 'solid-js';
import { aurocCell, setAurocCell, type AurocRunView } from '../lib/auroc-store.ts';
import { cellsBySelectivity, splitByState } from '../lib/auroc-view-model.ts';
import { load } from '../lib/project-store.ts';
import { Help } from './Help.tsx';
import { HIGHER_FILL, W } from './AurocOverview.tsx';

const fmtP = (p: number): string =>
  Number.isFinite(p) ? (p < 0.001 ? '< 0.001' : p.toFixed(3)) : 'not tested';
const fmt = (v: number, d = 3): string => (Number.isFinite(v) ? v.toFixed(d) : 'n/a');

/** A share in [0, 1] as a whole percent; a dash when undefined. */
const fmtShare = (v: number): string => (Number.isFinite(v) ? `${Math.round(v * 100)}%` : '—');

/** One cell: its auROC and p-values per comparison and its activity split by state. */
export const AurocInspector: Component<{ run: AurocRunView }> = (props) => {
  const r = () => props.run.results;
  const [which, setWhich] = createSignal(0);
  const order = () => cellsBySelectivity(r(), Math.min(which(), r().comparisons.length - 1));
  const c = () => aurocCell();
  const row = () => {
    const l = load();
    const cell = c();
    if (cell === null || l.state !== 'ready' || !l.activity) return null;
    return l.activity.values.subarray(cell * l.activity.frames, (cell + 1) * l.activity.frames);
  };
  const split = () => {
    const x = row();
    return x ? splitByState(r(), x) : [];
  };
  const hi = () =>
    Math.max(
      1e-9,
      ...split()
        .flatMap((s) => [s.mean, s.q75])
        .filter(Number.isFinite),
    ) * 1.4;
  return (
    <div class="auroc-inspector" data-testid="auroc-inspector">
      <label>
        Cells ordered by distance from chance in{' '}
        <select value={which()} onChange={(e) => setWhich(Number(e.currentTarget.value))}>
          <For each={r().comparisons}>{(x, j) => <option value={j()}>{x.name}</option>}</For>
        </select>
      </label>
      <div class="auroc-inspector__cells">
        <For each={order().slice(0, 40)}>
          {(i) => (
            <button
              type="button"
              class="link-button"
              classList={{ 'is-selected': c() === i }}
              data-testid="auroc-cell"
              onClick={() => setAurocCell(i)}
            >
              #{props.run.cellIds[i]}
            </button>
          )}
        </For>
      </div>
      <Show
        when={c() !== null}
        fallback={<p data-testid="inspector-empty">Click a cell to inspect it.</p>}
      >
        <h3>Cell {props.run.cellIds[c() as number]}</h3>
        <Show when={split().length > 0}>
          <p class="place-overview__title">
            Neural signal by behavior
            <Help label="About the signal by behavior plot">
              For each behavior, over its scored frames: the bar is the mean neural signal, the line
              the quartiles and the tick the median. All behaviors share one axis. Deconvolved
              events are mostly 0, so the median and quartiles can sit at 0.
            </Help>
          </p>
          <svg
            viewBox={`0 0 ${W} ${20 + split().length * 26}`}
            class="auroc-inspector__split"
            role="img"
            aria-label="Neural signal by behavior: mean, median and quartiles"
            data-testid="auroc-split"
          >
            <For each={split()}>
              {(s, k) => {
                const x = (v: number) => 90 + (v / hi()) * (W - 100);
                return (
                  <g transform={`translate(0 ${10 + k() * 26})`}>
                    <text x={86} y={12} text-anchor="end" class="axis-label">
                      {s.name} ({s.n})
                    </text>
                    <Show when={Number.isFinite(s.mean)}>
                      <rect
                        x={90}
                        y={4}
                        width={Math.max(1, x(s.mean) - 90)}
                        height={12}
                        fill={HIGHER_FILL}
                        fill-opacity="0.6"
                      />
                      <line
                        x1={x(s.q25)}
                        x2={x(s.q75)}
                        y1={10}
                        y2={10}
                        stroke="var(--text-primary, currentColor)"
                        stroke-width="1.5"
                      />
                      <line
                        x1={x(s.median)}
                        x2={x(s.median)}
                        y1={5}
                        y2={15}
                        stroke="var(--text-primary, currentColor)"
                        stroke-width="2"
                      />
                      <text x={x(Math.max(s.mean, s.q75)) + 4} y={14} class="axis-label">
                        mean {s.mean.toPrecision(2)}
                      </text>
                    </Show>
                  </g>
                );
              }}
            </For>
          </svg>
          <p class="place-overview__legend">
            Per behavior, over its scored frames: the bar is the mean neural signal, the line the
            quartiles with a tick at the median (deconvolved events are mostly 0, so the median and
            quartiles can sit at 0). Every behavior shares one axis from 0 to {hi().toPrecision(3)}.
          </p>
        </Show>
        <table class="place-inspector__table" data-testid="auroc-cell-table">
          <thead>
            <tr>
              <th>Comparison</th>
              <th>auROC</th>
              <th>p</th>
              <th>p corrected</th>
              <th>Call</th>
              <th>Tied pairs</th>
              <th>Corrected magnitude</th>
            </tr>
          </thead>
          <tbody>
            <For each={r().comparisons}>
              {(x) => {
                const i = c() as number;
                return (
                  <tr>
                    <th>{x.name}</th>
                    <td>{fmt(x.auroc[i])}</td>
                    <td>{fmtP(x.p[i])}</td>
                    <td>{fmtP(x.pAdj[i])}</td>
                    <td>
                      {x.selective[i] > 0 ? 'higher' : x.selective[i] < 0 ? 'lower' : 'neither'}
                    </td>
                    <td>{fmtShare(x.tiedPairs[i])}</td>
                    <td>{fmt(x.correctedMagnitude[i])}</td>
                  </tr>
                );
              }}
            </For>
          </tbody>
        </table>
        <p class="place-overview__legend">
          Tied pairs: the share of compared pairs whose two values are equal. A tie counts one half,
          which pulls the auROC toward 0.5; sparse deconvolved events give many tied zeros, and a
          time bin gives fewer. Information only, not a check. Corrected magnitude: |auROC − null
          mean| minus the null's expected deviation (√(2/π) × null SD), divided by the share of
          untied pairs. Compare groups whose event rates or bout counts differ on it, not on |auROC
          − 0.5|; on fluorescence traces lower activity still lowers it.
        </p>
      </Show>
    </div>
  );
};

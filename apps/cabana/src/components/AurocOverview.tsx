import type { Component } from 'solid-js';
import { For, Show, createSignal } from 'solid-js';
import { Badge, MetricTile } from '@calab/ui';
import { OKABE_ITO } from '@calab/ui/palette';
import { runWithSpeedBands, type AurocRunView } from '../lib/auroc-store.ts';
import { aurocHistogram, summarizeComparison } from '../lib/auroc-view-model.ts';
import { WarningList } from './RunWorkspace.tsx';
import { Help } from './Help.tsx';
import { HowToRead } from './HowToRead.tsx';

export const HIGHER_FILL = OKABE_ITO.blue;
const LOWER_FILL = OKABE_ITO.vermillion;

export const W = 480;
const H = 150;
const BINS = 20;

/** Counts per comparison and the auROC distribution of the selected one. */
export const AurocOverview: Component<{ run: AurocRunView }> = (props) => {
  const [which, setWhich] = createSignal(0);
  const r = () => props.run.results;
  const cmp = () => r().comparisons[Math.min(which(), r().comparisons.length - 1)];
  const hist = () => aurocHistogram(cmp(), BINS);
  const top = () => Math.max(1, ...hist().map((h) => h.higher + h.lower + h.neither));
  return (
    <div class="auroc-overview" data-testid="auroc-overview">
      <table class="auroc-overview__table" data-testid="auroc-comparisons">
        <thead>
          <tr>
            <th>Comparison</th>
            <th>Higher</th>
            <th>Lower</th>
            <th>Neither</th>
            <th>Groups (samples)</th>
            <th>Speed KS</th>
          </tr>
        </thead>
        <tbody>
          <For each={r().comparisons}>
            {(c, j) => {
              const s = summarizeComparison(c);
              return (
                <tr classList={{ 'is-selected': which() === j() }} data-testid="auroc-comparison">
                  <th>
                    <button type="button" class="link-button" onClick={() => setWhich(j())}>
                      {c.name}
                    </button>
                  </th>
                  <Show
                    when={c.defined}
                    fallback={
                      <td colSpan={3}>
                        {!c.speedUnmatched
                          ? 'a group is too short: no auROC'
                          : r().speedMatch?.too_few_shifts
                            ? 'not tested: too few speed-matched shifts'
                            : 'not tested: speed could not be matched'}
                      </td>
                    }
                  >
                    <td>{s.higher}</td>
                    <td>{s.lower}</td>
                    <td>{s.neither}</td>
                  </Show>
                  <td>
                    {c.nPos} / {c.nNeg}
                    <Show when={c.nLeftOut > 0}>{` (${c.nLeftOut} left out)`}</Show>
                  </td>
                  <td>
                    {c.speedKs === null ? 'no speed' : c.speedKs.toFixed(2)}
                    <Show when={c.speedConfoundWarn}>
                      {' '}
                      <Badge tone="warning">speed confound</Badge>
                    </Show>
                  </td>
                </tr>
              );
            }}
          </For>
        </tbody>
      </table>
      <For each={r().comparisons.filter((c) => c.speedConfoundWarn)}>
        {(c) => (
          <div class="auroc-overview__confound" data-testid="auroc-confound">
            <WarningList
              testid="auroc-confound-warning"
              items={[
                `${c.name}: the two groups' speeds differ (KS distance ${(c.speedKs ?? 0).toFixed(2)}); a cell that follows speed can look selective. The speed-matched null is the other control.`,
              ]}
            />
            <Show
              when={!(props.run.params as { auroc: { speed_strata: boolean } }).auroc.speed_strata}
            >
              <button
                type="button"
                class="btn-secondary"
                data-testid="auroc-speed-bands"
                onClick={runWithSpeedBands}
              >
                Compare within speed bands
              </button>
            </Show>
          </div>
        )}
      </For>
      <div class="place-overview__tiles">
        <MetricTile
          title={
            <>
              Cells
              <Help label="About the cell count">
                Cells scored in this run. Each is tested separately against shifted copies of its
                own neural signal.
              </Help>
            </>
          }
          value={String(props.run.record.cells)}
        />
        <MetricTile
          title={
            <>
              Selective in some comparison
              <Help label="About selective cells">
                Cells whose auROC differs significantly from 0.5 in at least one behavior
                comparison, after the correction set for the run.
              </Help>
            </>
          }
          value={String(props.run.record.selective_cells)}
        />
        <MetricTile
          title={
            <>
              Samples
              <Help label="About the samples">
                Frames, or bins when frames are grouped, that went into the scoring of each cell.
              </Help>
            </>
          }
          value={String(r().nSamples)}
        />
        <Show when={r().framesPerBin > 1}>
          <MetricTile
            title={
              <>
                Frames per bin
                <Help label="About frames per bin">
                  The neural signal is summed over bins of this many frames before scoring, and each
                  behavior is read per bin.
                </Help>
              </>
            }
            value={String(r().framesPerBin)}
          />
        </Show>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        class="auroc-overview__hist"
        role="img"
        aria-label={`auROC of every cell, ${cmp().name}`}
        data-testid="auroc-histogram"
      >
        <line x1={20} y1={H - 18} x2={W - 6} y2={H - 18} stroke="var(--border)" />
        <line
          x1={20 + (W - 26) / 2}
          y1={4}
          x2={20 + (W - 26) / 2}
          y2={H - 18}
          stroke="var(--border)"
          stroke-dasharray="3 3"
        />
        <For each={hist()}>
          {(h, i) => {
            const bw = (W - 26) / BINS;
            const seg = (n: number, below: number, fill: string) => (
              <rect
                x={20 + i() * bw + 1}
                width={bw - 2}
                y={H - 18 - ((below + n) / top()) * (H - 24)}
                height={(n / top()) * (H - 24)}
                fill={fill}
              />
            );
            return (
              <>
                {seg(h.neither, 0, 'var(--text-secondary)')}
                {seg(h.lower, h.neither, LOWER_FILL)}
                {seg(h.higher, h.neither + h.lower, HIGHER_FILL)}
              </>
            );
          }}
        </For>
        <text x={W / 2} y={H - 4} text-anchor="middle" class="axis-label">
          auROC, 0 to 1 (0.5 = chance); count per bin up to {top()}
        </text>
      </svg>
      <HowToRead>
        {cmp().name}: bars are cells; cells called higher
        <span class="auroc-legend__swatch" style={{ background: HIGHER_FILL }} /> or lower
        <span class="auroc-legend__swatch" style={{ background: LOWER_FILL }} /> in the first group
        at the corrected significance level, the rest gray.
      </HowToRead>
    </div>
  );
};

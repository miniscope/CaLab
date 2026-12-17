import type { Component } from 'solid-js';
import { signalText } from '../lib/run-file.ts';
import { For, Show, createSignal } from 'solid-js';
import { downloadBlob, downloadText } from '@calab/io';
import { Badge, MetricTile } from '@calab/ui';
import { OKABE_ITO } from '@calab/ui/palette';
import { correctionText, shiftRows } from '../lib/run-file.ts';
import {
  aurocCsv,
  aurocNpz,
  type AurocResults,
  type BoutShuffle,
  type SpeedMatch,
} from '../lib/auroc-results.ts';
import {
  addPair,
  aurocCell,
  aurocRun,
  aurocSavedRuns,
  chooseStateSource,
  chosenValues,
  markAurocSaved,
  openSavedAurocRun,
  pairs,
  removePair,
  runWithSpeedBands,
  setAurocCell,
  stateOption,
  stateOptions,
  toggleStateValue,
  type AurocRunView,
} from '../lib/auroc-store.ts';
import {
  aurocHistogram,
  cellsBySelectivity,
  splitByState,
  summarizeComparison,
} from '../lib/auroc-view-model.ts';
import type { StatesSpec } from '../lib/behavior-sources.ts';
import { load } from '../lib/project-store.ts';
import { saveAurocRun } from '../lib/project-write.ts';
import {
  ExportBar,
  NoRunShown,
  QuickLookNote,
  RunDetails,
  SavedRuns,
  WarningList,
} from './RunWorkspace.tsx';
import { Help } from './Help.tsx';
import { HowToRead } from './HowToRead.tsx';

const HIGHER_FILL = OKABE_ITO.blue;
const LOWER_FILL = OKABE_ITO.vermillion;
const fmtP = (p: number): string =>
  Number.isFinite(p) ? (p < 0.001 ? '< 0.001' : p.toFixed(3)) : 'not tested';
const fmt = (v: number, d = 3): string => (Number.isFinite(v) ? v.toFixed(d) : 'n/a');

/** Choose the states (an epoch set's labels or a label column's values) and the pairs to compare. */
export const StatesChooser: Component = () => {
  const [a, setA] = createSignal('');
  const [b, setB] = createSignal('');
  const values = () => chosenValues();
  return (
    <div class="auroc-states" data-testid="auroc-states">
      <Show
        when={stateOptions().length > 0}
        fallback={<p>The behavior has no epoch set or label column to take behaviors from.</p>}
      >
        <label>
          Behaviors from{' '}
          <select
            data-testid="auroc-source"
            value={stateOption()?.key}
            onChange={(e) => chooseStateSource(e.currentTarget.value)}
          >
            <For each={stateOptions()}>
              {(o) => (
                <option value={o.key}>
                  {o.source === 'epochs' ? 'Epoch set' : 'Label column'} {o.set.id}
                </option>
              )}
            </For>
          </select>
        </label>
        <div class="auroc-states__values">
          <For each={stateOption()?.set.values ?? []}>
            {(v) => (
              <label>
                <input
                  type="checkbox"
                  data-testid="auroc-state"
                  checked={values().includes(v.value)}
                  onChange={(e) => toggleStateValue(v.value, e.currentTarget.checked)}
                />{' '}
                {v.value} <span class="auroc-states__count">({v.count})</span>
              </label>
            )}
          </For>
        </div>
        <div class="auroc-states__pairs" data-testid="auroc-pairs">
          <span>Also compare</span>
          <select
            aria-label="First behavior"
            value={a()}
            onChange={(e) => setA(e.currentTarget.value)}
          >
            <option value="">first behavior</option>
            <For each={values()}>{(v) => <option value={v}>{v}</option>}</For>
          </select>
          <span>with</span>
          <select
            aria-label="Second behavior"
            value={b()}
            onChange={(e) => setB(e.currentTarget.value)}
          >
            <option value="">second behavior</option>
            <For each={values()}>{(v) => <option value={v}>{v}</option>}</For>
          </select>
          <button
            type="button"
            class="btn-secondary btn-small"
            data-testid="auroc-add-pair"
            disabled={!a() || !b() || a() === b()}
            onClick={() => addPair(a(), b())}
          >
            Add pair
          </button>
          <For each={pairs()}>
            {([x, y], i) => (
              <Badge tone="neutral">
                {x} vs {y}{' '}
                <button type="button" class="link-button" onClick={() => removePair(i())}>
                  remove
                </button>
              </Badge>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
};

const W = 480;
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

/** One cell: its auROC and p-values per comparison and its activity split by state. */
const AurocInspector: Component<{ run: AurocRunView }> = (props) => {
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
                  </tr>
                );
              }}
            </For>
          </tbody>
        </table>
        <p class="place-overview__legend">
          Tied pairs: the share of compared pairs whose two values are equal. A tie counts one half,
          which pulls the auROC toward 0.5; sparse deconvolved events give many tied zeros, and a
          time bin gives fewer. Information only, not a check.
        </p>
      </Show>
    </div>
  );
};

/** A share in [0, 1] as a whole percent; a dash when undefined. */
const fmtShare = (v: number): string => (Number.isFinite(v) ? `${Math.round(v * 100)}%` : '—');

const statesText = (s: StatesSpec): string =>
  `${s.source === 'epochs' ? `epoch set ${s.set}` : `label column ${s.column}`}: ${s.values.join(', ')}`;

/** The detail rows of the speed-matched null: none under the circular shift. */
export function speedMatchRows(m: SpeedMatch | null, nShuffles: number): [string, string][] {
  if (!m) return [];
  const fixed = (v: number | null) => (v === null ? 'n/a' : v.toFixed(2));
  const reused = m.n_distinct < nShuffles ? ' — reused' : '';
  const rows: [string, string][] = [
    ['Null', 'Speed-matched shift'],
    [
      'Shifts kept',
      `${m.n_distinct} of ${m.n_candidates} examined (${Math.round(m.acceptance_rate * 100)} %)${reused}`,
    ],
    ['Speed balance', `worst ≤ ${fixed(m.balance_max)} (mean ${fixed(m.balance_mean)})`],
  ];
  if (m.unmatched.length) rows.push(['Not matched', m.unmatched.join(', ')]);
  if (m.too_few_shifts)
    rows.push([
      'Not tested',
      `${m.n_distinct} distinct shifts kept, ${m.min_distinct} needed: reusing shifts makes the p-values unreliable`,
    ]);
  return rows;
}

/** The detail rows of the bout shuffle: none under the shift nulls. */
export function boutShuffleRows(b: BoutShuffle | null, nShuffles: number): [string, string][] {
  if (!b) return [];
  const rows: [string, string][] = [
    ['Null', 'Bout shuffle'],
    [
      'Bouts moved',
      b.n_fixed > 0 ? `${b.n_moved}, ${b.n_fixed} left in place (mostly unscored)` : `${b.n_moved}`,
    ],
    ['Gap between moved bouts', `${b.gap_samples} samples`],
  ];
  if (b.n_overlapped > 0)
    rows.push([
      'Overlapping bouts',
      `${b.n_overlapped} of ${nShuffles} surrogates placed a bout over another: the scored frames are crowded with bouts`,
    ]);
  return rows;
}

/** Record rows, with the smallest shift in seconds. */
export const AurocDetails: Component<{ run: AurocRunView }> = (props) => {
  const rec = () => props.run.record;
  const prm = () =>
    props.run.params as {
      auroc: {
        correction: string;
        time_bin_s: number;
        guard_s?: number;
        speed_strata: boolean;
        speed_stratum_cm_s: number;
      };
    };
  const rows = (): [string, string][] => [
    ['Seed', String(rec().seed)],
    ['Shuffles', String(rec().n_shuffles)],
    ['Null plan hash', rec().plan_hash],
    ['Analysis id', String(rec().analysis_id)],
    ...shiftRows(rec(), `${rec().min_shift_samples} samples`),
    ...speedMatchRows(rec().speed_match, rec().n_shuffles),
    ...boutShuffleRows(rec().bout_shuffle, rec().n_shuffles),
    ['Correction', correctionText(prm().auroc.correction)],
    ['Behaviors', statesText(rec().states)],
    [
      'Time bin',
      prm().auroc.time_bin_s > 0
        ? `${prm().auroc.time_bin_s} s (${rec().frames_per_bin} frames)`
        : 'none (frames)',
    ],
    [
      'Guard around behavior edges',
      (prm().auroc.guard_s ?? 0) > 0 ? `${prm().auroc.guard_s} s` : 'none',
    ],
    ['Speed bands', prm().auroc.speed_strata ? `${prm().auroc.speed_stratum_cm_s} cm/s` : 'off'],
    ['Samples', String(rec().n_samples)],
    [
      'Bins partly in a behavior',
      `${rec().n_mixed_dropped}, each left out of that behavior's comparisons only`,
    ],
    ['Neural data', signalText(rec().activity_source)],
    ['Cells', String(rec().cells)],
    ['Frames', String(rec().frames)],
    ['Core version', rec().core_version],
    ['Random stream version', String(rec().rng_version)],
    ['Run', props.run.savedAs ?? 'not saved into the project'],
  ];
  return <RunDetails testid="auroc" rows={rows()} warnings={rec().warnings} />;
};

export const AurocExport: Component<{ run: AurocRunView }> = (props) => {
  const name = () => `${props.run.session.replace(/[^\w.-]+/g, '_')}-auroc`;
  const r = (): AurocResults => props.run.results;
  return (
    <ExportBar
      testid="auroc"
      savedAs={props.run.savedAs}
      quickLook={props.run.quickLook}
      save={() => saveAurocRun(props.run)}
      onSaved={markAurocSaved}
    >
      <button
        type="button"
        class="btn-secondary"
        data-testid="auroc-export-csv"
        onClick={() => downloadText(`${name()}-cells.csv`, aurocCsv(r(), props.run.cellIds))}
      >
        Cells (CSV)
      </button>
      <button
        type="button"
        class="btn-secondary"
        data-testid="auroc-export-npz"
        onClick={() =>
          downloadBlob(
            `${name()}-cabana-auroc.npz`,
            new Blob([aurocNpz(r(), props.run.cellIds) as BlobPart]),
          )
        }
      >
        Results (.npz)
      </button>
    </ExportBar>
  );
};

/**
 * The auROC results page of the selected session: the shown run's export and save bar, the
 * population, one cell and the run details, and the session's saved runs. Its states and settings
 * are in the Configure pop-up and its run button on the card.
 */
export const AurocView: Component = () => (
  <div class="place-view" data-testid="auroc-view">
    <SavedRuns testid="auroc" runs={aurocSavedRuns()} onOpen={(id) => void openSavedAurocRun(id)} />
    <Show when={aurocRun()} fallback={<NoRunShown />}>
      {(run) => (
        <div class="place-results" data-testid="auroc-results">
          <QuickLookNote run={run()} />
          <AurocExport run={run()} />
          <h3>Population</h3>
          <AurocOverview run={run()} />
          <h3>Cell</h3>
          <AurocInspector run={run()} />
          <h3>Run details</h3>
          <AurocDetails run={run()} />
        </div>
      )}
    </Show>
  </div>
);

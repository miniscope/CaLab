import type { Component } from 'solid-js';
import { signalText } from '../lib/run-file.ts';
import { For, Show, createSignal } from 'solid-js';
import { downloadBlob, downloadText } from '@calab/io';
import { Badge } from '@calab/ui';
import { correctionText, shiftRows } from '../lib/run-file.ts';
import {
  aurocCsv,
  aurocNpz,
  type AurocComparisonRecord,
  type AurocResults,
  type BoutShuffle,
  type SpeedMatch,
} from '../lib/auroc-results.ts';
import {
  addPair,
  aurocRun,
  aurocSavedRuns,
  chooseStateSource,
  chosenValues,
  markAurocSaved,
  openSavedAurocRun,
  pairs,
  removePair,
  stateOption,
  stateOptions,
  toggleStateValue,
  type AurocRunView,
} from '../lib/auroc-store.ts';
import type { StatesSpec } from '../lib/behavior-sources.ts';
import { saveAurocRun } from '../lib/project-write.ts';
import { ExportBar, NoRunShown, QuickLookNote, RunDetails, SavedRuns } from './RunWorkspace.tsx';
import { AurocInspector } from './AurocInspector.tsx';
import { AurocOverview } from './AurocOverview.tsx';

export { AurocOverview };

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
/** Per comparison, the mean corrected magnitude over cells (records that have it). */
const magnitudeRows = (cs: AurocComparisonRecord[]): [string, string][] =>
  cs
    .filter((c) => c.mean_corrected_magnitude !== undefined)
    .map((c) => [
      `Mean corrected magnitude, ${c.name}`,
      c.mean_corrected_magnitude == null
        ? 'not defined'
        : `${c.mean_corrected_magnitude.toPrecision(3)} (the auROC size to compare between groups)`,
    ]);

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
    ...magnitudeRows(rec().comparisons),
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

import type { Component, JSX } from 'solid-js';
import { signalText } from '../lib/run-file.ts';
import { For, Match, Show, Switch, createSignal } from 'solid-js';
import {
  DataTable,
  Dialog,
  FactTile,
  Menu,
  StatusNote,
  TabStrip,
  confirmAction,
  showToast,
} from '@calab/ui';
import { errMsg, getAt } from '@calab/core';
import { ANALYSES, statusOf, type AnalysisId, type ShownRun } from '../lib/analyses.ts';
import { headline, runTypeText } from '../lib/headline.ts';
import { statusText } from '../lib/run-status.ts';
import { inputsReplaced, savedIndex } from '../lib/run-index.ts';
import { closeResultsWindow, openAnalysisResults } from '../lib/nav-store.ts';
import { params, setParams } from '../lib/settings-store.ts';
import { placeRun } from '../lib/place-store.ts';
import { aurocRun } from '../lib/auroc-store.ts';
import { pethRun } from '../lib/peth-store.ts';
import { fieldsCsv, resultsCsv } from '../lib/place-results.ts';
import { aurocCsv } from '../lib/auroc-results.ts';
import { pethCsv, pethCurvesCsv } from '../lib/peth-results.ts';
import { PlaceOverview } from './PlaceOverview.tsx';
import { PlaceDetails } from './PlaceDetails.tsx';
import { PlaceExport } from './PlaceView.tsx';
import { AurocDetails, AurocExport, AurocOverview } from './AurocView.tsx';
import { PethDetails, PethExport, PethOverview } from './PethView.tsx';
import { FigureFrame } from './FigureFrame.tsx';
import { aurocCellList, pethCellList, placeCellList, type CellList } from '../lib/cell-list.ts';
import { AurocMatrix, PethLatency, PlaceMapGrid } from './ResultFigures.tsx';
import { TablesView, type ResultTable } from './TablesView.tsx';
import { QuickLookNote } from './RunWorkspace.tsx';
import { runTime } from './AnalysisCard.tsx';

const VIEWS = [
  { id: 'overview', label: 'Overview', testid: 'rw-tab-overview' },
  { id: 'viz', label: 'Visualizations', testid: 'rw-tab-viz' },
  { id: 'tables', label: 'Tables', testid: 'rw-tab-tables' },
  { id: 'stats', label: 'Statistics', testid: 'rw-tab-stats' },
] as const;
type View = (typeof VIEWS)[number]['id'];

/** The parts of the window that differ by analysis, for its shown run. */
interface Figure {
  id: string;
  /** The name in the Plot list and the figure's title. */
  title: string;
  /** CSS selector of the exported element inside the body (absent: its first SVG or canvas). */
  select?: string;
  /** The CSV of the values the figure draws (absent: no CSV button). */
  csv?: () => string;
  body: () => JSX.Element;
}

interface Parts {
  /** The run's figures, the main one first. */
  figures: Figure[];
  tables: () => ResultTable[];
  details: () => JSX.Element;
  exports: () => JSX.Element;
  /** The Summary's cell list. */
  cells: () => CellList;
  /** The counts of the Summary: found, not found. */
  counts: () => [string, number][];
}

const base = (session: string, what: string) => `${session.replace(/[^\w.-]+/g, '_')}-${what}`;

function partsOf(id: AnalysisId): Parts | null {
  if (id === 'place') {
    const r = placeRun();
    if (!r) return null;
    return {
      figures: [
        {
          id: 'scatter',
          title: 'Spatial information against map stability',
          select: '[data-testid="place-scatter"]',
          csv: () => resultsCsv(r.results, r.cellIds),
          body: () => <PlaceOverview run={r} />,
        },
        {
          id: 'maps',
          title: 'Rate maps of the place cells',
          body: () => <PlaceMapGrid run={r} />,
        },
      ],
      tables: () => [
        { name: `${base(r.session, 'place')}-cells.csv`, csv: resultsCsv(r.results, r.cellIds) },
        { name: `${base(r.session, 'place')}-fields.csv`, csv: fieldsCsv(r.results, r.cellIds) },
      ],
      details: () => <PlaceDetails run={r} />,
      exports: () => <PlaceExport run={r} />,
      cells: () => placeCellList(r.results, r.cellIds),
      counts: () => [
        ['Place cells', r.record.place_cells],
        ['Not place cells', r.record.cells - r.record.place_cells],
      ],
    };
  }
  if (id === 'auroc') {
    const r = aurocRun();
    if (!r) return null;
    return {
      figures: [
        {
          id: 'histogram',
          title: 'auROC of every cell, by comparison',
          select: '[data-testid="auroc-histogram"]',
          csv: () => aurocCsv(r.results, r.cellIds),
          body: () => <AurocOverview run={r} />,
        },
        {
          id: 'matrix',
          title: 'auROC of every cell in every comparison',
          csv: () => aurocCsv(r.results, r.cellIds),
          body: () => <AurocMatrix run={r} />,
        },
      ],
      tables: () => [
        { name: `${base(r.session, 'auroc')}-cells.csv`, csv: aurocCsv(r.results, r.cellIds) },
      ],
      details: () => <AurocDetails run={r} />,
      exports: () => <AurocExport run={r} />,
      cells: () => aurocCellList(r.results, r.cellIds),
      counts: () => [
        ['Selective', r.record.selective_cells],
        ['Not selective', r.record.cells - r.record.selective_cells],
      ],
    };
  }
  const r = pethRun();
  if (!r) return null;
  return {
    figures: [
      {
        id: 'heatmap',
        title: 'Response of every cell around the time marker',
        select: '.peth-heatmap canvas',
        csv: () => pethCurvesCsv(r.results, r.cellIds),
        body: () => <PethOverview run={r} />,
      },
      {
        id: 'latency',
        title: 'Responsive cells and their latency',
        csv: () => pethCsv(r.results, r.cellIds),
        body: () => <PethLatency run={r} />,
      },
    ],
    tables: () => [
      { name: `${base(r.session, 'peth')}-cells.csv`, csv: pethCsv(r.results, r.cellIds) },
      { name: `${base(r.session, 'peth')}-curves.csv`, csv: pethCurvesCsv(r.results, r.cellIds) },
    ],
    details: () => <PethDetails run={r} />,
    exports: () => <PethExport run={r} />,
    cells: () => pethCellList(r.results, r.cellIds),
    counts: () => [
      ['Responsive', r.record.responsive_cells],
      ['Not responsive', r.record.cells - r.record.responsive_cells],
    ],
  };
}

/**
 * The values of the settings the analysis reads, taken from the run, except preprocessing (it is
 * project-wide and shared with the data views): what "Apply settings" sets. The run's states or
 * events are not settings and are not set.
 */
function runSettings(id: AnalysisId, run: ShownRun): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const d of ANALYSES[id].deps) {
    if (d.startsWith('/preprocess')) continue;
    const v = getAt(run.params, d);
    if (v !== undefined) out[d] = v;
  }
  // A quick look records its quick-look count as `n_shuffles`: the next full run keeps its own.
  if (run.quickLook && out['/null'])
    out['/null'] = { ...(out['/null'] as object), n_shuffles: getAt(params(), '/null/n_shuffles') };
  return out;
}

/** The right-hand column: the headline, the counts, the sortable cell list and the run's facts. */
const Summary: Component<{ id: AnalysisId; run: ShownRun; parts: Parts }> = (p) => {
  const rows = (): [string, string][] => [
    ['Run type', runTypeText(p.run.record.n_shuffles, p.run.quickLook === true)],
    ['Neural data', signalText(p.run.record.activity_source)],
    ['Cells', String(p.run.record.cells)],
    ['Ran', runTime(p.run.started)],
    ['Run', p.run.savedAs ?? 'not saved into the project'],
  ];
  return (
    <div class="rw-summary" data-testid="rw-summary">
      <h3>Summary</h3>
      <p class="rw-headline" data-testid="rw-headline">
        {headline(p.run.record)}
      </p>
      <div class="rw-counts">
        <For each={p.parts.counts()}>{([k, v]) => <FactTile label={k} value={String(v)} />}</For>
      </div>
      <h3>Cells</h3>
      <DataTable
        columns={p.parts.cells().columns}
        rows={p.parts.cells().rows}
        pageSize={10}
        label="Cells of the run"
        testid="rw-cell-list"
      />
      <h3>Run information</h3>
      <table class="rw-info" data-testid="rw-info">
        <tbody>
          <For each={rows()}>
            {([k, v]) => (
              <tr>
                <th>{k}</th>
                <td>{v}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  );
};

/**
 * The Results window of one analysis: a run picker (the shown run and the session's saved runs),
 * the run's type and status, four views (Overview: headline, export and save; Visualizations:
 * a Plot list of the analysis's figures, each with Expand and SVG / PNG / CSV; Tables;
 * Statistics: the run record), the Summary column, and Actions (apply the run's settings after a
 * confirmation, open the analysis's results page). Success is a toast; errors stay inline.
 */
export const ResultsWindow: Component<{ id: AnalysisId }> = (p) => {
  // The analysis is fixed for the component's life: its parent mounts one per id (keyed).
  // eslint-disable-next-line solid/reactivity
  const def = ANALYSES[p.id];
  const [view, setView] = createSignal<View>('overview');
  const [plot, setPlot] = createSignal(0);
  const figure = () => {
    const f = parts()?.figures ?? [];
    return f[Math.min(plot(), f.length - 1)];
  };
  const [note, setNote] = createSignal<string | null>(null);
  const run = () => def.run();
  const parts = () => (run() ? partsOf(p.id) : null);
  const status = () => {
    const r = run();
    return r ? statusOf(p.id, r, r.savedAs ? inputsReplaced(r.savedAs) : false) : null;
  };
  const pick = async (runId: string) => {
    setNote(null);
    try {
      await def.openSaved(runId);
    } catch (e) {
      setNote(errMsg(e));
    }
  };
  const apply = async () => {
    const r = run();
    if (!r) return;
    const ok = await confirmAction({
      title: 'Apply settings to new run',
      message: `The ${def.title} settings of this run replace the ones in force, project-wide: every session's next ${def.title} run reads them. Preprocessing is not changed.`,
      confirmLabel: 'Apply settings',
    });
    if (!ok) return;
    setParams(runSettings(p.id, r));
    showToast(
      p.id === 'place'
        ? `The settings of this run are in force for ${def.title}: Run on the card makes a new run with them.`
        : `The settings of this run are in force for ${def.title}; its ${p.id === 'auroc' ? 'behaviors' : 'time markers'} are chosen in Configure.`,
    );
  };
  return (
    <Dialog
      closeIcon
      title={`Results · ${def.title}`}
      size="wide"
      testid="results-window"
      onClose={closeResultsWindow}
      chips={
        <Show when={run()}>
          {(r) => (
            <>
              <select
                class="rw-picker"
                aria-label="Run"
                data-testid="rw-run-picker"
                value={r().savedAs ?? ''}
                onChange={(e) => void pick(e.currentTarget.value)}
              >
                <Show when={!r().savedAs}>
                  <option value="">
                    {runTime(r().started)} · {r().quickLook ? 'quick look' : 'not saved'}
                  </option>
                </Show>
                <For each={savedIndex().runs[p.id]}>
                  {(s) => (
                    <option value={s.run}>
                      {runTime(s.created)} · {s.run}
                    </option>
                  )}
                </For>
              </select>
              <span
                class="run-status"
                classList={{
                  'run-status--current': status()?.kind === 'current',
                  'run-status--rerun': status()?.kind === 'needs-rerun',
                }}
                data-testid="rw-status"
              >
                {status() ? statusText(status()!) : ''}
              </span>
              <span class="cabana-dialog-chip" data-testid="rw-type">
                {runTypeText(r().record.n_shuffles, r().quickLook === true)}
              </span>
            </>
          )}
        </Show>
      }
      actions={
        <Menu
          label="Actions"
          alignEnd
          testid="rw-actions"
          items={[
            {
              label: 'Apply settings to new run',
              disabled: run() ? undefined : 'No run is shown.',
              onSelect: () => void apply(),
              testid: 'rw-apply-settings',
            },
            {
              label: 'Open in Analysis',
              onSelect: () => openAnalysisResults(p.id),
              testid: 'rw-open-page',
            },
          ]}
        />
      }
      aside={
        <Show when={run() && parts()}>
          <Summary id={p.id} run={run()!} parts={parts()!} />
        </Show>
      }
    >
      <Show
        when={run() && parts()}
        fallback={<p>No run is shown: run the analysis from its card, or pick a saved run.</p>}
      >
        <TabStrip
          tabs={VIEWS.map((v) => ({ ...v }))}
          active={view()}
          onSelect={(v) => setView(v as View)}
          aria-label="Results views"
        />
        <Show when={note()}>{(n) => <StatusNote tone="critical">{n()}</StatusNote>}</Show>
        <div class="rw-view" data-testid={`rw-view-${view()}`}>
          <Switch>
            <Match when={view() === 'overview'}>
              <QuickLookNote run={run()!} />
              <p class="rw-lead">{headline(run()!.record)}</p>
              <Show when={run()!.record.warnings.length > 0}>
                <div class="run-warnings">
                  <For each={run()!.record.warnings}>
                    {(w) => <StatusNote tone="warning">{w}</StatusNote>}
                  </For>
                </div>
              </Show>
              {parts()!.exports()}
            </Match>
            <Match when={view() === 'viz'}>
              <label class="rw-plot">
                Plot{' '}
                <select
                  data-testid="rw-plot-type"
                  value={plot()}
                  onChange={(e) => setPlot(Number(e.currentTarget.value))}
                >
                  <For each={parts()!.figures}>
                    {(f, i) => <option value={i()}>{f.title}</option>}
                  </For>
                </select>
              </label>
              <Show when={figure()} keyed>
                {(f) => (
                  <FigureFrame
                    title={`${f.title}${run()!.quickLook ? ' (quick look, not a result)' : ''}`}
                    name={base(
                      run()!.session,
                      `${p.id}-${f.id}${run()!.quickLook ? '-quick-look' : ''}`,
                    )}
                    select={f.select}
                    csv={f.csv}
                    testid="rw-figure"
                  >
                    {f.body}
                  </FigureFrame>
                )}
              </Show>
            </Match>
            <Match when={view() === 'tables'}>
              <TablesView tables={parts()!.tables()} notes={tableNotes(p.id, run()!)} />
            </Match>
            <Match when={view() === 'stats'}>{parts()!.details()}</Match>
          </Switch>
        </div>
      </Show>
    </Dialog>
  );
};

/** What the values of a table depend on: the run's analysis, type, seed and shuffles. */
function tableNotes(id: AnalysisId, run: ShownRun): string[] {
  const nul = run.params.null as { seed: number } | undefined;
  return [
    `CaBaNA ${ANALYSES[id].title}, session ${run.session}, ${run.savedAs ? `run ${run.savedAs}` : 'not saved'}`,
    runTypeText(run.record.n_shuffles, run.quickLook === true),
    `seed ${nul?.seed ?? 'unknown'}; neural data ${String(run.record.activity_source ?? '')}`,
  ];
}

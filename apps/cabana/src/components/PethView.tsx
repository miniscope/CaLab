import type { Component } from 'solid-js';
import { correctionText, shiftRows, signalText } from '../lib/run-file.ts';
import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import { downloadBlob, downloadText } from '@calab/io';
import { MetricTile, SegmentedControl } from '@calab/ui';
import { pethCsv, pethCurvesCsv, pethNpz, type PethResults } from '../lib/peth-results.ts';
import {
  EVENT_SOURCES,
  chooseEventSet,
  chooseEventSource,
  chooseEventValue,
  eventSet,
  eventSets,
  eventSource,
  eventValue,
  markPethSaved,
  openSavedPethRun,
  pethRun,
  pethSavedRuns,
  setPethCell,
  type PethRunView,
} from '../lib/peth-store.ts';
import {
  curveLimit,
  eventCounts,
  heatmapPixels,
  pethCellOrder,
  type PethSort,
} from '../lib/peth-view-model.ts';
import { savePethRun } from '../lib/project-write.ts';
import { ExportBar, NoRunShown, QuickLookNote, RunDetails, SavedRuns } from './RunWorkspace.tsx';
import { Help } from './Help.tsx';
import { HowToRead } from './HowToRead.tsx';
import { PethInspector } from './PethInspector.tsx';

/** Choose where the events come from: the kind, the set and the label. */
export const EventChooser: Component = () => (
  <div class="peth-events" data-testid="peth-events">
    <SegmentedControl
      aria-label="Time-marker source"
      size="sm"
      value={eventSource()}
      onChange={chooseEventSource}
      options={EVENT_SOURCES}
    />
    <Show
      when={eventSets().length > 0}
      fallback={<p data-testid="peth-no-sets">The behavior has no set of this kind.</p>}
    >
      <label>
        Set{' '}
        <select
          data-testid="peth-set"
          value={eventSet()?.id}
          onChange={(e) => chooseEventSet(e.currentTarget.value)}
        >
          <For each={eventSets()}>{(s) => <option value={s.id}>{s.id}</option>}</For>
        </select>
      </label>
      <label>
        {eventSource() === 'markers'
          ? 'Marker label'
          : eventSource().startsWith('epoch')
            ? 'Epoch label'
            : 'Label value'}{' '}
        <select
          data-testid="peth-value"
          value={eventValue() ?? ''}
          onChange={(e) =>
            chooseEventValue(e.currentTarget.value === '' ? null : e.currentTarget.value)
          }
        >
          <Show when={!eventSource().startsWith('label')}>
            <option value="">all</option>
          </Show>
          <For each={eventSet()?.values ?? []}>
            {(v) => (
              <option value={v.value}>
                {v.value} ({v.count})
              </option>
            )}
          </For>
        </select>
      </label>
    </Show>
  </div>
);

const HEAT_ROW = 10;

/** Event counts and the response heatmap of every cell, sorted. */
export const PethOverview: Component<{ run: PethRunView }> = (props) => {
  const r = () => props.run.results;
  const [sort, setSort] = createSignal<PethSort>('response');
  const [limit, setLimit] = createSignal<number | null>(null);
  const lim = () => limit() ?? curveLimit(r());
  const order = createMemo(() => pethCellOrder(r(), sort()));
  const counts = () => eventCounts(r());
  let canvas: HTMLCanvasElement | undefined;
  createEffect(() => {
    if (!canvas) return;
    const res = r();
    const o = order();
    canvas.width = res.nBins;
    canvas.height = o.length;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.putImageData(new ImageData(heatmapPixels(res, o, lim()), res.nBins, o.length), 0, 0);
  });
  const zeroX = () => {
    const t = r().binTimesS;
    const w = r().nBins > 1 ? t[1] - t[0] : 1;
    return ((0 - t[0]) / (w * r().nBins)) * 100;
  };
  return (
    <div class="peth-overview" data-testid="peth-overview">
      <div class="place-overview__tiles" data-testid="peth-event-counts">
        <MetricTile title="Time markers given" value={String(counts().given)} />
        <MetricTile title="Time markers analyzed" value={String(counts().kept)} />
        <MetricTile title="Dropped: outside the recording" value={String(counts().outside)} />
        <MetricTile title="Dropped: window past an edge" value={String(counts().edge)} />
        <MetricTile title="Dropped: overlapping" value={String(counts().overlap)} />
        <Show when={counts().short > 0}>
          <MetricTile title="Epochs too short" value={String(counts().short)} />
        </Show>
        <Show when={counts().close > 0}>
          <MetricTile title="Epochs too close" value={String(counts().close)} />
        </Show>
        <MetricTile
          title="Responsive cells"
          value={`${props.run.record.responsive_cells} of ${props.run.record.cells}`}
        />
      </div>
      <Show
        when={r().enoughEvents}
        fallback={
          <p data-testid="peth-too-few">
            Too few time markers were kept to test (peth.min_events): no p-values.
          </p>
        }
      >
        <div class="peth-overview__controls">
          <SegmentedControl
            aria-label="Sort cells by"
            size="sm"
            value={sort()}
            onChange={setSort}
            options={[
              { value: 'response', label: 'Response' },
              { value: 'latency', label: 'Latency' },
              { value: 'cell', label: 'Cell id' },
            ]}
          />
          <label>
            Color range ±{' '}
            <input
              type="number"
              min="0"
              step="any"
              value={Number(lim().toPrecision(3))}
              data-testid="peth-heat-limit"
              onChange={(e) => {
                const v = Number(e.currentTarget.value);
                if (v > 0) setLimit(v);
              }}
            />{' '}
            (neural signal units, fixed)
          </label>
        </div>
        <p class="place-overview__title">
          Response of every cell
          <Help label="About the heat map">
            One row per cell, one column per bin around the time marker. Color is the cell's neural
            signal minus its baseline before the marker: orange above, purple below, on one fixed
            range for all cells. Click a row to inspect that cell.
          </Help>
        </p>
        <div class="peth-heatmap" data-testid="peth-heatmap">
          <canvas
            ref={canvas}
            role="img"
            aria-label="Baseline-subtracted response of every cell around the time marker, one row per cell"
            style={{
              width: '100%',
              height: `${Math.max(60, order().length * HEAT_ROW)}px`,
              'image-rendering': 'pixelated',
            }}
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              const row = Math.floor(((e.clientY - box.top) / box.height) * order().length);
              if (order()[row] !== undefined) setPethCell(order()[row]);
            }}
          />
          <div class="peth-heatmap__zero" style={{ left: `${zeroX()}%` }} title="time marker" />
        </div>
        <div class="peth-heatmap__axis">
          <span>{r().binTimesS[0].toFixed(1)} s</span>
          <span>marker</span>
          <span>
            {(r().binTimesS[r().nBins - 1] + (r().binTimesS[1] - r().binTimesS[0])).toFixed(1)} s
          </span>
        </div>
        <HowToRead>
          One row per cell, sorted by{' '}
          {sort() === 'response'
            ? 'studentized response, strongest excitation first'
            : sort() === 'latency'
              ? 'latency'
              : 'cell id'}
          ; columns are bins from {r().binTimesS[0].toFixed(1)} s to{' '}
          {(r().binTimesS[r().nBins - 1] + (r().binTimesS[1] - r().binTimesS[0])).toFixed(1)} s
          around the time marker (the line); orange above and purple below baseline, range fixed at
          ±{lim().toPrecision(3)}. Click a row to inspect that cell.
        </HowToRead>
      </Show>
    </div>
  );
};

export const PethDetails: Component<{ run: PethRunView }> = (props) => {
  const rec = () => props.run.record;
  const prm = () =>
    props.run.params as {
      peth: {
        correction: string;
        pre_s: number;
        post_s: number;
        baseline_start_s: number;
        baseline_end_s: number;
        response_start_s: number;
        response_end_s: number;
        bin_s: number;
        direction: string;
      };
    };
  const w = () => prm().peth;
  const ev = () => rec().events;
  const rows = (): [string, string][] => [
    ['Seed', String(rec().seed)],
    ['Shuffles', String(rec().n_shuffles)],
    ['Null plan hash', rec().plan_hash],
    ['Analysis id', String(rec().analysis_id)],
    ...shiftRows(rec(), `${rec().min_shift_frames} frames`),
    ['Correction', correctionText(prm().peth.correction)],
    [
      'Time markers',
      `${ev().source.replace('_', ' ')} of ${ev().set}${ev().value === null ? '' : `: ${ev().value}`}`,
    ],
    ['Window', `${-w().pre_s} to ${w().post_s} s`],
    ['Baseline window', `${w().baseline_start_s} to ${w().baseline_end_s} s`],
    ['Response window', `${w().response_start_s} to ${w().response_end_s} s`],
    ['Bin', `${w().bin_s} s`],
    ['Time markers given', String(rec().n_events_given)],
    ['Time markers analyzed', String(rec().n_events)],
    ['Dropped: outside, edge, overlap', `${rec().n_outside}, ${rec().n_edge}, ${rec().n_overlap}`],
    [
      'Strict period',
      rec().period_s === null ? 'none' : `${(rec().period_s as number).toFixed(2)} s`,
    ],
    ['Neural data', signalText(rec().activity_source)],
    ['Cells', String(rec().cells)],
    ['Responsive cells', String(rec().responsive_cells)],
    ...(rec().median_modulation_index === undefined
      ? []
      : [
          [
            'Median modulation index',
            rec().median_modulation_index == null
              ? 'not defined (needs deconvolved events)'
              : `${(rec().median_modulation_index as number).toFixed(3)} (the relative response size to compare between groups)`,
          ] as [string, string],
        ]),
    ['Run', props.run.savedAs ?? 'not saved into the project'],
  ];
  return <RunDetails testid="peth" rows={rows()} warnings={rec().warnings} />;
};

export const PethExport: Component<{ run: PethRunView }> = (props) => {
  const name = () => `${props.run.session.replace(/[^\w.-]+/g, '_')}-peth`;
  const r = (): PethResults => props.run.results;
  return (
    <ExportBar
      testid="peth"
      savedAs={props.run.savedAs}
      quickLook={props.run.quickLook}
      save={() => savePethRun(props.run)}
      onSaved={markPethSaved}
    >
      <button
        type="button"
        class="btn-secondary"
        data-testid="peth-export-csv"
        onClick={() => downloadText(`${name()}-cells.csv`, pethCsv(r(), props.run.cellIds))}
      >
        Cells (CSV)
      </button>
      <button
        type="button"
        class="btn-secondary"
        data-testid="peth-export-curves-csv"
        onClick={() => downloadText(`${name()}-curves.csv`, pethCurvesCsv(r(), props.run.cellIds))}
      >
        Curves (CSV)
      </button>
      <button
        type="button"
        class="btn-secondary"
        data-testid="peth-export-npz"
        onClick={() =>
          downloadBlob(
            `${name()}-cabana-peth.npz`,
            new Blob([pethNpz(r(), props.run.cellIds) as BlobPart]),
          )
        }
      >
        Results (.npz)
      </button>
    </ExportBar>
  );
};

/**
 * The PETH results page of the selected session: the shown run's export and save bar, the
 * population, one cell and the run details, and the session's saved runs. Its events and settings
 * are in the Configure pop-up and its run button on the card.
 */
export const PethView: Component = () => (
  <div class="place-view" data-testid="peth-view">
    <SavedRuns testid="peth" runs={pethSavedRuns()} onOpen={(id) => void openSavedPethRun(id)} />
    <Show when={pethRun()} fallback={<NoRunShown />}>
      {(run) => (
        <div class="place-results" data-testid="peth-results">
          <QuickLookNote run={run()} />
          <PethExport run={run()} />
          <h3>Population</h3>
          <PethOverview run={run()} />
          <h3>Cell</h3>
          <PethInspector run={run()} />
          <h3>Run details</h3>
          <PethDetails run={run()} />
        </div>
      )}
    </Show>
  </div>
);

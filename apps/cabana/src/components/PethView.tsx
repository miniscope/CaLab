import type { Component } from 'solid-js';
import { correctionText, shiftRows, signalText } from '../lib/run-file.ts';
import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import { downloadBlob, downloadText } from '@calab/io';
import { Badge, MetricTile, SegmentedControl } from '@calab/ui';
import { curveOf, pethCsv, pethCurvesCsv, pethNpz, type PethResults } from '../lib/peth-results.ts';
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
  pethCell,
  pethRun,
  pethSavedRuns,
  setPethCell,
  type PethRunView,
} from '../lib/peth-store.ts';
import {
  curveLimit,
  eventCounts,
  eventTrials,
  heatmapPixels,
  pethCellOrder,
  type PethSort,
} from '../lib/peth-view-model.ts';
import { load } from '../lib/project-store.ts';
import { savePethRun } from '../lib/project-write.ts';
import { ExportBar, NoRunShown, QuickLookNote, RunDetails, SavedRuns } from './RunWorkspace.tsx';
import { Help } from './Help.tsx';
import { HowToRead } from './HowToRead.tsx';

const fmtP = (p: number): string =>
  Number.isFinite(p) ? (p < 0.001 ? '< 0.001' : p.toFixed(3)) : 'not tested';
const fmt = (v: number, d = 3): string => (Number.isFinite(v) ? v.toFixed(d) : 'n/a');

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

const W = 420;
const H = 220;
const PAD = 38;

/** One cell: its curve with SEM, the null band, the simultaneous threshold, latency and the trials. */
const PethInspector: Component<{ run: PethRunView }> = (props) => {
  const r = () => props.run.results;
  const c = () => pethCell();
  const row = () => {
    const l = load();
    const cell = c();
    if (cell === null || l.state !== 'ready' || !l.activity) return null;
    return l.activity.values.subarray(cell * l.activity.frames, (cell + 1) * l.activity.frames);
  };
  /** The top of the trial raster's one color range: the session's highest finite activity over every cell. */
  const sessionTop = createMemo(() => {
    const l = load();
    if (l.state !== 'ready' || !l.activity) return 1;
    let m = 0;
    for (const v of l.activity.values) if (Number.isFinite(v) && v > m) m = v;
    return m > 0 ? m : 1;
  });
  const binS = () => (r().nBins > 1 ? r().binTimesS[1] - r().binTimesS[0] : 1);
  const binFrames = () => Math.max(1, Math.round(binS() * r().fsHz));
  const x0 = () => r().binTimesS[0];
  const x1 = () => r().binTimesS[r().nBins - 1] + binS();
  const sx = (t: number) => PAD + ((t - x0()) / (x1() - x0())) * (W - PAD - 8);
  const geom = createMemo(() => {
    const cell = c();
    if (cell === null) return null;
    const res = r();
    const cu = curveOf(res, res.curve, cell);
    const se = curveOf(res, res.curveSem, cell);
    const lo = curveOf(res, res.bandLo, cell);
    const hi = curveOf(res, res.bandHi, cell);
    const thr = res.simThreshold[cell];
    const vals: number[] = [];
    for (let b = 0; b < res.nBins; b++) {
      for (const v of [cu[b] - se[b], cu[b] + se[b], lo[b], hi[b], thr * se[b], -thr * se[b]])
        if (Number.isFinite(v)) vals.push(v);
    }
    const a = Math.min(0, ...vals);
    const z = Math.max(0, ...vals);
    return { cu, se, lo, hi, thr, a, z: z > a ? z : a + 1 };
  });
  const sy = (v: number) => {
    const g = geom()!;
    return H - PAD - ((v - g.a) / (g.z - g.a)) * (H - PAD - 8);
  };
  const path = (vals: ArrayLike<number>) =>
    Array.from(vals, (v, b) => [b, v] as const)
      .filter(([, v]) => Number.isFinite(v))
      .map(([b, v], i) => `${i ? 'L' : 'M'}${sx(x0() + (b + 0.5) * binS())},${sy(v)}`)
      .join(' ');
  const area = (up: (b: number) => number, down: (b: number) => number) => {
    const n = r().nBins;
    const pts: string[] = [];
    for (let b = 0; b < n; b++) pts.push(`${sx(x0() + (b + 0.5) * binS())},${sy(up(b))}`);
    for (let b = n - 1; b >= 0; b--) pts.push(`${sx(x0() + (b + 0.5) * binS())},${sy(down(b))}`);
    return `M${pts.join(' L')}Z`;
  };
  const trials = createMemo(() => {
    const x = row();
    return x ? eventTrials(r(), x, binFrames()) : null;
  });
  let canvas: HTMLCanvasElement | undefined;
  createEffect(() => {
    const t = trials();
    if (!canvas || !t) return;
    const e = r().eventFrames.length;
    canvas.width = r().nBins;
    canvas.height = e;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const top = sessionTop();
    const img = new ImageData(r().nBins, e);
    t.forEach((v, i) => {
      const k = Number.isFinite(v) ? Math.round((Math.max(0, v) / top) * 255) : 128;
      img.data.set(Number.isFinite(v) ? [k, k, k, 255] : [200, 60, 60, 255], i * 4);
    });
    ctx.putImageData(img, 0, 0);
  });
  const latency = () => r().latencyS[c() as number];
  return (
    <Show
      when={c() !== null}
      fallback={
        <p data-testid="inspector-empty">Click a row of the heatmap to inspect that cell.</p>
      }
    >
      <div class="peth-inspector" data-testid="peth-inspector">
        <h3>
          Cell {props.run.cellIds[c() as number]}{' '}
          {r().responsive[c() as number] ? (
            <Badge tone="ok">responsive</Badge>
          ) : (
            <Badge tone="neutral">not responsive</Badge>
          )}
        </h3>
        <Show when={geom()}>
          <p class="place-overview__title">
            Mean response
            <Help label="About the mean response plot">
              The cell's mean neural signal around the time markers, minus its baseline, with the
              standard error. The shaded band is what shifted copies of the cell's signal give; the
              response counts as significant where it leaves the simultaneous threshold.
            </Help>
          </p>
        </Show>
        <Show when={geom()}>
          {(g) => (
            <svg
              viewBox={`0 0 ${W} ${H}`}
              class="peth-inspector__curve"
              role="img"
              aria-label="Mean response with its standard error, the null band and the simultaneous threshold"
              data-testid="peth-curve"
            >
              <line x1={PAD} y1={sy(0)} x2={W - 8} y2={sy(0)} stroke="var(--border)" />
              <line
                x1={sx(0)}
                y1={8}
                x2={sx(0)}
                y2={H - PAD}
                stroke="var(--border)"
                stroke-dasharray="3 3"
              />
              <path
                d={area(
                  (b) => g().thr * g().se[b],
                  (b) => -g().thr * g().se[b],
                )}
                fill="var(--text-secondary)"
                fill-opacity="0.12"
                data-testid="peth-simultaneous"
              />
              <path
                d={path(g().lo)}
                fill="none"
                stroke="var(--text-secondary)"
                stroke-dasharray="4 3"
              />
              <path
                d={path(g().hi)}
                fill="none"
                stroke="var(--text-secondary)"
                stroke-dasharray="4 3"
                data-testid="peth-null-band"
              />
              <path
                d={area(
                  (b) => g().cu[b] + g().se[b],
                  (b) => g().cu[b] - g().se[b],
                )}
                fill="var(--accent)"
                fill-opacity="0.25"
              />
              <path d={path(g().cu)} fill="none" stroke="var(--accent)" stroke-width="2" />
              <Show when={Number.isFinite(latency())}>
                <line
                  x1={sx(latency())}
                  y1={8}
                  x2={sx(latency())}
                  y2={H - PAD}
                  stroke="var(--warning, #c80)"
                  stroke-width="2"
                  data-testid="peth-latency-mark"
                />
                <text x={sx(latency())} y={16} class="axis-label">
                  latency {latency().toFixed(2)} s
                </text>
              </Show>
              <For each={[x0(), 0, x1()]}>
                {(t) => (
                  <text x={sx(t)} y={H - PAD + 12} text-anchor="middle" class="axis-label">
                    {t.toFixed(1)}
                  </text>
                )}
              </For>
              <text x={W / 2} y={H - 8} text-anchor="middle" class="axis-label">
                time from the marker, s ({x0().toFixed(1)} to {x1().toFixed(1)})
              </text>
              <text
                x={12}
                y={H / 2}
                class="axis-label"
                transform={`rotate(-90 12 ${H / 2})`}
                text-anchor="middle"
              >
                neural signal change, {g().a.toPrecision(2)} to {g().z.toPrecision(2)}
              </text>
            </svg>
          )}
        </Show>
        <p class="place-overview__legend">
          Line: mean change from the baseline window; shaded: standard error over time markers.
          Dashed: the 1 - alpha pointwise band of the shifted (null) curves. Gray area: the
          simultaneous threshold, the curve counts as responding only after it leaves this area for
          the hold time (orange line: latency).
        </p>
        <table class="place-inspector__table" data-testid="peth-cell-table">
          <tbody>
            <tr>
              <th>Response (neural signal units)</th>
              <td>{fmt(r().response[c() as number], 4)}</td>
            </tr>
            <tr>
              <th>Response / standard error</th>
              <td>{fmt(r().responseT[c() as number])}</td>
            </tr>
            <tr>
              <th>p</th>
              <td>{fmtP(r().responseP[c() as number])}</td>
            </tr>
            <tr>
              <th>p corrected</th>
              <td>{fmtP(r().responsePAdj[c() as number])}</td>
            </tr>
            <tr>
              <th>Null response, mean and sd</th>
              <td>
                {fmt(r().responseNullMean[c() as number], 4)} and{' '}
                {fmt(r().responseNullSd[c() as number], 4)}
              </td>
            </tr>
            <tr>
              <th>Latency</th>
              <td>
                {Number.isFinite(latency())
                  ? `${latency().toFixed(2)} s (${r().latencySign[c() as number] > 0 ? 'excited' : 'inhibited'})`
                  : 'none'}
              </td>
            </tr>
          </tbody>
        </table>
        <Show when={trials()}>
          <figure>
            <canvas
              ref={canvas}
              data-testid="peth-trials"
              role="img"
              aria-label="Raw neural signal of this cell around each time marker, one row per time marker"
              style={{
                width: '100%',
                height: `${Math.max(40, r().eventFrames.length * 5)}px`,
                'image-rendering': 'pixelated',
              }}
            />
            <figcaption>
              One row per analyzed time marker (in time order), the cell's raw neural signal per bin
              from 0 to the session's highest neural signal over all cells (
              {sessionTop().toPrecision(3)}), the same range for every cell; red cells lie outside
              the recording.
              <Help label="About the single-marker trace">
                The cell's raw neural signal around each time marker, with no baseline subtracted.
                Rows that look alike across markers point to a consistent response; the mean
                response above averages these rows.
              </Help>
            </figcaption>
          </figure>
        </Show>
      </div>
    </Show>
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

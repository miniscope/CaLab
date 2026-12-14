/**
 * A saved result in the viewer, read-only (docs/projects.md, "View results"):
 * the export of one session (`result-file.ts`) in the same panels as the app
 * right after a run: the field of view with the cells over the mean or max
 * image, the selected cell with its Extract trace, the QC table, the History
 * plots and event log, the flat field and the stages that ran. Nothing runs:
 * there are no Discover or Extract controls; a new run starts from the
 * project. Parts an older export lacks say "not in this export".
 */
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
  type JSX,
} from 'solid-js';
import { ProgressBar, SegmentedControl } from '@calab/ui';
import { createCellStore } from '../lib/cell-store.ts';
import { createFovLayout } from '../lib/fov-layout.ts';
import { gainToGray8 } from '../lib/flat-field.ts';
import { grayToImageData } from '../lib/frame-display.ts';
import type { LoadedResult, ResultPart } from '../lib/result-file.ts';
import { createRunHistory } from '../lib/run-history.ts';
import { STAGE_LABEL, type StageRun } from '../lib/run-stages.ts';
import { detailTabs, SideColumn } from './SideTabs.tsx';
import { createQcTableState } from './QcTable.tsx';
import { createSideTab, showPickedCell } from '../lib/side-tab.ts';
import { FovPanel, type FovSource } from './FovPanel.tsx';
import { AspectPlot } from '../lib/plot-size.tsx';
import { createHistoryUi, GroupPlot, HistoryExpanded, RunStrip } from './HistoryPanel.tsx';
import { SelectedCellPanel } from './CellsPanel.tsx';
import { BoundaryBadge } from './BoundaryBadge.tsx';
import { SidePanel } from './SidePanel.tsx';
import { errMsg } from '../lib/errors.ts';
import { scaleOfCellDiameter, type BarScale } from '../lib/scale-bar.ts';
import { buildGeometry } from '../lib/cell-overlay.ts';
import { sessionOfResult } from '../lib/factor-inspect.ts';
import type { FactorSource } from '../lib/factor-source.ts';
import { FactorsInspector } from './FactorsInspector.tsx';
import type { ReplayInputs } from '../lib/replay-frames.ts';

/**
 * The factors of the run a result came from, for "Show factors": a source to read them, or why
 * there are none to read (`factorsUnavailable`).
 */
export type ResultFactors =
  | {
      source: FactorSource;
      /** What the run left for re-reading its frames (the inspector's Raw view). */
      replay: ReplayInputs | null;
    }
  | { unavailable: string };

/**
 * What read the factors, from the stage records (for the inspector's caption): the Final settle
 * and Extract, with how many windows Extract solved from the factors directly (projection, no
 * frame rebuilt) and how many on rebuilt frames.
 */
export function rebuiltNote(stages: readonly StageRun[]): string {
  const d = [...stages].reverse().find((r) => r.stage === 'discover');
  const e = [...stages].reverse().find((r) => r.stage === 'extract');
  const settle =
    d?.settleSource === 'factors'
      ? 'The Final settle read the factors'
      : 'The Final settle read the file';
  if (e?.source !== 'factors') return `${settle}; Extract replayed the file.`;
  const x = e.extractor;
  const how = x
    ? `${x.projected} window${x.projected === 1 ? '' : 's'} by projection (no frame rebuilt), ${x.rebuilt} on rebuilt frames`
    : 'on frames rebuilt from every window';
  return `${settle}; Extract solved ${how}.`;
}

/** Where the result came from (the project index), for the readout. */
export interface ResultOrigin {
  session?: string;
  run?: string;
  path?: string;
  created?: string | null;
}

/** Trace frames read per step while loading (about 16 MB of float32). */
const LOAD_BYTES = 16 * 1048576;

export const PART_LABEL: Record<ResultPart, string> = {
  fov: 'field-of-view images (export format 5)',
  flatfield: 'flat-field map',
  history: 'History plots and event log',
  stages: 'stage list (format 3)',
  qc: 'QC columns',
};

const NOT_IN_EXPORT = 'Not in this export';

/** The pixel scale the run used (`meta_json.run.params.cell_diameter`), null when absent. */
function savedScale(meta: Record<string, unknown>): BarScale | null {
  const run = meta.run as { params?: { cell_diameter?: unknown } } | undefined;
  return scaleOfCellDiameter(run?.params?.cell_diameter);
}

/** The FOV source of a result: its mean and max images, each with its stored fixed range. */
export function resultFovSource(r: LoadedResult): FovSource {
  const TITLE: Record<string, [string, string]> = {
    fov_mean: [
      'Mean',
      'Mean of the registered, preprocessed frames before background removal (Extract, every frame).',
    ],
    fov_max: [
      'Max',
      'Max of the registered frames with the background floor removed (Extract, every frame): every cell that fired.',
    ],
  };
  const views = r.images.map((im) => ({
    value: im.key,
    label: TITLE[im.key]?.[0] ?? im.key,
    title: im.domain || TITLE[im.key]?.[1] || im.key,
  }));
  return {
    views:
      views.length > 0
        ? views
        : [{ value: 'none', label: 'No image', title: 'This export holds no FOV image.' }],
    initial: views.at(-1)?.value ?? 'none',
    image: (v) => r.images.find((im) => im.key === v) ?? null,
    frame: () => null,
    keep: () => r.keep,
    pixelScale: () => savedScale(r.meta),
    fixedRange: (v) => r.images.find((im) => im.key === v)?.range ?? null,
    emptyText: () =>
      r.images.length === 0
        ? `${NOT_IN_EXPORT}: the field-of-view images came with export format 5 (this file is format ${r.formatVersion}). The cells are drawn without an image.`
        : null,
  };
}

/** The export's `meta_json.notes` (e.g. a Discover-only run's), as lines. */
export function resultNotes(meta: Record<string, unknown>): string[] {
  const n = meta.notes;
  return Array.isArray(n) ? n.filter((x): x is string => typeof x === 'string') : [];
}

/** A stage run as one line: `Refine 2: done, 2,000 frames, 41 cells`. */
export function stageLine(r: StageRun): string {
  // A `refine` run only exists in a result saved before Refine was removed.
  const name = r.stage === 'discover' ? STAGE_LABEL.discover : `${STAGE_LABEL[r.stage]} ${r.index}`;
  const parts = [`${r.frames.toLocaleString()} frames`, `${r.cells} cells`];
  if (r.stage === 'discover' && r.adds !== undefined) parts.push(`${r.adds} adds`);
  return `${name}: ${r.outcome}, ${parts.join(', ')}`;
}

function fmtDuration(frames: number, fps: number): string {
  if (!(fps > 0)) return `${frames.toLocaleString()} frames`;
  const s = frames / fps;
  return `${frames.toLocaleString()} frames (${s >= 60 ? `${(s / 60).toFixed(1)} min` : `${s.toFixed(1)} s`})`;
}

/** The flat-field tab of a result: the stored gain map on its fixed range. */
function ResultFlatField(props: { result: LoadedResult }): JSX.Element {
  let canvas!: HTMLCanvasElement;
  const ff = () => props.result.flatField;
  createEffect(() => {
    const f = ff();
    const ctx = canvas?.getContext('2d');
    if (!f || !ctx) return;
    ctx.putImageData(grayToImageData(gainToGray8(f.data), f.width, f.height), 0, 0);
  });
  const maps = () =>
    ((props.result.meta.flat_field as { discover_maps?: unknown[] } | undefined)?.discover_maps ??
      []) as { frame: number; source: string }[];
  return (
    <div class="cala-flat" data-testid="result-flatfield">
      <Show
        when={ff()}
        fallback={
          <p class="cala-muted">
            {NOT_IN_EXPORT}:{' '}
            {props.result.formatVersion >= 4
              ? 'this run applied no flat field.'
              : `the flat-field map came with export format 5${
                  maps().length > 0
                    ? `; this run applied ${maps().length} map${maps().length > 1 ? 's' : ''} (the metadata lists them).`
                    : '.'
                }`}
          </p>
        }
      >
        {(f) => (
          <>
            <div class="cala-flat__image">
              <canvas
                ref={canvas}
                class="cala-flat__canvas"
                width={f().width}
                height={f().height}
                aria-label="Sensor gain map"
                data-testid="flatfield-canvas"
              />
              <div class="cala-flat__legend">
                <span>{f().range.lo.toFixed(2)}</span>
                <span class="cala-flat__ramp" />
                <span>{f().range.hi.toFixed(2)}</span>
              </div>
              <p class="cala-muted">
                Gain {f().range.lo} (black) to {f().range.hi} (white), a fixed range.
              </p>
            </div>
            <dl class="cala-info cala-flat__text">
              <dt>Applied by Extract</dt>
              <dd>every frame divided by this map, from frame 0</dd>
              <Show when={f().gainSd !== null}>
                <dt>Gain spread (SD of log gain)</dt>
                <dd>{((f().gainSd ?? 0) * 100).toFixed(1)}%</dd>
              </Show>
            </dl>
          </>
        )}
      </Show>
    </div>
  );
}

/** The Recording tab of a result: what the export says about itself. */
function ResultFacts(props: { result: LoadedResult; origin: ResultOrigin }): JSX.Element {
  const r = () => props.result;
  const m = () => r().meta;
  return (
    <dl class="cala-info" data-testid="result-facts">
      <dt>Recording</dt>
      <dd>{r().label}</dd>
      <Show when={props.origin.session}>
        <dt>Session</dt>
        <dd>{props.origin.session}</dd>
      </Show>
      <Show when={props.origin.run}>
        <dt>Run</dt>
        <dd>{props.origin.run}</dd>
      </Show>
      <dt>Field of view</dt>
      <dd>
        {r().width} x {r().height} px
      </dd>
      <dt>Length</dt>
      <dd>{fmtDuration(r().frames, r().fps)}</dd>
      <dt>Frame rate</dt>
      <dd>{r().fps > 0 ? `${r().fps} Hz` : 'unknown'}</dd>
      <dt>Cells</dt>
      <dd>{r().ids.length}</dd>
      <dt>Written</dt>
      <dd>{String(m().created ?? '')}</dd>
      <dt>App version</dt>
      <dd>{String(m().app_version ?? '')}</dd>
      <dt>Export format</dt>
      <dd>{r().formatVersion}</dd>
      <Show when={r().boundary}>
        {(f) => (
          <>
            <dt>Session boundary</dt>
            <dd>
              <BoundaryBadge flag={f()} />
            </dd>
          </>
        )}
      </Show>
      <Show when={props.origin.path}>
        <dt>File</dt>
        <dd>
          <code class="cala-sessions__path">{props.origin.path}</code>
        </dd>
      </Show>
    </dl>
  );
}

export function ResultView(props: {
  result: LoadedResult;
  origin: ResultOrigin;
  /** The run's factors, for "Show factors" (absent: the page has none to offer). */
  factors?: ResultFactors;
}): JSX.Element {
  // One result per mount: App remounts the view for another one.
  /* eslint-disable solid/reactivity */
  const result = props.result;
  /* eslint-enable solid/reactivity */
  const runHistory = createRunHistory();
  const ui = createHistoryUi(runHistory);
  const cells = createCellStore(undefined, undefined, runHistory);
  // An export without a frame rate shows frames: its times stay NaN (unknown).
  const fps = result.fps > 0 ? result.fps : Number.NaN;
  cells.loadResult({
    library: result.library,
    firstSeen: result.firstSeen,
    qc: result.qc,
    frames: result.frames,
    fps,
  });
  runHistory.load({
    bins: result.history?.bins ?? null,
    events: result.history?.events ?? [],
    fps,
  });
  const source = resultFovSource(result);

  // The traces, block by block into the trace viewer's store. A format 4+
  // export from Extract also has the signed (unclipped) traces: the panel
  // switches between the two, reading the other matrix again.
  type TraceMode = 'clipped' | 'signed';
  const [mode, setMode] = createSignal<TraceMode>('clipped');
  const [loaded, setLoaded] = createSignal(0);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  let generation = 0;
  onCleanup(() => generation++);
  async function loadTraces(m: TraceMode): Promise<void> {
    const gen = ++generation;
    const read =
      m === 'signed' && result.readSignedFrames ? result.readSignedFrames : result.readFrames;
    setLoaded(0);
    setLoadError(null);
    const n = result.ids.length;
    const step = Math.max(1, Math.floor(LOAD_BYTES / (4 * Math.max(1, n))));
    try {
      for (let f = 0; f < result.frames; f += step) {
        const to = Math.min(result.frames, f + step);
        const block = await read(f, to);
        if (gen !== generation) return;
        cells.onBackfill(f === 0, f, to - f, result.ids, block);
        setLoaded(to);
      }
    } catch (err) {
      if (gen === generation) setLoadError(errMsg(err));
    }
  }
  void loadTraces('clipped');
  const pickMode = (m: TraceMode) => {
    if (m === mode()) return;
    setMode(m);
    void loadTraces(m);
  };

  let main!: HTMLDivElement;
  const layout = createFovLayout(
    () => main,
    () => ({ width: result.width, height: result.height }),
  );
  const expanded = () => ui.expanded() && !layout().narrow;
  const qcState = createQcTableState();
  const fov = () => (
    <FovPanel
      source={source}
      cells={cells}
      width={result.width}
      height={result.height}
      fps={fps}
      onsets={false}
    />
  );
  const [showFactors, setShowFactors] = createSignal(false);
  /** Where the inspector's component panel mounts: the right column, in place of the tabs. */
  const [panelHost, setPanelHost] = createSignal<HTMLElement>();
  /** A tile's component panel is open: the right column shows it instead of the tabs. */
  const [tileOpen, setTileOpen] = createSignal(false);
  // The factors can arrive after the result opens (the compressor finishes its last window);
  // a source that is replaced or left behind is disposed.
  const factors = () => props.factors;
  const factorSource = createMemo(() => {
    const f = factors();
    return f && 'source' in f ? f.source : null;
  });
  const replay = () => {
    const f = factors();
    return f && 'source' in f ? f.replay : null;
  };
  createEffect(
    on(factorSource, (now, before) => {
      if (before && before !== now) before.dispose();
    }),
  );
  onCleanup(() => factorSource()?.dispose());
  const inspector = () =>
    factorSource() ? (
      <FactorsInspector
        source={factorSource()!}
        replay={replay()}
        width={result.width}
        height={result.height}
        session={sessionOfResult(result.meta, result.frames)}
        range={result.images.find((im) => im.key === 'fov_max')?.range ?? null}
        geometry={result.ids.length > 0 ? buildGeometry(result.library) : null}
        keep={result.keep}
        rebuiltNote={rebuiltNote(result.stages)}
        fps={fps}
        panelHost={panelHost()}
        onTileOpen={setTileOpen}
      />
    ) : null;
  const missing = () => [...result.missing].map((p) => PART_LABEL[p]);
  const loading = () => loaded() < result.frames && !loadError();

  /** The Result tab: what was saved, the stages that ran and the convergence plot. */
  const resultPanel = () => (
    <SidePanel id="run" title="Saved result" class="cala-run">
      <p class="cala-muted" data-testid="result-readonly">
        Read-only: this is the result as it was saved. Start a new run from the project to Discover,
        Extract again.
      </p>
      <For each={resultNotes(result.meta)}>
        {(n) => (
          <p class="cala-muted" data-testid="result-note">
            {n}
          </p>
        )}
      </For>
      <Show when={result.boundary}>
        {(f) => (
          <p class="cala-result__boundary" data-testid="result-boundary">
            <BoundaryBadge flag={f()} /> <span class="cala-muted">{f().reason}</span>
            <Show when={f().suggestion}>{(t) => <span class="cala-muted"> {t()}</span>}</Show>
          </p>
        )}
      </Show>
      <Show when={loading()}>
        <ProgressBar
          fraction={result.frames > 0 ? loaded() / result.frames : 1}
          state="running"
          label="Reading traces"
          aria-label="Reading traces"
        />
      </Show>
      <Show when={loadError()}>
        {(e) => (
          <p class="cala-warning" role="alert">
            The traces could not be read: {e()}
          </p>
        )}
      </Show>
      <Show when={result.readSignedFrames}>
        <div class="cala-result__traces">
          <span class="cala-muted">Traces</span>{' '}
          <SegmentedControl
            options={[
              {
                value: 'clipped',
                label: 'Non-negative',
                title: 'traces: the solve, clipped at 0 (a quiet cell sits at exactly 0)',
              },
              {
                value: 'signed',
                label: 'Signed',
                title:
                  'traces_signed: the same without the clip, noise centred on 0 (what CaDecon gets)',
              },
            ]}
            value={mode()}
            onChange={pickMode}
            aria-label="Trace mode"
            size="sm"
            testid="trace-mode"
          />
        </div>
      </Show>
      <h3 class="panel-label">Stages that ran</h3>
      <Show
        when={result.stages.length > 0}
        fallback={
          <p class="cala-muted" data-testid="result-stages">
            {result.missing.has('stages')
              ? `${NOT_IN_EXPORT} (the stage list came with export format 3).`
              : 'None recorded.'}
          </p>
        }
      >
        <ol class="cala-result__stages" data-testid="result-stages">
          <For each={result.stages}>{(s) => <li>{stageLine(s)}</li>}</For>
        </ol>
      </Show>
      <Show
        when={result.history}
        fallback={
          <p class="cala-muted" data-testid="result-history-missing">
            History: {NOT_IN_EXPORT.toLowerCase()} (the app saves it from export format 5 on).
          </p>
        }
      >
        <div class="cala-run__timeline">
          <RunStrip ui={ui} />
          <Show when={!ui.expanded()}>
            <AspectPlot>
              {(h) => <GroupPlot ui={ui} group="convergence" height={h()} compact />}
            </AspectPlot>
          </Show>
        </div>
      </Show>
      <Show when={missing().length > 0}>
        <p class="cala-muted" data-testid="result-missing">
          {NOT_IN_EXPORT}: {missing().join('; ')}.
        </p>
      </Show>
      <Show when={factors()}>
        {(f) => (
          <details class="cala-result__advanced" data-testid="result-advanced">
            <summary class="panel-label">Advanced</summary>
            <label class="cala-flat__toggle">
              <input
                type="checkbox"
                checked={showFactors()}
                disabled={'unavailable' in f()}
                onChange={(e) => setShowFactors(e.currentTarget.checked)}
                data-testid="factors-toggle"
              />
              Show factors
            </label>
            <p class="cala-muted" data-testid="factors-note">
              {'unavailable' in f()
                ? (f() as { unavailable: string }).unavailable
                : 'The field of view shows the factors instead: frames rebuilt from them, their difference from the raw frames, the tile grids; a clicked tile shows its components in this column.'}
            </p>
          </details>
        )}
      </Show>
    </SidePanel>
  );
  const tabs = [
    { id: 'result', label: 'Result', testid: 'tab-result', content: resultPanel },
    {
      id: 'cell',
      label: 'Cell',
      testid: 'tab-cell',
      keepMounted: true,
      content: () => <SelectedCellPanel cells={cells} fps={fps} />,
    },
    ...detailTabs({
      cells,
      qc: qcState,
      ui,
      fov: () => (expanded() ? fov() : null),
      flatField: () => <ResultFlatField result={result} />,
      recording: () => <ResultFacts result={result} origin={props.origin} />,
    }),
  ];
  const ids = tabs.map((t) => t.id);
  const tab = createSideTab('result', 'result', () => ids);
  createEffect(
    on(ui.expanded, (x) => {
      if (x) tab.set('history');
    }),
  );
  showPickedCell(tab, cells.selected, () => expanded() && tab.active() === 'history');
  /** The strip: a saved result, reading its traces until they are in. */
  const strip = (
    <div class="cala-strip" role="status" aria-label="Result" data-testid="run-strip">
      <strong class="cala-strip__stage" data-testid="run-strip-stage">
        Saved result
      </strong>
      <Show
        when={loading()}
        fallback={
          <span class="cala-readout cala-strip__detail" data-testid="run-strip-detail">
            read-only · {result.ids.length} cells
            <Show when={loadError()}> · traces not read</Show>
          </span>
        }
      >
        <ProgressBar
          class="cala-strip__bar"
          fraction={result.frames > 0 ? loaded() / result.frames : 1}
          state="running"
          aria-label="Reading traces"
        />
        <span class="cala-readout cala-strip__detail" data-testid="run-strip-detail">
          reading traces {Math.floor((100 * loaded()) / Math.max(1, result.frames))}%
        </span>
      </Show>
      <Show when={result.boundary}>{(f) => <BoundaryBadge flag={f()} />}</Show>
    </div>
  );

  return (
    <div
      ref={main}
      class="cala-main"
      classList={{ 'cala-main--narrow': layout().narrow }}
      style={layout().narrow ? {} : { '--cala-fov-w': `${layout().fovWidth}px` }}
      data-testid="result-view"
    >
      <div class="cala-main__fov">
        <Show
          when={showFactors() && factorSource()}
          fallback={
            <Show when={expanded()} fallback={fov()}>
              <HistoryExpanded ui={ui} />
            </Show>
          }
        >
          {inspector()}
        </Show>
      </div>
      <div class="cala-main__rail">{strip}</div>
      <div class="cala-main__side">
        <div
          ref={setPanelHost}
          class="cala-main__panel"
          classList={{ 'cala-main__hidden': !tileOpen() }}
          data-testid="factors-panel"
        />
        {/* Hidden, not unmounted, while the panel is open: the kept-mounted tabs keep their state. */}
        <div class="cala-main__tabs" classList={{ 'cala-main__hidden': tileOpen() }}>
          <SideColumn tabs={tabs} active={tab.active()} onActive={tab.set} />
        </div>
      </div>
    </div>
  );
}

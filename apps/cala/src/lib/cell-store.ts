/**
 * Main-thread state of live cell discovery: the newest published library (as
 * drawable geometry), when each cell was first seen, per-cell trace history
 * and footprint snapshots,
 * the selected cell, and the metrics plotted against frames read (library
 * size, slow-loop lag, fast-loop timing).
 *
 * Fed by two sources: the fast loop's traces arrive with each pipeline batch
 * (`onBatch`), the slow worker's libraries and status arrive directly from it
 * (`onSlowMessage`). Both carry the pipeline session; stale ones are dropped.
 */
import { createSignal, untrack } from 'solid-js';
import type { LibraryView, SeedReport, SlowStatus, SlowToMain } from '../workers/slow-types.ts';
import { buildGeometry, type CellGeometry } from './cell-overlay.ts';
import type { CellsBatch } from './fast-loop.ts';
import type { StageTimings } from './pipeline-types.ts';
import { FootprintHistory } from './footprint-history.ts';
import { stillMovingMap } from './settle.ts';
import { LiveSpanQc, type LiveQcContext } from './live-qc.ts';
import type { QcBasis } from './qc-view.ts';
import { TraceHistory } from './trace-history.ts';
import type { RunHistory } from './run-history.ts';
import {
  ConvergenceHistory,
  convergenceStatus,
  EditRates,
  parseQc,
  type ConvergenceStatus,
  type QcSnapshot,
} from './qc.ts';

/** A library version as it arrived: size and the change from the one before. */
export interface LibraryEvent {
  version: number;
  /** Fast-loop frames read when it arrived. */
  frame: number;
  cells: number;
  added: number;
  removed: number;
}

/** Mean, 99th percentile and max of a sample, and its size. */
export interface Summary {
  n: number;
  mean: number;
  p99: number;
  max: number;
}

export function summarize(v: readonly number[]): Summary {
  if (v.length === 0) return { n: 0, mean: 0, p99: 0, max: 0 };
  const s = [...v].sort((a, b) => a - b);
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  const p99 = s[Math.min(s.length - 1, Math.ceil(0.99 * s.length) - 1)];
  return { n: s.length, mean, p99, max: s[s.length - 1] };
}

/**
 * Timing samples kept per series. These are read on every batch tick
 * (`summarize` copies and sorts them), so an unbounded series makes the
 * main thread, which also drives the pipeline, slower the longer a run
 * goes. A series holds the newest `MAX_TIMING_SAMPLES` to
 * `2 * MAX_TIMING_SAMPLES` samples.
 */
export const MAX_TIMING_SAMPLES = 4096;

/** Append `v` to a timing series, dropping the oldest samples past the bound (amortized O(1)). */
export function pushRecent(series: number[], v: number, cap = MAX_TIMING_SAMPLES): void {
  series.push(v);
  if (series.length >= 2 * cap) series.splice(0, series.length - cap);
}

/** Fast-loop timing per frame (batch wall time / frames), split by discovery on/off; recent batches. */
export interface FastTiming {
  on: number[];
  off: number[];
  /** Trace solve alone (incl. library swap), per frame. */
  solveOn: number[];
  solveOff: number[];
  /** Trace solve per frame with online QC observing, and without. */
  solveQc: number[];
  solveNoQc: number[];
  /** Worker time to build each QC snapshot, ms. */
  qcBuildMs: number[];
}

const emptyTiming = (): FastTiming => ({
  on: [],
  off: [],
  solveOn: [],
  solveOff: [],
  solveQc: [],
  solveNoQc: [],
  qcBuildMs: [],
});

/** Points kept per metric series before the series is thinned. */
export const MAX_METRIC_POINTS = 4096;

/** Keep the odd indices and the last element of `a`, in place. */
function thin<T>(a: T[]): void {
  const last = a.length - 1;
  let j = 0;
  for (let i = 0; i <= last; i++) if (i % 2 === 1 || i === last) a[j++] = a[i];
  a.length = j;
}

/**
 * Metric series against fast-loop frames read (one point per batch). Bounded
 * like `ConvergenceHistory`: past `maxPoints`, every other point is dropped
 * (older points get sparser, the newest is always kept), so the plots that
 * redraw from these on every batch cost the same at hour 8 as at minute 1.
 */
export class CellMetrics {
  readonly maxPoints: number;

  constructor(maxPoints = MAX_METRIC_POINTS) {
    this.maxPoints = Math.max(4, Math.floor(maxPoints));
  }

  readonly frame: number[] = [];
  /** Cells in the library the fast loop is solving. */
  readonly cells: number[] = [];
  /** Cells in the slow loop's working set (published or not; null before it starts). */
  readonly working: (number | null)[] = [];
  /** Frames the slow loop is behind the fast loop (null while discovery is off). */
  readonly lag: (number | null)[] = [];
  readonly version: number[] = [];
  /** Fast-loop wall time per frame of the batch, and the trace solve alone, ms. */
  readonly fastMs: number[] = [];
  readonly solveMs: number[] = [];

  push(
    frame: number,
    cells: number,
    working: number | null,
    lag: number | null,
    version: number,
    fastMs = 0,
    solveMs = 0,
  ): void {
    this.fastMs.push(fastMs);
    this.solveMs.push(solveMs);
    this.frame.push(frame);
    this.cells.push(cells);
    this.working.push(working);
    this.lag.push(lag);
    this.version.push(version);
    if (this.frame.length > this.maxPoints) {
      for (const s of [
        this.fastMs,
        this.solveMs,
        this.frame,
        this.cells,
        this.working,
        this.lag,
        this.version,
      ] as unknown[][])
        thin(s);
    }
  }

  get length(): number {
    return this.frame.length;
  }
}

/** Frames a new cell stays highlighted. */
export const NEW_CELL_FRAMES = 300;

/** A cell that left the library (deleted, or merged into another): its last outline, and when. */
export interface DepartedCell {
  id: number;
  /** Stream frame of the library that no longer held it. */
  frame: number;
  /** Outline pixels of its last footprint (`CellShape.contour`). */
  contour: Uint32Array;
}

export function createCellStore(
  history = new TraceHistory(),
  footprints = new FootprintHistory(),
  /** The run's history over stream time: QC snapshots feed its convergence group. */
  runHistory?: RunHistory,
) {
  const [library, setLibrary] = createSignal<LibraryView | null>(null);
  const [geometry, setGeometry] = createSignal<CellGeometry | null>(null);
  const [status, setStatus] = createSignal<SlowStatus | null>(null);
  const [selected, setSelected] = createSignal<number | null>(null);
  const [frame, setFrame] = createSignal(0);
  const [version, setVersion] = createSignal(0);
  const [batch, setBatch] = createSignal<CellsBatch | null>(null);
  const [tick, setTick] = createSignal(0);
  const [error, setError] = createSignal<string | null>(null);
  const [qc, setQc] = createSignal<QcSnapshot | null>(null);
  // Where the QC verdicts come from, and why Extract's QC failed (both set by the app).
  const [qcBasis, setQcBasis] = createSignal<QcBasis>('provisional');
  const [qcError, setQcError] = createSignal<string | null>(null);
  /** Established (true) or on probation (false), by cell id. */
  const [established, setEstablished] = createSignal<Map<number, boolean>>(new Map());
  /** "Still moving" hint by cell id, in multiples of the cell's split-half noise (information only). */
  const [stillMoving, setStillMoving] = createSignal<ReadonlyMap<number, number>>(new Map());
  const [convergence, setConvergence] = createSignal<ConvergenceStatus>(convergenceStatus([]));
  /** The run's frame rate, Hz (NaN until a run or a loaded result gives one). */
  const [fps, setFps] = createSignal(Number.NaN);
  /** Showing a saved result (`loadResult`), not a run. */
  const [saved, setSaved] = createSignal(false);

  let session = -1;
  /** Told every slow-loop status of the current session (`onStatus`). */
  const statusListeners: ((st: SlowStatus) => void)[] = [];
  /** Told every slow-worker error that counts (`onError`). */
  const errorListeners: ((message: string) => void)[] = [];
  /** Newest published library as `TraceLibrary.toBytes()` (Extract solves with it). */
  let latestBytes: Uint8Array | null = null;
  let convHistory = new ConvergenceHistory();
  /** Cells that left the library in the last `NEW_CELL_FRAMES` frames, oldest first. */
  let departed: DepartedCell[] = [];
  let editRates = new EditRates();
  let firstSeen = new Map<number, number>();
  let events: LibraryEvent[] = [];
  let metrics = new CellMetrics();
  let timing: FastTiming = emptyTiming();
  /** Slow loop per received batch: wall time, and its longest single step, ms. */
  let slowBatchMs: number[] = [];
  let slowStepMs: number[] = [];
  /** Live span QC (`live-qc.ts`): set by the app once the run's statistics function is loaded. */
  const liveQc = new LiveSpanQc();
  let liveCtx: LiveQcContext | null = null;

  const [seedReport, setSeedReport] = createSignal<SeedReport | null>(null);

  function reset(next: number): void {
    setSeedReport(null);
    session = next;
    latestBytes = null;
    history.clear();
    footprints.clear();
    firstSeen = new Map();
    events = [];
    metrics = new CellMetrics();
    timing = emptyTiming();
    convHistory = new ConvergenceHistory();
    editRates = new EditRates();
    liveQc.reset();
    setQc(null);
    setEstablished(new Map());
    setStillMoving(new Map());
    setConvergence(convergenceStatus([]));
    slowBatchMs = [];
    slowStepMs = [];
    departed = [];
    setLibrary(null);
    setGeometry(null);
    setStatus(null);
    setSelected(null);
    setFrame(0);
    setVersion(0);
    setBatch(null);
    setError(null);
    setSaved(false);
    setTick((v) => v + 1);
  }

  function onLibrary(view: LibraryView, bytes?: Uint8Array): void {
    if (bytes) latestBytes = bytes;
    const prev = library();
    const prevGeometry = geometry();
    const prevIds = new Set(prev ? prev.ids : []);
    let added = 0;
    for (const id of view.ids) {
      if (!prevIds.has(id)) added++;
      if (!firstSeen.has(id)) firstSeen.set(id, frame());
      prevIds.delete(id);
    }
    events.push({
      version: view.version,
      frame: frame(),
      cells: view.ids.length,
      added,
      removed: prevIds.size,
    });
    const now = frame();
    departed = departed.filter((d) => now - d.frame < NEW_CELL_FRAMES);
    if (prevGeometry && prevIds.size > 0) {
      for (const sh of prevGeometry.shapes) {
        if (prevIds.has(sh.id)) departed.push({ id: sh.id, frame: now, contour: sh.contour });
      }
    }
    // Footprint snapshots: only cells whose footprint changed get a new one.
    footprints.retain(view.ids, selected());
    footprints.record(view);
    setLibrary(view);
    setGeometry(buildGeometry(view));
  }

  /** A message from the slow worker. */
  function onSlowMessage(msg: SlowToMain): void {
    // Errors outside a session (the worker crashed) always count.
    if (msg.session !== session && !(msg.type === 'error' && msg.session === -1)) return;
    if (msg.type === 'library') onLibrary(msg.library, msg.bytes);
    else if (msg.type === 'status') {
      if (!msg.status.final) {
        pushRecent(slowBatchMs, msg.status.batchMs);
        pushRecent(slowStepMs, msg.status.maxStepMs);
      }
      const st = msg.status;
      const c = st.counters;
      editRates.push(st.frame / fps() / 60, {
        adds: c.adds,
        merges: c.merges,
        splits: c.splits ?? 0,
        deletes: c.deletes ?? 0,
        newAdds: c.newAdds ?? 0,
        reAdds: c.reAdds ?? 0,
        churned: c.churned ?? 0,
        establishedRemovals: c.establishedRemovals ?? 0,
      });
      if (st.cellStatus) {
        const m = new Map<number, boolean>();
        const { ids, established: est } = st.cellStatus;
        for (let i = 0; i < ids.length; i++) m.set(ids[i], est[i] === 1);
        setEstablished(m);
      }
      // The hint is the Final settle's: a later run (run > 1) clears it.
      if (st.run > 1) {
        if (stillMoving().size > 0) setStillMoving(new Map());
      } else if (st.stillMoving) setStillMoving(stillMovingMap(st.stillMoving));
      setStatus(st);
      for (const fn of statusListeners) fn(st);
    } else if (msg.type === 'seeded') setSeedReport(msg.report);
    else if (msg.type === 'error') {
      setError(msg.message);
      for (const fn of errorListeners) fn(msg.message);
    }
  }

  /**
   * Traces of one compressed window, solved again with the final library
   * (`?compress`). The first window replaces the live history, so every cell
   * has its trace from the first frame on.
   */
  function onBackfill(
    first: boolean,
    start: number,
    count: number,
    ids: Uint32Array,
    traces: Float32Array,
  ): void {
    if (first) history.clear();
    history.push(start, count, ids, traces);
    setTick((t) => t + 1);
  }

  /** A QC snapshot from the fast worker. */
  function onQc(raw: QcSnapshot): void {
    const snap = liveCtx ? liveQc.apply(raw, history, liveCtx) : raw;
    const g = snap.global;
    convHistory.push({
      minutes: snap.frame / fps() / 60,
      cells: g.cells,
      explained: g.explained,
      residualExcess: g.residualExcess,
      snrMedian: g.snrMedian,
      passFrac: g.passFrac,
      stableCells: g.stableCells,
      fpStability: g.fpStability,
      traceSigmaChange: g.traceSigmaChange,
      stableFrac: g.stableFrac,
      addsPerMin: g.addsPerMin,
      removesPerMin: g.removesPerMin,
      edits: editRates.rates(),
    });
    setConvergence(convergenceStatus(convHistory.points));
    runHistory?.convergence(
      snap.frame,
      {
        cells: g.cells,
        explained: g.explained,
        residualExcess: g.residualExcess,
        stableFrac: g.stableFrac,
        fpStability: g.fpStability,
        snrMedian: g.snrMedian,
        passFrac: g.passFrac,
        edits: convHistory.points[convHistory.points.length - 1].edits,
      },
      status()?.cells ?? null,
    );
    setQc(snap);
  }

  /** The fast loop's result for one pipeline batch. */
  function onBatch(start: number, count: number, cells: CellsBatch, t: StageTimings): void {
    // Cells absent from the fast loop's library (merged, deleted) lose their history.
    if (cells.version !== version()) history.retain(cells.ids, selected());
    history.push(start, count, cells.ids, cells.traces);
    const end = start + count;
    const perFrame = (t.readMs + t.preprocessMs + t.motionMs + t.otherMs + t.traceMs) / count;
    const solve = (cells.swapMs + cells.solveMs) / count;
    if (cells.ids.length > 0) pushRecent(cells.qcOn ? timing.solveQc : timing.solveNoQc, solve);
    if (cells.qc) {
      pushRecent(timing.qcBuildMs, cells.qc.buildMs);
      onQc(parseQc(cells.qc));
    }
    if (cells.discovering) {
      pushRecent(timing.on, perFrame);
      pushRecent(timing.solveOn, solve);
    } else {
      pushRecent(timing.off, perFrame);
      pushRecent(timing.solveOff, solve);
    }
    metrics.push(
      end,
      cells.ids.length,
      status()?.cells ?? null,
      cells.discovering ? Math.max(0, end - cells.slowFrame) : null,
      cells.version,
      perFrame,
      solve,
    );
    setFrame(end);
    setVersion(cells.version);
    setBatch(cells);
    setTick((v) => v + 1);
  }

  /**
   * Show a saved result (read-only viewer, `result-file.ts`): its library,
   * when each cell was first seen, its QC, at the end of its `frames`. The
   * traces follow with `onBackfill`. Messages of any pipeline session are
   * ignored until the next `reset`.
   */
  function loadResult(o: {
    library: LibraryView;
    firstSeen: ReadonlyMap<number, number>;
    qc: QcSnapshot | null;
    frames: number;
    fps: number;
  }): void {
    reset(-2);
    firstSeen = new Map(o.firstSeen);
    footprints.record(o.library);
    events.push({
      version: o.library.version,
      frame: o.frames,
      cells: o.library.ids.length,
      added: o.library.ids.length,
      removed: 0,
    });
    if (o.fps > 0) setFps(o.fps);
    setFrame(o.frames);
    setVersion(o.library.version);
    setLibrary(o.library);
    setGeometry(buildGeometry(o.library));
    setQc(o.qc);
    setSaved(true);
  }

  /** Frames since `id` was first seen (Infinity when unknown). */
  function age(id: number): number {
    const f = firstSeen.get(id);
    return f === undefined ? Infinity : frame() - f;
  }

  return {
    reset,
    session: () => session,
    onSlowMessage,
    /** Where the run's seed footprints were placed (null: not a seeded run, or not yet). */
    seedReport,
    onBackfill,
    onBatch,
    loadResult,
    /** A saved result is shown (read-only), not a run. */
    saved,
    library,
    /** Bytes of `library()` for the trace solver (null before the first publish). */
    libraryBytes: () => latestBytes,
    geometry,
    status,
    /** Be told every slow-loop status of the current session (the boundary flags count its adds). */
    onStatus: (fn: (st: SlowStatus) => void) => statusListeners.push(fn),
    /**
     * Be told each slow-worker error of the current session, and each crash of the slow worker or
     * a visit worker (session -1): after one, the run's final library may never come.
     */
    onError: (fn: (message: string) => void) => errorListeners.push(fn),
    error,
    /** Fast-loop frames read, and the library version being solved. */
    frame,
    version,
    /** The newest fast-loop batch (drop and forward counters). */
    batch,
    /** Changes whenever metrics or history gained data. */
    tick,
    selected,
    select: (id: number | null) => setSelected(id),
    age,
    firstSeen: (id: number) => firstSeen.get(id),
    /**
     * Cells that left the library within the last `NEW_CELL_FRAMES` frames (tracks `library()`;
     * read `frame()` for their age).
     */
    departed: (): readonly DepartedCell[] => {
      library();
      const now = untrack(frame);
      return departed.filter((d) => now - d.frame < NEW_CELL_FRAMES);
    },
    history: () => history,
    /** Per-cell footprint snapshots (changes with `library()`). */
    footprints: () => footprints,
    /** Library versions as they arrived (tracks `library()`). */
    events: () => {
      library();
      return events;
    },
    metrics: () => metrics,
    timing: () => timing,
    /** Newest QC snapshot (null until the fast loop has cells and a snapshot). */
    qc,
    /** Provisional (live, before Extract's QC), from Extract, or Discover's own final QC. */
    qcBasis,
    setQcBasis,
    /** Why Extract's QC of the current result failed (null: it did not); the verdicts stay provisional. */
    qcError,
    setQcError,
    /**
     * Replace the QC snapshot with the QC of the traces of Extract (`extract-qc.ts`, whole recording): Extract runs
     * no monitor, so without it the last minute of Discover would stay on show.
     */
    replaceQc: (snap: QcSnapshot) => setQc(snap),
    /**
     * Measure live peak SNR on the current session so far (`live-qc.ts`) from now on; null
     * goes back to the QC monitor's window.
     */
    setLiveQc: (ctx: LiveQcContext | null) => {
      liveCtx = ctx;
      liveQc.reset();
    },
    /**
     * Recompute the live span QC of every cell on the current snapshot (end of Discover), so
     * the shown values do not depend on where the round-robin stood. No-op without one.
     */
    settleLiveQc: () => {
      const snap = qc();
      if (liveCtx && snap && !saved()) setQc(liveQc.apply(snap, history, liveCtx, true));
    },
    /** Probation/established by cell id (from the slow loop). */
    established,
    /**
     * Per-footprint "still moving" hint by cell id: the larger of the last core step and the last
     * edge-ring step, over the cell's split-half noise (`stillMovingRatios`). Updated at each
     * Final-settle checkpoint and with the final library; information only, never stops a settle.
     * Display on the fixed scale `STILL_MOVING_SCALE`.
     */
    stillMoving,
    /** One cell's hint (undefined: none yet, e.g. a cell born after the last checkpoint). */
    stillMovingRatio: (id: number): number | undefined => stillMoving().get(id),
    /** Convergence history, one point per QC snapshot (tracks `qc()`). */
    convergenceHistory: () => {
      qc();
      return convHistory.points;
    },
    convergence,
    fps,
    setFps: (v: number) => {
      if (v > 0) setFps(v);
    },
    slowTiming: () => ({ batchMs: slowBatchMs, stepMs: slowStepMs }),
  };
}

export type CellStore = ReturnType<typeof createCellStore>;

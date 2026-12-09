/**
 * Messages between the fast loop (trace worker), the slow worker (cell
 * discovery), its visit workers and the main thread.
 *
 * The trace and slow workers talk over a `MessageChannel` whose ports the main
 * thread hands out, so the frame path never goes through the UI thread. Every
 * message carries the pipeline `session`; a restart bumps it and late messages
 * of an earlier session are dropped.
 */

import type { DetLogRow } from '../lib/detlog.ts';
import type { WorkStatus } from '../lib/work-meter.ts';
import type { FactorSource, LookbackPins, LookbackStatus } from './lookback-types.ts';
import type { RunCells } from '../lib/run-cells.ts';

/**
 * The structural edits the slow loop may make (`SlowLoop.setEditScope`, the
 * engine's `EditScope` names). Discover runs with `all`, the Final settle with
 * `refine`; the others exist in the engine (qc_eval's `--later-passes`) but no
 * stage uses them (docs/stages.md).
 */
export type EditScopeName = 'all' | 'refine' | 'refine-prune' | 'refine-merge';

/** Settings and calibration the slow loop starts from, with the run's options (`RunCells`, normalized). */
export interface SlowInit extends RunCells {
  width: number;
  height: number;
  /** The keep region in force when the slow loop starts (1 = kept; the sensor FOV mask before any shrink). */
  fov: Uint8Array;
  /** `KeepRegion.version` of `fov` (absent: 0, the sensor FOV mask). */
  keepVersion?: number;
  /** Per-pixel noise sigma of the preprocessed frames. */
  noise: Float32Array;
  /** The run's resolved params (`run-params.ts`): the slow loop and its visit workers are built from them. */
  params: string;
  /** Slow-loop work units per observed frame (about multiply-adds). */
  budget: number;
}

/** Fast worker -> slow worker. */
export type FastToSlow =
  | ({ type: 'init'; session: number } & SlowInit)
  | {
      type: 'frames';
      session: number;
      /** Stream index of the first frame. */
      start: number;
      count: number;
      /** Library version that produced the traces (0 = the empty start library). */
      version: number;
      /** Cells per frame in `traces`. */
      cells: number;
      /**
       * Pooled buffer, at least `count * width * height` preprocessed frames.
       * Transferred; the slow worker sends it back in its `ack`.
       */
      frames: Float32Array;
      /** `count * cells` traces, library slot order. */
      traces: Float32Array;
      /**
       * The background coefficients of the same solve (`TraceEngine.lastBackground`),
       * frame after frame (`background.length / count` per frame: one local level
       * per cell under the ring model). The slow loop takes them off the ledger
       * coordinate and the footprint statistics. Transferred. Absent: no cells yet.
       */
      background?: Float32Array;
      /** A newer noise map, sent every few hundred frames. */
      noise?: Float32Array;
      /**
       * A seeded run's first batch: the mean of the run's registered frames before the background
       * floor (the domain of the source's `fov_mean`), from its first frame to this batch's end,
       * `width * height`. The seed is aligned by it. Transferred. Absent: not seeded, or not the
       * first batch.
       */
      seedMoving?: Float32Array;
      /**
       * When the batch was sent, ms on the epoch clock (`performance.timeOrigin + performance.now()`,
       * comparable across workers): the slow worker's batch wait is the time from here to the start
       * of its processing. Absent: unknown.
       */
      sentAt?: number;
      /**
       * A repeatable run: libraries the fast loop adopted after their stamped frame so far (the
       * message came too late; that run is not repeatable). Absent: none.
       */
      lateLibraries?: number;
      /**
       * Look-back runs: the flat-field map and back-state snapshot in force after this batch
       * (stage C), named by the look-back requests a repeatable run issues at this batch end.
       */
      pins?: LookbackPins;
    }
  /**
   * Stage C's keep region changed (`KeepRegion.version` `version`; 1 = kept): the slow loop takes
   * it (`SlowLoop.setKeep`) before the next batch, whose frames were solved under it. A copy,
   * not transferred (the fast loop keeps its own). `sessionStart`: the change came with the
   * start of that session (1-based) of a Joint run.
   */
  | { type: 'keep'; session: number; version: number; mask: Uint8Array; sessionStart?: number }
  /**
   * The recording ended: publish what is pending. `frames`: stream frames Discover read (the
   * fast loop solved them), whether or not their batches were forwarded; absent: the end of the
   * last batch forwarded.
   */
  | { type: 'end'; session: number; frames?: number }
  /** Pipeline stopped or restarted: drop the slow loop. */
  | { type: 'reset'; session: number };

/** Slow worker -> fast worker. */
export type SlowToFast =
  /** A `frames` batch was consumed; its buffer comes back for reuse. */
  | {
      type: 'ack';
      session: number;
      frames: Float32Array;
      start: number;
      count: number;
      /** Frames of the batch the slow loop observed (others came from a version it does not hold). */
      observed: number;
    }
  /**
   * A published library, `TraceLibrary.toBytes()`. `frame` (a repeatable run): the last stream
   * frame of the batch it was published at; the fast loop adopts it at a fixed lead after that
   * (`FastLoop.adoptFrame`). Absent: adopted at the next batch.
   */
  | { type: 'library'; session: number; version: number; bytes: Uint8Array; frame?: number };

/**
 * The keep region's counters: cells removed because their centre left it
 * (`SlowLoop.cellsDroppedByCrop`), those removed when a Joint session start shrank it (by session
 * index, 1-based), and the frames the look-back workers' trace solves met with a non-finite pixel.
 */
export interface SlowKeepCounters {
  cellsDropped: number;
  sessionDrops: { index: number; dropped: number }[];
  lookbackFramesWithMissing: number;
}

/** Slow-loop counters (`SlowLoop.stats()`). */
export interface SlowCounters {
  visits: number;
  proposals: number;
  adds: number;
  rejects: number;
  merges: number;
  mergeTests: number;
  refines: number;
  commits: number;
  /** Cells deleted (silent or unsupported), split in two, and candidates absorbed by a neighbour. */
  deletes: number;
  splits: number;
  absorbs: number;
  /**
   * Add classification (cumulative): adds at a
   * fresh spot, adds where a cell was just removed, adds removed again soon
   * after (counted at the removal), and merges/deletes of established cells.
   */
  newAdds: number;
  reAdds: number;
  churned: number;
  establishedRemovals: number;
}

/** Evidence status of the working-set cells (`SlowLoop.cellStatus()`). */
export interface CellStatusView {
  ids: Uint32Array;
  /** 1 = established (enough transients since birth), 0 = on probation. */
  established: Uint8Array;
}

/** The Discover visit cap's counters (`SlowLoop.visitRateStats`; see `lib/visit-rate.ts`). */
export interface VisitRateCounters {
  /** The cap, visits per observed frame (0: off). */
  rate: number;
  /** Unspent credit, visits. */
  credit: number;
  /** Frames observed under the cap, and the ordinary visits made under it. */
  frames: number;
  visits: number;
  /** Frames on which the cap held a due visit back. */
  cappedFrames: number;
  /** Tiles due for a visit now (not out). */
  dueTiles: number;
  /** Credit earned so far, visits (absent with a short counter array, as test fakes send). */
  earned?: number;
  /** The schedule's target in force and the hold's floor under it, visits per frame (0: no schedule). */
  target?: number;
  holdFloor?: number;
  /** Auto (true) or fixed. */
  auto?: boolean;
  /** The rung in force (0: the top target). */
  rung?: number;
  /** New cells per visit, slow and fast windows. */
  yieldSlow?: number;
  yieldFast?: number;
  /** Ordinary visits the schedule was fed, the new cells they found, and how often the rung changed. */
  fedVisits?: number;
  fedNew?: number;
  rungChanges?: number;
  /**
   * The schedule's parameters (`SlowLoop.visitSchedule`; absent: none): `[auto, target, steps,
   * fullYield, slowHalfLife, fastHalfLife, warmupVisitsPerTile, capRatio, floor, holdFloorRatio]`.
   */
  schedule?: number[];
}

/** `SlowLoop.visitRateStats()` (and `visitSchedule()`) as named counters. */
export function visitRateCounters(
  s: ArrayLike<number>,
  schedule?: ArrayLike<number>,
): VisitRateCounters {
  const c: VisitRateCounters = {
    rate: s[0] ?? 0,
    credit: s[1] ?? 0,
    frames: s[2] ?? 0,
    visits: s[3] ?? 0,
    cappedFrames: s[4] ?? 0,
    dueTiles: s[5] ?? 0,
  };
  if (s.length >= 16) {
    c.earned = s[6];
    c.target = s[7];
    c.holdFloor = s[8];
    c.auto = s[9] === 1;
    c.rung = s[10];
    c.yieldSlow = s[11];
    c.yieldFast = s[12];
    c.fedVisits = s[13];
    c.fedNew = s[14];
    c.rungChanges = s[15];
  }
  if (schedule && schedule.length > 0) c.schedule = Array.from(schedule);
  return c;
}

/** The slow worker's status: counters, library state and timings. */
export interface SlowStatus {
  /** The Discover visit cap's counters (absent: not reported). */
  visitRate?: VisitRateCounters;
  /**
   * A repeatable run (`SlowInit.repeatable`): batch ends that waited at the apply barrier for a
   * late visit or answer and the time waited (ms), and the libraries the fast loop adopted after
   * their stamped frame (any above 0: this run was not repeatable), and the stream frame where a
   * dropped batch ended the barrier (null: none; results apply as they arrive from there).
   * Absent: not a repeatable run.
   */
  repeatable?: {
    barrierWaits: number;
    barrierWaitMs: number;
    lateLibraries: number;
    lostAt: number | null;
  };
  /**
   * The look-back or settle requests given up after `LOOKBACK.timeoutMs` (`lookback-timeout`) or
   * answered with an error or a crashed worker (`worker-failed`), each with the stream frame the
   * run had reached, in every run.
   */
  drops: { cause: 'lookback-timeout' | 'worker-failed'; frame: number }[];
  /** The keep region's counters (absent: not reported). */
  keep?: SlowKeepCounters;
  /** Stream index after the last observed frame. */
  frame: number;
  /** Stream index after the last batch received, observed or not (a Refine run's backpressure). */
  consumed?: number;
  /** Frames observed so far, and frames received but not observed. */
  observed: number;
  skipped: number;
  /** Cells in the working set (published or not). */
  cells: number;
  /** Last published version (0 = none yet). */
  version: number;
  counters: SlowCounters;
  reservoirBytes: number;
  /** Frames the reservoir stores per tile (0 = unknown). */
  framesPerTile: number;
  /**
   * Set when the reservoir's memory cap holds the frames per tile below
   * target (large sensors): discovery is slower, or starved.
   */
  reservoirWarning?: string;
  /** Wall time of the last batch (observe + step), and its longest single step, ms. */
  batchMs: number;
  maxStepMs: number;
  /**
   * Visit workers (0: the slow worker visits tiles itself), tile visits
   * they ran, visits out now, and the mean wall time of a visit on a worker
   * over the last status interval (ms).
   */
  visitWorkers: number;
  jobs: number;
  jobsInFlight: number;
  visitMs: number;
  /** Total wall time the slow worker spent handing out and applying visits, ms. */
  jobOwnerMs: number;
  /** Slow-loop work so far (about multiply-adds; visits included). */
  work: number;
  /** The recording ended and the final library is out. */
  final: boolean;
  /** Runs over the recording into this slow loop: 1 = Discover. */
  run: number;
  /** The current run's edit scope. */
  editScope: EditScopeName;
  /** Probation/established per cell, about once a second. */
  cellStatus?: CellStatusView;
  /** Look-back counters (absent: look-back off). */
  lookback?: LookbackStatus;
  /** Busy and idle accounting by worker (cumulative; `lib/work-meter.ts`). Instrumentation only. */
  accounting?: WorkStatus;
  /**
   * With the final library of a run: each cell's split-half footprint noise,
   * `[id, noise, ...]` (`SlowLoop.footprintNoise`; absent when the loop does not have it).
   * The Refine readout compares footprint changes with it.
   */
  footprintNoise?: Float64Array;
  /**
   * After a Final-settle checkpoint (and the final library): per cell, how
   * much its footprint changed at the last step against its split-half noise,
   * `[id, ratio, ...]` (`stillMovingRatios`). Information only.
   */
  stillMoving?: Float64Array;
}

/** A published library, flattened for drawing (unfiltered footprints). */
export interface LibraryView {
  version: number;
  /** Stream frame after which it was published. */
  frame: number;
  width: number;
  height: number;
  ids: Uint32Array;
  /** `(y, x)` per cell, interleaved. */
  centers: Float32Array;
  radii: Float32Array;
  /** Cell `i` owns `pixels[starts[i]..starts[i + 1]]` and the same `values`. */
  starts: Uint32Array;
  pixels: Uint32Array;
  values: Float32Array;
  /**
   * Skirts (`TraceLibrary.skirtStarts` .. `blockPx`): cell `i` owns `blocks[starts[i]..starts[i +
   * 1]]` and the same `values`, block means of the light outside its support on the moat grid of
   * side `blockPx`. Absent: not known (an export before format version 9).
   */
  skirt?: LibrarySkirts;
}

/** The skirts of a library (`LibraryView.skirt`). */
export interface LibrarySkirts {
  starts: Uint32Array;
  blocks: Uint32Array;
  values: Float32Array;
  blockPx: number;
}

/** Slow worker -> main thread. */
export type SlowToMain =
  | { type: 'status'; session: number; status: SlowStatus }
  | {
      type: 'library';
      session: number;
      library: LibraryView;
      /** The same library as `TraceLibrary.toBytes()` (a copy), so Extract can solve with the final one. */
      bytes: Uint8Array;
    }
  | { type: 'error'; session: number; message: string }
  /** The run's seed was placed (`SlowSeed`). */
  | { type: 'seeded'; session: number; report: SeedReport }
  /** Measurement only (`?debug&detlog`): determinism-log rows since the last flush (`lib/detlog.ts`). */
  | { type: 'detlog'; session: number; rows: DetLogRow[] };

/**
 * Main thread -> slow worker: the port to the fast worker, and one port to
 * each visit worker (none: the slow worker visits tiles itself).
 */
export interface SlowConnect {
  type: 'connect';
  port: MessagePort;
  visits?: MessagePort[];
  /** Measurement only (`?debug`): finer timers in `WorkStatus.detail` (`SlowRunner.setDebugTiming`). */
  debugTiming?: boolean;
  /** Measurement only (`?debug&detlog`): keep the determinism log (`SlowRunner.setDetlog`). */
  detlog?: boolean;
}

/**
 * Main thread -> slow worker: the port to the look-back worker (transferred),
 * for runs with look-back (`SlowInit.lookback`).
 */
export interface SlowLookbackPort {
  type: 'lookback-port';
  port: MessagePort;
  /** Which look-back worker (0: need-driven and the end settle; 1..S: the settle pool). Absent: 0. */
  index?: number;
}

/**
 * Main thread -> slow worker: the pacer's target live fps (0: unpaced, Max)
 * and whether the run is paused. Kept across runs; only the settle governor
 * reads it.
 */
export interface SlowSettlePace {
  type: 'settle-pace';
  fps: number;
  paused: boolean;
}

/**
 * Main thread -> slow worker: the settle's cap, re-read frames per live
 * frame (0 = Off). Kept across runs; takes effect during a run too.
 */
export interface SlowSettleCap {
  type: 'settle-cap';
  cap: number;
}

/**
 * Main thread -> slow worker: look-back worker 0 crashed or reported an error outside any
 * request of `session`'s run; look-back is off for the rest of the run, with `message` as the cause.
 */
export interface SlowLookbackFailed {
  type: 'lookback-failed';
  session: number;
  message: string;
}

/**
 * Main thread -> slow worker: look-back workers 1..`workers` were started
 * for `session`'s run (the settle pool; possibly mid-run) and have its back
 * state. The slow worker sends them the current library at once; they take
 * the settle's chunks from then on.
 */
export interface SlowSettlePool {
  type: 'settle-pool';
  session: number;
  workers: number;
}

/**
 * Main thread -> slow worker: stop settling (the drain after a look-back
 * run's last frame) now; the footprints refined so far are published as the
 * final library.
 */
export interface SlowStopSettling {
  type: 'stop-settling';
  session: number;
}

/**
 * Main thread -> slow worker: the factors of a `?factors` stream are ready
 * (the settle can start; `frames` of the stream are covered), or cannot be
 * used (the run ends with Discover's library). `source`: the factors read (a
 * recording's `?factors=file` run switches its look-back workers to them; on
 * a stream, where worker 0 began on them, only their windows are read: the
 * window engine's plan).
 */
export type SlowFactors = { type: 'factors'; session: number } & (
  | { ready: true; frames: number; source?: FactorSource['factors'] }
  | { ready: false; reason: string }
);

/** Messages from the main thread to the slow worker. */
/**
 * The footprints a run starts from (`lib/seed.ts`): a past run's export arrays (its frame
 * `width` x `height`), the cells taken (`keep`; empty: all), its `fov_mean` as the reference
 * the new session is registered onto (null: no alignment).
 * `apply`: an Apply run, which traces these cells unchanged (no Discover edits) and rebuilds
 * their library against the newest noise map at the end.
 */
export interface SeedWire {
  apply: boolean;
  /** Find new cells is off: the seed's cell set is frozen (refined only), as for Apply. */
  frozenSet?: boolean;
  width: number;
  height: number;
  ids: Uint32Array;
  starts: Uint32Array;
  pixels: Uint32Array;
  values: Float32Array;
  centers: Float32Array;
  radii: Float32Array;
  skirt?: LibrarySkirts;
  reference: Float32Array | null;
  keep: Uint32Array;
}

/** Main thread -> slow worker: the seed of `session`'s run (sent before the run starts). */
export interface SlowSeed {
  type: 'seed';
  session: number;
  seed: SeedWire;
}

/** What `SlowLoop.seedFrom` did (slow worker -> main thread, `seeded`). */
export interface SeedReport {
  apply: boolean;
  /** `shift`, `rotation`, `failed` (no better than chance: no transform) or `none` (no reference). */
  method: 'shift' | 'rotation' | 'failed' | 'none';
  /** `[rotation°, dy, dx]` applied, and the best fit. */
  transform: [number, number, number];
  fitted: [number, number, number];
  ncc: number | null;
  chanceNcc: number | null;
  offered: number;
  kept: number;
  dropped: number;
  keptIds: Uint32Array;
  /** Stream frame of the batch the cells were placed with. */
  frame: number;
}

const SEED_METHODS = ['shift', 'rotation', 'failed', 'none'] as const;

/** `SlowLoop.seedFrom`'s answer as a report. */
export function seedReport(out: ArrayLike<number>, apply: boolean, frame: number): SeedReport {
  const fin = (v: number): number | null => (Number.isFinite(v) ? v : null);
  return {
    apply,
    method: SEED_METHODS[out[0]] ?? 'none',
    transform: [out[1], out[2], out[3]],
    fitted: [out[4], out[5], out[6]],
    ncc: fin(out[7]),
    chanceNcc: fin(out[8]),
    offered: out[9],
    kept: out[10],
    dropped: out[11],
    keptIds: Uint32Array.from(Array.prototype.slice.call(out, 12) as number[]),
    frame,
  };
}

export type MainToSlow =
  | SlowSeed
  | SlowFactors
  | SlowConnect
  | SlowLookbackPort
  | SlowStopSettling
  | SlowSettlePace
  | SlowSettleCap
  | SlowLookbackFailed
  | SlowSettlePool;

/** Main thread -> visit worker: the port to the slow worker. */
export interface VisitConnect {
  type: 'connect';
  port: MessagePort;
}

/**
 * Slow worker -> visit worker. The visit worker builds its `VisitWorker`
 * from the same settings as the slow loop and gets every noise map the slow
 * loop gets, in the same order (port messages are ordered).
 */
export type OwnerToVisit =
  | ({ type: 'init'; session: number } & SlowInit)
  | { type: 'noise'; session: number; noise: Float32Array }
  /** The keep region the slow loop took (`SlowLoop.setKeep`); a copy each. */
  | { type: 'keep'; session: number; mask: Uint8Array }
  /** `SlowLoop.takeJob()` bytes (transferred). */
  | { type: 'job'; session: number; bytes: Uint8Array }
  | { type: 'reset'; session: number };

/** Visit worker -> slow worker. */
export type VisitToOwner =
  /** `VisitWorker.run()` bytes (transferred) and the wall time of the run. */
  | { type: 'result'; session: number; bytes: Uint8Array; ms: number }
  | { type: 'error'; session: number; message: string };

/** The part of a `MessagePort` (or worker scope) the loops use, so tests can fake it. */
export interface PortLike<T> {
  postMessage(msg: T, transfer?: Transferable[]): void;
}

/** The buffers of a library view (and optional `bytes`) to transfer with it. */
export function libraryViewTransferables(v: LibraryView, bytes?: Uint8Array): ArrayBuffer[] {
  const skirt = v.skirt ? [v.skirt.starts, v.skirt.blocks, v.skirt.values] : [];
  return [
    v.ids,
    v.centers,
    v.radii,
    v.starts,
    v.pixels,
    v.values,
    ...skirt,
    ...(bytes ? [bytes] : []),
  ].map((a) => a.buffer as ArrayBuffer);
}

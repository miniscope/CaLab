/**
 * The slow loop (streaming cell discovery), inside its own worker: observes
 * every frame the fast worker forwards, returns the frame buffer, and
 * publishes each library version to the fast worker (bytes) and to the
 * main thread (footprints for drawing).
 *
 * Tile visits (the expensive part) run either here, `budget` work units
 * after each observed frame, or, with visit workers, in parallel on those
 * workers: after every batch and every visit result the runner hands a
 * visit (`SlowLoop.takeJob`) to each idle worker and applies what comes back
 * (`applyJob`); the slow loop guarantees that visits out at the same time
 * never touch the same cells (see `discover/shard.rs`). This worker then
 * only observes, so it keeps up with the fast loop.
 *
 * Its stalls (a tile visit or a library rebuild) only
 * delay this worker; the fast worker drops batches for it instead of waiting
 * (see `ForwardPool`).
 *
 * Look-back (`SlowInit.lookback`; the scheduler is the
 * engine's, `discover/lookback.rs`): after each observed batch of Discover
 * the runner notes what the slow loop has seen (`lookbackNote`) and, with no
 * request outstanding, hands the frames the scheduler wants re-read
 * (`lookbackTake`) to the look-back worker, which re-reads, preprocesses and
 * solves them; its answer goes into the footprint statistics only
 * (`observeLookback`). The fast loop never waits for any of it. After the
 * last frame the run settles instead of ending at once, as part of Discover,
 * with the cell set frozen (`refine` scope): the settle pass (`settle.ts`,
 * qc_eval's `--settle-frames N --settle-batch 16`) has the look-back worker
 * re-read the recording once (at most the params' `settle.final.max_s`) and feeds
 * every frame to the ordinary `observe`, as a Refine pass does, with the
 * visits those frames earn; then a last round of visits on every tile, and
 * only then the final library.
 *
 * The Final settle's pacing, relay and pooled reads: `FinalSettleDriver`
 * (`final-settle-driver.ts`). Background settle, during Discover:
 * `BgSettleDriver` (`bg-settle-driver.ts`).
 *
 * Look-back pool (`setSettlePool`; S from the core count, `settlePoolSize`):
 * with S more look-back workers in the run (ports 1..S), worker 0 does
 * need-driven look-back and the Final settle only, and workers 1..S take the
 * settle's chunks, one request out per worker. A pool worker joins a run
 * when the main thread says so (it may be mid-run; the main thread waits
 * until the worker has the run's back state) and serves from the library sent
 * to it at once (the current one) or later. A pool worker that fails is left out for the rest of
 * the run; with none left the settle takes turns on worker 0 again. The end
 * settle runs on worker 0 alone, except on a recording's factors
 * (`?factors=file`/`gpu`): there every worker in the run's pool switches to
 * the factors too (before its first settle request, or as it joins) and the
 * end settle's requests go to workers 0..S, one out per worker; a failed pool
 * worker's request goes back to the settle's feed for the others (with no
 * worker left, the settle ends with the frames fed so far: `fed < total`).
 * The pooled Final settle is order-dependent: answers are observed in the
 * order they complete, so footprints can differ slightly from run to run;
 * each pool worker keeps its own factor cache.
 *
 * A repeatable run (`SlowInit.repeatable`, while paced, in Discover): visits and Discover's
 * look-back requests go out at batch ends only, and what comes back is held and applied at a
 * fixed later batch end in the order it went out (`ApplyBarrier`); this worker waits there for
 * anything late. Libraries are published at batch ends only and stamped with that batch's last
 * frame, so the fast loop adopts each at a fixed frame (`FastLoop.adoptFrame`). At Discover's
 * end the visits out are applied in order and look-back answers not yet applied are dropped.
 */
import type {
  BgSettleStatus,
  FactorSource,
  LookbackPins,
  LookbackSourceCounts,
  LookbackStatus,
  LookbackToSlow,
  SettleStatus,
  SlowToLookback,
} from '../workers/lookback-types.ts';
import type {
  EditScopeName,
  FastToSlow,
  LibraryView,
  OwnerToVisit,
  PortLike,
  SlowFactors,
  SlowInit,
  SlowStatus,
  SeedWire,
  SlowToFast,
  SlowToMain,
  VisitToOwner,
} from '../workers/slow-types.ts';
import { libraryViewTransferables, seedReport, visitRateCounters } from '../workers/slow-types.ts';
import { APPLY_LAG_BATCHES, ApplyBarrier } from './apply-barrier.ts';
import { DetLog, fnvBytes } from './detlog.ts';
import { errMsg } from './errors.ts';
import { BgSettleDriver, type BgSettleHost, type BgSettle } from './bg-settle-driver.ts';
import { FinalSettleDriver, type FinalSettleHost, type Settle } from './final-settle-driver.ts';
import { normalizeRunCells } from './run-cells.ts';
import type { ResolvedParams } from './cala-wasm.ts';
import { paramsHandle } from './params-handle.ts';
import {
  cellStatusView,
  counters,
  bgSettleStatus,
  lookbackStatus,
  settleView,
  waitView,
  workStatus,
} from './slow-status.ts';
import { BG_SETTLE, type SettleWindow } from './settle.ts';
import {
  addLookbackAnswer,
  DetailTimer,
  DutyClock,
  emptyLookbackWork,
  SLOW_DUTIES,
  WindowMax,
  type LookbackKind,
  type LookbackTiming,
  type LookbackWork,
  type SlowDuty,
  type WorkStatus,
} from './work-meter.ts';

/** What the runner needs of a published `TraceLibrary`. */
export interface PublishedLibrary {
  readonly version: number;
  ids(): Uint32Array;
  centers(): Float32Array;
  radii(): Float32Array;
  supportStarts(): Uint32Array;
  supportPixels(): Uint32Array;
  footprintValues(): Float32Array;
  skirtStarts(): Uint32Array;
  skirtBlocks(): Uint32Array;
  skirtValues(): Float32Array;
  readonly blockPx: number;
  toBytes(): Uint8Array;
  free(): void;
}

/**
 * What the runner needs of the WASM `SlowLoop` (`crates/cala/src/discover/js.rs`): every
 * member is required, as the WASM class has them all; test fakes start from `stubSlowLoop`.
 */
export interface SlowLoopLike {
  /** Measurement only: the WASM stage timers (`SlowLoop.stageTiming`; the last entry is 1 when built with feature `timing`). */
  stageTiming(): Float64Array | number[];
  /**
   * `background`: that frame's background coefficients from the same solve;
   * `stream`: its stream index (look-back keeps its held-out decision).
   */
  observe(
    frame: Float32Array,
    version: number,
    traces: Float32Array,
    background?: Float32Array,
    stream?: number,
  ): boolean;
  step(budget: number): PublishedLibrary | undefined;
  finalize(): PublishedLibrary;
  setNoise(noise: Float32Array): void;
  /**
   * Replace the FOV mask with keep region `keep` (1 = kept) of `KeepRegion.version` `version`:
   * cells are cropped to it, those centred outside it removed, and the held libraries cropped.
   */
  setKeep(keep: Uint8Array, version: number): void;
  /** Cells removed because their centre left the keep region. */
  readonly cellsDroppedByCrop: number;
  /** Restrict the structural edits. */
  setEditScope(scope: string): void;
  /** Run the Discover visit rate's schedule of the params (`discover.visit`). */
  setVisitSchedule(): void;
  /** The schedule's parameters (`visitRateCounters`' `schedule`; empty: none). */
  visitSchedule(): Float64Array | number[];
  /** `[rate, credit, frames, visits, cappedFrames, dueTiles, earned, target, holdFloor, auto, rung, yieldSlow, yieldFast, fedVisits, fedNew, rungChanges]` (`visitRateCounters`). */
  visitRateStats(): Float64Array | number[];
  /** Parallel visits (used only with visit workers). */
  takeJob(): Uint8Array | undefined;
  applyJob(bytes: Uint8Array): void;
  housekeep(): PublishedLibrary | undefined;
  /** The last published library without publishing (none before the first). */
  publishedLibrary(): PublishedLibrary | undefined;
  readonly cellCount: number;
  readonly reservoirBytes: number;
  /** Frames stored per tile, and why that is below target. */
  readonly framesPerTile: number;
  readonly reservoirWarning: string | undefined;
  /** Work spent so far, about multiply-adds. */
  readonly work: number;
  stats(): Float64Array;
  /** `(id, established, transients)` triples. */
  cellStatus(): Float64Array;
  // Look-back (on when the params turn it on).
  lookbackNote(seen: number, frames: number): void;
  /** Never re-read a frame before `frame` again (a Joint run's current session). */
  setLookbackFloor(frame: number): void;
  /** `[frame, block, n, id_1..id_n, ...]`; empty when the budget is spent or nothing is needed. */
  lookbackTake(max: number): Float64Array;
  observeLookback(
    frame: Float32Array,
    version: number,
    traces: Float32Array,
    background: Float32Array | undefined,
    stream: number,
    ids: Float64Array,
  ): boolean;
  markAllDue(): void;
  /**
   * Start a sweep: every tile is made due and, until `sweepEnd` or the next `sweepStart`,
   * `takeJob` hands each tile out once (a tile that a visit's edits make due again waits).
   */
  sweepStart(): void;
  /** End the sweep: `takeJob` hands out any due tile again. */
  sweepEnd(): void;
  /** Tiles the sweep has not reached (a visit passed over as idle counts as reached); 0 without a sweep. */
  sweepLeft(): number;
  /**
   * `?debug`: of the visit handed out last, `[tile, zone px, cells, support px, longest box side,
   * statistics px, cells with per-pixel moments, cluster store bytes, visits out, tiles due and
   * not out, those free of every visit out, px of the union box of the zones out]`.
   */
  handOutDiag?(): Float64Array;
  /** `?debug`: every tile's zone, `[y0, x0, h, w]` per tile. */
  tileZones?(): Float64Array;
  /**
   * Keep published library `version` for `observeWindow` however many are published after it,
   * until another is held (0: none). False, holding none, when it is no longer kept.
   */
  holdLibrary(version: number): boolean;
  /**
   * The Final settle's window engine: one factor window (`factors`, its file bytes) solved with
   * library `version`, `traces` (`frames x cells`) and `background` frame-major, into the footprint
   * statistics and cluster stores. Returns the fitting frames taken (0: the version is gone).
   */
  observeWindow(
    factors: Uint8Array,
    version: number,
    traces: Float32Array,
    background?: Float32Array,
  ): number;
  /** `[requested, pushed, heldOut, dropped, births, inNeed, recordBytes]`. */
  lookbackStats(): Float64Array;
  /** `[id, noise, ...]`: split-half footprint noise of the newest library's cells. */
  footprintNoise(): Float64Array;
  /** Split-half noise of one cell on the given pixels. */
  footprintNoiseOn(id: number, support: Uint32Array): number;
  // Background settle, frames only (see `SlowLoop.enableSettle`).
  enableSettle(chunk: number): void;
  /** `[frame, block, held, ...]`: saved frames to re-read among stream frames `0..seen`. */
  settleTake(seen: number, max: number): Float64Array;
  /** `false`: held out (never fitted) or the version is gone. */
  observeSettle(
    frame: Float32Array,
    version: number,
    traces: Float32Array,
    background: Float32Array | undefined,
    stream: number,
  ): boolean;
  /** Held-out frames of `settleTake` passed over without a solve. */
  settleSkipped(frames: number): void;
  /** `[taken, fit, heldOut, dropped]`. */
  settleStats(): Float64Array;
  /**
   * Start from a past run's cells (`SeedSource`): `keep` (empty: all), aligned with the mean of
   * `moving` (whole frames: this run's first frames before the background floor, `seedMoving`);
   * `seedReport` reads the answer.
   */
  seedFrom(
    source: SeedSourceLike,
    keep: Uint32Array,
    moving: Float32Array,
  ): Float64Array | number[];
  /** Publish the cells again at the next commit, edited or not (an Apply run's last library). */
  touch(): void;
  free(): void;
}

/** The WASM `SeedSource` as the runner holds it (built by `SlowRunnerDeps.seedSource`). */
export interface SeedSourceLike {
  free(): void;
}

/** A recording's ask about its factors ends on the file after this long without an answer (`?factors=file`). */
export const FACTOR_ASK_MS = 150_000;
/** The message shown when the factors ask times out. */
export const FACTOR_NO_ANSWER = `No answer about the factors within ${FACTOR_ASK_MS / 1000} s.`;

/**
 * Look-back's run control on this side (its engine settings are the params' `lookback` and
 * `discover` blocks: `run-params.ts`).
 */
export const LOOKBACK = {
  /** Frames per request to the look-back worker (Discover's look-back and the settle). */
  takeMax: 16,
  /** A request unanswered this long stops look-back for the run (settling must end). */
  timeoutMs: 60_000,
  /**
   * A window request (the Final settle's window engine) may take this long per frame of its
   * window, and at least `timeoutMs`: its work grows with the window. Generous on purpose: a
   * timeout ends the settle early, so a slow machine must not reach it.
   */
  windowFrameMs: 1_000,
} as const;

/** How long look-back waits for the answer to `req` before giving up, ms. */
export function lookbackTimeoutMs(req: Pick<LookbackReq, 'window'>): number {
  return req.window
    ? Math.max(LOOKBACK.timeoutMs, req.window.frames * LOOKBACK.windowFrameMs)
    : LOOKBACK.timeoutMs;
}

/** The constructor of `SlowLoop` or `VisitWorker` (the WASM classes, or fakes). */
export interface SlowLoopCtor<T> {
  new (
    width: number,
    height: number,
    fov: Uint8Array,
    noise: Float32Array,
    params: ResolvedParams,
  ): T;
}

/**
 * Build a `SlowLoop` or `VisitWorker` from the slow loop's init: every option (look-back, the
 * cluster replay, the merge guard, the flattening) comes from the run's resolved params, so a
 * slow loop and its visit workers built from the same init agree on them.
 */
export function buildSlowLoop<T>(ctor: SlowLoopCtor<T>, init: SlowInit): T {
  return new ctor(init.width, init.height, init.fov, init.noise, paramsHandle(init.params));
}

/** What a `SlowRunner` needs from its environment (workers, clocks, timers). */
export interface SlowRunnerDeps {
  create(init: SlowInit): SlowLoopLike;
  /** The seed's arrays as a `SeedSource` (absent: a seeded run fails). */
  seedSource?(seed: SeedWire): SeedSourceLike;
  toFast: PortLike<SlowToFast>;
  toMain: PortLike<SlowToMain>;
  /** Ports to the visit workers (none: visit tiles here). */
  visits?: PortLike<OwnerToVisit>[];
  /** Port to the look-back worker (also `connectLookback`). */
  lookback?: PortLike<SlowToLookback>;
  now?: () => number;
  /** Epoch clock for the batch wait (`FastToSlow` `sentAt`); default `performance.timeOrigin + performance.now()`. */
  epochNow?: () => number;
  /** Run `fn` as a later task (settling gives way between steps; default `setTimeout(fn, 0)`). */
  defer?: (fn: () => void) => void;
  /** Call `fn` after `ms` unless cancelled (default `setTimeout`). */
  timer?: (fn: () => void, ms: number) => () => void;
}

/** One frame of an outstanding look-back request (no ids: a settle frame, for every cell). */
export interface LookbackItem {
  frame: number;
  ids: Float64Array;
}

/**
 * The request out to the look-back worker: need-driven look-back (`need`),
 * Background settle (`csettle`), or the Final settle (`end`).
 */
export interface LookbackReq {
  id: number;
  /** The look-back worker it went to (0: need-driven look-back and the Final settle; 1..S: the settle pool). */
  port: number;
  kind: 'need' | 'csettle' | 'end';
  items: LookbackItem[];
  /** `csettle`: per frame, 1 = held out (not solved; never handed to the slow loop). */
  skip?: Uint8Array;
  /** `end` under the window engine: the factor window asked for (`items` is then empty). */
  window?: SettleWindow;
  /** `end` under the window engine: the library version sent with it (0: none published yet). */
  libVersion?: number;
}

/** A look-back answer's busy ms (its `serve` time less the waits for Discover's rows). */
function timingBusyMs(t: LookbackTiming): number {
  return t.readMs + t.preprocessMs + t.solveMs + t.otherMs;
}

function emptyWorkByKind(): Record<LookbackKind, LookbackWork> {
  return { need: emptyLookbackWork(), csettle: emptyLookbackWork(), end: emptyLookbackWork() };
}

/** `lookbackTake` output (`[frame, block, n, id_1..id_n, ...]`) without the frames before `floor`. */
export function framesFrom(flat: Float64Array, floor: number): Float64Array {
  const out: number[] = [];
  for (let k = 0; k + 2 < flat.length; k += 3 + flat[k + 2])
    if (flat[k] >= floor) for (let j = k; j < k + 3 + flat[k + 2]; j++) out.push(flat[j]);
  return out.length === flat.length ? flat : Float64Array.from(out);
}

/** `lookbackTake` output, split per frame. */
function lookbackItems(flat: ArrayLike<number>): LookbackItem[] {
  const out: LookbackItem[] = [];
  for (let k = 0; k + 2 < flat.length;) {
    const n = flat[k + 2];
    out.push({ frame: flat[k], ids: Float64Array.from({ length: n }, (_, j) => flat[k + 3 + j]) });
    k += 3 + n;
  }
  return out;
}

/** What a visit worker or a look-back worker sent back, held by the apply barrier. */
type BarrierResult = VisitToOwner | LookbackToSlow;

/** Wall time between cell-status updates to the main thread, ms. */
export const CELL_STATUS_EVERY_MS = 1000;

/** `?debug`: settle frames per stretch of the frame engine's hand-out detail (a factor window's frames). */
const HAND_OUT_STRETCH = 600;

/** `?debug`: the stretches of the settle at whose first hand-out every tile's zone is logged. */
const HAND_OUT_ZONES: readonly number[] = [0, 20];

/** The slow loop's driver inside the slow worker. */
export class SlowRunner {
  private readonly deps: SlowRunnerDeps;
  private readonly now: () => number;
  private readonly visits: PortLike<OwnerToVisit>[];
  private session = -1;
  private loop: SlowLoopLike | null = null;
  private init: SlowInit | null = null;
  /** The seed of a run (`setSeed`), until that run's first batch places it. */
  private seed: { session: number; wire: SeedWire } | null = null;
  /** This run places `seed` with its first batch. */
  private seedDue = false;
  /** An Apply run: the seeded cells are traced unchanged (no visits, no edits). */
  private applyRun = false;
  private frame = 0;
  private consumed = 0;
  /** Stream frames Discover read, set by `end` (see `FinalSettleHost.streamFrames`). */
  private streamFrames = 0;
  private observed = 0;
  private skipped = 0;
  private version = 0;
  /** The keep region the loop holds (null: before the run's init). */
  private keepNow: { version: number; mask: Uint8Array } | null = null;
  /** Cells the keep region of each Joint session start removed (by 1-based index). */
  private keepSessionDrops: { index: number; dropped: number }[] = [];
  /** Per look-back port: frames its trace solve met with a non-finite pixel (cumulative). */
  private lbMissing: number[] = [];
  private final = false;
  private ending = false;
  /**
   * Discover's last frame is in and its visits are being drained (`end`): the visits out come
   * back and are applied, and the credit its frames earned is spent on the tiles due, before
   * anything freezes the cell set or publishes the final library.
   */
  private draining = false;
  /** The drain's results of the visits out, by slot: applied in slot order once all are back. */
  private drainResults: (Extract<VisitToOwner, { type: 'result' }> | undefined)[] = [];
  /** The factors' answer when it came during the drain: taken up once the end waits for it. */
  private drainFactors: SlowFactors | null = null;
  /** Runs into this loop (1 = Discover) and the current run's scope. */
  private run = 0;
  private scope: EditScopeName = 'all';
  private statusAt = -Infinity;
  /**
   * Per visit slot: a visit is out. Slot `i` posts to visit worker `i % visits.length`; there is one
   * slot per worker, except in a repeatable Final settle (`setVisitDepth`), where each worker has
   * `depth` slots and its jobs wait in its queue, served in the order they were posted.
   */
  private busy: boolean[];
  /** The Final settle's visit rate, visits per settle frame fed (`SlowInit.settleVisitRate`; 0: none). */
  private settleRate = 0;
  private jobs = 0;
  private visitMsSum = 0;
  /** `?debug` (`busyDetail`): when the visit slots busy last changed in the Final settle, and how many were. */
  private busyAt = 0;
  private busyN = 0;
  private visitMsN = 0;
  private visitMs = 0;
  /** Wall time this worker spent handing out and applying visits, ms. */
  private jobOwnerMs = 0;
  // Work accounting (`lib/work-meter.ts`; reported in `SlowStatus.accounting`, never read back here).
  private readonly epochNow: () => number;
  private readonly clock: DutyClock<SlowDuty>;
  private workT0: number;
  private visitBusy: number[];
  /** Per visit slot: whether the job out was handed out in the Final settle. */
  private jobSettle: boolean[];
  /** Per visit worker: the busy ms of its Final-settle visits (`WorkStatus.settleVisitBusyMs`). */
  private settleVisitBusy: number[];
  private lbWork = emptyWorkByKind();
  /** Answers that arrived for a request nobody waits for (cancelled, timed out, stale). */
  private lbDiscarded = emptyLookbackWork();
  private waitN = 0;
  private waitSum = 0;
  private waitLast = 0;
  private readonly waitMax = new WindowMax(1000);
  // ---- look-back ----
  /** Ports to the look-back workers: 0 for need-driven look-back and the Final settle, 1..S the settle pool. */
  private lbPorts: (PortLike<SlowToLookback> | null)[];
  /** This run uses look-back (`SlowInit.lookback`). */
  private lbOn = false;
  /** Stream frames the slow loop has seen in Discover (a look-back request on factors carries it). */
  private lbAt = 0;
  /** Discover's look-back frames by source (null: no answer yet). */
  private lbSource: LookbackSourceCounts | null = null;
  // ---- the Final settle on a stream's factors (`SlowInit.factorSettle`) ----
  /** This run settles on its factors after the last frame (`SlowInit.factorSettle`, Discover). */
  private factorOn = false;
  /** Discover's last frame is in and the factors are not yet ready (released by `factors`, Stop, `drop`). */
  private factorWait: { since: number; file?: boolean } | null = null;
  /** A recording with `?factors=file` (`SlowInit.factorFile`, look-back on). */
  private factorFile = false;
  /** Why the settle of a `?factors=file` run reads the file (unset: it reads the factors, or no switch). */
  private fileReason: string | undefined;
  /** Cancels the ask's deadline. */
  private askTimer: (() => void) | null = null;
  /** The settle reads the factors through look-back worker 0 (from `factors` ready to the run's end). */
  private factorLive = false;
  /**
   * A recording's factors the settle reads (`?factors=file`/`gpu`, from `factors` ready to the
   * run's end): every worker in the run's pool is switched to them and serves the Final settle.
   */
  private factorSource: FactorSource['factors'] | null = null;
  /** Per look-back worker: sent `factorSource` this run (it serves the settle from the factors). */
  private lbFactors: boolean[] = [];
  /**
   * The compressed windows of the factors the Final settle reads (a live stream's or a
   * recording's; null: none named). The window engine's plan is taken from them.
   */
  private factorWindows: SettleWindow[] | null = null;
  /** Per look-back worker: the request out to it (at most one each), and its timeout's cancel. */
  private lbReqs: (LookbackReq | null)[] = [];
  private lbNextId = 1;
  private lbTimers: ((() => void) | null)[] = [];
  /** The Final settle's next request, prepared ahead on worker 0 and waiting for its cue (`solveHeld`). */
  private lbHeld: LookbackReq | null = null;
  /** Pool workers (1..S) left out for the rest of this run after a failure. */
  private lbPortOff: boolean[] = [];
  /** Per look-back worker: the busy ms of its answers this run (`WorkStatus.lookbackWorkerBusyMs`). */
  private lbPortBusy: number[] = [];
  /** Per look-back worker: the part of `lbPortBusy` on Final-settle answers (`WorkStatus.lookbackWorkerEndBusyMs`). */
  private lbPortEndBusy: number[] = [];
  /** The pacer's target and pause (`setPace`; kept across runs: the main thread sends it when it changes). */
  private pace = { fps: 0, paused: false };
  /**
   * A Joint run: the first frame of the current session (`SlowInit.sessionStarts`).
   * Look-back and Background settle never re-read a frame before it.
   */
  private lbFloor = 0;
  /** Look-back stopped by an error or a timeout (Discover and settling go on without it). */
  private lbError: string | undefined;
  /**
   * A stream's Discover look-back stopped with this error; its Final settle reads the factors
   * through a server of its own, so the error is shown but not in force (`factors`).
   */
  private lbDiscoverError: string | undefined;
  /** The settle's cap, re-read frames per live frame (0 = Off; `setCap`; kept across runs like `pace`). */
  private cap: number = BG_SETTLE.rate;
  /** The settle pool the main thread started for a session (`setSettlePool`; applied when that run is here). */
  private pool: { session: number; workers: number } | null = null;
  /** Per look-back worker 1..S: in this run's settle pool, and sent a library this run (it serves from then on). */
  private lbRun: boolean[] = [];
  private lbLib: boolean[] = [];
  /** The settle's last status (kept for the final status after it ends). */
  private settleStatus: SettleStatus | undefined;
  /** The "still moving" hint of the newest checkpoint, sent with the next status (information only). */
  private stillMoving: Float64Array | null = null;
  /** Measurement only (`?debug`, `setDebugTiming`): finer sums for the stage-0 attribution. */
  private dt: DetailTimer | null = null;
  /** Measurement only (`?debug&detlog`, `setDetlog`): the determinism log. */
  private det: DetLog | null = null;
  /** Visit jobs handed out this run (the determinism log's take sequence). */
  private takeSeq = 0;
  /** Per visit slot: the take sequence of the job out (determinism log). */
  private slotSeq: number[] = [];
  /** Per look-back worker: epoch ms the request out was sent (relay timing). */
  private lbSentAt: number[] = [];
  /** A repeatable run's visits and look-back requests out, and the answers held until due. */
  private bar = new ApplyBarrier<BarrierResult>();
  /**
   * A repeatable run's look-back requests out under the barrier, by id, and their timeouts'
   * cancels. A worker gets one at every batch end, so up to `APPLY_LAG_BATCHES` are out on it at
   * once (`lbReqs` holds the one request out on the arrival path).
   */
  private lbBar = new Map<number, LookbackReq>();
  private lbBarTimers = new Map<number, () => void>();
  /** The last stream frame of the batch being observed (the barrier's clock). */
  private batchEnd = 0;
  /** The live inputs after that batch (`FastToSlow` `pins`), named by the requests issued at its end. */
  private pins: LookbackPins | null = null;
  /** A repeatable run: batch ends that waited for something late, and the wait, ms. */
  private barrierWaits = 0;
  private barrierWaitMs = 0;
  /** The fast loop's count of libraries adopted after their stamped frame (`FastToSlow` `lateLibraries`). */
  private lateLibraries = 0;
  /**
   * A repeatable run that lost a batch (the fast loop dropped it): the stream frame where the
   * gap was seen. From there results apply as they arrive, as at Max (the run is not repeatable
   * any more, and waiting at the barrier would only drop more).
   */
  private barrierLostAt: number | null = null;
  /** Look-back and settle work that was dropped (`SlowStatus.drops`). */
  private drops: { cause: 'lookback-timeout' | 'worker-failed'; frame: number }[] = [];
  private readonly defer: (fn: () => void) => void;
  private readonly timer: (fn: () => void, ms: number) => () => void;

  /** The Final settle (`final-settle-driver.ts`). */
  private readonly finalSettle: FinalSettleDriver;
  /** Background settle (`bg-settle-driver.ts`). */
  private readonly bgSettle: BgSettleDriver;

  constructor(deps: SlowRunnerDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => performance.now());
    this.epochNow = deps.epochNow ?? (() => performance.timeOrigin + performance.now());
    // Time charged while the Final settle runs is summed apart (`WorkStatus.settleBusyMs`).
    this.clock = new DutyClock(SLOW_DUTIES, this.now, () => this.finalSettle?.state != null);
    this.workT0 = this.now();
    this.visits = deps.visits ?? [];
    this.busy = this.visits.map(() => false);
    this.visitBusy = this.visits.map(() => 0);
    this.jobSettle = this.visits.map(() => false);
    this.settleVisitBusy = this.visits.map(() => 0);
    this.lbPorts = [deps.lookback ?? null];
    this.defer = deps.defer ?? ((fn) => void setTimeout(fn, 0));
    this.timer =
      deps.timer ??
      ((fn, ms) => {
        const t = setTimeout(fn, ms);
        return () => clearTimeout(t);
      });
    const host = this.driverHost();
    this.finalSettle = new FinalSettleDriver(host);
    this.bgSettle = new BgSettleDriver(host);
  }

  /** The runner's state and plumbing as the settle drivers see it (read live through getters). */
  private driverHost(): FinalSettleHost & BgSettleHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const r = this;
    return {
      get loop() {
        return r.loop;
      },
      get init() {
        return r.init;
      },
      get consumed() {
        return r.consumed;
      },
      get streamFrames() {
        return r.streamFrames;
      },
      get settleRate() {
        return r.settleRate;
      },
      get parallel() {
        return r.parallel;
      },
      get busy() {
        return r.busy;
      },
      get visitWorkers() {
        return r.visits.length;
      },
      get jobs() {
        return r.jobs;
      },
      get lbPort() {
        return r.lbPort;
      },
      get lbReqs() {
        return r.lbReqs;
      },
      get lbHeld() {
        return r.lbHeld;
      },
      get lbPortOff() {
        return r.lbPortOff;
      },
      get lbFactors() {
        return r.lbFactors;
      },
      get lbError() {
        return r.lbError;
      },
      get factorLive() {
        return r.factorLive;
      },
      get factorSource() {
        return r.factorSource;
      },
      get factorWindows() {
        return r.factorWindows;
      },
      get clock() {
        return r.clock;
      },
      get dt() {
        return r.dt;
      },
      get version() {
        return r.version;
      },
      get lbFloor() {
        return r.lbFloor;
      },
      get lookbackLive() {
        return r.lookbackLive;
      },
      get barrierOn() {
        return r.barrierOn;
      },
      get repeatable() {
        return r.settleRepeatable;
      },
      get pace() {
        return r.pace;
      },
      get cap() {
        return r.cap;
      },
      get skipped() {
        return r.skipped;
      },
      set skipped(v) {
        r.skipped = v;
      },
      get scope() {
        return r.scope;
      },
      set scope(v) {
        r.scope = v;
      },
      get settleStatus() {
        return r.settleStatus;
      },
      set settleStatus(v) {
        r.settleStatus = v;
      },
      get stillMoving() {
        return r.stillMoving;
      },
      set stillMoving(v) {
        r.stillMoving = v;
      },
      now: () => r.now(),
      tm: <T>(key: string, fn: () => T) => r.tm(key, fn),
      defer: (fn: () => void) => r.defer(fn),
      fail: (err: unknown) => r.fail(err),
      status: (batchMs: number, maxStepMs: number) => r.status(batchMs, maxStepMs),
      publish: (lib: PublishedLibrary) => r.publish(lib),
      finish: () => r.finish(),
      housekeep: () => r.housekeep(),
      dispatch: (limit?: number) => r.dispatch(limit),
      setVisitDepth: (depth: number) => r.setVisitDepth(depth),
      applyVisit: (i: number, msg: VisitToOwner) => {
        r.busy[i] = false;
        if (msg.type === 'result') r.applyVisit(i, msg);
      },
      detAnswer: (req: LookbackReq, msg: Extract<LookbackToSlow, { type: 'frames' | 'window' }>) =>
        r.detAnswer(req, msg),
      settlePorts: () => r.settlePorts(),
      sendRequest: (
        port: number,
        kind: LookbackReq['kind'],
        flat: Float64Array,
        items: LookbackItem[],
        skip?: Uint8Array,
        hold?: boolean,
      ) => r.sendRequest(port, kind, flat, items, skip, hold),
      sendWindow: (port: number, w: SettleWindow) => r.sendWindow(port, w),
      solveHeld: () => r.solveHeld(),
      dropHeld: () => r.dropHeld(),
      cancelRequests: () => r.cancelRequests(),
      releaseFrames: (msg: Extract<LookbackToSlow, { type: 'frames' }>, port: number) =>
        r.releaseFrames(msg, port),
      settleView: (d: Settle, done: boolean) => r.settleView(d, done),
      needRequest: (loop: SlowLoopLike) => r.needRequest(loop),
      lookbackRequest: () => r.lookbackRequest(),
      bgSettleStop: () => r.bgSettle.bgSettleStop(),
    };
  }

  /** Measurement only: finer timers into `WorkStatus.detail` (`?debug`). Changes no decision. */
  setDebugTiming(on: boolean): void {
    this.dt = on ? new DetailTimer(this.now) : null;
  }

  /** Measurement only: keep the determinism log (`lib/detlog.ts`), sent with each status. Changes no decision. */
  setDetlog(on: boolean): void {
    this.det = on ? new DetLog() : null;
  }

  /** The determinism log's rows since the last flush, to the main thread (none: nothing sent). */
  private flushDetlog(): void {
    const rows = this.det?.take();
    if (rows?.length) this.deps.toMain.postMessage({ type: 'detlog', session: this.session, rows });
  }

  /** `fn` timed under `key` when debug timing is on (else just run). */
  private tm<T>(key: string, fn: () => T): T {
    return this.dt ? this.dt.time(key, fn) : fn();
  }

  /** A message handler's whole synchronous run, by source (debug timing; `slow-worker.ts`). */
  handlerSpan<T>(source: string, fn: () => T): T {
    return this.dt ? this.dt.time(`handler.${source}`, fn) : fn();
  }

  /**
   * The port to look-back worker `index` (0: need-driven look-back and the
   * end settle; 1..S: the settle pool). Runs with look-back started after this
   * call use it; a pool port serves once `setSettlePool` joins it to a run.
   */
  connectLookback(port: PortLike<SlowToLookback>, index = 0): void {
    this.lbPorts[index] = port;
  }

  /** Look-back worker 0 serves this run: look-back, or the settle on factors. */
  private get lbServes(): boolean {
    return this.lbOn || this.factorLive;
  }

  /** The port to the need-driven look-back worker (null: not connected). */
  private get lbPort(): PortLike<SlowToLookback> | null {
    return this.lbPorts[0] ?? null;
  }

  /** The pool workers (1..S) serving the settle now: connected, in this run, sent a library, not failed. */
  private settlePorts(): number[] {
    const out: number[] = [];
    for (let i = 1; i < this.lbPorts.length; i++)
      if (this.lbPorts[i] && this.lbRun[i] && this.lbLib[i] && !this.lbPortOff[i]) out.push(i);
    return out;
  }

  /**
   * The pacer's target live fps (0: unpaced, Max) and whether the run is
   * paused, from the main thread (kept across runs). Only the settle
   * governor reads it.
   */
  setPace(fps: number, paused: boolean): void {
    this.pace = { fps: Number.isFinite(fps) && fps > 0 ? fps : 0, paused };
    if (this.bgSettle.bgs) this.bgSettle.bgs.gov.setTarget(this.pace.fps, this.pace.paused);
    else this.bgSettle.armSettle();
  }

  /**
   * The settle's cap, re-read frames per live frame (0 = Off), from the main
   * thread, during a run too (kept across runs; only the settle reads it).
   */
  setCap(cap: number): void {
    this.cap = Number.isFinite(cap) && cap > 0 ? cap : 0;
    if (this.bgSettle.bgs) {
      this.bgSettle.bgs.gov.setCap(this.cap);
      this.status(0, 0);
    } else this.bgSettle.armSettle();
  }

  /**
   * The main thread started look-back workers 1..`workers` for `session`'s
   * run (the settle pool; it may be mid-run) and have its back state: they
   * take the settle's chunks from the library sent to them (the current one at once).
   */
  setSettlePool(session: number, workers: number): void {
    this.pool = { session, workers: Math.max(0, Math.floor(workers)) };
    if (session !== this.session || !this.loop) return;
    if (this.pool.workers > 0) this.joinPool(this.pool.workers);
    else this.leavePool();
  }

  /**
   * The main thread ended this run's pool workers (`workers` 0: after the Final settle's
   * library, `LookbackFeed.endPool`): nothing more goes to them (no library copies for a
   * Refine run); worker 0 is not one of them.
   */
  private leavePool(): void {
    for (let i = 1; i < this.lbPorts.length; i++) {
      this.lbRun[i] = false;
      this.lbLib[i] = false;
      this.lbFactors[i] = false;
    }
  }

  /**
   * Pool workers 1..`workers` join this run. They get the current library at
   * once (a stable library publishes nothing new, so waiting for the next
   * publish could leave a late pool idle for the rest of the run).
   */
  private joinPool(workers: number): void {
    const before = this.settlePorts().length;
    for (let i = 1; i <= workers; i++) {
      this.lbRun[i] = true;
      // On a recording's factors: switched before its library, so its first settle request reads them.
      this.sendFactors(i);
      // (A port connected after the run's init has no keep yet.)
      this.sendKeep(i);
    }
    const loop = this.loop;
    if (!loop || !this.lbOn || this.lbError || this.version <= 0) return;
    const lib = loop.publishedLibrary();
    if (!lib) return;
    try {
      // Only the version the other workers have (an older one would solve against a stale library).
      if (lib.version !== this.version) return;
      const bytes = lib.toBytes();
      for (let i = 1; i <= workers; i++) {
        const port = this.lbPorts[i];
        if (!port || this.lbPortOff[i] || this.lbLib[i]) continue;
        const copy = bytes.slice();
        port.postMessage(
          { type: 'library', session: this.session, version: this.version, bytes: copy },
          [copy.buffer as ArrayBuffer],
        );
        this.lbLib[i] = true;
      }
    } finally {
      lib.free();
    }
    const after = this.settlePorts().length;
    if (after !== before && this.bgSettle.bgs) {
      this.bgSettle.bgs.gov.setWorkers(after);
      this.status(0, 0);
    }
    // The Final settle on a recording's factors: the new workers take requests at once.
    if (after !== before && this.finalSettle.state) this.finalSettle.settlePump();
  }

  /** Switch look-back worker `port` to the run's factors (once; `factorSource` set, connected, not failed). */
  private sendFactors(port: number): void {
    const factors = this.factorSource;
    const p = this.lbPorts[port];
    if (!factors || !p || this.lbPortOff[port] || this.lbFactors[port]) return;
    p.postMessage({ type: 'factors', session: this.session, factors });
    this.lbFactors[port] = true;
  }

  /** Tile visits run on visit workers. */
  private get parallel(): boolean {
    return this.visits.length > 0;
  }

  /**
   * Discover of a repeatable run at a target speed: hand-outs at batch ends, answers applied at
   * the apply barrier (`ApplyBarrier`). At Max nothing waits: results apply as they arrive.
   */
  private get barrierOn(): boolean {
    return (
      this.init?.repeatable === true &&
      this.barrierLostAt === null &&
      this.pace.fps > 0 &&
      this.run === 1 &&
      this.scope === 'all' &&
      !this.ending &&
      !this.draining &&
      !this.final &&
      this.finalSettle.state === null &&
      this.factorWait === null
    );
  }

  /**
   * A reset or a new run is on its way (not queued: a batch may be waiting at the barrier for an
   * answer that will never come). Nothing more is waited for in this run.
   */
  abortBarrier(session: number): void {
    if (session >= this.session) this.bar.abort();
  }

  /**
   * `handle`, but a batch of frames gives way between frames (`pause`) while
   * visits are out, so their results are applied and the next visits handed
   * out without waiting for the whole batch (the slow worker's way of
   * keeping its visit workers busy while it observes; see `frames`).
   */
  async handleAsync(msg: FastToSlow, pause: () => Promise<void>): Promise<void> {
    if (msg.type !== 'frames' || msg.session !== this.session) {
      if (msg.type === 'end' && msg.session === this.session && this.bar.size > 0)
        await this.barrierEnd();
      this.handle(msg);
      return;
    }
    try {
      const steps = this.frameSteps(msg);
      for (;;) {
        const step = this.handlerSpan('fast', () => steps.next());
        if (step.done) break;
        await (step.value ?? pause());
      }
    } catch (err) {
      this.fail(err);
    }
  }

  /**
   * Discover's last frame is in: the visits out are waited for and applied in hand-out order;
   * look-back answers not yet applied are dropped (their requests count as cut short, as without
   * the barrier).
   */
  private async barrierEnd(): Promise<void> {
    try {
      this.dropBarrierRequests();
      const t0 = this.now();
      if (!this.bar.ready(Infinity)) {
        this.barrierWaits++;
        await this.bar.wait(Infinity);
        this.barrierWaitMs += this.now() - t0;
      }
      const loop = this.loop;
      if (this.bar.aborted || !loop) return;
      this.applyDue(loop, Infinity);
      if (this.parallel) this.housekeep();
    } catch (err) {
      this.fail(err);
    }
  }

  /** Apply what the barrier holds due by stream frame `frame`, in hand-out order. */
  private applyDue(loop: SlowLoopLike, frame: number): void {
    for (const it of this.bar.takeDue(frame)) {
      const m = it.result!;
      if (it.kind === 'visit') {
        this.busy[it.key] = false;
        if (m.type === 'result') this.applyVisit(it.key, m);
        continue;
      }
      const lm = m as LookbackToSlow;
      const req = this.lbBar.get(it.id);
      this.lbBar.delete(it.id);
      if (req) this.lookbackAnswer(lm, it.key, req, loop);
      else if (lm.type === 'frames') this.releaseFrames(lm, it.key);
    }
  }

  handle(msg: FastToSlow): void {
    if (msg.type === 'reset' || msg.type === 'init') {
      if (msg.session < this.session) return;
      this.drop();
      this.flushDetlog();
      this.session = msg.session;
      this.zonesLogged.clear();
      this.takeSeq = 0;
      this.seedDue = false;
      this.applyRun = false;
      // (An init replaces a visit worker's state too.)
      if (msg.type === 'reset')
        for (const v of this.visits) v.postMessage({ type: 'reset', session: msg.session });
      if (msg.type === 'init') {
        const { width, height, fov, noise, params, budget } = msg;
        this.keepNow = { version: msg.keepVersion ?? 0, mask: fov };
        this.keepSessionDrops = [];
        this.lbMissing = [];
        // Tests feed raw inits here: the run's rules apply as in every other layer.
        const run = normalizeRunCells(msg);
        const lookback = run.lookback === true;
        // The loop and the visit workers are built from these (`buildSlowLoop`).
        this.init = {
          width,
          height,
          fov,
          noise,
          params,
          budget,
          ...(lookback ? { lookback } : {}),
          ...(run.lookbackFactors ? { lookbackFactors: true } : {}),
          ...(run.factorSettle ? { factorSettle: true } : {}),
          ...(run.csettle ? { csettle: true } : {}),
          ...(run.settleFraction !== undefined ? { settleFraction: run.settleFraction } : {}),
          ...(run.sessionStarts ? { sessionStarts: run.sessionStarts } : {}),
          ...(run.repeatable ? { repeatable: true } : {}),
        };
        this.loop = this.clock.span('setup', () => this.deps.create(this.init!));
        this.seedDue = this.seed?.session === msg.session;
        this.applyRun = this.seedDue && this.seed!.wire.apply;
        if (this.seed && this.seed.session < msg.session) this.seed = null;
        // The Discover visit rate's schedule (`fixed` or `auto`; `discover/visitrate.rs`) sets
        // the cap on ordinary visits in Discover's edit scope (the Final settle and Refine runs
        // are not held); without one, no cap.
        if (run.visitSchedule) this.loop.setVisitSchedule();
        this.settleRate = run.settleVisitRate ?? 0;
        this.run = 1;
        this.lbOn = lookback;
        this.factorOn = this.init.factorSettle === true;
        this.factorFile = run.factorFile === true && this.lbOn;
        if (this.lbOn && !this.lbPort) this.lbError = 'The look-back worker is not connected.';
        if (this.lbOn && run.csettle === true) {
          this.bgSettle.bgArm = {
            yieldFrames: Math.max(0, Math.floor(run.csettleYield ?? 0)),
            needFirst: run.csettleNeedFirst === true,
          };
          this.bgSettle.armSettle();
        }
        if (this.pool?.session === msg.session) this.joinPool(this.pool.workers);
        for (const v of this.visits)
          v.postMessage({ type: 'init', session: msg.session, ...this.init });
        this.sendKeep();
      }
      return;
    }
    if (msg.session !== this.session) return;
    try {
      if (msg.type === 'keep') this.applyKeep(msg);
      else if (msg.type === 'frames') this.frames(msg);
      else if (msg.type === 'end') {
        this.streamFrames = Math.max(this.consumed, msg.frames ?? 0);
        this.end();
      }
    } catch (err) {
      this.fail(err);
    }
  }

  /**
   * Stage C's keep region changed: the loop, its visit workers and the look-back workers take it
   * before the next batch (whose frames were solved under it).
   */
  private applyKeep(msg: Extract<FastToSlow, { type: 'keep' }>): void {
    const loop = this.loop;
    if (!loop) return;
    const before = loop.cellsDroppedByCrop;
    loop.setKeep(msg.mask, msg.version);
    this.keepNow = { version: msg.version, mask: msg.mask };
    if (msg.sessionStart !== undefined)
      this.keepSessionDrops.push({
        index: msg.sessionStart,
        dropped: loop.cellsDroppedByCrop - before,
      });
    this.keepVisits(msg.mask);
    this.sendKeep();
  }

  /**
   * The keep region to every visit worker. Each `SlowLoop.setKeep` must be matched by one here:
   * both take the noise map again, and a visit job names the loop's noise map generation.
   */
  private keepVisits(mask: Uint8Array): void {
    for (const v of this.visits)
      v.postMessage({ type: 'keep', session: this.session, mask: mask.slice() });
  }

  /**
   * The keep region in force to look-back worker `only`, or to worker 0 and every pool worker in
   * this run (a request names the version it is served under: `keepVersion`; a pool worker gets
   * it when it joins).
   */
  private sendKeep(only?: number): void {
    const k = this.keepNow;
    if (!k || !this.lbOn) return;
    this.lbPorts.forEach((port, i) => {
      if (!port || this.lbPortOff[i]) return;
      if (only !== undefined ? i !== only : i > 0 && !this.lbRun[i]) return;
      const mask = k.mask.slice();
      port.postMessage({ type: 'keep', session: this.session, version: k.version, mask }, [
        mask.buffer as ArrayBuffer,
      ]);
    });
  }

  /**
   * The seed of `session`'s run, from the main thread (before its init): placed with the run's
   * first batch (`SlowLoop.seedFrom`), reported to the main thread (`seeded`).
   */
  setSeed(session: number, wire: SeedWire): void {
    if (session < this.session) return;
    this.seed = { session, wire };
  }

  /** Place the run's seed with its first batch, before that batch is observed. */
  private placeSeed(loop: SlowLoopLike, msg: Extract<FastToSlow, { type: 'frames' }>): void {
    this.seedDue = false;
    const seed = this.seed;
    this.seed = null;
    if (!seed || seed.session !== msg.session) return;
    const make = this.deps.seedSource;
    if (!make) throw new Error('This worker cannot read seed footprints.');
    const w = seed.wire;
    const src = make(w);
    let out: Float64Array | number[];
    try {
      const px = this.init!.width * this.init!.height;
      // Aligned by the mean of the frames before the background floor, the domain of the
      // source's `fov_mean` (the batch itself is past the floor: a fallback when none came).
      out = loop.seedFrom(src, w.keep, msg.seedMoving ?? msg.frames.subarray(0, msg.count * px));
    } finally {
      src.free();
    }
    // Seeded cells are cropped to keep like any other: a source cell centred outside this run's
    // keep is removed (an Apply run then lists fewer cells than its source).
    if (this.keepNow) {
      loop.setKeep(this.keepNow.mask, this.keepNow.version);
      this.keepVisits(this.keepNow.mask);
    }
    // An Apply run keeps its cells as they are, and a seeded run without Find new cells keeps
    // its cell set: nothing may prune, merge or add (the Final settle's scope).
    if (w.apply || w.frozenSet) {
      loop.setEditScope('refine');
      this.scope = 'refine';
    }
    this.deps.toMain.postMessage({
      type: 'seeded',
      session: this.session,
      report: seedReport(out, w.apply, msg.start),
    });
    this.publish(loop.finalize());
  }

  /** A message from visit worker `i`. */
  handleVisit(i: number, msg: VisitToOwner): void {
    if (msg.session !== this.session || !this.loop) return;
    try {
      if (msg.type === 'error') throw new Error(`visit worker ${i}: ${msg.message}`);
      // A repeatable run: held until its batch end (`applyDue`), or in the Final settle until
      // its frames-fed point (`FinalSettleDriver.visitArrived`).
      if (this.bar.arrive('visit', i, msg)) return;
      if (this.finalSettle.visitArrived(i, msg)) return;
      if (this.draining) {
        this.drainArrived(i, msg);
        return;
      }
      this.busy[i] = false;
      this.busyDetail();
      this.applyVisit(i, msg);
      // (A visit handed out before a repeatable run's barrier began: nothing more on arrival.)
      if (this.barrierOn) return;
      this.housekeep();
      if (this.finalSettle.state) {
        // The settle keeps its visit workers busy (the frame engine within the visits its frames
        // earned, the window engine within its window's sweep); a request held back for the visits
        // owed may go out now. The last round and a Stop wait for them.
        if (this.finalSettle.state.phase === 'sweep' && !this.finalSettle.state.stop) {
          const d = this.finalSettle.state;
          this.finalSettle.settleDispatch(d);
          // An answer waiting between pieces for the visits owed goes on.
          if (d.holdSince !== null)
            this.clock.span('end', () => this.finalSettle.settleObserve(this.loop!, d));
          if (this.finalSettle.state === d) this.finalSettle.settlePump();
        } else if (!this.busy.some((b) => b)) this.finalSettle.settlePump();
      } else if (this.ending) {
        if (!this.busy.some((b) => b)) this.finish();
      } else this.dispatch();
    } catch (err) {
      this.fail(err);
    }
  }

  /**
   * `depth` visit slots per visit worker (`busy`): set as a repeatable Final settle starts (a
   * worker then has up to `depth` jobs queued) and back to 1 as it ends; a run's reset makes it 1
   * too. Throws with a visit out (the slots would lose track of it).
   */
  private setVisitDepth(depth: number): void {
    if (this.busy.some((b) => b)) throw new Error('visit slots changed with a visit out');
    const n = this.visits.length * Math.max(1, Math.floor(depth));
    this.busy = new Array<boolean>(n).fill(false);
    this.jobSettle = new Array<boolean>(n).fill(false);
    this.slotSeq = [];
  }

  /** A visit's result into the slow loop (no housekeeping, no hand-out). */
  private applyVisit(i: number, msg: Extract<VisitToOwner, { type: 'result' }>): void {
    const loop = this.loop!;
    this.det?.row('apply', this.detAt, this.slotSeq[i], i, fnvBytes(msg.bytes), loop.work);
    const t0 = this.now();
    this.clock.span('visit', () => this.tm('visit.apply', () => loop.applyJob(msg.bytes)));
    this.jobOwnerMs += this.now() - t0;
    this.jobs++;
    this.visitMsSum += msg.ms;
    this.visitMsN++;
    const w = i % this.visits.length;
    this.visitBusy[w] = (this.visitBusy[w] ?? 0) + msg.ms;
    if (this.jobSettle[i]) {
      this.settleVisitBusy[w] = (this.settleVisitBusy[w] ?? 0) + msg.ms;
      if (this.dt) this.visitDetail('ms', msg.ms);
    }
  }

  private fail(err: unknown): void {
    this.deps.toMain.postMessage({
      type: 'error',
      session: this.session,
      message: errMsg(err),
    });
    this.drop();
  }

  private frames(msg: Extract<FastToSlow, { type: 'frames' }>): void {
    for (const wait of this.frameSteps(msg))
      if (wait) throw new Error('a repeatable run waits at its batch ends (`handleAsync`)');
  }

  /**
   * Observe a batch. With visit workers, outside the `all` edit scope (the Final settle, which
   * runs with `refine`), it yields after each frame while a visit is out: the caller may then let
   * visit results in (`handleAsync`).
   * Otherwise a result would wait for the whole batch, and once the frames come as fast as the
   * slow worker can observe them (a settle never drops a batch) its visit workers would sit idle
   * and make fewer visits per frame.
   */
  private *frameSteps(
    msg: Extract<FastToSlow, { type: 'frames' }>,
  ): Generator<Promise<void> | void, void> {
    const loop = this.loop;
    const init = this.init;
    let observed = 0;
    // A gap before this batch: the fast loop dropped one, so the run cannot be repeated.
    if (this.batchEnd > 0 && msg.start > this.batchEnd && this.barrierOn)
      this.barrierLostAt = this.batchEnd;
    this.batchEnd = msg.start + msg.count;
    this.pins = msg.pins ?? null;
    if (msg.lateLibraries !== undefined)
      this.lateLibraries = Math.max(this.lateLibraries, msg.lateLibraries);
    let maxStep = 0;
    const t0 = this.now();
    // The wait in the inbox: sent by the fast worker (epoch clock) until processing starts here.
    if (msg.sentAt !== undefined) {
      // Not clamped: a negative reading would mean the two workers' clocks disagree.
      const wait = this.epochNow() - msg.sentAt;
      this.waitN++;
      this.waitSum += wait;
      this.waitLast = wait;
      this.waitMax.push(t0, wait);
    }
    // A live span, closed at each give-way (`yield`) and in `finally`.
    let live = false;
    const beginLive = (): void => {
      if (!live) this.clock.begin('live');
      live = true;
    };
    const endLive = (): void => {
      if (live) this.clock.end();
      live = false;
    };
    beginLive();
    try {
      if (loop && init && this.seedDue) this.placeSeed(loop, msg);
      if (loop && init) {
        this.det?.row(
          'batch',
          this.observed,
          msg.start,
          msg.count,
          msg.version,
          loop.work,
          fnvBytes(msg.frames.subarray(0, msg.count * init.width * init.height)),
          fnvBytes(msg.traces),
          msg.noise ? fnvBytes(msg.noise) : 0,
        );
        if (msg.noise) {
          this.tm('live.setNoise', () => loop.setNoise(msg.noise!));
          for (const v of this.visits)
            v.postMessage({ type: 'noise', session: this.session, noise: msg.noise });
        }
        const px = init.width * init.height;
        const bg = msg.background;
        const nb = bg && msg.count > 0 ? bg.length / msg.count : 0;
        for (let i = 0; i < msg.count; i++) {
          const frame = msg.frames.subarray(i * px, (i + 1) * px);
          const traces = msg.traces.subarray(i * msg.cells, (i + 1) * msg.cells);
          const background = bg?.subarray(i * nb, (i + 1) * nb);
          // The stream index records the frame's held-out decision for look-back
          // (required with it on); without look-back there is none.
          const stream = this.lbOn ? msg.start + i : undefined;
          const t0 = this.dt ? this.now() : 0;
          const ok = loop.observe(frame, msg.version, traces, background, stream);
          if (this.dt) {
            this.dt.add('live.observe', this.now() - t0);
            this.dt.add('live.observe#', 1);
          }
          if (!ok) {
            this.skipped++;
            continue;
          }
          observed++;
          this.observed++;
          this.frame = msg.start + i + 1;
          // An Apply run makes no visits.
          if (this.applyRun) continue;
          if (this.parallel) {
            // The Final settle only (scope `refine`): Discover keeps its timing (it drops batches instead).
            if (this.scope !== 'all' && i + 1 < msg.count && this.busy.some((b) => b)) {
              endLive();
              yield;
              // A visit result failed meanwhile and dropped the loop (its clock was reset).
              if (this.loop !== loop) break;
              beginLive();
            }
            continue;
          }
          const s = this.now();
          const lib = loop.step(init.budget);
          maxStep = Math.max(maxStep, this.now() - s);
          if (lib) this.publish(lib);
        }
        // A repeatable run: what is due by this batch end, waited for and applied in hand-out
        // order (also the rest, once the barrier is off: the target went to Max).
        if (this.bar.size > 0 && !this.bar.aborted) {
          const until = this.barrierOn ? this.batchEnd : Infinity;
          if (!this.bar.ready(until)) {
            endLive();
            const tw = this.now();
            this.barrierWaits++;
            yield this.bar.wait(until);
            this.barrierWaitMs += this.now() - tw;
            // Dropped meanwhile (a failure, a reset or a new run).
            if (this.loop !== loop || this.bar.aborted) return;
            beginLive();
          }
          this.applyDue(loop, until);
        }
        if (this.parallel && !this.applyRun) {
          const s = this.now();
          this.housekeep();
          maxStep = this.now() - s;
          this.dispatch();
        }
        // On factors: the open window's frames no later request reads can go (also once
        // look-back has stopped, so the tap does not keep them).
        if (this.init?.lookbackFactors && this.lbOn && this.run === 1 && this.lbPort) {
          this.lbAt = Math.max(this.lbAt, msg.start + msg.count);
          this.lbPort.postMessage({ type: 'seen', session: this.session, at: this.lbAt });
        }
        if (this.lookbackLive) {
          const tn = this.dt ? this.now() : 0;
          this.sessionFloor(loop, msg.start);
          loop.lookbackNote(msg.start + msg.count, observed);
          this.dt?.add('live.lookbackNote', this.now() - tn);
          const bgs = this.bgSettle.bgs;
          if (bgs) {
            bgs.gov.liveBatch(msg.sentAt ?? this.epochNow(), msg.start + msg.count);
            this.bgSettle.liveFrames(loop, bgs, observed);
          }
          this.tm('live.lookbackRequest', () => this.lookbackRequest());
        }
      }
    } finally {
      endLive();
      this.consumed = Math.max(this.consumed, msg.start + msg.count);
      // The buffer always goes back, or the fast worker's pool would shrink.
      const ta = this.dt ? this.now() : 0;
      this.deps.toFast.postMessage(
        {
          type: 'ack',
          session: msg.session,
          frames: msg.frames,
          start: msg.start,
          count: msg.count,
          observed,
        },
        [msg.frames.buffer as ArrayBuffer],
      );
      this.dt?.add('live.ack', this.now() - ta);
      this.dt?.add('live.batches', 1);
    }
    this.status(this.now() - t0, maxStep);
  }

  /** Trimming decisions and, when due, a library (parallel mode). */
  private housekeep(): void {
    this.clock.span('housekeep', () => {
      const lib = this.tm('housekeep.wasm', () => this.loop?.housekeep());
      if (lib) this.publish(lib);
    });
  }

  /**
   * A tile visit to every idle visit slot in slot order, while any is due (at most `limit`);
   * returns how many were handed out.
   */
  private dispatch(limit = Infinity): number {
    const loop = this.loop;
    if (!loop || this.ending || !(limit > 0)) return 0;
    const settling = this.finalSettle.state !== null;
    return this.clock.span('visit', () => {
      let handed = 0;
      for (let i = 0; i < this.busy.length && handed < limit; i++) {
        if (this.busy[i]) continue;
        const t0 = this.now();
        const bytes = this.tm('visit.take', () => loop.takeJob());
        if (!bytes) break;
        if (this.det) {
          this.slotSeq[i] = ++this.takeSeq;
          this.det.row('take', this.detAt, this.takeSeq, i, fnvBytes(bytes));
        }
        this.busy[i] = true;
        this.jobSettle[i] = settling;
        if (settling && this.dt) this.visitDetail('bytes', bytes.byteLength);
        if (settling && this.dt) this.handOutDetail(loop, bytes.byteLength);
        if (this.barrierOn) this.bar.issue('visit', i, this.batchEnd);
        handed++;
        const tp = this.now();
        this.visits[i % this.visits.length].postMessage(
          { type: 'job', session: this.session, bytes },
          [bytes.buffer as ArrayBuffer],
        );
        this.dt?.add('visit.post', this.now() - tp);
        this.jobOwnerMs += this.now() - t0;
      }
      if (handed > 0) this.busyDetail();
      return handed;
    });
  }

  /**
   * `?debug`: a Final settle visit's `what` (`bytes` handed out, `ms` of its worker), summed in
   * `end.visit.<what>`, and under the window engine also per window (`end.w<k>.<what>`).
   */
  private visitDetail(what: 'bytes' | 'ms', v: number): void {
    const dt = this.dt;
    if (!dt) return;
    dt.add(`end.visit.${what}`, v);
    dt.add(`end.visit.${what}#`, 1);
    const k = this.finalSettle.windowAt();
    if (k !== null) {
      dt.add(`end.w${k}.${what}`, v);
      dt.add(`end.w${k}.${what}#`, 1);
    }
  }

  /**
   * `?debug`: what a Final settle visit carries and what its hand-out left free
   * (`SlowLoop.handOutDiag`). Summed per stretch of the settle in `end.h<k>.<what>` (`k`: the
   * window engine's window, or the frame engine's frames fed over `HAND_OUT_STRETCH`) and per
   * tile in `end.tile<i>.<what>`; `end.free<n>` counts the hand-outs that left `n` tiles free
   * to go out (4: or more). At the first hand-out of each stretch in `HAND_OUT_ZONES`, every
   * tile's zone goes to `end.z<k>.<tile>.<0..3>` (`y0, x0, h, w`). Read by
   * `tools/cala-eval/stage0/settle_handout.py`.
   */
  private handOutDetail(loop: SlowLoopLike, bytes: number): void {
    const dt = this.dt;
    const d = loop.handOutDiag?.();
    const st = this.finalSettle.state;
    if (!dt || !d || d.length === 0 || !st) return;
    const k = this.finalSettle.windowAt() ?? Math.floor(st.fed / HAND_OUT_STRETCH);
    const names = ['zonePx', 'cells', 'supportPx', 'boxSide', 'statPx', 'pmCells', 'clusterBytes'];
    names.forEach((n, i) => dt.add(`end.h${k}.${n}`, d[i + 1]));
    dt.add(`end.h${k}.out`, d[8]);
    dt.add(`end.h${k}.due`, d[9]);
    dt.add(`end.h${k}.free`, d[10]);
    dt.add(`end.h${k}.hullPx`, d[11]);
    dt.add(`end.h${k}.bytes`, bytes);
    dt.add(`end.h${k}.n`, 1);
    dt.add(`end.free${Math.min(d[10], 4)}`, 1);
    dt.add(`end.tile${d[0]}.n`, 1);
    dt.add(`end.tile${d[0]}.bytes`, bytes);
    dt.add(`end.tile${d[0]}.cells`, d[2]);
    if (HAND_OUT_ZONES.includes(k) && !this.zonesLogged.has(k)) {
      this.zonesLogged.add(k);
      const z = loop.tileZones?.() ?? new Float64Array(0);
      for (let i = 0; i < z.length; i++) dt.add(`end.z${k}.${i >> 2}.${i & 3}`, z[i]);
    }
  }

  /** `?debug`: the stretches of `HAND_OUT_ZONES` whose zones were logged in this run. */
  private readonly zonesLogged = new Set<number>();

  /**
   * `?debug`: in the Final settle, the time spent with each number of visit slots busy
   * (`end.busy<n>`, ms), counted up to now and from now with the current number.
   */
  private busyDetail(): void {
    if (!this.dt || !this.finalSettle.state) return;
    const now = this.now();
    if (this.busyAt > 0) this.dt.add(`end.busy${this.busyN}`, now - this.busyAt);
    this.busyAt = now;
    this.busyN = this.busy.filter((b) => b).length;
  }

  // ---- look-back ----

  /** Discover is running (not settling, not a Refine run) and look-back works. */
  private get lookbackLive(): boolean {
    return (
      this.lbOn &&
      this.lbError === undefined &&
      this.run === 1 &&
      !this.final &&
      !this.ending &&
      this.finalSettle.state === null
    );
  }

  /**
   * With no request out, the next one to the look-back worker (returns
   * whether one went out): the frames the look-back scheduler wants now
   * (budget permitting), or a chunk of Background settle when one
   * is owed. The two take turns when both have frames to ask for, so neither
   * starves the other when the look-back worker is the slower side (a
   * recording read at full speed); when it keeps up, both get all they ask.
   */
  private lookbackRequest(): boolean {
    const loop = this.loop;
    if (!loop || !this.lbOn || this.lbError !== undefined || this.factorWait) return false;
    const bgs = this.bgSettle.bgs;
    // The governor's readout (once a second); requests depend on the chunks queued only.
    bgs?.gov.update(this.epochNow(), this.version > 0);
    const pool = this.settlePorts();
    let sent = false;
    if (this.lbPort && this.lbRoom(0)) {
      // With a settle pool, worker 0 is need-driven only.
      if (pool.length > 0 || !bgs) sent = this.needRequest(loop);
      else sent = this.bgSettle.turnRequest(loop, bgs);
    }
    if (bgs)
      for (const i of pool) {
        if (!this.lbRoom(i)) continue;
        if (!this.bgSettle.bgSettleRequest(loop, bgs, i)) break;
        sent = true;
      }
    return sent;
  }

  /**
   * Look-back worker `port` can take a request now: none out on it, or under the barrier fewer
   * than `APPLY_LAG_BATCHES` (one goes out per batch end, and each is applied that many batches
   * later, so the count depends on frames only).
   */
  private lbRoom(port: number): boolean {
    let out = this.lbReqs[port] ? 1 : 0;
    for (const q of this.lbBar.values()) if (q.port === port) out++;
    return out < (this.barrierOn ? APPLY_LAG_BATCHES : 1);
  }

  /**
   * Send a request to look-back worker `port` and start its timeout. `hold`
   * (the Final settle, worker 0): it is prepared ahead and waits for its cue
   * (`solveHeld`); it is not the request out until then.
   */
  private sendRequest(
    port: number,
    kind: LookbackReq['kind'],
    flat: Float64Array,
    items: LookbackItem[],
    skip?: Uint8Array,
    hold = false,
  ): void {
    const id = this.lbNextId++;
    const req: LookbackReq = { id, port, kind, items, ...(skip ? { skip } : {}) };
    // Under the barrier a request may wait behind others, so it names the library to solve with.
    const barrier = !hold && kind !== 'end' && this.barrierOn;
    // Discover's look-back on factors: the frames seen decide each frame's source (`FactorTap`).
    const at = kind === 'need' && this.init?.lookbackFactors === true ? this.lbAt : undefined;
    const pins = barrier ? this.pins : null;
    this.det?.row(
      'req',
      this.detAt,
      id,
      port,
      kind,
      items.length,
      fnvBytes(flat),
      pins?.flat ?? -1,
      pins?.state ?? -1,
    );
    // `flat` is a fresh array (from WASM or built here): transferred as is; `skip` is copied.
    this.clock.span(kind, () =>
      this.lbPorts[port]!.postMessage(
        {
          type: 'request',
          session: this.session,
          id,
          items: flat,
          ...(skip ? { skip: skip.slice() } : {}),
          // The Final settle reads nothing before the main thread's `final` (inputs final).
          // (Not on factors: they hold Discover's own preprocessed frames, see `relayed`.)
          ...(kind === 'end' && !this.factorLive ? { final: true } : {}),
          ...(hold ? { hold: true } : {}),
          ...(at !== undefined ? { at } : {}),
          ...(barrier ? { version: this.version } : {}),
          ...(pins ? { pins: { ...pins } } : {}),
          ...(this.keepNow ? { keepVersion: this.keepNow.version } : {}),
        },
        [flat.buffer as ArrayBuffer],
      ),
    );
    if (hold) this.lbHeld = req;
    else if (barrier) this.awaitBarrier(req);
    else this.awaitAnswer(req);
  }

  /**
   * The Final settle's window engine: factor window `w` to look-back worker `port` with the
   * library published last (a copy; none before the first publish), whose version the slow loop
   * holds until the next window goes out; answered by one `window` (or `error`); waited for as
   * any request out (`awaitAnswer`).
   */
  private sendWindow(port: number, w: SettleWindow): void {
    const loop = this.loop!;
    let library: { version: number; bytes: Uint8Array } | null = null;
    const lib = loop.publishedLibrary();
    if (lib)
      try {
        library = { version: lib.version, bytes: lib.toBytes() };
      } finally {
        lib.free();
      }
    const libVersion = library?.version ?? 0;
    if (!loop.holdLibrary(libVersion))
      throw new Error(`settle: library ${libVersion} is no longer kept for window ${w.start}`);
    const id = this.lbNextId++;
    const req: LookbackReq = { id, port, kind: 'end', items: [], window: w, libVersion };
    this.det?.row('req', this.detAt, id, port, 'window', w.frames, w.start, libVersion, -1);
    const window = { index: w.index, start: w.start, frames: w.frames };
    this.clock.span('end', () =>
      this.lbPorts[port]!.postMessage(
        { type: 'window', session: this.session, id, window, library },
        library ? [library.bytes.buffer as ArrayBuffer] : [],
      ),
    );
    this.awaitAnswer(req);
  }

  /** Determinism log: settle answer `msg` to `req` is taken up (`FinalSettleDriver.settleObserve`). */
  private detAnswer(
    req: LookbackReq,
    msg: Extract<LookbackToSlow, { type: 'frames' | 'window' }>,
  ): void {
    this.det?.row('ans', this.detAt, req.id, req.port, req.kind, msg.version, fnvBytes(msg.traces));
  }

  /** The determinism log's clock: live frames observed, plus the Final settle's frames fed. */
  private get detAt(): number {
    return this.observed + (this.finalSettle.state?.fed ?? 0);
  }

  /**
   * The Final settle is repeatable (`FinalSettleDriver`): a repeatable run whose Discover was
   * paced and kept its apply barrier to its last frame (a run at Max stays as it was).
   */
  private get settleRepeatable(): boolean {
    return (
      this.init?.repeatable === true &&
      this.barrierLostAt === null &&
      this.pace.fps > 0 &&
      this.run === 1
    );
  }

  /** `req` went out under the barrier: held there until due, at most `LOOKBACK.timeoutMs`. */
  private awaitBarrier(req: LookbackReq): void {
    const { port, id } = req;
    this.lbBar.set(id, req);
    this.bar.issue('lookback', port, this.batchEnd, id);
    this.lbSentAt[port] = this.epochNow();
    this.lbBarTimers.set(
      id,
      this.timer(() => {
        if (!this.lbBar.delete(id)) return;
        this.lbBarTimers.delete(id);
        this.bar.cancel('lookback', port, id);
        this.timedOut(req);
      }, LOOKBACK.timeoutMs),
    );
  }

  /**
   * The held request (`sendRequest` with `hold`) becomes the request out:
   * its cue goes out at the point where an unheld request would go out, so
   * it is solved with the same library.
   */
  private solveHeld(): void {
    const req = this.lbHeld!;
    this.lbHeld = null;
    this.clock.span(req.kind, () =>
      this.lbPorts[req.port]!.postMessage({ type: 'solve', session: this.session, id: req.id }),
    );
    this.awaitAnswer(req);
  }

  /** Give up the held request (it is never answered). */
  private dropHeld(): void {
    const req = this.lbHeld;
    if (!req) return;
    this.lbHeld = null;
    this.lbPorts[req.port]?.postMessage({ type: 'drop', session: this.session, id: req.id });
  }

  /** `req` is the request out on its port: wait for its answer, at most `lookbackTimeoutMs`. */
  private awaitAnswer(req: LookbackReq): void {
    const { port, id } = req;
    this.lbReqs[port] = req;
    this.lbSentAt[port] = this.epochNow();
    this.lbTimers[port] = this.timer(() => {
      const failed = this.lbReqs[port];
      if (failed?.id !== id) return;
      this.lbTimers[port] = null;
      this.lbReqs[port] = null;
      this.timedOut(failed);
    }, lookbackTimeoutMs(req));
  }

  /** `failed` got no answer in time (its late answer is ignored). */
  private timedOut(failed: LookbackReq): void {
    const why = `no answer within ${lookbackTimeoutMs(failed) / 1000} s`;
    this.recordDrop('lookback-timeout', failed);
    // The settle's own request only turns the settle off; look-back and the Final settle go on.
    if (failed.kind === 'csettle') this.bgSettle.bgSettleFailed(failed, why);
    else if (failed.kind === 'end' && failed.port > 0)
      this.finalSettle.finalSettlePortFailed(failed, why);
    else this.lookbackFailed(why);
    if (this.finalSettle.state) this.finalSettle.settlePump();
    else if (this.lookbackLive && !this.barrierOn) this.lookbackRequest();
  }

  /**
   * Look-back worker 0 stopped outside any request of `session`'s run (the main thread saw it
   * crash): the request out on it is given up now, with the worker's own message as the cause,
   * instead of at its timeout.
   */
  lookbackWorkerFailed(session: number, message: string): void {
    if (session !== this.session || !this.loop || !this.lbOn || this.lbError !== undefined) return;
    const req = this.lbReqs[0];
    this.lbTimers[0]?.();
    this.lbTimers[0] = null;
    this.lbReqs[0] = null;
    if (req) this.recordDrop('worker-failed', req);
    if (req?.kind === 'csettle') this.bgSettle.bgSettleFailed(req, message);
    // The worker serves need-driven look-back and the Final settle too: all of it is off.
    this.lookbackFailed(message);
    if (this.finalSettle.state) this.finalSettle.settlePump();
  }

  /**
   * A Joint run: the batch from stream frame `start` is in the session that
   * starts at the last session start at or before it (not only at it: the
   * forward pool may have dropped the session's first batches). Look-back
   * moves its floor there (`setLookbackFloor`): it re-reads the
   * current session only.
   */
  private sessionFloor(loop: SlowLoopLike, start: number): void {
    let floor = this.lbFloor;
    for (const b of this.init?.sessionStarts ?? []) if (b <= start && b > floor) floor = b;
    if (floor === this.lbFloor) return;
    this.lbFloor = floor;
    loop.setLookbackFloor(floor);
  }

  /** Need-driven look-back: the frames the scheduler wants now. */
  private needRequest(loop: SlowLoopLike): boolean {
    const took = this.clock.span('need', () => loop.lookbackTake(LOOKBACK.takeMax));
    // Frames before the session's floor never go out, whatever the scheduler hands out.
    const flat = this.lbFloor > 0 ? framesFrom(took, this.lbFloor) : took;
    if (flat.length === 0) return false;
    this.sendRequest(0, 'need', flat, lookbackItems(flat));
    return true;
  }

  /**
   * A look-back or settle request of `failed` was given up (timeout) or answered with an error:
   * the run notes it at the current stream frame, since the work it carried is lost
   * (look-back or one settle worker is off) or moved to another worker. A second failure of the
   * look-back that is already off adds nothing.
   */
  private recordDrop(cause: 'lookback-timeout' | 'worker-failed', failed: LookbackReq): void {
    const own = failed.kind === 'csettle' || (failed.kind === 'end' && failed.port > 0);
    if (!own && this.lbError !== undefined) return;
    this.drops.push({ cause, frame: this.batchEnd });
  }

  /** Look-back is off for the rest of this run; Discover and settling go on. */
  private lookbackFailed(message: string): void {
    if (this.lbError !== undefined) return;
    this.lbError = message;
    console.warn(`cala look-back stopped: ${message}`);
    this.status(0, 0);
  }

  /** An answer from look-back worker `port`: its frames go into the footprint statistics. */
  handleLookback(msg: LookbackToSlow, port = 0): void {
    const loop = this.loop;
    const req = this.lbReqs[port] ?? null;
    if (msg.type !== 'error' && msg.session === this.session && msg.timing) {
      const busy = timingBusyMs(msg.timing);
      this.lbPortBusy[port] = (this.lbPortBusy[port] ?? 0) + busy;
      if (req?.kind === 'end') this.lbPortEndBusy[port] = (this.lbPortEndBusy[port] ?? 0) + busy;
    }
    // A request out under the barrier: held until its batch end (`applyDue`).
    const held = msg.session === this.session ? this.lbBar.get(msg.id) : undefined;
    if (loop && held?.port === port) {
      this.lbBarTimers.get(msg.id)?.();
      this.lbBarTimers.delete(msg.id);
      this.bar.arrive('lookback', port, msg, msg.id);
      return;
    }
    if (msg.session !== this.session || !loop || !req || msg.id !== req.id) {
      // Its time was spent all the same: counted apart (only this session's).
      if (msg.type !== 'error' && msg.session === this.session)
        addLookbackAnswer(this.lbDiscarded, msg.count, msg.timing);
      // An ignored answer still returns its buffer to its worker's pool (which drops a stale session's).
      if (msg.type === 'frames') this.releaseFrames(msg, port);
      return;
    }
    this.lbTimers[port]?.();
    this.lbTimers[port] = null;
    this.lookbackAnswer(msg, port, req, loop);
  }

  /** An answer to `req`, out on `port`: fed to the slow loop, then the next request. */
  private lookbackAnswer(
    msg: LookbackToSlow,
    port: number,
    req: LookbackReq,
    loop: SlowLoopLike,
  ): void {
    if (this.lbReqs[port]?.id === req.id) this.lbReqs[port] = null;
    if (msg.type === 'frames' && msg.framesWithMissing !== undefined)
      this.lbMissing[port] = Math.max(this.lbMissing[port] ?? 0, msg.framesWithMissing);
    // (A repeatable Final settle logs its answers as it takes them up, in request order.)
    if (!(req.kind === 'end' && this.finalSettle.state?.ordered && msg.type !== 'error'))
      this.det?.row(
        'ans',
        this.detAt,
        req.id,
        port,
        req.kind,
        msg.type !== 'error' ? msg.version : -1,
        msg.type !== 'error' ? fnvBytes(msg.traces) : 0,
      );
    if (this.dt && msg.type !== 'error') {
      // Relay timing: request sent -> this handler (round trip), and answer posted -> here (queued).
      const at = this.epochNow();
      const k = `relay.${req.kind}.p${port}`;
      this.dt.add(`${k}.rtt`, at - (this.lbSentAt[port] ?? at));
      if (msg.postedAt !== undefined) this.dt.add(`${k}.queued`, at - msg.postedAt);
      this.dt.add(`${k}#`, 1);
      // The Final settle's wait for final inputs (in practice only its first request waits).
      if (msg.timing?.finalWaitMs !== undefined)
        this.dt.add(`${k}.finalWait`, msg.timing.finalWaitMs);
    }
    if (msg.type === 'frames' && req.kind === 'need') this.countSource(msg);
    if (msg.type !== 'error') {
      addLookbackAnswer(this.lbWork[req.kind], msg.count, msg.timing);
      const busy = msg.timing ? timingBusyMs(msg.timing) : 0;
      if (req.kind === 'csettle') this.bgSettle.bgs?.gov.delivered(msg.count, busy);
      // Taking turns (no settle pool): worker 0 is the settle's worker, so its need-driven
      // time counts towards its busy share too (else a full worker reads as "slow worker").
      else if (port === 0 && this.settlePorts().length === 0)
        this.bgSettle.bgs?.gov.delivered(0, busy);
    }
    // The slow worker's time on this answer goes to the kind's duty.
    this.clock.begin(req.kind === 'end' ? 'end' : req.kind);
    try {
      this.answered(msg, loop, req);
    } finally {
      this.clock.end();
    }
  }

  /** Discover's look-back frames of answer `msg` by source (`LookbackStatus.source`). */
  private countSource(msg: Extract<LookbackToSlow, { type: 'frames' }>): void {
    const s = (this.lbSource ??= { written: 0, open: 0, file: 0 });
    if (msg.from) {
      s.written += msg.from.written;
      s.open += msg.from.open;
    } else s.file += msg.count;
    if (msg.fileReason !== undefined && s.fileReason === undefined) {
      s.fileReason = msg.fileReason;
      console.warn(`cala look-back reads the file from frame ${this.lbAt}: ${msg.fileReason}`);
    }
  }

  /** The rest of `handleLookback`: what the answer feeds, then the next request. */
  private answered(msg: LookbackToSlow, loop: SlowLoopLike, req: LookbackReq): void {
    const settle = req.kind === 'end' ? this.finalSettle.state : null;
    try {
      if (msg.type === 'error') {
        this.recordDrop('worker-failed', req);
        if (req.kind === 'csettle') this.bgSettle.bgSettleFailed(req, msg.message);
        else if (req.kind === 'end' && req.port > 0)
          this.finalSettle.finalSettlePortFailed(req, msg.message);
        else this.lookbackFailed(msg.message);
      } else if (msg.type === 'window') {
        // The window engine's answer (no pooled buffer); one that comes after the settle is dropped.
        if (settle?.win && req.window) this.finalSettle.windowAnswer(loop, settle, msg, req);
      } else if (req.kind === 'csettle' && this.bgSettle.bgs && this.lookbackLive) {
        // (It gives the buffer back itself, at once or after its last piece.)
        this.bgSettle.bgSettleAnswer(loop, this.bgSettle.bgs, msg, req);
        return;
      } else {
        if (settle) {
          if (msg.count !== req.items.length)
            throw new Error(`settle: ${msg.count} frames for a request of ${req.items.length}`);
          settle.served.add(req.port);
          // One answer at a time (its buffer goes back after its last piece).
          this.finalSettle.settleAnswer(loop, settle, { msg, req, next: 0, begun: false });
          return;
        } else if (req.kind === 'need') this.observeLookback(loop, msg, req.items);
        // A settle answer that came when Discover could not use it: counted as dropped.
        if (req.kind === 'csettle' && this.bgSettle.bgs)
          this.bgSettle.bgs.dropped += req.items.length;
        // The buffer goes back to the look-back worker's pool (never detached here).
        this.releaseFrames(msg, req.port);
      }
    } catch (err) {
      this.fail(err);
      return;
    }
    if (this.finalSettle.state) this.finalSettle.settlePump();
    // (A repeatable run asks at its batch ends only.)
    else if (this.lookbackLive && !this.barrierOn) this.lookbackRequest();
  }

  private observeLookback(
    loop: SlowLoopLike,
    msg: Extract<LookbackToSlow, { type: 'frames' }>,
    items: LookbackItem[],
  ): void {
    const init = this.init;
    // Version 0: the worker had no library yet, nothing was solved.
    if (!init || msg.version === 0) return;
    if (msg.count !== items.length)
      throw new Error(`look-back: ${msg.count} frames for a request of ${items.length}`);
    const px = init.width * init.height;
    const bg = msg.background;
    const nb = bg && msg.count > 0 ? bg.length / msg.count : 0;
    const tl = this.dt ? this.now() : 0;
    for (let i = 0; i < msg.count; i++) {
      loop.observeLookback(
        msg.frames.subarray(i * px, (i + 1) * px),
        msg.version,
        msg.traces.subarray(i * msg.cells, (i + 1) * msg.cells),
        bg?.subarray(i * nb, (i + 1) * nb),
        items[i].frame,
        items[i].ids,
      );
    }
    this.dt?.add('need.observe', this.now() - tl);
    this.dt?.add('need.observe#', msg.count);
  }

  /** An answer's frame buffer, back to the pool of the look-back worker it came from. */
  private releaseFrames(msg: Extract<LookbackToSlow, { type: 'frames' }>, port: number): void {
    this.lbPorts[port]?.postMessage({ type: 'release', session: msg.session, frames: msg.frames }, [
      msg.frames.buffer as ArrayBuffer,
    ]);
  }

  /**
   * Every request out stops being waited for (their late answers are
   * ignored and their buffers go back); a settle request's frames count as
   * dropped, so re-read = fitted + held out + dropped. A held request is dropped.
   */
  private cancelRequests(): void {
    this.dropHeld();
    this.dropBarrierRequests();
    for (let i = 0; i < this.lbReqs.length; i++) {
      const req = this.lbReqs[i];
      if (!req) continue;
      if (req.kind === 'csettle' && this.bgSettle.bgs)
        this.bgSettle.bgs.dropped += req.items.length;
      this.lbReqs[i] = null;
      this.lbTimers[i]?.();
      this.lbTimers[i] = null;
    }
  }

  /**
   * The look-back requests out under the barrier stop being waited for (as `cancelRequests`):
   * answers held give their buffers back, late ones are ignored on arrival.
   */
  private dropBarrierRequests(): void {
    for (const it of this.bar.removeKind('lookback')) {
      const m = it.result;
      if (m && m.type === 'frames') this.releaseFrames(m, it.key);
    }
    for (const req of this.lbBar.values())
      if (req.kind === 'csettle' && this.bgSettle.bgs)
        this.bgSettle.bgs.dropped += req.items.length;
    for (const cancel of this.lbBarTimers.values()) cancel();
    this.lbBar.clear();
    this.lbBarTimers.clear();
  }

  /** The user's "Stop settling": publish the final library at once, with what was refined. */
  stopSettling(session: number): void {
    if (session !== this.session) return;
    if (this.factorWait) {
      const view = this.waitView();
      this.factorWait = null;
      this.askTimer?.();
      this.askTimer = null;
      this.settleStatus = { ...view, waiting: false, stopped: true, done: true };
      this.ending = true;
      if (!this.busy.some((b) => b)) this.finish();
      return;
    }
    const d = this.finalSettle.state;
    if (!d) return;
    d.stop = true;
    // A request out is not waited for (its late answer is ignored).
    this.cancelRequests();
    this.finalSettle.settlePump();
  }

  /**
   * Discover's last frame is in. With visit workers, its visits are drained first (`drainRound`):
   * the end waits for the slow loop's work on the frames it observed, never for a timer, so a
   * recording shorter than the visit workers' first answers still gets its visits.
   */
  private end(): void {
    const loop = this.loop;
    if (
      !loop ||
      this.final ||
      this.ending ||
      this.draining ||
      this.finalSettle.state ||
      this.factorWait
    )
      return;
    this.det?.row('end', this.observed);
    if (this.parallel && !this.applyRun) {
      this.draining = true;
      // Look-back answers would otherwise land between the drain's visits wherever the machine
      // puts them; every branch of the end drops them anyway.
      this.cancelRequests();
      this.bgSettle.bgSettleStop();
      if (this.drainRound()) return;
    }
    this.endDiscover();
  }

  /**
   * One round of Discover's end drain. With visits out, it waits for them (`drainArrived`).
   * With none out, in Discover's own scope with the visit cap on, it hands out the visits that
   * are due and allowed: the cap bounds them by the credit Discover's frames banked, so the drain
   * ends. With the cap off or the cell set frozen it hands out nothing. True while visits are out.
   */
  private drainRound(): boolean {
    const loop = this.loop;
    if (!loop) return false;
    if (this.busy.some((b) => b)) return true;
    if (this.scope === 'all' && visitRateCounters(loop.visitRateStats()).rate > 0) {
      if (this.dispatch() > 0) return true;
    }
    this.draining = false;
    return false;
  }

  /**
   * A visit result during the drain: held until every visit out is back, then the round is
   * applied in slot order (an order that does not depend on when the results arrived) and the
   * next round goes out; once none does, Discover ends.
   */
  private drainArrived(i: number, msg: Extract<VisitToOwner, { type: 'result' }>): void {
    this.drainResults[i] = msg;
    this.busy[i] = false;
    if (this.busy.some((b) => b)) return;
    const round = this.drainResults;
    this.drainResults = [];
    round.forEach((m, k) => {
      if (m) this.applyVisit(k, m);
    });
    this.housekeep();
    if (!this.drainRound()) this.endDiscover();
  }

  /** Discover's end once its visits are drained: settle, wait for factors, or publish. */
  private endDiscover(): void {
    const early = this.drainFactors;
    this.drainFactors = null;
    this.endBranch();
    if (early && this.factorWait) this.factors(early);
  }

  /** Discover's end after the drain: the Final settle, the wait for factors, or the final library. */
  private endBranch(): void {
    // A stream on factors waits for them, then settles on them (`factors`). With look-back,
    // Discover's requests still out are dropped (they would mix with the settle's).
    if (this.factorOn && this.run === 1) {
      if (this.lbOn) {
        this.cancelRequests();
        this.bgSettle.bgSettleStop();
      }
      this.factorWait = { since: this.now() };
      this.status(0, 0);
      return;
    }
    // A look-back Discover settles first (`settlePump`).
    if (this.lbOn && this.run === 1) {
      if (this.factorFile && this.lbError === undefined) {
        // Discover's requests still out would mix sources: drop them; nothing is asked while waiting.
        this.cancelRequests();
        this.bgSettle.bgSettleStop();
        this.factorWait = { since: this.now(), file: true };
        const session = this.session;
        this.askTimer = this.timer(() => {
          this.askTimer = null;
          this.factors({ type: 'factors', session, ready: false, reason: FACTOR_NO_ANSWER });
        }, FACTOR_ASK_MS);
        this.status(0, 0);
        return;
      }
      this.clock.span('end', () => this.finalSettle.startFinalSettle());
      return;
    }
    // No visit is out here (the drain applied them); `ending` stops any further hand-out.
    this.ending = true;
    if (!this.busy.some((b) => b)) this.finish();
  }

  /** The main thread on the stream's factors: settle on them, or end with Discover's library. */
  factors(msg: SlowFactors): void {
    if (msg.session === this.session && this.draining) {
      this.drainFactors = msg;
      return;
    }
    if (msg.session !== this.session || !this.factorWait || !this.loop) return;
    const wait = this.factorWait;
    this.factorWait = null;
    // `?debug`: Discover's end to the factors' answer (the compressor's last windows), ms.
    if (this.dt) {
      this.dt.add('end.factorWait', this.now() - wait.since);
      this.dt.add('end.factorWait#', 1);
    }
    this.askTimer?.();
    this.askTimer = null;
    try {
      // A recording's factors, or a stream's with look-back: worker 0 (and the pool) swap to them.
      if (msg.ready && msg.source && (wait.file || this.lbOn)) {
        // A stream's Discover look-back error stays Discover's (shown, not in force): the
        // Final settle reads the factors through a server of its own.
        if (!wait.file && this.lbError !== undefined) {
          this.lbDiscoverError = this.lbError;
          this.lbError = undefined;
        }
        this.factorWindows = msg.source.windows;
        // Over each worker's request port, so every settle request below reads the factors:
        // worker 0 and every pool worker in this run (one that joins later is switched as it joins).
        this.factorSource = msg.source;
        this.factorLive = true;
        for (let i = 0; i < this.lbPorts.length; i++) {
          if (i > 0 && !this.lbRun[i]) continue;
          this.sendFactors(i);
          if (this.lbFactors[i]) this.sendLibrary(i);
        }
        this.clock.span('end', () =>
          this.finalSettle.startFinalSettle(Math.min(this.streamFrames, msg.frames)),
        );
        return;
      }
      if (wait.file) {
        this.fileReason = msg.ready ? 'No factor source was given.' : msg.reason;
        this.clock.span('end', () => this.finalSettle.startFinalSettle());
        return;
      }
      if (!msg.ready) {
        this.settleStatus = {
          ...this.waitView(),
          waiting: false,
          done: true,
          error: msg.reason,
        };
        this.ending = true;
        if (!this.busy.some((b) => b)) this.finish();
        return;
      }
      this.factorLive = true;
      this.factorWindows = msg.source?.windows ?? null;
      // A stream without look-back: the worker began this run just now, with no library yet.
      this.sendLibrary(0);
      this.clock.span('end', () =>
        this.finalSettle.startFinalSettle(Math.min(this.streamFrames, msg.frames)),
      );
    } catch (err) {
      this.fail(err);
    }
  }

  /** The newest published library to look-back worker `port` (a copy). */
  private sendLibrary(port: number): void {
    const lib = this.loop?.publishedLibrary();
    if (!lib) return;
    try {
      const bytes = lib.toBytes();
      this.lbPorts[port]?.postMessage(
        { type: 'library', session: this.session, version: lib.version, bytes },
        [bytes.buffer as ArrayBuffer],
      );
    } finally {
      lib.free();
    }
  }

  private waitView(): SettleStatus {
    return waitView(this.streamFrames, this.factorWait?.file === true);
  }

  private finish(): void {
    const loop = this.loop;
    if (!loop || this.final) return;
    this.final = true;
    // An Apply run's cells never changed: its last library is rebuilt against the newest noise map.
    if (this.applyRun) loop.touch();
    this.clock.span('publish', () => this.publish(loop.finalize()));
    this.det?.row('final', this.detAt);
    this.status(0, 0);
  }

  private publish(lib: PublishedLibrary): void {
    this.clock.begin('publish');
    try {
      const version = lib.version;
      if (version !== this.version) {
        this.version = version;
        const tb = this.dt ? this.now() : 0;
        const bytes = lib.toBytes();
        this.dt?.add('publish.toBytes', this.now() - tb);
        this.det?.row('pub', this.detAt, version, fnvBytes(bytes));
        this.dt?.add('publish.libraries', 1);
        // The main thread keeps the newest library's bytes for Extract.
        const mainBytes = bytes.slice();
        // Each look-back worker solves with the newest library (same port as its requests,
        // so it always has the version a request was taken with); a copy each.
        // (Pool workers only once in this run's pool: a worker this run never started has no use for it.)
        if (this.lbServes && !this.lbError) {
          const before = this.settlePorts().length;
          this.lbPorts.forEach((port, i) => {
            if (!port || this.lbPortOff[i] || (i > 0 && !this.lbRun[i])) return;
            const lbBytes = bytes.slice();
            port.postMessage({ type: 'library', session: this.session, version, bytes: lbBytes }, [
              lbBytes.buffer as ArrayBuffer,
            ]);
            if (i > 0) this.lbLib[i] = true;
          });
          const after = this.settlePorts().length;
          if (after !== before) this.bgSettle.bgs?.gov.setWorkers(after);
        }
        // A repeatable run: stamped with the batch it was published at (the fast loop adopts it a
        // fixed number of frames later).
        this.deps.toFast.postMessage(
          {
            type: 'library',
            session: this.session,
            version,
            bytes,
            ...(this.barrierOn ? { frame: this.batchEnd } : {}),
          },
          [bytes.buffer as ArrayBuffer],
        );
        const init = this.init!;
        const library: LibraryView = {
          version,
          frame: this.frame,
          width: init.width,
          height: init.height,
          ids: lib.ids(),
          centers: lib.centers(),
          radii: lib.radii(),
          starts: lib.supportStarts(),
          pixels: lib.supportPixels(),
          values: lib.footprintValues(),
          skirt: {
            starts: lib.skirtStarts(),
            blocks: lib.skirtBlocks(),
            values: lib.skirtValues(),
            blockPx: lib.blockPx,
          },
        };
        this.deps.toMain.postMessage(
          { type: 'library', session: this.session, library, bytes: mainBytes },
          libraryViewTransferables(library, mainBytes),
        );
      }
    } finally {
      lib.free();
      this.clock.end();
    }
  }

  private settleView(d: Settle, done: boolean): SettleStatus {
    return settleView(d, done, {
      parallel: this.parallel,
      factorLive: this.factorLive,
      fileReason: this.fileReason,
    });
  }

  private lookbackStatus(loop: SlowLoopLike): LookbackStatus {
    const s = loop.lookbackStats();
    return lookbackStatus(s, {
      settling: this.finalSettle.state !== null || this.factorWait !== null,
      settle: this.finalSettle.state
        ? this.settleView(this.finalSettle.state, false)
        : this.factorWait
          ? this.waitView()
          : this.settleStatus,
      csettle: this.bgSettle.bgs ? this.bgSettleStatus(loop, this.bgSettle.bgs) : undefined,
      error: this.lbError ?? this.lbDiscoverError,
      ...(this.lbSource ? { source: this.lbSource } : {}),
    });
  }

  private bgSettleStatus(loop: SlowLoopLike, bgs: BgSettle): BgSettleStatus {
    return bgSettleStatus(loop.settleStats(), bgs, this.settlePorts().length);
  }

  /** The work accounting so far (`SlowStatus.accounting`): the clock's buckets, the visit workers' sums, the look-back answers. */
  private workStatus(): WorkStatus {
    return workStatus({
      t: this.now(),
      workT0: this.workT0,
      clock: this.clock,
      waitN: this.waitN,
      waitSum: this.waitSum,
      waitLast: this.waitLast,
      waitMax: this.waitMax,
      visitBusy: this.visitBusy,
      settleVisitBusy: this.settleVisitBusy,
      lbWork: this.lbWork,
      lbDiscarded: this.lbDiscarded,
      lbPorts: this.lbPorts,
      lbPortBusy: this.lbPortBusy,
      lbPortEndBusy: this.lbPortEndBusy,
      settleWorkers: this.settlePorts().length,
      observed: this.observed,
      dt: this.dt,
      loop: this.loop,
    });
  }

  private status(batchMs: number, maxStepMs: number): void {
    this.clock.begin('publish');
    try {
      this.tm('status', () => this.statusInner(batchMs, maxStepMs));
      this.flushDetlog();
    } finally {
      this.clock.end();
    }
  }

  private statusInner(batchMs: number, maxStepMs: number): void {
    const loop = this.loop;
    if (!loop) return;
    const status: SlowStatus = {
      frame: this.frame,
      consumed: this.consumed,
      observed: this.observed,
      skipped: this.skipped,
      cells: loop.cellCount,
      version: this.version,
      counters: counters(loop.stats()),
      reservoirBytes: loop.reservoirBytes,
      framesPerTile: loop.framesPerTile,
      reservoirWarning: loop.reservoirWarning,
      batchMs,
      maxStepMs,
      visitWorkers: this.visits.length,
      jobs: this.jobs,
      jobsInFlight: this.busy.filter((b) => b).length,
      visitMs: this.visitMsN > 0 ? this.visitMsSum / this.visitMsN : this.visitMs,
      jobOwnerMs: this.jobOwnerMs,
      work: loop.work,
      final: this.final,
      run: this.run,
      editScope: this.scope,
      ...(this.lbOn || this.factorOn ? { lookback: this.lookbackStatus(loop) } : {}),
      visitRate: visitRateCounters(loop.visitRateStats(), loop.visitSchedule()),
      drops: [...this.drops],
      keep: {
        cellsDropped: loop.cellsDroppedByCrop,
        sessionDrops: this.keepSessionDrops.map((d) => ({ ...d })),
        lookbackFramesWithMissing: this.lbMissing.reduce((a, b) => a + (b ?? 0), 0),
      },
      ...(this.init?.repeatable
        ? {
            repeatable: {
              barrierWaits: this.barrierWaits,
              barrierWaitMs: this.barrierWaitMs,
              lateLibraries: this.lateLibraries,
              lostAt: this.barrierLostAt,
            },
          }
        : {}),
    };
    // Last, so the snapshot includes the time spent building this status.
    status.accounting = this.workStatus();
    this.visitMs = status.visitMs;
    this.visitMsSum = 0;
    this.visitMsN = 0;
    const t = this.now();
    const transfer: Transferable[] = [];
    if (this.final || t - this.statusAt >= CELL_STATUS_EVERY_MS) {
      this.statusAt = t;
      const view = cellStatusView(loop.cellStatus());
      status.cellStatus = view;
      transfer.push(view.ids.buffer as ArrayBuffer, view.established.buffer as ArrayBuffer);
    }
    // With a run's final library: the cells' split-half noise (the Refine readout).
    if (this.final) {
      const noise = loop.footprintNoise();
      status.footprintNoise = noise;
      transfer.push(noise.buffer as ArrayBuffer);
    }
    // A checkpoint's "still moving" hint goes out once, with the next status.
    if (this.stillMoving) {
      status.stillMoving = this.stillMoving;
      transfer.push(this.stillMoving.buffer as ArrayBuffer);
      this.stillMoving = null;
    }
    this.deps.toMain.postMessage({ type: 'status', session: this.session, status }, transfer);
  }

  private drop(): void {
    this.loop?.free();
    this.loop = null;
    this.init = null;
    this.frame = 0;
    this.consumed = 0;
    this.streamFrames = 0;
    this.observed = 0;
    this.skipped = 0;
    this.version = 0;
    this.final = false;
    this.ending = false;
    this.draining = false;
    this.drainResults = [];
    this.drainFactors = null;
    this.run = 0;
    this.scope = 'all';
    this.statusAt = -Infinity;
    this.busy = this.visits.map(() => false);
    this.jobs = 0;
    this.visitMsSum = 0;
    this.visitMsN = 0;
    this.visitMs = 0;
    this.jobOwnerMs = 0;
    this.clock.reset();
    this.dt?.reset();
    this.workT0 = this.now();
    this.visitBusy = this.visits.map(() => 0);
    this.jobSettle = this.visits.map(() => false);
    this.settleVisitBusy = this.visits.map(() => 0);
    this.lbWork = emptyWorkByKind();
    this.lbDiscarded = emptyLookbackWork();
    this.waitN = 0;
    this.waitSum = 0;
    this.waitLast = 0;
    this.waitMax.clear();
    for (const cancel of this.lbTimers) cancel?.();
    this.lbTimers = [];
    this.lbOn = false;
    this.lbAt = 0;
    this.lbSource = null;
    this.factorOn = false;
    this.factorWait = null;
    this.factorLive = false;
    this.factorSource = null;
    this.factorWindows = null;
    this.lbFactors = [];
    this.factorFile = false;
    this.fileReason = undefined;
    this.askTimer?.();
    this.askTimer = null;
    this.lbReqs = [];
    for (const cancel of this.lbBarTimers.values()) cancel();
    this.lbBar.clear();
    this.lbBarTimers.clear();
    // (The look-back worker's run is reset too, which lets a held request go.)
    this.lbHeld = null;
    this.lbPortOff = [];
    this.lbPortBusy = [];
    this.lbPortEndBusy = [];
    this.lbRun = [];
    this.lbLib = [];
    this.bgSettle.bgArm = null;
    this.lbFloor = 0;
    this.lbError = undefined;
    this.lbDiscoverError = undefined;
    this.finalSettle.state = null;
    // (An answer in pieces: its buffer belongs to a session the look-back worker drops too.)
    this.bgSettle.bgs = null;
    this.settleStatus = undefined;
    this.stillMoving = null;
    // A batch waiting at the barrier goes on (and sees the loop gone).
    this.bar.abort();
    this.bar = new ApplyBarrier();
    this.batchEnd = 0;
    this.barrierWaits = 0;
    this.barrierWaitMs = 0;
    this.lateLibraries = 0;
    this.barrierLostAt = null;
    this.drops = [];
  }
}

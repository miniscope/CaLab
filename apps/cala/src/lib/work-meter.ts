/**
 * Who is doing what: busy and idle accounting for the cala workers (the
 * slow worker, the visit workers, the look-back worker, the fast loop), with
 * no effect on any decision. The workers report cumulative milliseconds
 * with every slow status (about once per batch; the messages already flow,
 * `SlowStatus.accounting`); the main thread turns two snapshots about a second
 * apart into shares
 * (`workRates`), shows them in the `?debug` readout and keeps them in the run
 * history. See `work_slider_design.md`, section 6.
 *
 * Everything here is pure (clocks are passed in), so it is unit-tested.
 */

import { GOVERNOR_LIMIT_TEXT, type GovernorStatus } from './settle-governor.ts';
import type { SideShares } from './side-busy.ts';

/** What the slow worker spends its time on (`SlowRunner`); whatever is left of the wall time is idle. */
export const SLOW_DUTIES = [
  'live',
  'visit',
  'housekeep',
  'need',
  'csettle',
  'end',
  'publish',
  'setup',
] as const;
export type SlowDuty = (typeof SLOW_DUTIES)[number];

/** The kinds of look-back request (`SlowRunner`): need-driven, settle during Discover, the Final settle. */
export const LOOKBACK_KINDS = ['need', 'csettle', 'end'] as const;
export type LookbackKind = (typeof LOOKBACK_KINDS)[number];

/**
 * Exclusive busy time by duty. `begin` and `end` nest: time inside an inner
 * span goes to the inner duty only, so the buckets never overlap and their
 * sum never exceeds the wall time. Time outside every span is idle (the
 * reader's wall minus the sum).
 */
export class DutyClock<K extends string> {
  private readonly totals: Record<string, number> = {};
  private readonly taggedTotals: Record<string, number> = {};
  private stack: K[] = [];
  private mark: number;

  /**
   * `tagged`: read at each charge; while it is true, the time charged is also summed apart
   * (`snapshotTagged`). A charge covers the time since the previous one, so a span that
   * straddles a change of `tagged` goes wholly to the side it ends on.
   */
  constructor(
    private readonly duties: readonly K[],
    private readonly now: () => number,
    private readonly tagged?: () => boolean,
  ) {
    for (const d of duties) {
      this.totals[d] = 0;
      this.taggedTotals[d] = 0;
    }
    this.mark = now();
  }

  private charge(): void {
    const t = this.now();
    const top = this.stack[this.stack.length - 1];
    if (top !== undefined) {
      this.totals[top] += t - this.mark;
      if (this.tagged?.()) this.taggedTotals[top] += t - this.mark;
    }
    this.mark = t;
  }

  /** Time from now goes to `duty` until the matching `end`. */
  begin(duty: K): void {
    this.charge();
    this.stack.push(duty);
  }

  end(): void {
    this.charge();
    this.stack.pop();
  }

  /** Run `fn` as a span of `duty` (ended even if it throws). */
  span<T>(duty: K, fn: () => T): T {
    this.begin(duty);
    try {
      return fn();
    } finally {
      this.end();
    }
  }

  /** Cumulative ms by duty up to now (a span still open is charged up to now). */
  snapshot(): Record<K, number> {
    this.charge();
    return { ...this.totals } as Record<K, number>;
  }

  /** The part of `snapshot()` charged while `tagged` was true, by duty. */
  snapshotTagged(): Record<K, number> {
    this.charge();
    return { ...this.taggedTotals } as Record<K, number>;
  }

  /** A new run: zero everything, no open span. */
  reset(): void {
    for (const d of this.duties) {
      this.totals[d] = 0;
      this.taggedTotals[d] = 0;
    }
    this.stack = [];
    this.mark = this.now();
  }
}

/**
 * Measurement only (`?debug`; the stage-0 attribution): named sums of ms
 * and counts, overlapping freely (unlike `DutyClock`'s exclusive buckets).
 * Reported raw in `WorkStatus.detail`; nothing reads them back.
 */
export class DetailTimer {
  readonly sums: Record<string, number> = {};

  constructor(private readonly now: () => number) {}

  add(key: string, v: number): void {
    this.sums[key] = (this.sums[key] ?? 0) + v;
  }

  /** Run `fn`, adding its wall time to `key` (and 1 to `key#`). */
  time<T>(key: string, fn: () => T): T {
    const t0 = this.now();
    try {
      return fn();
    } finally {
      this.add(key, this.now() - t0);
      this.add(`${key}#`, 1);
    }
  }

  reset(): void {
    for (const k of Object.keys(this.sums)) delete this.sums[k];
  }
}

/** The largest value pushed within the last `windowMs`. */
export class WindowMax {
  private samples: { t: number; v: number }[] = [];

  constructor(private readonly windowMs = 1000) {}

  push(t: number, v: number): void {
    this.samples.push({ t, v });
    this.prune(t);
  }

  /** The window's largest value at time `t` (0 when empty; negative values are kept, not clamped). */
  max(t: number): number {
    this.prune(t);
    if (this.samples.length === 0) return 0;
    let m = Number.NEGATIVE_INFINITY;
    for (const s of this.samples) if (s.v > m) m = s.v;
    return m;
  }

  private prune(t: number): void {
    let k = 0;
    while (k < this.samples.length && t - this.samples[k].t > this.windowMs) k++;
    if (k > 0) this.samples.splice(0, k);
  }

  clear(): void {
    this.samples = [];
  }
}

/** Look-back answers of one kind, cumulative: what the look-back worker spent, as it reports it. */
export interface LookbackWork {
  answers: number;
  frames: number;
  /** Time in the worker reading raw frames, preprocessing them, and solving them, ms. */
  readMs: number;
  preprocessMs: number;
  solveMs: number;
  /** Time in `serve` that is none of those (a new library's decode, buffers), ms. */
  otherMs: number;
  /** Time the worker waited for the main thread's rows or the back half's state (not busy), ms. */
  waitMs: number;
}

export function emptyLookbackWork(): LookbackWork {
  return { answers: 0, frames: 0, readMs: 0, preprocessMs: 0, solveMs: 0, otherMs: 0, waitMs: 0 };
}

/** What a look-back worker timed for one answer (`LookbackToSlow` `frames`). */
export interface LookbackTiming {
  readMs: number;
  preprocessMs: number;
  solveMs: number;
  /** The rest of the worker's `serve` call: its total, less the waits and the three above. */
  otherMs: number;
  waitMs: number;
  /** The Final settle: the wait for the main thread's `final` (inputs final) before reading, ms. Not busy; not in `waitMs`. */
  finalWaitMs?: number;
}

/** Add one answer's timing to a kind's totals. */
export function addLookbackAnswer(into: LookbackWork, frames: number, t?: LookbackTiming): void {
  into.answers++;
  into.frames += frames;
  if (!t) return;
  into.readMs += t.readMs;
  into.preprocessMs += t.preprocessMs;
  into.solveMs += t.solveMs;
  into.otherMs += t.otherMs;
  into.waitMs += t.waitMs;
}

/** The slow worker's batch wait: how long each live batch sat in its inbox. */
export interface BatchWait {
  batches: number;
  sumMs: number;
  lastMs: number;
  /** The longest wait in the last second, ms. */
  max1sMs: number;
}

/** The work accounting the slow worker reports (cumulative since its run began; `SlowStatus.accounting`). */
export interface WorkStatus {
  /** The slow worker's wall time since the run began, ms. */
  wallMs: number;
  /** Busy ms by duty (exclusive, so their sum is at most `wallMs`). */
  busyMs: Record<SlowDuty, number>;
  batchWait: BatchWait;
  /** Visit workers: the sum of the `ms` of each one's visits, per worker. */
  visitBusyMs: number[];
  /** The part of `visitBusyMs` spent on visits handed out in the Final settle, per worker; absent from older builds. */
  settleVisitBusyMs?: number[];
  /** The part of `busyMs` charged while the Final settle ran, by duty; absent from older builds. */
  settleBusyMs?: Record<SlowDuty, number>;
  /** Look-back answers by kind, as the look-back worker timed them (all zero without look-back). */
  lookback: Record<LookbackKind, LookbackWork>;
  /** Look-back answers that arrived for a request no longer waited for (their worker time still counts as busy). */
  discarded: LookbackWork;
  /**
   * Per look-back worker (0: need-driven and the Final settle; 1..S: the
   * settle pool): busy ms of its answers, discarded ones included. Absent
   * from older builds.
   */
  lookbackWorkerBusyMs?: number[];
  /**
   * The part of `lookbackWorkerBusyMs` spent on Final-settle (`end`) answers, per look-back
   * worker (the settle pool serves the Final settle on factors too). Absent from older builds.
   */
  lookbackWorkerEndBusyMs?: number[];
  /** Settle pool workers still serving (a failed one is left out); absent from older builds. */
  settleWorkers?: number;
  /** Live frames the slow loop has observed since the run began (the speed floor's per-frame divisor); absent from older builds. */
  observedFrames?: number;
  /**
   * Measurement only (`?debug`): finer cumulative sums (`DetailTimer`; ms,
   * and counts under `key#`) and the WASM stage timers (`SlowLoop.stageTiming`,
   * all zero unless the module was built with the `timing` feature).
   */
  detail?: Record<string, number>;
  stage?: number[];
}

export function emptyWork(workers = 0): WorkStatus {
  return {
    wallMs: 0,
    busyMs: { live: 0, visit: 0, housekeep: 0, need: 0, csettle: 0, end: 0, publish: 0, setup: 0 },
    batchWait: { batches: 0, sumMs: 0, lastMs: 0, max1sMs: 0 },
    visitBusyMs: new Array<number>(workers).fill(0),
    lookback: {
      need: emptyLookbackWork(),
      csettle: emptyLookbackWork(),
      end: emptyLookbackWork(),
    },
    discarded: emptyLookbackWork(),
  };
}

/** Shares of wall time (0..1) between two snapshots, and rates. */
export interface WorkRates {
  /** Wall time the two snapshots span, ms. */
  spanMs: number;
  /** The slow worker: share of wall time by duty, and idle (what no duty claims). */
  slow: Record<SlowDuty, number> & { idle: number };
  /** Each visit worker's busy share. */
  visit: number[];
  /**
   * The Final settle's part of the shares above: the slow worker's by duty (part of `slow`),
   * and each visit worker's on the visits handed out in the Final settle (part of `visit[i]`).
   */
  settle: { slow: Record<SlowDuty, number>; visit: number[] };
  lookback: {
    /**
     * Busy share of the look-back workers (their `serve` time less waits for
     * Discover's rows), all kinds, summed over the workers (up to their count).
     */
    busy: number;
    /** Per look-back worker (0: need-driven and the Final settle; 1..S: the settle pool), its busy share. */
    workers: number[];
    /** Per look-back worker, the part of `workers[i]` on Final-settle (`end`) answers. */
    workersEnd: number[];
    /**
     * Look-back workers able to be busy now (need-driven one plus the live
     * settle pool; a failed pool worker no longer counts). Set by `WorkRater`.
     */
    capacity?: number;
    /** By kind: busy share, frames per second of wall time, and ms per answer split. */
    kinds: Record<
      LookbackKind,
      {
        busy: number;
        framesPerS: number;
        answers: number;
        msPerAnswer: { read: number; preprocess: number; solve: number };
      }
    >;
  };
  batchWait: { meanMs: number; lastMs: number; max1sMs: number };
  /**
   * The fast loop's pipeline stages (A read and prepare, B motion, C traces): each one's busy share
   * of wall time over the same window. Set by the caller from a `StageBusyMeter`; absent until the
   * meter has a window, and on a run without a pipelined fast loop.
   */
  fast?: { stages: number[] };
  /**
   * The compress pool's and the review worker's busy shares over the same window (`SideBusyMeter`).
   * Set by the caller; absent when neither runs. Not part of `workByKind`: the History and time
   * strip keep Discover's kinds only, the worker squares add them (`squareWork`).
   */
  side?: SideShares;
}

const lbBusy = (w: LookbackWork) => w.readMs + w.preprocessMs + w.solveMs + w.otherMs;

/**
 * Shares between two snapshots of the same run (`prev` before `cur`). A
 * snapshot that went backwards (a new run) gives `null`.
 */
export function workRates(prev: WorkStatus, cur: WorkStatus): WorkRates | null {
  const span = cur.wallMs - prev.wallMs;
  if (!(span > 0)) return null;
  const share = (a: number, b: number) => Math.max(0, (b - a) / span);
  const slow = {} as WorkRates['slow'];
  let sum = 0;
  for (const d of SLOW_DUTIES) {
    slow[d] = share(prev.busyMs[d], cur.busyMs[d]);
    sum += slow[d];
  }
  slow.idle = Math.max(0, 1 - sum);
  const visit = cur.visitBusyMs.map((v, i) => share(prev.visitBusyMs[i] ?? 0, v));
  const settleSlow = {} as Record<SlowDuty, number>;
  for (const d of SLOW_DUTIES)
    settleSlow[d] = Math.min(
      slow[d],
      share(prev.settleBusyMs?.[d] ?? 0, cur.settleBusyMs?.[d] ?? 0),
    );
  const settle = {
    slow: settleSlow,
    visit: cur.visitBusyMs.map((_, i) =>
      share(prev.settleVisitBusyMs?.[i] ?? 0, cur.settleVisitBusyMs?.[i] ?? 0),
    ),
  };
  const kinds = {} as WorkRates['lookback']['kinds'];
  let busy = 0;
  for (const k of LOOKBACK_KINDS) {
    const a = prev.lookback[k];
    const b = cur.lookback[k];
    const answers = b.answers - a.answers;
    const per = (x: number, y: number) => (answers > 0 ? (y - x) / answers : 0);
    kinds[k] = {
      busy: share(lbBusy(a), lbBusy(b)),
      framesPerS: ((b.frames - a.frames) * 1000) / span,
      answers,
      msPerAnswer: {
        read: per(a.readMs, b.readMs),
        preprocess: per(a.preprocessMs, b.preprocessMs),
        solve: per(a.solveMs, b.solveMs),
      },
    };
    busy += kinds[k].busy;
  }
  busy += share(lbBusy(prev.discarded), lbBusy(cur.discarded));
  const workers = (cur.lookbackWorkerBusyMs ?? []).map((v, i) =>
    share(prev.lookbackWorkerBusyMs?.[i] ?? 0, v),
  );
  const workersEnd = workers.map((_, i) =>
    share(prev.lookbackWorkerEndBusyMs?.[i] ?? 0, cur.lookbackWorkerEndBusyMs?.[i] ?? 0),
  );
  const nb = cur.batchWait.batches - prev.batchWait.batches;
  return {
    spanMs: span,
    slow,
    visit,
    settle,
    lookback: { busy, workers, workersEnd, kinds },
    batchWait: {
      meanMs: nb > 0 ? (cur.batchWait.sumMs - prev.batchWait.sumMs) / nb : 0,
      lastMs: cur.batchWait.lastMs,
      max1sMs: cur.batchWait.max1sMs,
    },
  };
}

/**
 * Turns the slow worker's status stream into one `WorkRates` about every
 * `everyMs` of its wall time (a snapshot is the reference until it is that
 * old, so a rate never rests on a few milliseconds).
 */
export class WorkRater {
  private ref: WorkStatus | null = null;
  /** Busy time credited at an answer's arrival that a window could not hold (share > 1), carried on. */
  private carry = new Map<string, number>();

  constructor(private readonly everyMs = 1000) {}

  /**
   * The rates since the reference snapshot, or null while it is younger than `minMs` (default:
   * the rater's period) or the run changed. A shorter `minMs` closes a last, partial interval.
   */
  push(w: WorkStatus, minMs = this.everyMs): WorkRates | null {
    const ref = this.ref;
    if (!ref || w.wallMs < ref.wallMs) {
      this.carry.clear();
      this.ref = w;
      return null;
    }
    if (w.wallMs - ref.wallMs < minMs || w.wallMs === ref.wallMs) return null;
    this.ref = w;
    const r = workRates(ref, w);
    if (r) this.settle(r, this.carry, w.settleWorkers);
    return r;
  }

  /**
   * The rates of the open interval, from the reference snapshot to `w`, without closing it: the
   * reference, the carry and the next `push` are untouched. Null while the interval is shorter
   * than `minMs`, or before the first snapshot.
   */
  peek(w: WorkStatus, minMs: number): WorkRates | null {
    const ref = this.ref;
    if (!ref || !(w.wallMs - ref.wallMs >= minMs) || w.wallMs === ref.wallMs) return null;
    const r = workRates(ref, w);
    if (r) this.settle(r, new Map(this.carry), w.settleWorkers);
    return r;
  }

  /**
   * A visit's or an answer's ms is credited when it arrives, so one window can read above 100 %:
   * clamp each busy share at what the workers behind it can hold (1 per worker) and carry the
   * excess into the next window. With a settle pool the Background settle's share is held by S
   * workers, the Final settle's and the total by S + 1.
   */
  private settle(r: WorkRates, carry: Map<string, number>, live: number | undefined): void {
    const fit = (key: string, v: number, cap = 1): number => {
      const total = v + (carry.get(key) ?? 0);
      const shown = Math.min(cap, total);
      carry.set(key, total - shown);
      return shown;
    };
    // Failed pool workers hold nothing: count the live ones when the worker reports them.
    const pool = live !== undefined ? live : Math.max(0, r.lookback.workers.length - 1);
    const n = 1 + pool;
    r.lookback.capacity = n;
    r.visit = r.visit.map((v, i) => fit(`v${i}`, v));
    r.settle.visit = r.settle.visit.map((v, i) => fit(`vs${i}`, v));
    const cap: Record<LookbackKind, number> = { need: 1, csettle: Math.max(1, pool), end: n };
    for (const k of LOOKBACK_KINDS)
      r.lookback.kinds[k].busy = fit(k, r.lookback.kinds[k].busy, cap[k]);
    r.lookback.busy = fit('lb', r.lookback.busy, n);
    r.lookback.workers = r.lookback.workers.map((v, i) => fit(`lb${i}`, v));
    r.lookback.workersEnd = r.lookback.workersEnd.map((v, i) => fit(`lbe${i}`, v));
  }

  reset(): void {
    this.ref = null;
    this.carry.clear();
  }
}

/**
 * The fast loop's live estimate of its top speed: frames over the busiest
 * stage's busy time, across the last `window` batches. The stages of the
 * pipelined fast loop work on different batches at once, so the busiest one
 * sets the pace; the pace gate's wait is not busy time, so the estimate holds
 * while a run is paced. One entry (non-pipelined path): the serial sum.
 */
export class MaxFpsEstimator {
  private batches: { frames: number; busy: number[] }[] = [];

  constructor(private readonly window = 16) {}

  /** A batch of `frames` frames with each stage's busy ms; returns the estimate (0 until a batch has busy time). */
  record(frames: number, busyMs: readonly number[]): number {
    this.batches.push({ frames, busy: busyMs.slice() });
    if (this.batches.length > this.window) this.batches.shift();
    return this.estimate();
  }

  estimate(): number {
    let frames = 0;
    const stages: number[] = [];
    for (const b of this.batches) {
      frames += b.frames;
      b.busy.forEach((v, i) => (stages[i] = (stages[i] ?? 0) + v));
    }
    const top = Math.max(0, ...stages);
    return top > 0 ? (frames * 1000) / top : 0;
  }

  reset(): void {
    this.batches = [];
  }
}

/** The fast loop's stage names, in the order of `stageBusyMs` (the pipelined run's stages A, B, C). */
export const FAST_STAGE_NAMES = ['read and prepare', 'motion', 'traces'] as const;

/** Shares of `busy` (+ `carry`) ms over `span` ms, at most 1 each, and what exceeds 1 (the next carry). */
function stageShares(
  busy: readonly number[],
  carry: readonly number[],
  span: number,
): { shares: number[]; carry: number[] } {
  const next: number[] = [];
  const shares = busy.map((v, i) => {
    const total = v + (carry[i] ?? 0);
    const share = Math.min(1, total / span);
    next[i] = total - share * span;
    return share;
  });
  return { shares, carry: next };
}

/**
 * Per-stage busy shares of the fast loop. Each batch reports every stage's busy ms
 * (`stageBusyMs`), credited when the batch arrives, so one window can read above 100 %: like
 * `WorkRater`, each share is clamped at 1 and the excess carried into the next window.
 */
export class StageBusyMeter {
  private busy: number[] = [];
  private carry: number[] = [];
  private t0: number | null = null;

  /** A batch's busy ms per stage. */
  record(busyMs: readonly number[]): void {
    busyMs.forEach((v, i) => {
      this.busy[i] = (this.busy[i] ?? 0) + (Number.isFinite(v) && v > 0 ? v : 0);
    });
  }

  /** Start a window at `nowMs` (drops what was recorded before it). */
  start(nowMs: number): void {
    this.busy = this.busy.map(() => 0);
    this.carry = this.carry.map(() => 0);
    this.t0 = nowMs;
  }

  /**
   * The busy share of each stage since the last `take` or `start` (null if there is no window, or
   * it is empty), and a new window from `nowMs`.
   */
  take(nowMs: number): number[] | null {
    const t0 = this.t0;
    this.t0 = nowMs;
    const span = t0 === null ? 0 : nowMs - t0;
    const busy = this.busy;
    this.busy = busy.map(() => 0);
    if (!(span > 0)) {
      this.carry = busy.map((v, i) => v + (this.carry[i] ?? 0));
      return null;
    }
    const { shares, carry } = stageShares(busy, this.carry, span);
    this.carry = carry;
    return shares;
  }

  /** The busy share of each stage in the open window up to `nowMs`, without closing it (see `take`). */
  peek(nowMs: number): number[] | null {
    const span = this.t0 === null ? 0 : nowMs - this.t0;
    if (!(span > 0)) return null;
    return stageShares(this.busy, this.carry, span).shares;
  }

  reset(): void {
    this.busy = [];
    this.carry = [];
    this.t0 = null;
  }
}

/** The PI's kinds of work. `live` is the fast loop only; the slow worker's duty `live` is `discovery`. */
export const WORK_KINDS = ['live', 'discovery', 'lookback', 'bgSettle', 'finalSettle'] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

/**
 * Work of the workers outside Discover's accounting, shown in the worker squares only:
 * compressing frames into factors (the compress pool) and the history review.
 */
export const SIDE_KINDS = ['compress', 'review'] as const;
export type SideKind = (typeof SIDE_KINDS)[number];
/** Every kind a worker square shows, in fill order (bottom up). */
export const SQUARE_KINDS = [...WORK_KINDS, ...SIDE_KINDS] as const;
export type SquareKind = (typeof SQUARE_KINDS)[number];

/**
 * The kinds' names as the display uses them (the keys stay: they are history and export keys).
 * Discover is Read frames + Find cells + Look-back + Background settle; Final settle follows it.
 */
export const WORK_KIND_LABELS: Record<SquareKind | 'spare', string> = {
  live: 'Read frames',
  discovery: 'Find cells',
  lookback: 'Look-back',
  bgSettle: 'Background settle',
  finalSettle: 'Final settle',
  compress: 'Compress',
  review: 'Review',
  spare: 'Idle',
};

/**
 * Colours of the kinds: the one source for the Work display, the time strip and the History
 * series. Each is a CSS variable reference, so it follows the theme: HTML and SVG use it as a
 * style value, canvas resolves it (`resolveCssColor` from `@calab/ui`). Each kind takes its
 * stage's hue: Read frames a light step of Discover blue (`--work-read`), Find cells the
 * Discover hue, Look-back a teal (`--work-lookback`), both settles the Final settle hue.
 * Background settle shares the settle hue and is told apart by its hatch (HTML, SVG) or dash
 * (History line), never by colour alone. The light and dark steps (`styles/global.css`) pass
 * the palette validator's colour-vision checks on their surfaces, all pairs; the exceptions it
 * reports are noted there. Compress and Review (`--work-compress`, `--work-review`) are not a
 * stage's work; their squares sit in groups of their own.
 */
export const KIND_COLOR: Record<SquareKind, string> = {
  live: 'var(--work-read)',
  discovery: 'var(--stage-discover)',
  lookback: 'var(--work-lookback)',
  bgSettle: 'var(--stage-settle)',
  finalSettle: 'var(--stage-settle)',
  compress: 'var(--work-compress)',
  review: 'var(--work-review)',
};

/** Colour of idle worker time (the "Idle" kind of the work bar and squares). */
export const IDLE_COLOR = 'var(--work-idle)';

/** Ground of Background settle's hatch: the settle tint, under stripes of the settle hue. */
export const BG_SETTLE_GROUND = 'var(--stage-settle-tint)';

/** Which worker a row is. */
export type WorkerGroup = 'fast' | 'slow' | 'visit' | 'lookback' | 'compress' | 'review';

export interface WorkerKindShares {
  name: string;
  group: WorkerGroup;
  /**
   * Share of this worker's wall time by kind; the sum is at most 1 (the rest is spare). The side
   * kinds are present only on the compress and review rows (`squareWork`).
   */
  shares: Record<WorkKind, number> & Partial<Record<SideKind, number>>;
}

export interface WorkByKind {
  workers: WorkerKindShares[];
  /**
   * Worker-seconds per second by kind, and what no duty claims; `spare` plus the kinds is `count`.
   * The side kinds are present only in `squareWork`'s totals.
   */
  totals: Record<WorkKind | 'spare', number> & Partial<Record<SideKind, number>>;
  /** The workers counted (rows). */
  count: number;
}

const noShares = (): Record<WorkKind, number> => ({
  live: 0,
  discovery: 0,
  lookback: 0,
  bgSettle: 0,
  finalSettle: 0,
});

/** Scale `shares` down so they sum to at most 1 (rounding and carried credit can overshoot a hair). */
function fitShares(shares: Record<WorkKind, number>): Record<WorkKind, number> {
  let sum = 0;
  for (const k of WORK_KINDS) {
    shares[k] = Math.max(0, Number.isFinite(shares[k]) ? shares[k] : 0);
    sum += shares[k];
  }
  if (sum > 1) for (const k of WORK_KINDS) shares[k] /= sum;
  return shares;
}

/**
 * Who spent the machine on what, in the PI's kinds (`beta_speed_control_design.md`, section 3):
 *
 * - fast loop stages: Live;
 * - slow worker duties `live`, `visit`, `housekeep`, `publish`, `setup`, and every visit worker:
 *   Discovery (the slow worker's `live` duty is Discovery, not Live), except what they do while
 *   the Final settle runs (its visits, library builds, publishing), which is Final settle: the
 *   cell set is frozen then;
 * - `need` answers: Look-back; `csettle`: Background settle; `end`: Final settle (on the slow
 *   worker and on the look-back workers);
 * - wall time no duty claims: Spare.
 *
 * Look-back worker 0 serves need and end answers (and Background settle too when there is no
 * pool); pool workers 1..S serve Background settle and, on factors, the Final settle: each pool
 * worker's own `end` share is Final settle, the rest of its share Background settle.
 */
export function workByKind(r: WorkRates): WorkByKind {
  const workers: WorkerKindShares[] = [];
  (r.fast?.stages ?? []).forEach((v, i) =>
    workers.push({
      name: `Fast loop: ${FAST_STAGE_NAMES[i] ?? `stage ${i + 1}`}`,
      group: 'fast',
      shares: fitShares({ ...noShares(), live: v }),
    }),
  );
  const s = r.slow;
  const ss = r.settle.slow;
  // The Discovery duties' Final-settle part (`end` is Final settle whenever it runs).
  const inSettle = ss.live + ss.visit + ss.housekeep + ss.publish + ss.setup;
  workers.push({
    name: 'Slow worker',
    group: 'slow',
    shares: fitShares({
      ...noShares(),
      discovery: s.live + s.visit + s.housekeep + s.publish + s.setup - inSettle,
      lookback: s.need,
      bgSettle: s.csettle,
      finalSettle: s.end + inSettle,
    }),
  });
  r.visit.forEach((v, i) => {
    const settle = Math.min(v, r.settle.visit[i] ?? 0);
    workers.push({
      name: `Visit worker ${i + 1}`,
      group: 'visit',
      shares: fitShares({ ...noShares(), discovery: v - settle, finalSettle: settle }),
    });
  });
  const lb = r.lookback;
  const k = lb.kinds;
  const rows = Math.max(lb.workers.length, lb.capacity ?? 0);
  const anyBusy = k.need.busy + k.csettle.busy + k.end.busy > 0;
  const n = rows === 0 && anyBusy ? 1 : rows;
  // A pool worker's share by kind: its own `end` share is Final settle, the rest Background settle.
  const poolEnd = (i: number) => Math.min(lb.workers[i] ?? 0, lb.workersEnd[i] ?? 0);
  const poolBg = (i: number) => (lb.workers[i] ?? 0) - poolEnd(i);
  let poolEndSum = 0;
  let poolBgSum = 0;
  for (let i = 1; i < lb.workers.length; i++) {
    poolEndSum += poolEnd(i);
    poolBgSum += poolBg(i);
  }
  for (let i = 0; i < n; i++) {
    const own = lb.workers[i];
    const shares = noShares();
    if (i === 0) {
      shares.lookback = k.need.busy;
      // Worker 0's settle shares are what the pool workers did not do (the whole of them with no
      // pool, and the time after a pool worker failed).
      shares.finalSettle = Math.max(0, k.end.busy - poolEndSum);
      shares.bgSettle = Math.max(0, k.csettle.busy - poolBgSum);
      // Never claim more than the worker itself reported busy.
      if (own !== undefined) {
        const sum = shares.lookback + shares.finalSettle + shares.bgSettle;
        if (sum > own && sum > 0) for (const kind of WORK_KINDS) shares[kind] *= own / sum;
      }
    } else {
      shares.finalSettle = poolEnd(i);
      shares.bgSettle = poolBg(i);
    }
    workers.push({
      name: n === 1 ? 'Look-back worker' : i === 0 ? 'Look-back worker 0' : `Settle worker ${i}`,
      group: 'lookback',
      shares: fitShares(shares),
    });
  }
  const totals = { ...noShares(), spare: 0 };
  for (const w of workers) {
    let used = 0;
    for (const kind of WORK_KINDS) {
      totals[kind] += w.shares[kind];
      used += w.shares[kind];
    }
    totals.spare += 1 - used;
  }
  return { workers, totals, count: workers.length };
}

/** The compress pool's workers by position: the compress worker, then its helpers. */
export function compressWorkerName(i: number): string {
  return i === 0 ? 'Compress worker' : `Compress helper ${i}`;
}

/**
 * What the worker squares show: `workByKind`'s rows, then one row per compress-pool worker
 * (kind Compress) and the review worker (kind Review) from `r.side`; the totals and count
 * include them. Without `r.side` it is `workByKind(r)`.
 */
export function squareWork(r: WorkRates): WorkByKind {
  const by = workByKind(r);
  const side = r.side;
  if (!side) return by;
  const rows: WorkerKindShares[] = [
    ...side.compress.map((v, i): WorkerKindShares => ({
      name: compressWorkerName(i),
      group: 'compress',
      shares: { ...noShares(), compress: clamp01(v) },
    })),
    ...side.review.map((v): WorkerKindShares => ({
      name: 'Review worker',
      group: 'review',
      shares: { ...noShares(), review: clamp01(v) },
    })),
  ];
  if (rows.length === 0) return by;
  const totals = { ...by.totals, compress: 0, review: 0 };
  for (const w of rows) {
    const used = (w.shares.compress ?? 0) + (w.shares.review ?? 0);
    totals.compress += w.shares.compress ?? 0;
    totals.review += w.shares.review ?? 0;
    totals.spare += 1 - used;
  }
  const workers = [...by.workers, ...rows];
  return { workers, totals, count: workers.length };
}

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/**
 * Cells born per 1,000 frames of stream over the last `windowFrames` frames, from the slow
 * loop's cumulative `adds` counter. Null until `minFrames` frames are in the window, and again
 * after a counter that went backwards (a new run).
 */
export class BirthRate {
  private samples: { frame: number; adds: number }[] = [];

  constructor(
    private readonly windowFrames = 2000,
    private readonly minFrames = 100,
  ) {}

  push(frame: number, adds: number): number | null {
    const last = this.samples[this.samples.length - 1];
    if (last && (frame < last.frame || adds < last.adds)) this.samples = [];
    // A status that did not advance the frame replaces its sample (the newest counter wins).
    if (last && frame === last.frame && this.samples.length > 0) this.samples.pop();
    this.samples.push({ frame, adds });
    // Keep the newest sample at or before the window's start as the reference.
    let k = 0;
    while (k + 1 < this.samples.length && this.samples[k + 1].frame <= frame - this.windowFrames)
      k++;
    if (k > 0) this.samples.splice(0, k);
    const ref = this.samples[0];
    const span = frame - ref.frame;
    return span >= this.minFrames ? ((adds - ref.adds) * 1000) / span : null;
  }

  reset(): void {
    this.samples = [];
  }
}

const pct = (x: number) => `${Math.round(100 * x)}%`.padStart(4);

/** The `?debug` readout: plain text lines of the per-worker numbers. Ugly on purpose; the display comes later. */
export function workText(r: WorkRates | null, maxFps: number, gov?: GovernorStatus | null): string {
  const g = gov ? `\n${governorText(gov)}` : '';
  if (!r) return `work: waiting for a second of data   fast loop max ${maxFps.toFixed(0)} fps${g}`;
  const s = r.slow;
  const lines = [
    `work over ${(r.spanMs / 1000).toFixed(1)} s   fast loop max ~${maxFps.toFixed(0)} fps`,
    `slow    live ${pct(s.live)} visits ${pct(s.visit)} housekeep ${pct(s.housekeep)} need ${pct(s.need)} csettle ${pct(s.csettle)} end ${pct(s.end)} publish ${pct(s.publish)} setup ${pct(s.setup)} idle ${pct(s.idle)}`,
    `        batch wait mean ${r.batchWait.meanMs.toFixed(1)} ms, last ${r.batchWait.lastMs.toFixed(1)}, longest in 1 s ${r.batchWait.max1sMs.toFixed(1)}`,
    `visits  ${r.visit.length > 0 ? r.visit.map(pct).join(' ') : 'none (the slow worker visits itself)'}`,
    `look-back busy ${pct(r.lookback.busy)}${r.lookback.workers.length > 1 ? `   per worker ${r.lookback.workers.map(pct).join(' ')} (0 = need-driven)` : ''}`,
  ];
  for (const k of LOOKBACK_KINDS) {
    const x = r.lookback.kinds[k];
    if (x.answers === 0 && x.busy === 0) continue;
    lines.push(
      `        ${k.padEnd(7)} busy ${pct(x.busy)} ${x.framesPerS.toFixed(0)} frames/s, ${x.answers} answers, ms per answer: read ${x.msPerAnswer.read.toFixed(0)} preprocess ${x.msPerAnswer.preprocess.toFixed(0)} solve ${x.msPerAnswer.solve.toFixed(0)}`,
    );
  }
  return lines.join('\n') + g;
}

/** The settle governor's line of the readout: its dose as a rate, its limits, and what limits it now. */
export function governorText(s: GovernorStatus): string {
  const fps = s.achieved === null ? '?' : s.achieved.toFixed(1);
  const target = s.target > 0 ? `${s.target}` : 'Max';
  return (
    `governor ${s.rate.toFixed(0)} frames/s · limit: ${GOVERNOR_LIMIT_TEXT[s.limit]}${s.paused ? ' (paused)' : ''}\n` +
    `        cap ${s.capFps.toFixed(0)} (${s.cap} x ${fps} of ${target} fps), delivered ${s.deliveredFps.toFixed(0)}/s, settle workers busy ${pct(s.busy)}, owed ${s.credit.toFixed(0)}, backlog ${s.backlog.toFixed(0)}`
  );
}

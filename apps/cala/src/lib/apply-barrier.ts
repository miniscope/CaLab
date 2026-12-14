/**
 * The frame-indexed schedule (`SlowInit.repeatable`, every recording, at any speed): the slow
 * worker hands out visits and look-back requests only at batch ends and applies what comes back at
 * a fixed later batch end (one lag for visits, one for look-back), in the order it went out,
 * whatever order the answers arrive in. The order rules are the engine's (`ApplyLedger`,
 * `crates/cala/src/discover/schedule.rs`); `ApplyBarrier` holds the answers and the waiter. The
 * schedule's fixed amounts are here too (`VISIT_APPLY_LAG_FRAMES`, `APPLY_LAG_BATCHES`,
 * `VISIT_SLOTS`, equal to the engine's `scheduleConstants`, and `FLAT_APPLY_LAG`).
 *
 * No workers, no clocks: `SlowRunner` owns the applying. The frame clock is the caller's: stream
 * frames in Discover, settle frames fed in the Final settle (`FinalSettleDriver`, with its own lag).
 */
import { ApplyLedger } from './cala-wasm.ts';
import { PACE_BATCH } from './pipeline-plan.ts';

/**
 * Batches between a look-back request's hand-out and the apply of its answer. A look-back worker
 * gets a request at every batch end, so this many are out on it at once (and it needs that many
 * frame buffers); it reads up to `LOOKBACK.takeMax` frames per batch.
 */
export const APPLY_LAG_BATCHES = 2;

/** The look-back apply lag in stream frames (counted in frames, so a dropped batch does not move it). */
export const APPLY_LAG_FRAMES = APPLY_LAG_BATCHES * PACE_BATCH;

/**
 * Stream frames between a visit's hand-out and the apply of its result, whole batches. About the
 * visit rate times this many visits are out at once, so at full speed the frame loop waits at the
 * barrier whenever a visit takes longer than this many frames of the loop. Longer is not free: no
 * visit is handed out on a zone that overlaps one out, and the engine banks at most
 * `VISIT_BANK_FRAMES` of credit (`crates/cala/src/discover/visitrate.rs`), so with too many out a
 * 600 x 600 field makes fewer visits than the target. Counted in frames, not seconds of recording:
 * a visit's cost does not depend on the frame rate. See
 * tools/cala-eval/results/2026-12-09-visit-apply-lag.md.
 */
export const VISIT_APPLY_LAG_FRAMES = 4 * PACE_BATCH;

/**
 * Visit slots of the frame-indexed schedule: fixed, so which visits are out together never depends
 * on the machine. Slot `i` posts to visit worker `i % workers`; a machine with fewer workers than
 * slots queues the rest on its workers (each answers in order), slower with the same results. A
 * slot makes at most one visit per `VISIT_APPLY_LAG_FRAMES`, so the slots allow 0.5 visits per
 * frame, above any visit target. The Final settle's visit lag follows the slot count too
 * (`settleVisitLag`).
 */
export const VISIT_SLOTS = VISIT_APPLY_LAG_FRAMES / 2;

/**
 * The frame-indexed schedule: frames from the end of the batch whose push made a flat-field map to
 * the first batch that map is in force for. Stage A waits there for the estimator if it is late,
 * with no timeout, so the map in force at every frame depends on the data only
 * (`FrontStage.flatSchedule`).
 */
export const FLAT_APPLY_LAG = 128;

/** What went out: a visit to slot `key`, or a look-back request `id` to worker `key`. */
export type BarrierKind = 'visit' | 'lookback';

/** One thing out, in hand-out order. */
export interface BarrierItem<T> {
  /** Hand-out order across both kinds: what is due at one batch end applies in this order. */
  seq: number;
  /** Applied at the first batch end whose last stream frame is at or after this. */
  due: number;
  kind: BarrierKind;
  /** The visit slot, or the look-back worker. */
  key: number;
  /** A look-back request's id (0 for a visit). */
  id: number;
  /** The answer, once it came. */
  result?: T;
  arrived: boolean;
}

const KIND_CODE: Record<BarrierKind, number> = { visit: 0, lookback: 1 };

/**
 * The ledger of what is out and what came back, applied in hand-out order: the engine's
 * `ApplyLedger` keeps the order rules; this keeps the answers (by `seq`) and the one waiter.
 */
export class ApplyBarrier<T> {
  /** Built on first use: a slow worker builds its runner before the WASM module is ready. */
  private ledgerObj: ApplyLedger | null = null;
  /** `abort` before the ledger was built. */
  private abortedEarly = false;
  private results = new Map<number, T>();
  private waiter: { until: number; resolve: () => void } | null = null;

  /**
   * @param visitLag frames from a visit's hand-out to its apply.
   * @param lookbackLag frames from a look-back request's hand-out to its apply.
   */
  constructor(
    readonly visitLag = VISIT_APPLY_LAG_FRAMES,
    readonly lookbackLag = APPLY_LAG_FRAMES,
  ) {}

  private get ledger(): ApplyLedger {
    if (!this.ledgerObj) {
      this.ledgerObj = new ApplyLedger(this.visitLag, this.lookbackLag);
      if (this.abortedEarly) this.ledgerObj.abort();
    }
    return this.ledgerObj;
  }

  /** Set by `abort`: nothing more is waited for (the run is being dropped). */
  get aborted(): boolean {
    return this.ledgerObj ? this.ledgerObj.aborted : this.abortedEarly;
  }

  /** Things out or held. */
  get size(): number {
    return this.ledgerObj?.size ?? 0;
  }

  /** Hand-out at the batch end whose last stream frame is `frame`; returns the item's `seq`. */
  issue(kind: BarrierKind, key: number, frame: number, id = 0): number {
    return this.ledger.issue(KIND_CODE[kind], key, frame, id);
  }

  /** Something is out on `kind`/`key` (and `id`) and not yet back. */
  holds(kind: BarrierKind, key: number, id?: number): boolean {
    return this.ledgerObj?.holds(KIND_CODE[kind], key, id) ?? false;
  }

  /**
   * An answer came for `kind`/`key` (and `id`): held until its batch end. Returns false when
   * nothing of that is out here (the caller handles it as before).
   */
  arrive(kind: BarrierKind, key: number, result: T, id?: number): boolean {
    const seq = this.ledger.arrive(KIND_CODE[kind], key, id);
    if (seq === 0) return false;
    this.results.set(seq, result);
    this.wake();
    return true;
  }

  /** The earliest `due` of what is out or held (Infinity: nothing). */
  nextDue(): number {
    return this.ledgerObj?.nextDue() ?? Infinity;
  }

  /** Everything due by stream frame `frame` is back. */
  ready(frame: number): boolean {
    return this.ledgerObj?.ready(frame) ?? true;
  }

  /** Resolves once everything due by `frame` is back (or `abort`). One waiter at a time. */
  wait(frame: number): Promise<void> {
    if (this.ready(frame)) return Promise.resolve();
    return new Promise((resolve) => {
      this.waiter = { until: frame, resolve };
    });
  }

  /** What is due by `frame`, in hand-out order, removed from the ledger (all of it must be back). */
  takeDue(frame: number): BarrierItem<T>[] {
    return this.unpack(this.ledger.takeDue(frame));
  }

  /** Remove the items of `kind` (all, arrived or not): the caller drops them; returns them. */
  removeKind(kind: BarrierKind): BarrierItem<T>[] {
    const out = this.unpack(this.ledger.removeKind(KIND_CODE[kind]));
    this.wake();
    return out;
  }

  /** Forget the item out on `kind`/`key`/`id` (a timeout); returns it. */
  cancel(kind: BarrierKind, key: number, id?: number): BarrierItem<T> | undefined {
    const out = this.unpack(this.ledger.cancel(KIND_CODE[kind], key, id));
    this.wake();
    return out[0];
  }

  /** Stop waiting (a reset, a new run or a failure): the waiter resolves, `ready` is true from now on. */
  abort(): void {
    if (this.ledgerObj) this.ledgerObj.abort();
    else this.abortedEarly = true;
    this.wake();
  }

  /** Items from the engine's `[seq, due, kind, key, id]` rows, with their answers taken out. */
  private unpack(rows: Float64Array): BarrierItem<T>[] {
    const out: BarrierItem<T>[] = [];
    for (let r = 0; r + 5 <= rows.length; r += 5) {
      const seq = rows[r];
      const result = this.results.get(seq);
      this.results.delete(seq);
      out.push({
        seq,
        due: rows[r + 1],
        kind: rows[r + 2] === 0 ? 'visit' : 'lookback',
        key: rows[r + 3],
        id: rows[r + 4],
        ...(result !== undefined ? { result } : {}),
        arrived: result !== undefined,
      });
    }
    return out;
  }

  private wake(): void {
    const w = this.waiter;
    if (w && this.ready(w.until)) {
      this.waiter = null;
      w.resolve();
    }
  }
}

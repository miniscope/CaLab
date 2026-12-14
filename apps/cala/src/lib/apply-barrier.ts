/**
 * The frame-indexed schedule (`SlowInit.repeatable`, every recording, at any speed): the slow
 * worker hands out visits and look-back requests only at batch ends and applies what comes back at
 * a fixed later batch end (one lag for visits, one for look-back), in the order it went out,
 * whatever order the answers arrive in. The rules are the engine's
 * (`crates/cala/src/discover/schedule.rs`): Discover's `DiscoverSchedule` (visit slots, ledger,
 * and when answers are held or applied on arrival, through `DiscoverBarrier`) and the Final
 * settle's `ApplyLedger` (through `ApplyBarrier`). The wrappers hold the answers and the waiter. The
 * schedule's fixed amounts are here too (`VISIT_APPLY_LAG_FRAMES`, `APPLY_LAG_BATCHES`,
 * `VISIT_SLOTS`, equal to the engine's `scheduleConstants`, and `FLAT_APPLY_LAG`).
 *
 * No workers, no clocks: `SlowRunner` owns the applying. The frame clock is the caller's: stream
 * frames in Discover, settle frames fed in the Final settle (`FinalSettleDriver`, with its own lag).
 */
import { ApplyLedger, DiscoverSchedule } from './cala-wasm.ts';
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

/** A hand-out applies nothing. */
const noVisit = (): void => undefined;

/** What a ledger in the engine answers (`ApplyLedger`, `DiscoverSchedule`). */
interface EngineLedger {
  readonly size: number;
  readonly aborted: boolean;
  ready(frame: number): boolean;
  nextDue(): number;
  abort(): void;
  free(): void;
}

/**
 * The answers held for an engine ledger (by `seq`) and the one waiter. The ledger is built on first
 * use: a slow worker builds its runner before the WASM module is ready, and may abort before then.
 */
abstract class HeldAnswers<T, L extends EngineLedger> {
  private ledgerObj: L | null = null;
  /** `abort` before the ledger was built. */
  private abortedEarly = false;
  private results = new Map<number, T>();
  private waiter: { until: number; resolve: () => void } | null = null;

  protected abstract build(): L;

  protected get ledger(): L {
    if (!this.ledgerObj) {
      this.ledgerObj = this.build();
      if (this.abortedEarly) this.ledgerObj.abort();
    }
    return this.ledgerObj;
  }

  /** The ledger, when it was built. */
  protected get built(): L | null {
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

  /** The earliest `due` of what is out or held (Infinity: nothing). */
  nextDue(): number {
    return this.ledgerObj?.nextDue() ?? Infinity;
  }

  /** Everything due by `frame` is back. */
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

  /** Stop waiting (a reset, a new run or a failure): the waiter resolves, `ready` is true from now on. */
  abort(): void {
    if (this.ledgerObj) this.ledgerObj.abort();
    else this.abortedEarly = true;
    this.wake();
  }

  /** Abort and release the engine ledger: its owner is done with this barrier. */
  free(): void {
    this.abort();
    this.ledgerObj?.free();
    this.ledgerObj = null;
    this.abortedEarly = true;
    this.results.clear();
  }

  /** No answers held, no waiter, not aborted (the engine ledger was reset). */
  protected clearHeld(): void {
    this.results.clear();
    this.waiter = null;
    this.abortedEarly = false;
  }

  /** The answer to item `seq` (0: not on the ledger): held until due. Returns whether it was held. */
  protected hold(seq: number, result: T): boolean {
    if (seq === 0) return false;
    this.results.set(seq, result);
    this.wake();
    return true;
  }

  /** The answer held for item `seq`, taken out (the engine checked it is back). */
  protected takeHeld(seq: number): T {
    const r = this.results.get(seq);
    this.results.delete(seq);
    return r!;
  }

  /** Items from the engine's `[seq, due, kind, key, id]` rows, with their answers taken out. */
  protected unpack(rows: Float64Array): BarrierItem<T>[] {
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

  protected wake(): void {
    const w = this.waiter;
    if (w && this.ready(w.until)) {
      this.waiter = null;
      w.resolve();
    }
  }
}

/**
 * A ledger of what is out and what came back, applied in hand-out order, on the caller's clock and
 * keys (the Final settle's): the engine's `ApplyLedger` keeps the order rules.
 */
export class ApplyBarrier<T> extends HeldAnswers<T, ApplyLedger> {
  /**
   * @param visitLag frames from a visit's hand-out to its apply.
   * @param lookbackLag frames from a look-back request's hand-out to its apply.
   */
  constructor(
    readonly visitLag = VISIT_APPLY_LAG_FRAMES,
    readonly lookbackLag = APPLY_LAG_FRAMES,
  ) {
    super();
  }

  protected build(): ApplyLedger {
    return new ApplyLedger(this.visitLag, this.lookbackLag);
  }

  /** Hand-out at the batch end whose last stream frame is `frame`; returns the item's `seq`. */
  issue(kind: BarrierKind, key: number, frame: number, id = 0): number {
    return this.ledger.issue(KIND_CODE[kind], key, frame, id);
  }

  /** Something is out on `kind`/`key` (and `id`) and not yet back. */
  holds(kind: BarrierKind, key: number, id?: number): boolean {
    return this.built?.holds(KIND_CODE[kind], key, id) ?? false;
  }

  /**
   * An answer came for `kind`/`key` (and `id`): held until its batch end. Returns false when
   * nothing of that is out here (the caller handles it as before).
   */
  arrive(kind: BarrierKind, key: number, result: T, id?: number): boolean {
    return this.hold(this.ledger.arrive(KIND_CODE[kind], key, id), result);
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
}

/**
 * Discover's schedule on the slow worker (the engine's `DiscoverSchedule`): the visit slots, the
 * ledger of what is out, and whether answers are held (the frame-indexed schedule in live Discover)
 * or applied as they arrive (a live stream, a recording that lost a batch, and outside live
 * Discover). `live` arguments are the caller's word that Discover runs its own edit scope.
 */
export class DiscoverBarrier<T> extends HeldAnswers<T, DiscoverSchedule> {
  private frameIndexed = false;
  private workers = 0;
  /** Slots to build: per worker, or by the schedule (`setSlots`). */
  private bySchedule = false;

  protected build(): DiscoverSchedule {
    const d = new DiscoverSchedule(this.frameIndexed);
    if (this.bySchedule) d.setSlots(this.workers);
    else d.setWorkerSlots(this.workers);
    return d;
  }

  /** One slot per visit worker, whatever the schedule (a runner's start or reset). */
  setWorkerSlots(workers: number): void {
    this.workers = workers;
    this.bySchedule = false;
    this.built?.setWorkerSlots(workers);
  }

  /**
   * A run starts: its schedule and its slots (`VISIT_SLOTS` on the frame-indexed schedule, else one
   * per worker; none without workers). Throws with a visit out.
   */
  startRun(frameIndexed: boolean, workers: number): void {
    this.frameIndexed = frameIndexed;
    this.workers = workers;
    this.bySchedule = true;
    const d = this.built;
    if (d) {
      d.setFrameIndexed(frameIndexed);
      d.setSlots(workers);
    }
  }

  /** Per slot: a visit is out. */
  get busy(): boolean[] {
    return Array.from(this.ledger.busy(), (b) => b !== 0);
  }

  /** Slots with a visit out. */
  get busyCount(): number {
    return this.ledger.busyCount();
  }

  /** The last frame of the last batch, plus one (0: none yet). */
  get batchEnd(): number {
    return this.built?.batchEnd ?? 0;
  }

  /** The batch end before the first gap of a frame-indexed run (null: no gap). */
  get lostAt(): number | null {
    return this.built?.lostAt ?? null;
  }

  /** Answers are held until due. */
  holding(live: boolean): boolean {
    return this.ledger.holding(live);
  }

  /** A batch of `count` frames from `start` came in (a gap ends holding for the run). */
  batch(start: number, count: number, live: boolean): void {
    this.ledger.batch(start, count, live);
  }

  /**
   * Hand out visits on the free slots in slot order, while one is due (at most `limit`): `post`
   * takes the next tile visit and posts it to `worker` for `slot`, or returns false when none is
   * due. Returns how many went out. `post` must not call this barrier.
   */
  handOut(live: boolean, limit: number, post: (slot: number, worker: number) => boolean): number {
    return this.ledger.handOut({ applyVisit: noVisit, postVisit: post }, live, limit);
  }

  /**
   * Apply what is due by `frame` in hand-out order (all of it must be back): each visit's answer
   * through `visit`, each look-back answer through `lookback`, in its place. The visits' slots are
   * free again. `visit` must not call this barrier.
   */
  applyDue(
    frame: number,
    visit: (slot: number, result: T) => void,
    lookback: (item: BarrierItem<T>) => void,
  ): void {
    const host = {
      applyVisit: (slot: number, seq: number) => visit(slot, this.takeHeld(seq)),
      postVisit: () => false,
    };
    for (;;) {
      const rows = this.ledger.applyDue(host, frame);
      if (rows.length === 0) return;
      lookback(this.unpack(rows)[0]);
    }
  }

  /**
   * Worker `worker` answered a visit with `result`: its slot, and whether the answer is held until
   * due (else the caller applies it now and frees the slot).
   */
  visitBack(worker: number, result: T): { slot: number; held: boolean } {
    const [slot, seq] = this.ledger.visitBack(worker);
    return { slot, held: this.hold(seq, result) };
  }

  /** The visit on `slot` was applied or dropped outside the ledger. */
  release(slot: number): void {
    this.built?.release(slot);
  }

  /** Look-back request `id` went out on worker `port`, held until due. */
  lookbackSent(port: number, id: number): void {
    this.ledger.lookbackSent(port, id);
  }

  /** Worker `port` answered look-back request `id`: held until due; false when not on the ledger. */
  lookbackBack(port: number, id: number, result: T): boolean {
    return this.hold(this.ledger.lookbackBack(port, id), result);
  }

  /** The look-back requests out stop being waited for; returns them. */
  dropLookbacks(): BarrierItem<T>[] {
    const out = this.built ? this.unpack(this.built.dropLookbacks()) : [];
    this.wake();
    return out;
  }

  /** The slow worker drops its run (after `abort`): an empty ledger, no batch, no gap, no answers held. */
  reset(): void {
    this.built?.reset();
    this.clearHeld();
  }
}

/**
 * The Final settle: after Discover's last frame with look-back on, the slow
 * loop re-reads the recording (or its factors) through the look-back
 * workers with the cell set frozen, then makes a last round of visits and
 * publishes the final library. `SlowRunner` owns the ports, the requests
 * out and the publishing; this driver owns the settle's state and pacing.
 *
 * The frame engine's visits on the visit workers are earned per frame fed
 * (`SETTLE.visitRate`, `SlowInit.settleVisitRate`): a visit is handed out
 * only against that credit (`settleDispatch`). Settle answers are observed
 * one at a time in pieces (`settleObserve`): with a visit out the worker gives
 * way between pieces, so visit results do not wait for a whole answer, and
 * while more than `SETTLE.visitOwedFrames` frames' worth is owed with a visit
 * out, observation waits for the next result; what is still owed after the last
 * answer is handed out before the last round (`settlePaid`). So the pass
 * makes `floor(rate x fed)` visits however fast the machine, the look-back
 * workers or the visit workers are (handing out a visit whenever this worker
 * gets round to a result would make a faster settle visit less).
 *
 * The Final settle's requests (`final`) are read only once the main thread
 * says Discover's inputs are final (its last back state and flat-field map),
 * so its frames never depend on when those arrived. Its relay keeps two
 * requests on worker 0 (`settleNext`): the one out, and the next, sent
 * `hold` to be read and preprocessed meanwhile. The held one is cued
 * (`solve`) at the top of the answer before, so it is solved with the same
 * library as with one request out. (The `?debug` relay round trip,
 * `relay.end.p0.rtt`, runs from the cue, not from the request.) Both apply only to a settle on the
 * recording (`relayed`). A settle on factors (below) has neither: the
 * factors are the frames Discover preprocessed itself, complete before the
 * settle starts (the wait for `factors`), so back state and flat field play
 * no part; and the pooled settle keeps one plain request out per worker.
 *
 * A repeatable run (`SlowInit.repeatable`, whose Discover kept its apply
 * barrier to the end, `FinalSettleHost.repeatable`) makes the settle's
 * order independent of timing:
 *  - Answers are observed in request order. A look-back worker's trace solve
 *    warm-starts from the frame it solved last, so an answer depends on the
 *    request that worker served before; with answers in request order the next
 *    request goes to a fixed worker, and so does every later one.
 *  - Visits go out between pieces and their results are applied in hand-out
 *    order at a fixed number of settle frames later (`settleVisitLag`), waiting
 *    there for a late one (`ApplyBarrier`, clocked in frames fed). Each visit
 *    worker has `SETTLE_VISIT_DEPTH` slots, so its next visit waits in its queue
 *    rather than for the apply. The hold for
 *    visits owed applies the oldest visit out instead of the first back. The
 *    pay-at-end, the last round and a Stop apply a round once all of it is back.
 *
 * The window engine (`settle.on_factors.engine` `window`; a settle on factors only, else the
 * settle feeds frames) steps one factor window at a time instead (`windowPump`): look-back worker
 * 0 solves every frame of a window and sends it back (`sendWindow`); the slow loop takes it whole
 * (`observeWindow`), its visits are handed out (below) and every one is back, and the library is
 * published (as a checkpoint when one is due) before the next window is taken up. Worker 0 solves a window as Extract on factors does
 * (by projection, or on rebuilt frames where a pixel without data lies under the library), with
 * the library cropped to leave out the pixels without data in any window
 * (`FactorReader.serveWindow`).
 *
 * The windows are pipelined: as window k is taken up, window k+1 goes out with the library
 * published last, which is the one published after window k-1's visits (Discover's last library
 * for windows 0 and 1), so worker 0 solves window k+1 while window k is observed and visited. The
 * request carries that library and the slow loop holds its version (`holdLibrary`) until the
 * window is observed, so which library solves which window is fixed by the plan, never by timing.
 * An answer that comes while the window before is still paying waits for it (`WindowSettle.ready`).
 *
 * With visit workers, a window's visits go out in sweeps (`SlowLoop.sweepStart`): every tile is
 * made due and handed out once, so a tile that a visit's edits make due again waits for the next
 * sweep. A window makes the resolved params' `settle.on_factors_window_sweeps` of them, which
 * gives every tile `settle.on_factors.window_refines` refining visits (a tile refines on every
 * second visit and the others are passed over at hand-out). That is the window engine's whole
 * budget: the visit rate (`SETTLE.visitRate`) budgets the frame engine only. Handing re-dued tiles
 * out again at once puts most visits on the tiles with most cells, whose zones overlap, so they
 * run one after another (tools/cala-eval/results/2026-11-30-settle-window-app.md, part 3).
 * Without visit workers a window gets the frame engine's work budget per frame (`step`).
 * Under `Settle.bar` the visits go out in rounds: each handed out with every visit slot free,
 * then applied in hand-out order once all of it is back. Otherwise each result is applied as it
 * comes and the free slot gets the next visit at once, and the next sweep starts once the one
 * before reached every tile, without waiting for the visits out (`windowVisitsLive`).
 * With the library rule above and the rounds, a repeatable run's slow-loop calls depend neither
 * on timing nor on the number of look-back workers (a round's size follows the visit slots, so as
 * in the frame engine they are the same for the same visit workers).
 */
import { runParams } from './run-params.ts';
import type {
  LookbackToSlow,
  SettleStatus,
  SettleVisits,
  SettleWindows,
  SlowToLookback,
  FactorSource,
} from '../workers/lookback-types.ts';
import type { EditScopeName, PortLike, SlowInit } from '../workers/slow-types.ts';
import {
  movedAgainstNoise,
  noiseMap,
  SETTLE,
  SettleFeed,
  settlePlan,
  stillMovingRatios,
  truncatePlan,
  unitFootprints,
  windowPlan,
  type SettleWindow,
} from './settle.ts';
import type { LookbackItem, LookbackReq, PublishedLibrary, SlowLoopLike } from './slow-runner.ts';
import type { DetailTimer, DutyClock, SlowDuty } from './work-meter.ts';
import { ApplyBarrier } from './apply-barrier.ts';
import type { VisitToOwner } from '../workers/slow-types.ts';

/** What the Final settle needs of its `SlowRunner` (the runner's own state, read live). */
export interface FinalSettleHost {
  readonly loop: SlowLoopLike | null;
  readonly init: SlowInit | null;
  /**
   * Stream frames Discover read, known at its end: the recording the Final settle re-reads. Not
   * the end of the last batch forwarded, which falls short when the fast loop dropped the tail.
   */
  readonly streamFrames: number;
  /** Frames the slow loop did not take (`observe` returned false). */
  skipped: number;
  scope: EditScopeName;
  /** History-review candidates waiting for the visits out. */
  reviewed: Float32Array[];
  /** The Final settle's visit rate, visits per settle frame fed (0: none). */
  readonly settleRate: number;
  readonly parallel: boolean;
  /** Per visit slot: a visit is out (slot `i` is on visit worker `i % visitWorkers`). */
  readonly busy: readonly boolean[];
  readonly visitWorkers: number;
  readonly jobs: number;
  readonly lbPort: PortLike<SlowToLookback> | null;
  readonly lbReqs: readonly (LookbackReq | null)[];
  readonly lbHeld: LookbackReq | null;
  readonly lbPortOff: boolean[];
  readonly lbFactors: readonly boolean[];
  readonly lbError: string | undefined;
  readonly factorLive: boolean;
  readonly factorSource: FactorSource['factors'] | null;
  /** The compressed windows of the factors the settle reads (null: none named). */
  readonly factorWindows: readonly SettleWindow[] | null;
  /** The run is repeatable and Discover kept its apply barrier to its last frame (read as the settle starts). */
  readonly repeatable: boolean;
  /** The settle's last status, kept for the final status after it ends. */
  settleStatus: SettleStatus | undefined;
  /** The newest checkpoint's "still moving" hint, sent with the next status. */
  stillMoving: Float64Array | null;
  readonly clock: DutyClock<SlowDuty>;
  readonly dt: DetailTimer | null;
  now(): number;
  tm<T>(key: string, fn: () => T): T;
  defer(fn: () => void): void;
  fail(err: unknown): void;
  status(batchMs: number, maxStepMs: number): void;
  publish(lib: PublishedLibrary): void;
  finish(): void;
  housekeep(): void;
  dispatch(limit?: number): number;
  /** `depth` visit slots per visit worker from now on (see `SETTLE_VISIT_DEPTH`). */
  setVisitDepth(depth: number): void;
  /** A visit result held by the settle's barrier: slot `i` is free again and the result applied. */
  applyVisit(i: number, msg: VisitToOwner): void;
  /** Determinism log (`?debug&detlog`): a settle answer is taken up. */
  detAnswer(req: LookbackReq, msg: Extract<LookbackToSlow, { type: 'frames' | 'window' }>): void;
  settlePorts(): number[];
  sendRequest(
    port: number,
    kind: LookbackReq['kind'],
    flat: Float64Array,
    items: LookbackItem[],
    skip?: Uint8Array,
    hold?: boolean,
  ): void;
  /** The window engine: factor window `w` to look-back worker `port` (a request out, kind `end`). */
  sendWindow(port: number, w: SettleWindow): void;
  solveHeld(): void;
  dropHeld(): void;
  cancelRequests(): void;
  releaseFrames(msg: Extract<LookbackToSlow, { type: 'frames' }>, port: number): void;
  /** Background settle: answers still being fed in pieces are dropped. */
  bgSettleStop(): void;
  settleView(d: Settle, done: boolean): SettleStatus;
}

/** Settling, between Discover's last frame and the final library (`SlowRunner.settlePump`). */
export interface Settle {
  /** `sweep`: the settle pass; `final`: the last visits on every tile. */
  phase: 'sweep' | 'final';
  feed: SettleFeed;
  /** Frames observed (fed through `observe`). */
  fed: number;
  recording: number;
  /** Next checkpoint at this many frames fed, and the footprints of the last one. */
  nextCheck: number;
  prev: ReturnType<typeof unitFootprints> | null;
  moving: { cells: number; above: number } | null;
  /** Steps of the final round so far (without visit workers: one). */
  finalSteps: number;
  /** With visit workers: work and visits at the start of the final round (its cap). */
  finalWork0: number;
  finalJobs0: number;
  /** Stop now (the user's Stop): publish the final library. */
  stop: boolean;
  statusAt: number;
  /** Look-back workers that answered a settle request (`SettleStatus.workers`). */
  served: Set<number>;
  /** The settle's visits (`SETTLE.visitRate`; counted with visit workers only). */
  v: SettleVisits;
  /**
   * Settle answers being observed: the head is observed in pieces (`settleObserve`), the rest
   * wait for it (one answer at a time; in arrival order, or in request order when `bar` is set).
   */
  answers: SettleAnswer[];
  /**
   * A repeatable run's visits out, applied in hand-out order at a fixed number of frames fed
   * after they went out (null: results are applied as they arrive).
   */
  bar: ApplyBarrier<VisitToOwner> | null;
  /** A repeatable run's settle (`FinalSettleHost.repeatable` at its start): answers in request order. */
  ordered: boolean;
  /** The head answer waits between pieces for the visits owed (`settleObserve`); since when (null: not). */
  holdSince: number | null;
  /** Visits handed out when the pass's last answer was in (null: before; the rest is paid at the end). */
  payFrom: number | null;
  /** Every tile was made due to pay what the pass owed. */
  allDue: boolean;
  /** Under `bar`: the last `settleBarrierStep` held for the visits owed, not for one due. */
  holdOwed: boolean;
  /** The window engine's state (null: the settle feeds frame by frame). */
  win: WindowSettle | null;
}

/** The window engine's progress (`Settle.win`). */
export interface WindowSettle {
  /** The windows to feed, in order (`windowPlan`), and the next one to ask for. */
  windows: readonly SettleWindow[];
  next: number;
  /**
   * The window taken up last is paying its visits (`windowVisits`); its library is published
   * and the next window's answer taken up once they are all back.
   */
  paying: boolean;
  /** Sweeps per window (the resolved params' `settle.on_factors_window_sweeps`). */
  sweepsPerWindow: number;
  /** Sweeps started for the window taken up last. */
  sweeps: number;
  /** Windows observed, by the route of their trace solve. */
  routes: SettleWindows;
  /** Windows taken up so far (the one paying is the last of them). */
  taken: number;
  /** The next window's answer, come while the window before is still paying (null: none). */
  ready: { msg: Extract<LookbackToSlow, { type: 'window' }>; req: LookbackReq } | null;
}

/** A settle answer observed in pieces (`Settle.answers`). */
export interface SettleAnswer {
  msg: Extract<LookbackToSlow, { type: 'frames' }>;
  req: LookbackReq;
  /** Frames observed so far; whether its observation began (its worker's next request went out). */
  next: number;
  begun: boolean;
}

/**
 * Visit slots per visit worker in a repeatable Final settle (`Settle.bar`): a worker has up to this
 * many visits queued, so a result is applied a longer lag after its hand-out (`settleVisitLag`)
 * while the worker starts its next queued visit as soon as one is done (with one slot it would idle
 * from its result's arrival to the apply). See tools/cala-eval/results/2026-11-28-repeatable-pins-and-slots.md.
 */
export const SETTLE_VISIT_DEPTH = 2;

/**
 * The visit slots' capacity over the settle's visit rate that `settleVisitLag` keeps: a slot applied
 * at its due point goes out again at once, so with no margin every late result would push the
 * visits owed up for the rest of the pass; with it, the slots catch up after one.
 */
export const SETTLE_VISIT_HEADROOM = 1.25;

/**
 * Settle frames between a visit's hand-out and the apply of its result under a repeatable run
 * (`Settle.bar`): whole pieces, as many as keep `slots` visit slots able to make
 * `SETTLE_VISIT_HEADROOM x rate` visits per frame fed (`slots / lag >= 1.25 rate`), at least one piece.
 */
export function settleVisitLag(slots: number, rate: number): number {
  const piece = SETTLE.observePiece;
  const pieces = rate > 0 ? Math.floor(slots / (rate * SETTLE_VISIT_HEADROOM * piece) + 1e-9) : 1;
  return piece * Math.max(1, pieces);
}

/** The Final settle of the current run, driven by `SlowRunner`'s messages. */
export class FinalSettleDriver {
  constructor(private readonly r: FinalSettleHost) {}

  state: Settle | null = null;

  /**
   * The look-back workers the Final settle asks: worker 0, and on a recording's
   * factors every pool worker in the settle that was switched to them.
   */
  private finalSettlePorts(): number[] {
    if (!this.r.factorSource) return [0];
    return [0, ...this.r.settlePorts().filter((i) => this.r.lbFactors[i])];
  }

  /**
   * The Final settle reads the recording, on worker 0 alone: its requests wait
   * for final inputs (`final`) and are relayed with one prepared ahead
   * (`settleNext`). On factors (a live stream's, or a recording's, possibly
   * on the whole pool) neither: the factors hold the frames Discover
   * preprocessed itself, ready before the settle starts, and the pooled
   * settle keeps one plain request out per worker.
   */
  private relayed(): boolean {
    return !this.r.factorLive;
  }

  /** A Final settle request is out to some look-back worker. */
  private finalSettleOut(): boolean {
    return this.r.lbReqs.some((q) => q?.kind === 'end');
  }

  /**
   * A pool worker failed in the Final settle: left out for the rest of the run;
   * its request's frames go back to the feed for another worker (or worker 0).
   */
  finalSettlePortFailed(req: LookbackReq, message: string): void {
    this.r.lbPortOff[req.port] = true;
    this.state?.feed.putBack(req.items.map((it) => it.frame));
    console.warn(`cala end settle look-back worker ${req.port} stopped: ${message}`);
    this.r.status(0, 0);
  }

  /** Discover's last frame with look-back on: settle (see `settlePump`). */
  startFinalSettle(recording = this.r.streamFrames): void {
    const loop = this.r.loop!;
    loop.setEditScope('refine');
    this.r.scope = 'refine';
    // Review candidates would wait for every visit out; Discover is over.
    this.r.reviewed = [];
    this.r.bgSettleStop();
    // Requests of Discover's look-back still out are dropped (their late answers are ignored).
    this.r.cancelRequests();
    // The frames Discover read: the recording (stream index = file frame).
    const init = this.r.init;
    const rp = init ? runParams(init.params) : null;
    const engine = rp?.engine.settle ?? null;
    const plan = truncatePlan(
      settlePlan(recording, engine?.final_max_frames ?? 0),
      init?.settleFraction ?? 1,
    );
    // The window engine on factors only (a `?factors=file` run that reads the file feeds frames).
    const windows =
      engine?.on_factors_engine === 'window' && this.r.factorLive && this.r.factorWindows
        ? windowPlan(
            this.r.factorWindows.filter((w) => w.start < recording),
            engine.final_max_frames,
            init?.settleFraction ?? 1,
          )
        : null;
    const feed = new SettleFeed(
      windows ? windows.map((w) => ({ start: w.start, end: w.start + w.frames })) : plan,
    );
    this.state = {
      phase: 'sweep',
      feed,
      fed: 0,
      recording,
      nextCheck: SETTLE.checkEvery,
      prev: null,
      moving: null,
      finalSteps: 0,
      finalWork0: 0,
      finalJobs0: 0,
      stop: false,
      statusAt: this.r.now(),
      served: new Set(),
      v: {
        // (The window engine is budgeted per window, not per frame.)
        rate: this.r.parallel && !windows ? this.r.settleRate : 0,
        handed: 0,
        paidAtEnd: 0,
        unpaid: 0,
        owedMax: 0,
        holds: 0,
        heldMs: 0,
        starved: 0,
        finalRound: 0,
      },
      answers: [],
      holdSince: null,
      payFrom: null,
      allDue: false,
      holdOwed: false,
      ordered: this.r.repeatable,
      bar: null,
      win: windows
        ? {
            windows,
            next: 0,
            paying: false,
            sweepsPerWindow: engine?.on_factors_window_sweeps ?? 0,
            sweeps: 0,
            routes: {
              projected: 0,
              rebuilt: 0,
              cropPx: 0,
              refines: rp?.params.settle.on_factors.window_refines ?? 0,
              sweeps: 0,
              sweepsPlanned: 0,
            },
            taken: 0,
            ready: null,
          }
        : null,
    };
    if (this.r.repeatable && this.r.parallel) {
      this.r.setVisitDepth(SETTLE_VISIT_DEPTH);
      this.state.bar = new ApplyBarrier<VisitToOwner>(
        settleVisitLag(this.r.busy.length, this.r.settleRate),
      );
    }
    // The look-back worker solves with the library Discover ended with
    // (qc_eval publishes it before the settle); the first checkpoint's reference.
    this.state.prev = this.checkpointLibrary(loop);
    this.r.status(0, 0);
    this.settlePump();
  }

  /**
   * Publish the slow loop's current library (`finalize`) and return its
   * unit-peak footprints (a settle checkpoint).
   */
  private checkpointLibrary(loop: SlowLoopLike): ReturnType<typeof unitFootprints> {
    const lib = this.r.clock.span('end', () => this.r.tm('end.finalize', () => loop.finalize()));
    const tu = this.r.dt ? this.r.now() : 0;
    const fps = unitFootprints({
      ids: lib.ids(),
      starts: lib.supportStarts(),
      pixels: lib.supportPixels(),
      values: lib.footprintValues(),
    });
    this.r.dt?.add('end.unitFootprints', this.r.now() - tu);
    this.r.publish(lib);
    return fps;
  }

  /** A checkpoint: publish, and count the cells that moved more than `SETTLE.movingK` x their noise since the last. */
  private settleCheckpoint(loop: SlowLoopLike, d: Settle): void {
    const now = this.r.tm('end.checkpoint', () => this.checkpointLibrary(loop));
    const noise = this.r.tm('end.footprintNoise', () => noiseMap(loop.footprintNoise()));
    if (d.prev) {
      const m = this.r.tm('end.moved', () =>
        movedAgainstNoise(d.prev!, now, noise, SETTLE.movingK),
      );
      d.moving = { cells: m.cells, above: m.aboveK };
    }
    this.r.tm('end.stillMoving', () => this.noteStillMoving(loop, d.prev, now));
    d.prev = now;
  }

  /**
   * The per-cell "still moving" hint of the step between two checkpoints
   * (see `stillMovingRatios`); every checkpoint spans the same number of
   * frames, so values mean the same at every Final-settle level.
   */
  private noteStillMoving(
    loop: SlowLoopLike,
    before: ReturnType<typeof unitFootprints> | null,
    after: ReturnType<typeof unitFootprints>,
  ): void {
    if (!before) return;
    this.r.stillMoving = stillMovingRatios(before, after, (id, px) =>
      loop.footprintNoiseOn(id, px),
    );
  }

  /**
   * Settling, event-driven (qc_eval's `LookBack::settle`): the next `SETTLE.batch` frames of the plan go to the look-back
   * worker; an answer is observed through the ordinary `observe` (the next
   * request is already out), and then earns its visits (`step` at the summed
   * budget here; with visit workers, the due tiles are handed out). A
   * checkpoint every `SETTLE.checkEvery` frames publishes the library. When
   * the plan is fed (or look-back fails), a last round of visits on every
   * tile, then the final library. A Stop publishes the final library once
   * the visits out are back.
   */
  settlePump(): void {
    this.r.clock.span('end', () => this.settlePumpInner());
  }

  private settlePumpInner(): void {
    const d = this.state;
    const loop = this.r.loop;
    const init = this.r.init;
    if (!d || !loop || !init) return;
    if (d.stop) {
      // Answers not yet observed are not: their buffers go back.
      for (const a of d.answers.splice(0)) this.r.releaseFrames(a.msg, a.req.port);
      if (d.holdSince !== null) {
        d.v.heldMs += this.r.now() - d.holdSince;
        d.holdSince = null;
      }
      if (this.drained(d)) this.finishFinalSettle();
      return;
    }
    if (d.phase === 'sweep') {
      // (Each returns true once its pass is over: every frame or window fed, or look-back failed.)
      if (!(d.win ? this.windowPump(loop, d, d.win) : this.framePump(loop, d))) return;
      // The visits the pass earned and could not hand out in time, before the last round.
      if (!this.settlePaid(loop, d)) return;
      d.phase = 'final';
      d.finalWork0 = loop.work;
      d.finalJobs0 = this.r.jobs;
      loop.markAllDue();
      this.r.status(0, 0);
    }
    // The last round of visits.
    if (!this.drained(d)) return;
    if (this.r.parallel) {
      this.r.housekeep();
      // The same cap as without workers (`SETTLE.finalSteps` budgets of work):
      // visits keep making tiles due again, so "until none is due" may not end.
      const capped =
        loop.work - d.finalWork0 >= init.budget * SETTLE.finalSteps ||
        this.r.jobs - d.finalJobs0 >= SETTLE.finalVisitsMax;
      const n = capped ? 0 : this.handOut(d);
      d.v.finalRound += n;
      if (n > 0) return;
    } else if (d.finalSteps === 0) {
      d.finalSteps++;
      const lib = loop.step(init.budget * SETTLE.finalSteps);
      if (lib) this.r.publish(lib);
    }
    this.finishFinalSettle();
  }

  /**
   * The frame engine's sweep: the next requests out (relayed on the recording, one per worker on
   * factors). True once nothing is out or waiting and the plan is fed (or look-back failed).
   */
  private framePump(loop: SlowLoopLike, d: Settle): boolean {
    const failed = this.r.lbError !== undefined || !this.r.lbPort;
    // A worker whose answer waits to be observed gets its next request when that begins.
    const waiting = (i: number) => d.answers.some((a) => a.req.port === i && !a.begun);
    if (this.relayed()) {
      if (failed) this.r.dropHeld();
      else if (!this.r.lbReqs[0] && !waiting(0)) this.settleNext();
    } else if (!failed)
      for (const i of this.finalSettlePorts()) {
        if (d.feed.done) break;
        if (!this.r.lbReqs[i] && !waiting(i)) this.settleRequest(i);
      }
    if (
      !this.finalSettleOut() &&
      !this.r.lbHeld &&
      d.answers.length === 0 &&
      (d.feed.done || failed)
    )
      return true;
    this.resumeHead(loop, d);
    return false;
  }

  /**
   * The window engine's sweep: the window taken up last pays its visits (`windowVisits`), then
   * its library is published (a checkpoint when one is due) and the next window's answer, if in,
   * is taken up. The first window goes out here; each later one as the window before it is taken
   * up. True once every window is fed (or look-back failed) and nothing is out or waiting.
   */
  private windowPump(loop: SlowLoopLike, d: Settle, w: WindowSettle): boolean {
    for (;;) {
      if (w.paying) {
        if (!this.windowVisits(d, w)) return false;
        w.paying = false;
        this.windowPublish(loop, d);
      }
      if (w.ready) {
        const { msg, req } = w.ready;
        w.ready = null;
        this.windowTakeUp(loop, d, w, msg, req);
        continue;
      }
      if (this.finalSettleOut()) return false;
      if (this.windowFailed() || w.next >= w.windows.length) return true;
      this.r.sendWindow(0, w.windows[w.next++]);
      return false;
    }
  }

  /** Look-back failed: no further window goes out. */
  private windowFailed(): boolean {
    return this.r.lbError !== undefined || !this.r.lbPort;
  }

  /**
   * A window answer (`LookbackToSlow` `window`) to `req`: taken up now, or held while the window
   * before is still paying (`windowPump` takes it up once that one is published). After a Stop it
   * is ignored. The caller pumps the settle next.
   */
  windowAnswer(
    loop: SlowLoopLike,
    d: Settle,
    msg: Extract<LookbackToSlow, { type: 'window' }>,
    req: LookbackReq,
  ): void {
    const w = d.win!;
    const asked = req.window!;
    if (d.stop) return;
    if (msg.start !== asked.start || msg.count !== asked.frames)
      throw new Error(
        `settle: window ${msg.start}+${msg.count} for a request of ${asked.start}+${asked.frames}`,
      );
    if (msg.version !== (req.libVersion ?? 0))
      throw new Error(
        `settle: window ${msg.start} solved with library ${msg.version}, sent with ${req.libVersion ?? 0}`,
      );
    if (w.paying || w.ready) {
      if (w.ready) throw new Error('settle: a second window answer while one waits');
      w.ready = { msg, req };
      return;
    }
    this.windowTakeUp(loop, d, w, msg, req);
  }

  /**
   * Take up window answer `msg`: the next window goes out first (`sendWindow`, with the library
   * published last), then this one goes into the slow loop whole (`observeWindow`; version 0,
   * nothing solved, is fed but not observed) and its first sweep starts (`windowVisits` hands it
   * out; without visit workers every tile is made due and stepped with the frame engine's budget
   * per frame).
   */
  private windowTakeUp(
    loop: SlowLoopLike,
    d: Settle,
    w: WindowSettle,
    msg: Extract<LookbackToSlow, { type: 'window' }>,
    req: LookbackReq,
  ): void {
    w.taken++;
    if (!this.windowFailed() && w.next < w.windows.length && !this.finalSettleOut())
      this.r.tm('end.sendWindow', () => this.r.sendWindow(0, w.windows[w.next++]));
    d.served.add(req.port);
    if (d.ordered) this.r.detAnswer(req, msg);
    let fit = 0;
    if (msg.version !== 0) {
      const te = this.r.dt ? this.r.now() : 0;
      fit = loop.observeWindow(msg.factors, msg.version, msg.traces, msg.background);
      if (msg.projected) w.routes.projected++;
      else w.routes.rebuilt++;
      w.routes.cropPx = msg.cropPx;
      if (this.r.dt) {
        this.r.dt.add('end.observeWindow', this.r.now() - te);
        this.r.dt.add('end.observeWindow#', 1);
      }
    }
    // (0 also when every frame of the window was held out; the version gone is the usual case.)
    if (fit === 0) this.r.skipped += msg.count;
    d.fed += msg.count;
    w.paying = true;
    if (this.r.parallel) {
      w.sweeps = 0;
      w.routes.sweepsPlanned += w.sweepsPerWindow;
      this.windowSweepNext(w);
      this.r.housekeep();
      if (d.bar) this.windowRound(d);
      else this.windowVisitsLive(d, w);
    } else {
      loop.markAllDue();
      if (fit > 0) {
        const lib = loop.step(this.r.init!.budget * msg.count);
        if (lib) this.r.publish(lib);
      }
    }
    if (this.r.now() - d.statusAt >= 250) {
      d.statusAt = this.r.now();
      this.r.status(0, 0);
    }
  }

  /**
   * The window's visits: true when the window is paid, i.e. its sweeps are made and every visit is
   * back. Under `Settle.bar` a round goes out whenever every visit out is back and applied (the
   * next sweep once one reached every tile); else `windowVisitsLive`.
   */
  private windowVisits(d: Settle, w: WindowSettle): boolean {
    if (!this.r.parallel || d.stop) return true;
    if (!d.bar) return this.windowVisitsLive(d, w);
    if (!this.drained(d)) return false;
    const loop = this.r.loop!;
    for (;;) {
      if (loop.sweepLeft() > 0 && this.windowRound(d) > 0) return false;
      if (!this.windowSweepNext(w)) return true;
    }
  }

  /**
   * `windowVisits` with results applied as they come (no `Settle.bar`): every free slot gets a
   * visit of the sweep, and the next sweep starts once this one reached every tile, even with
   * visits out. True once the sweeps are made and every visit is back.
   */
  private windowVisitsLive(d: Settle, w: WindowSettle): boolean {
    const loop = this.r.loop!;
    for (;;) {
      if (loop.sweepLeft() > 0) this.windowDispatch(d);
      if (!this.windowSweepNext(w)) break;
    }
    // `?debug`: a free slot left free with a visit out (every tile left in the sweep is
    // blocked by a visit out).
    const busy = this.r.busy.filter((x) => x).length;
    if (this.r.dt && busy > 0 && busy < this.r.busy.length && loop.sweepLeft() > 0)
      this.r.dt.add('end.take.blocked', 1);
    return busy === 0;
  }

  /**
   * The window's next sweep: once the sweep before reached every tile (`sweepLeft` 0) and fewer
   * than `WindowSettle.sweepsPerWindow` were started, every tile is made due again. True when it
   * started one.
   */
  private windowSweepNext(w: WindowSettle): boolean {
    const loop = this.r.loop!;
    if (loop.sweepLeft() > 0 || w.sweeps >= w.sweepsPerWindow) return false;
    loop.sweepStart();
    w.sweeps++;
    w.routes.sweeps++;
    return true;
  }

  /** A round of the window's visits, only with every slot free. Returns the visits handed out. */
  private windowRound(d: Settle): number {
    if (this.r.busy.some((b) => b)) return 0;
    return this.windowDispatch(d);
  }

  /** Hand out a visit of the sweep to every free slot (counted in `SettleVisits.handed`). */
  private windowDispatch(d: Settle): number {
    if (d.stop) return 0;
    const n = this.handOut(d);
    d.v.handed += n;
    return n;
  }

  /** After a window's visits: a checkpoint when one is due, else the library published. */
  private windowPublish(loop: SlowLoopLike, d: Settle): void {
    loop.sweepEnd();
    if (d.fed >= d.nextCheck) {
      while (d.nextCheck <= d.fed) d.nextCheck += SETTLE.checkEvery;
      this.settleCheckpoint(loop, d);
    } else this.r.publish(this.r.tm('end.finalize', () => loop.finalize()));
    this.r.status(0, 0);
  }

  /**
   * `dispatch`, and under `Settle.bar` the visits handed out go on its ledger in slot order (the
   * order handed out), keyed by visit worker with the slot as `id`: a worker answers its queue in
   * order, so a result is the oldest not back on its worker (`visitArrived`).
   */
  private handOut(d: Settle, limit?: number): number {
    const bar = d.bar;
    if (!bar) return this.r.dispatch(limit);
    const idle = this.r.busy.map((b) => !b);
    const n = this.r.dispatch(limit);
    this.r.busy.forEach((b, i) => {
      if (b && idle[i]) bar.issue('visit', i % this.r.visitWorkers, d.fed, i);
    });
    return n;
  }

  /**
   * No visit is out: true at once without `Settle.bar` when no visit worker is busy; under it,
   * once every visit out is back, they are applied in hand-out order first (false until then;
   * `visitArrived` resumes the settle).
   */
  private drained(d: Settle): boolean {
    const bar = d.bar;
    if (!bar) return !this.r.busy.some((b) => b);
    if (!bar.ready(Infinity)) return false;
    this.applyHeld(d, Infinity);
    return true;
  }

  /**
   * Apply the visits due by `fed` frames, in hand-out order (all of them are back), then
   * housekeep. Returns whether any was applied.
   */
  private applyHeld(d: Settle, fed: number): boolean {
    const due = d.bar!.takeDue(fed);
    for (const it of due) this.r.applyVisit(it.id, it.result!);
    if (due.length > 0) this.r.housekeep();
    return due.length > 0;
  }

  /**
   * Under `Settle.bar`, before the next piece: the visits due by the frames fed so far are
   * applied and their workers handed the next at once, then, while too many visits are owed
   * (`settleOwedTooMuch`), the oldest out is applied and the next handed out. False when one of
   * them is not back yet (the settle holds; `visitArrived` resumes it).
   */
  private settleBarrierStep(d: Settle): boolean {
    const bar = d.bar!;
    d.holdOwed = false;
    if (!bar.ready(d.fed)) return false;
    // Handed out only after an apply: how often this step is re-entered depends on timing.
    if (this.applyHeld(d, d.fed)) this.settleDispatch(d);
    while (this.settleOwedTooMuch(d)) {
      const oldest = bar.nextDue();
      if (!bar.ready(oldest)) {
        d.holdOwed = true;
        return false;
      }
      this.applyHeld(d, oldest);
      this.settleDispatch(d);
    }
    return true;
  }

  /**
   * A visit result from visit worker `i` in the Final settle of a repeatable run: held on the
   * ledger as the oldest visit out on that worker (false: not one of its visits, the caller applies
   * it). A settle that waits for it goes on.
   */
  visitArrived(i: number, msg: VisitToOwner): boolean {
    const d = this.state;
    if (!d?.bar || !d.bar.arrive('visit', i, msg)) return false;
    const loop = this.r.loop;
    if (!loop) return true;
    if (d.holdSince !== null) this.r.clock.span('end', () => this.settleObserve(loop, d));
    else if (d.answers.length === 0 && d.bar.ready(Infinity)) this.settlePump();
    return true;
  }

  /**
   * The head answer may be observed: always, except in a repeatable run: once no Final
   * settle request sent before it is still unanswered (answers in request order).
   */
  private headReady(a: SettleAnswer): boolean {
    if (!this.state?.ordered) return true;
    const id = a.req.id;
    if (this.r.lbHeld && this.r.lbHeld.id < id) return false;
    return !this.r.lbReqs.some((q) => q?.kind === 'end' && q.id < id);
  }

  /**
   * A settle answer came: queued (in request order under a repeatable run), and observed now if
   * nothing is being observed.
   */
  settleAnswer(loop: SlowLoopLike, d: Settle, a: SettleAnswer): void {
    if (!d.ordered) {
      d.answers.push(a);
      if (d.answers.length === 1) this.settleObserve(loop, d);
      return;
    }
    const at = d.answers.findIndex((x) => x.req.id > a.req.id);
    if (at < 0) d.answers.push(a);
    else d.answers.splice(at, 0, a);
    const head = d.answers[0];
    if (!head.begun && d.holdSince === null) this.settleObserve(loop, d);
  }

  /**
   * The head answer waits for an earlier request (`headReady`) that is no longer out: that request
   * failed (an error or a timeout), so no arrival will begin the head; begin it here. A no-op
   * otherwise: in a run without failures the head that becomes ready is begun by the arrival that
   * made it ready (`settleAnswer`, `settleObserve`).
   */
  private resumeHead(loop: SlowLoopLike, d: Settle): void {
    const head = d.answers[0];
    if (head && !head.begun && d.holdSince === null && this.headReady(head))
      this.settleObserve(loop, d);
  }

  /** The settle counts its visits against a rate (`SETTLE.visitRate`; visit workers only). */
  private settleMetered(d: Settle): boolean {
    return d.v.rate > 0 && this.r.parallel;
  }

  /** Visits the settle's frames earned, not handed out and not expired (Infinity: no rate). */
  private settleOwed(d: Settle): number {
    if (!this.settleMetered(d)) return Infinity;
    // (The small slack keeps a product such as 0.4 x 160 from rounding down a whole visit.)
    return Math.floor(d.v.rate * d.fed + 1e-9) - d.v.handed - d.v.unpaid;
  }

  /**
   * Hand out the settle's visits (the window engine: `windowDispatch` while a window pays). The
   * frame engine's go to every idle visit worker, at most the visits owed; credit that finds
   * nothing due is kept for later frames, so the pass hands out `floor(rate x fed)` in all
   * (`settlePaid`).
   */
  settleDispatch(d: Settle): void {
    if (d.stop) return;
    // The window engine hands out its sweeps only while a window pays, counted there.
    if (d.win) {
      if (d.win.paying && !d.bar) this.windowDispatch(d);
      return;
    }
    const owed = this.settleOwed(d);
    const n = this.handOut(d, owed);
    if (!this.settleMetered(d)) return;
    d.v.handed += n;
    const left = owed - n;
    d.v.owedMax = Math.max(d.v.owedMax, left);
    if (left > 0 && d.payFrom === null && !this.r.busy.some((b) => b)) d.v.starved++;
  }

  /**
   * The settle's observation waits between pieces: more than `SETTLE.visitOwedFrames` frames'
   * worth of visits is owed and a visit is out (its result frees a worker for the next). So a
   * settle whose visit workers fall behind waits for them, rather than handing out fewer visits
   * per frame. With nothing out, nothing waits (the credit is carried; see `settleDispatch`).
   */
  private settleOwedTooMuch(d: Settle): boolean {
    return (
      this.settleMetered(d) &&
      !d.stop &&
      this.settleOwed(d) > d.v.rate * SETTLE.visitOwedFrames &&
      (d.bar ? d.bar.size > 0 : this.r.busy.some((b) => b))
    );
  }

  /**
   * After the pass's last answer: hand out what it still owes (waiting for visits out; with
   * nothing due, every tile is made due first, as the last round does anyway). Returns true when
   * the last round may start.
   */
  private settlePaid(loop: SlowLoopLike, d: Settle): boolean {
    if (!this.settleMetered(d) || d.stop) return true;
    if (d.bar && !this.drained(d)) return false;
    d.payFrom ??= d.v.handed;
    const done = (): boolean => {
      d.v.paidAtEnd = d.v.handed - (d.payFrom ?? d.v.handed);
      return true;
    };
    if (this.settleOwed(d) <= 0) return done();
    this.settleDispatch(d);
    if (this.r.busy.some((b) => b)) return false;
    if (!d.allDue && this.settleOwed(d) > 0) {
      d.allDue = true;
      loop.markAllDue();
      this.settleDispatch(d);
      if (this.r.busy.some((b) => b)) return false;
    }
    d.v.unpaid += Math.max(0, this.settleOwed(d));
    return done();
  }

  /**
   * The settle's next request out: the held one is cued (or, with none, a
   * request goes out), at the point where the request itself would go;
   * and the one after it goes out held, to be read and preprocessed while
   * the slow worker works on the answer in hand. Frames and order are those of a plain request, and each request is solved
   * with the library a plain request would use.
   */
  private settleNext(): void {
    const d = this.state!;
    if (d.stop) return;
    if (this.r.lbHeld) this.r.solveHeld();
    else this.settleRequest(0);
    if (this.r.lbReqs[0]) this.settleRequest(0, true);
  }

  /**
   * The next settle frames to look-back worker `port` (`hold`, worker 0 on the
   * recording: prepared ahead, see `settleNext`).
   */
  private settleRequest(port = 0, hold = false): void {
    const d = this.state!;
    const frames = d.feed.take(SETTLE.batch);
    if (frames.length === 0) return;
    const flat = new Float64Array(3 * frames.length);
    frames.forEach((f, i) => {
      flat[3 * i] = f.frame;
      flat[3 * i + 1] = f.block;
    });
    const items = frames.map((f) => ({ frame: f.frame, ids: new Float64Array(0) }));
    this.r.sendRequest(port, 'end', flat, items, undefined, hold);
  }

  /**
   * Observe the settle's answers, oldest first. As an answer begins, its worker's next request
   * goes out (on the recording, the held one is cued and the next prepared, `settleNext`); then its frames go through `observe` in pieces of
   * `SETTLE.observePiece`, each followed by the visits they earned. While a visit is out the
   * worker gives way between pieces (`defer`), so visit results are applied within an answer
   * and the visit workers get their next visits without waiting for the whole answer. While too
   * many visits are owed (`settleOwedTooMuch`) it waits for the next result (`handleVisit`
   * resumes it). Without visit workers an answer is observed in one go.
   */
  settleObserve(loop: SlowLoopLike, d: Settle): void {
    for (;;) {
      if (this.state !== d || d.stop) return;
      const a = d.answers[0];
      if (!a) {
        this.settlePump();
        return;
      }
      if (!a.begun) {
        // (A later request's answer waits for the earlier one: its arrival resumes here, or its
        // failure, through `settlePump`'s `resumeHead`.)
        if (!this.headReady(a)) return;
        a.begun = true;
        if (d.ordered) this.r.detAnswer(a.req, a.msg);
        this.settleNextFor(d, a.req.port);
      }
      while (a.next < a.msg.count) {
        if (d.bar ? !this.settleBarrierStep(d) : this.settleOwedTooMuch(d)) {
          if (d.holdSince === null) {
            d.holdSince = this.r.now();
            d.v.holds++;
            if (d.holdOwed) d.v.holdsOwed = (d.v.holdsOwed ?? 0) + 1;
          }
          return;
        }
        if (d.holdSince !== null) {
          d.v.heldMs += this.r.now() - d.holdSince;
          d.holdSince = null;
        }
        const n = this.r.parallel ? SETTLE.observePiece : a.msg.count;
        this.observeSettle(loop, d, a, n);
        if (this.state !== d || d.stop) return;
        if (a.next < a.msg.count && this.r.parallel && this.r.busy.some((b) => b)) {
          this.r.defer(() => {
            try {
              // (A hold is resumed by the visit result that ends it, not here.)
              if (this.state === d && !d.stop && d.holdSince === null)
                this.r.clock.span('end', () => this.settleObserve(loop, d));
            } catch (err) {
              this.r.fail(err);
            }
          });
          return;
        }
      }
      d.answers.shift();
      this.r.releaseFrames(a.msg, a.req.port);
    }
  }

  /** As a settle answer from look-back worker `port` begins: that worker's next request. */
  private settleNextFor(d: Settle, port: number): void {
    if (this.relayed()) {
      // The next request is solved first (and the one after it prepared): the look-back
      // worker works on them while these frames are observed here. Not gated on the feed:
      // the last batch may be held while the feed is already done.
      if (!d.stop) this.r.tm('end.request', () => this.settleNext());
      return;
    }
    // The pooled settle on factors: the next request to this worker.
    const next =
      !d.stop &&
      !d.feed.done &&
      this.r.lbError === undefined &&
      !this.r.lbReqs[port] &&
      this.finalSettlePorts().includes(port);
    if (next) this.r.tm('end.request', () => this.settleRequest(port));
  }

  /** The next `n` frames of settle answer `a` through `observe`, then the visits they earn. */
  private observeSettle(loop: SlowLoopLike, d: Settle, a: SettleAnswer, n: number): void {
    const init = this.r.init!;
    const { msg, req } = a;
    const items = req.items;
    const px = init.width * init.height;
    const bg = msg.background;
    const nb = bg && msg.count > 0 ? bg.length / msg.count : 0;
    const end = Math.min(msg.count, a.next + Math.max(1, n));
    let ok = 0;
    // Version 0: the worker had no library yet, nothing was solved.
    if (msg.version !== 0)
      for (let i = a.next; i < end; i++) {
        // The stream index is required with look-back on; nothing reads it after Discover.
        const te = this.r.dt ? this.r.now() : 0;
        const seen = loop.observe(
          msg.frames.subarray(i * px, (i + 1) * px),
          msg.version,
          msg.traces.subarray(i * msg.cells, (i + 1) * msg.cells),
          bg?.subarray(i * nb, (i + 1) * nb),
          items[i].frame,
        );
        if (this.r.dt) {
          this.r.dt.add('end.observe', this.r.now() - te);
          this.r.dt.add('end.observe#', 1);
        }
        if (seen) ok++;
        else this.r.skipped++;
      }
    d.fed += end - a.next;
    a.next = end;
    if (this.r.parallel) {
      this.r.housekeep();
      this.settleDispatch(d);
    } else if (ok > 0) {
      const lib = loop.step(init.budget * ok);
      if (lib) this.r.publish(lib);
    }
    if (d.fed >= d.nextCheck) {
      d.nextCheck += SETTLE.checkEvery;
      this.settleCheckpoint(loop, d);
    }
    if (this.r.now() - d.statusAt >= 250) {
      d.statusAt = this.r.now();
      this.r.status(0, 0);
    }
  }

  /** The window engine's window whose visits are out (its index in the plan; null: none). */
  windowAt(): number | null {
    const w = this.state?.win;
    return w && w.taken > 0 ? w.taken - 1 : null;
  }

  private finishFinalSettle(): void {
    // (A Stop inside a window leaves its sweep on; nothing after the settle is held back by it.)
    this.r.loop?.sweepEnd();
    const d = this.state;
    if (d) this.r.settleStatus = this.r.settleView(d, true);
    if (d?.win) this.r.loop?.holdLibrary(0);
    // Every visit is back and applied (`drained`): one slot per worker again.
    if (d?.bar) this.r.setVisitDepth(1);
    this.state = null;
    this.r.finish();
  }
}

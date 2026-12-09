/**
 * The look-back worker's message handling (`workers/lookback-worker.ts` is
 * its thin shell): one run at a time, the main thread's messages in order,
 * and the slow worker's requests one after another on a chain of their own
 * (a request may wait for rows the main thread has not sent yet, which must
 * not hold up those rows). The two come on separate channels, in no fixed
 * order between them: what the slow worker sends for a run whose `begin` has
 * not been handled yet waits for it. Pure apart from the frame servers it is
 * given, so it is unit-tested with fakes and scripted ports.
 *
 * Requests are served by the run's frame server (`ServerSlot`): the
 * recording's `LookbackReader`, or a `FactorReader` on a run's factors (a
 * live stream's from its `begin`, or a recording's after `factors`, which
 * swaps the server on the request chain, so a request still out finishes on
 * the recording first).
 *
 * The end settle on the recording (requests with `final`, worker 0) adds two
 * things:
 *
 *  - **Final inputs.** It reads nothing before the main thread says the
 *    inputs are final (`final`: Discover's last back state and the flat
 *    field's last map are in). Otherwise the first settle blocks would start
 *    from whichever state had arrived, which depends on machine speed. A
 *    request served from factors never waits: the factors hold the frames
 *    Discover itself preprocessed, so back state and flat field play no part.
 *  - **Prepare ahead, solve on cue.** A `hold` request is read and
 *    preprocessed at once, then waits for its `solve` (or `drop`). The slow
 *    worker sends `solve` at the point an unheld request would go, so the
 *    library a request is solved with is the newest that arrived before the
 *    `solve`, while the reading and preprocessing overlap with the slow
 *    worker's work on the preceding answer. (The slow worker
 *    holds only recording requests; were a factor server's request held, it
 *    would wait for its cue and then be served whole, with the same library.)
 *
 * The Final settle's window engine sends `window` requests instead: a whole
 * factor window, solved by a factor server on the same request chain.
 *
 * Discover's look-back on factors (`discover-factors`, worker 0): requests with `at` go to a
 * `FactorReader` on the run's `FactorTap` (fed by the compress worker, `handleTap`), apart from
 * the slot, which keeps serving the Final settle (the recording, or the factors after a `factors`
 * swap). When the factors cannot serve such a request (`FactorsUnavailable`: given up, or a frame
 * that never reached the compressor), it and every later one read the recording, and the answer
 * says why (`fileReason`); with no recording (a live stream) the request fails.
 */
import { lookbackFrames, type LookbackPrepared, type LookbackSolved } from './lookback-reader.ts';
import type { FrameServer } from './factor-reader.ts';
import { FactorsUnavailable, FactorTap } from './factor-tap.ts';
import type { CompressToLookback } from '../workers/compress-types.ts';
import type { FlatFieldMap } from './flat-field.ts';
import type { SessionTransform } from './session-boundary.ts';
import { ServerSlot } from './server-slot.ts';
import { LOOKBACK } from './slow-runner.ts';
import type {
  FactorSource,
  LookbackPins,
  LookbackToMain,
  LookbackToSlow,
  MainToLookback,
  SlowToLookback,
} from '../workers/lookback-types.ts';
import { errMsg } from './errors.ts';

/** What the service needs of `LookbackReader` (a frame server that also splits `serve`). */
export interface LookbackReaderLike extends FrameServer {
  pushRows(
    start: number,
    dy: ArrayLike<number>,
    dx: ArrayLike<number>,
    flags: ArrayLike<number>,
    offset: ArrayLike<number>,
    gain: ArrayLike<number>,
  ): void;
  setBackState(state: Uint8Array, frame?: number): void;
  setSession(index: number, transform: SessionTransform): void;
  setFlatField(map: FlatFieldMap | null, seq?: number): void;
  /** The run's resolved params (`run-params.ts`): its motion corrector and trace engine follow them. */
  setParams(params: string): void;
  /** Keep region `version` (1 = kept), ahead of the requests issued under it. */
  setKeep(version: number, mask: Uint8Array): void;
  /** Serve the next requests under keep region `version` (undefined: the sensor FOV mask). */
  useKeep(version: number | undefined): void;
  /** Frames the trace solve met with a non-finite pixel so far. */
  readonly framesWithMissing: number;
  applyLibrary(upTo?: number): void;
  prepare(
    frames: { frame: number; block: number }[],
    out: Float32Array,
    pins?: LookbackPins,
  ): Promise<LookbackPrepared>;
  solve(p: LookbackPrepared, skip?: ArrayLike<number>): LookbackSolved;
}

/** What the service needs of `StagePool`. */
export interface FramePoolLike {
  acquire(): Promise<Float32Array>;
  release(buf: Float32Array): void;
}

export interface LookbackServiceDeps {
  /**
   * Open the source of a `begin`: its frame server, the recording's reader
   * (the same object; null on factors) and the frame-buffer pool.
   */
  open(msg: Extract<MainToLookback, { type: 'begin' }>): Promise<{
    server: FrameServer;
    reader: LookbackReaderLike | null;
    pool: FramePoolLike;
    dispose?: () => void;
  }>;
  /** A frame server on a run's factors (`factors` from the slow worker). */
  factorServer(f: FactorSource['factors']): FrameServer;
  /** Discover's look-back on factors: a frame server on `tap` (`FactorReader` with the tap), once a frame came. */
  tapServer?(tap: FactorTap): FrameServer;
  /**
   * The run's resolved params (the factor servers' solvers are built from them); null at a
   * `begin` without them, so no request of that run is solved with an earlier run's.
   */
  params?(params: string | null): void;
  postSlow(msg: LookbackToSlow, transfer: Transferable[]): void;
  postMain(msg: LookbackToMain): void;
  now?: () => number;
}

/** A `hold` request's cue: solve it, drop it unanswered, or answer it with the error that stopped its cue (`Run.cueErrors`). */
type Cue = 'solve' | 'drop' | 'fail';

interface Opened {
  slot: ServerSlot;
  reader: LookbackReaderLike | null;
  pool: FramePoolLike;
}

interface Run {
  session: number;
  ready: Promise<Opened>;
  dispose?: () => void;
  opened: Opened | null;
  /** Servers the slot replaced, disposed with the run. */
  retired: FrameServer[];
  stopped: boolean;
  /** The main thread said the inputs are final (`final`). */
  final: boolean;
  finalWaiters: (() => void)[];
  /** Cues that came before their request was waiting for one, and the waits. */
  cues: Map<number, Cue>;
  /** The error a `fail` cue of request `id` answers with. */
  cueErrors: Map<number, unknown>;
  cueWaiters: Map<number, (c: Cue) => void>;
  /** The compress worker's tap of this run (`handleTap`). */
  tap: FactorTap;
  /**
   * Discover's look-back reads the factors (`discover-factors`): its server (null until the first
   * request), and why it reads the file instead (null: it does not).
   */
  discover: { server: FrameServer | null; fileReason: string | null } | null;
  /** The newest libraries (oldest first), for a Discover server built after they came. */
  libs: { version: number; bytes: Uint8Array }[];
  /** Discover's keep regions by version, for a Discover server built after they came. */
  keeps: Map<number, Uint8Array>;
}

/**
 * The frame server of a live stream's Discover (`StreamSource`): it has no recording, so it
 * serves nothing; Discover's look-back reads the tap (`discover-factors`) instead.
 */
export function streamServer(): FrameServer {
  return {
    setLibrary() {},
    serve: () =>
      Promise.reject(new Error('a live stream has no recording: look-back reads its factors')),
    dispose() {},
  };
}

/** Libraries a run keeps for a Discover server built late (a repeatable request may name an older one). */
const RUN_LIBS = 8;

function messageOf(err: unknown): string {
  return errMsg(err);
}

export class LookbackService {
  private run: Run | null = null;
  /** Main-thread messages, in order (a `begin` opens the recording first). */
  private mainQueue: Promise<void> = Promise.resolve();
  /** Requests, one after another. */
  private requests: Promise<void> = Promise.resolve();
  /** The newest session a `begin` or `reset` named (pipeline sessions only grow). */
  private known = 0;
  /**
   * The slow worker's messages of a session newer than `known`, in arrival order: they came on
   * the port before the main thread's `begin` of their run (another channel) was handled.
   */
  private early: SlowToLookback[] = [];
  /** Tap messages of a session newer than `known` (as `early`). */
  private earlyTap: CompressToLookback[] = [];
  private readonly now: () => number;

  constructor(private readonly deps: LookbackServiceDeps) {
    this.now = deps.now ?? (() => performance.now());
  }

  /** A main-thread message (`connect` and `tap` are the shell's). */
  handleMain(msg: Exclude<MainToLookback, { type: 'connect' | 'tap' }>): void {
    this.mainQueue = this.mainQueue
      .then(() => this.main(msg))
      .catch((err: unknown) => {
        this.deps.postMain({ type: 'error', session: msg.session, message: messageOf(err) });
      });
  }

  /** The requests and cues so far are done (tests). */
  idle(): Promise<void> {
    return Promise.all([this.mainQueue, this.requests]).then(() => {});
  }

  /**
   * A message of the compress worker's tap. One of a session the main thread has not begun yet
   * waits for that `begin`; one of an older run is dropped.
   */
  handleTap(msg: CompressToLookback): void {
    if (msg.session > this.known) {
      this.earlyTap.push(msg);
      return;
    }
    const r = this.run;
    if (!r || r.session !== msg.session) return;
    try {
      r.tap.handle(msg);
    } catch (err) {
      this.deps.postMain({ type: 'error', session: msg.session, message: messageOf(err) });
    }
  }

  private main(msg: Exclude<MainToLookback, { type: 'connect' | 'tap' }>): void {
    switch (msg.type) {
      case 'discover-factors': {
        const r = this.run;
        if (r && r.session === msg.session) r.discover ??= { server: null, fileReason: null };
        return;
      }
      case 'begin':
        this.begin(msg);
        this.caughtUp(msg.session);
        return;
      case 'rows':
        this.withReader(msg.session, (reader) =>
          reader.pushRows(msg.start, msg.dy, msg.dx, msg.flags, msg.flickerOffset, msg.flickerGain),
        );
        return;
      case 'back-state':
        this.withReader(msg.session, (reader) => reader.setBackState(msg.state, msg.frame));
        return;
      case 'session':
        this.withReader(msg.session, (reader) => reader.setSession(msg.index, msg.transform));
        return;
      case 'params':
        this.withRun(msg.session, (_, o) => {
          this.deps.params?.(msg.params);
          o.reader?.setParams(msg.params);
        });
        return;
      case 'flat':
        this.withReader(msg.session, (reader) => reader.setFlatField(msg.map, msg.seq));
        return;
      case 'final':
        // In order after the back states and maps before it (the same chain).
        this.withRun(msg.session, (r) => {
          r.final = true;
          for (const w of r.finalWaiters.splice(0)) w();
        });
        return;
      case 'reset':
        if (this.run && msg.session >= this.run.session) this.stop();
        this.caughtUp(msg.session);
        return;
    }
  }

  /**
   * The main thread's messages up to session `session` are handled: the slow worker's messages
   * held for it go on in arrival order (its own to its run; an older session's request is
   * refused, as one that came late).
   */
  private caughtUp(session: number): void {
    this.known = Math.max(this.known, session);
    if (this.earlyTap.some((m) => m.session <= this.known)) {
      const due = this.earlyTap.filter((m) => m.session <= this.known);
      this.earlyTap = this.earlyTap.filter((m) => m.session > this.known);
      for (const m of due) this.handleTap(m);
    }
    if (!this.early.some((m) => m.session <= this.known)) return;
    const due = this.early.filter((m) => m.session <= this.known);
    this.early = this.early.filter((m) => m.session > this.known);
    for (const m of due) this.slow(m);
  }

  /**
   * A message from the slow worker. One of a session the main thread has not begun yet waits for
   * that `begin` (`caughtUp`), so a run's first request is never refused for arriving first.
   */
  handleSlow(msg: SlowToLookback): void {
    if (msg.session > this.known) this.early.push(msg);
    else this.slow(msg);
  }

  private slow(msg: SlowToLookback): void {
    switch (msg.type) {
      case 'library':
        this.withRun(msg.session, (r, o) => {
          o.slot.setLibrary(msg.version, msg.bytes);
          if (!r.discover) return;
          r.libs.push({ version: msg.version, bytes: msg.bytes });
          if (r.libs.length > RUN_LIBS) r.libs.shift();
          r.discover.server?.setLibrary(msg.version, msg.bytes);
        });
        return;
      case 'keep':
        this.withRun(msg.session, (r, o) => {
          o.reader?.setKeep(msg.version, msg.mask);
          r.keeps.set(msg.version, msg.mask);
          r.discover?.server?.setKeep?.(msg.version, msg.mask);
        });
        return;
      case 'seen': {
        const r = this.run;
        if (!r || r.session !== msg.session) return;
        // After the requests before it: one taken earlier may still read the frames it drops.
        this.requests = this.requests.then(() => {
          if (this.run === r) r.tap.prune(msg.at);
        });
        return;
      }
      case 'factors': {
        const r = this.run;
        if (!r || r.session !== msg.session) return;
        // On the request chain: a request still out finishes on the recording first.
        this.requests = this.requests.then(async () => {
          const o = await r.ready.catch(() => null);
          if (this.run !== r || !o) return;
          r.retired.push(o.slot.swap(this.deps.factorServer(msg.factors)));
        });
        return;
      }
      case 'release':
        this.withRun(msg.session, (_, o) => o.pool.release(msg.frames));
        return;
      case 'solve':
      case 'drop': {
        // In order with the libraries (the same chain): a `solve` takes the newest that came
        // before it. No solve runs meanwhile (`solve` is synchronous), and preparing reads no library.
        const cue = msg.type;
        this.withRun(msg.session, (r, o) => {
          // A throw while applying the library still cues the request, as a failure it answers at once.
          try {
            if (cue === 'solve' && o.reader && o.slot.server === o.reader) o.reader.applyLibrary();
          } catch (err) {
            r.cueErrors.set(msg.id, err);
            this.cue(r, msg.id, 'fail');
            return;
          }
          this.cue(r, msg.id, cue);
        });
        return;
      }
      case 'request': {
        const r = this.run;
        // Not set up for this run (a reset ended it, or a later run began first): say so now,
        // never stay silent (the slow worker would wait for the request's timeout).
        if (!r || r.session !== msg.session) {
          this.deps.postSlow(
            {
              type: 'error',
              session: msg.session,
              id: msg.id,
              message: 'look-back is not set up for this run',
            },
            [],
          );
          return;
        }
        this.requests = this.requests.then(() => this.serve(r, msg));
        return;
      }
      case 'window': {
        const r = this.run;
        if (!r || r.session !== msg.session) {
          this.deps.postSlow(
            {
              type: 'error',
              session: msg.session,
              id: msg.id,
              message: 'look-back is not set up for this run',
            },
            [],
          );
          return;
        }
        this.requests = this.requests.then(() => this.serveWindow(r, msg));
        return;
      }
    }
  }

  /**
   * A whole factor window (the Final settle's window engine), on the request chain: solved by the
   * run's server at its turn, which must be a factor server. Answered with the window's own file
   * bytes and traces; no pooled buffer is used.
   */
  private async serveWindow(
    r: Run,
    msg: Extract<SlowToLookback, { type: 'window' }>,
  ): Promise<void> {
    const { session, id } = msg;
    try {
      const opened = await r.ready;
      const server = opened.slot.server;
      if (!server.serveWindow) throw new Error('the window engine reads factors only');
      const solved = await server.serveWindow(msg.window, msg.library);
      if (this.run !== r) return;
      const f = solved.factors;
      // The file's own buffer when the view spans it, else a copy: either way transferred whole.
      const factors = f.byteOffset === 0 && f.byteLength === f.buffer.byteLength ? f : f.slice();
      const transfer: Transferable[] = [factors.buffer, solved.traces.buffer];
      if (solved.background) transfer.push(solved.background.buffer);
      this.deps.postSlow(
        {
          type: 'window',
          session,
          id,
          version: solved.version,
          start: solved.start,
          count: solved.count,
          cells: solved.cells,
          factors,
          traces: solved.traces,
          ...(solved.background ? { background: solved.background } : {}),
          projected: solved.projected,
          cropPx: solved.cropPx,
          timing: solved.timing,
        },
        transfer,
      );
    } catch (err) {
      if (this.run !== r) return;
      this.deps.postSlow({ type: 'error', session, id, message: messageOf(err) }, []);
    }
  }

  /** Discover's server on the run's tap, with the libraries that came before it. */
  private tapServer(r: Run): FrameServer {
    if (!this.deps.tapServer) throw new Error('look-back: this worker cannot read the factors');
    const s = this.deps.tapServer(r.tap);
    for (const l of r.libs) s.setLibrary(l.version, l.bytes);
    for (const [v, m] of r.keeps) s.setKeep?.(v, m);
    return s;
  }

  private begin(msg: Extract<MainToLookback, { type: 'begin' }>): void {
    this.stop();
    // In force before any request of the run is taken in (a request held for this `begin` is
    // replayed right after it, ahead of any later `params`).
    this.deps.params?.(msg.params ?? null);
    const r: Run = {
      session: msg.session,
      ready: null as unknown as Run['ready'],
      opened: null,
      retired: [],
      stopped: false,
      final: false,
      finalWaiters: [],
      cues: new Map(),
      cueErrors: new Map(),
      cueWaiters: new Map(),
      tap: new FactorTap(),
      discover: null,
      libs: [],
      keeps: new Map(),
    };
    r.ready = this.deps.open(msg).then((o) => {
      if (r.stopped) {
        o.server.dispose();
        o.dispose?.();
        throw new Error('look-back stopped');
      }
      r.dispose = o.dispose;
      if (msg.params !== undefined) o.reader?.setParams(msg.params);
      r.opened = { slot: new ServerSlot(o.server), reader: o.reader, pool: o.pool };
      return r.opened;
    });
    const what =
      'factors' in msg.source ? 'factors' : 'stream' in msg.source ? 'stream' : 'recording';
    r.ready.catch((err: unknown) => {
      if (this.run === r)
        this.deps.postMain({
          type: 'error',
          session: r.session,
          message: `Look-back could not open the ${what}: ${messageOf(err)}`,
        });
    });
    this.run = r;
  }

  private stop(): void {
    const r = this.run;
    this.run = null;
    if (!r) return;
    r.stopped = true;
    // Nothing of this run waits on: its chain must go on to the next run's requests.
    for (const w of r.finalWaiters.splice(0)) w();
    for (const w of r.cueWaiters.values()) w('drop');
    r.cueWaiters.clear();
    r.opened?.slot.server.dispose();
    for (const s of r.retired) s.dispose();
    r.tap.stop();
    r.discover?.server?.dispose();
    r.dispose?.();
  }

  /** Run `fn` on the run of `session` once its source is open (in message order). */
  private withRun(session: number, fn: (r: Run, o: Opened) => void): void {
    const r = this.run;
    if (!r || r.session !== session) return;
    r.ready.then(
      (o) => {
        if (this.run !== r) return;
        try {
          fn(r, o);
        } catch (err) {
          // Reported at once: a rejected promise in a worker does not reach `Worker.onerror`.
          this.deps.postMain({ type: 'error', session, message: messageOf(err) });
        }
      },
      () => {},
    );
  }

  /** Run `fn` on the recording's reader of `session` (none on a live stream's factors). */
  private withReader(
    session: number,
    fn: (reader: LookbackReaderLike, pool: FramePoolLike) => void,
  ): void {
    this.withRun(session, (_, o) => {
      if (o.reader) fn(o.reader, o.pool);
    });
  }

  private cue(r: Run, id: number, cue: Cue): void {
    const w = r.cueWaiters.get(id);
    if (w) {
      r.cueWaiters.delete(id);
      w(cue);
    } else r.cues.set(id, cue);
  }

  private waitCue(r: Run, id: number): Promise<Cue> {
    const c = r.cues.get(id);
    if (c) {
      r.cues.delete(id);
      return Promise.resolve(c);
    }
    if (r.stopped) return Promise.resolve('drop');
    return new Promise((resolve) => r.cueWaiters.set(id, resolve));
  }

  private waitFinal(r: Run): Promise<void> {
    if (r.final || r.stopped) return Promise.resolve();
    return new Promise((resolve) => r.finalWaiters.push(resolve));
  }

  private async serve(r: Run, msg: Extract<SlowToLookback, { type: 'request' }>): Promise<void> {
    const { session, id } = msg;
    let out: Float32Array | null = null;
    let pool: FramePoolLike | null = null;
    try {
      const opened = await r.ready;
      pool = opened.pool;
      const frames = lookbackFrames(msg.items);
      if (frames.length > LOOKBACK.takeMax)
        throw new Error(`look-back: ${frames.length} frames in one request`);
      // The server at this request's turn (a `factors` swap before it is applied by now).
      const server = opened.slot.server;
      const reader = opened.reader && server === opened.reader ? opened.reader : null;
      let solved: LookbackSolved | null = null;
      let finalWaitMs = 0;
      let fileReason: string | undefined;
      const disc = msg.at !== undefined && r.discover?.fileReason === null ? r.discover : null;
      if (disc) {
        const at = msg.at!;
        r.tap.prune(at);
        try {
          await r.tap.reach(at);
          if (r.tap.px === 0)
            throw new FactorsUnavailable(
              r.tap.gone !== null
                ? `the factors were given up (${r.tap.gone})`
                : 'no frame reached the factors',
            );
          if (!disc.server) {
            const s = this.tapServer(r);
            disc.server = s;
          }
          out = await pool.acquire();
          solved = await disc.server.serve(frames, out, msg.skip, {
            at,
            ...(msg.version !== undefined ? { version: msg.version } : {}),
            ...(msg.keepVersion !== undefined ? { keepVersion: msg.keepVersion } : {}),
          });
        } catch (err) {
          if (!(err instanceof FactorsUnavailable) || !opened.reader || this.run !== r) throw err;
          // The recording from here on: this request too.
          disc.fileReason = err.message;
          fileReason = err.message;
          if (out) pool.release(out);
          out = null;
        }
        if (solved && this.run !== r) {
          pool.release(out!);
          return;
        }
      }
      if (solved) {
        // Served from the factors above.
      } else if (reader) {
        // The final-inputs gate applies to the recording only (see the header).
        const final = msg.final === true;
        // Without `hold`, the libraries in hand when its turn comes are the ones it solves with
        // (as `serve`): before the wait for final inputs, which must not change that.
        if (final && !msg.hold) reader.applyLibrary();
        if (final) {
          const t0 = this.now();
          await this.waitFinal(r);
          finalWaitMs = this.now() - t0;
        }
        out = await pool.acquire();
        // (Any other request: the libraries in hand once it has a buffer, as `serve` does, up to
        // the version it names.)
        if (!final && !msg.hold) reader.applyLibrary(msg.version);
        let prepared: LookbackPrepared | null = null;
        let failed: unknown = null;
        try {
          reader.useKeep(msg.keepVersion);
          prepared = await reader.prepare(frames, out, msg.pins);
        } catch (err) {
          failed = err;
        }
        // A held request answers (even its failure) only on its cue: the slow worker waits for it then.
        if (msg.hold) {
          const cue = await this.waitCue(r, id);
          if (cue === 'drop') {
            pool.release(out);
            return;
          }
          if (cue === 'fail') failed = r.cueErrors.get(id) ?? new Error('look-back failed');
        }
        if (failed !== null) throw failed;
        if (this.run !== r) {
          pool.release(out);
          return;
        }
        // (Another request may have been served under another keep while this one waited.)
        reader.useKeep(msg.keepVersion);
        solved = reader.solve(prepared!, msg.skip);
      } else {
        // A factor server: nothing to prepare ahead; a held request is served whole on its cue.
        if (msg.hold) {
          const cue = await this.waitCue(r, id);
          if (cue === 'drop') return;
          if (cue === 'fail') throw r.cueErrors.get(id) ?? new Error('look-back failed');
        }
        out = await pool.acquire();
        solved = await server.serve(frames, out, msg.skip);
        if (this.run !== r) {
          pool.release(out);
          return;
        }
      }
      if (!solved || !out) throw new Error('look-back: a request was not served');
      const timing = finalWaitMs > 0 ? { ...solved.timing, finalWaitMs } : solved.timing;
      const transfer: Transferable[] = [out.buffer, solved.traces.buffer];
      if (solved.background) transfer.push(solved.background.buffer);
      this.deps.postSlow(
        {
          type: 'frames',
          session,
          id,
          version: solved.version,
          count: frames.length,
          cells: solved.cells,
          frames: out,
          traces: solved.traces,
          ...(solved.background ? { background: solved.background } : {}),
          ...(reader ? { framesWithMissing: reader.framesWithMissing } : {}),
          timing,
          ...(solved.from ? { from: solved.from } : {}),
          ...(fileReason !== undefined ? { fileReason } : {}),
        },
        transfer,
      );
    } catch (err) {
      if (out && pool) pool.release(out);
      if (this.run !== r) return;
      this.deps.postSlow({ type: 'error', session, id, message: messageOf(err) }, []);
    }
  }
}

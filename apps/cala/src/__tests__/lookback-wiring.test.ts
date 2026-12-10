// @vitest-environment node
/**
 * The look-back client and service wired together through scripted fake
 * workers and ports. Two channels reach a look-back worker: its own
 * `Worker.postMessage` channel (the main thread) and the port to the slow
 * worker. Messages on one channel arrive in order; across the two, the
 * browser may deliver either first. The fake thread here delivers the
 * port's messages first whenever it has any (the worst order), so a slow
 * request that a worker could take in before its `begin` reaches it before.
 */
import { describe, expect, it } from 'vitest';
import type { FrameServer } from '../lib/factor-reader.ts';
import { createLookbackClient, type LookbackWorkerLike } from '../lib/lookback-client.ts';
import type { LookbackPrepared } from '../lib/lookback-reader.ts';
import { LookbackService, type LookbackReaderLike } from '../lib/lookback-service.ts';
import { StagePool } from '../lib/stage-pool.ts';
import type { LookbackToSlow, MainToLookback, SlowToLookback } from '../workers/lookback-types.ts';

const later = () => new Promise<void>((r) => setTimeout(r, 0));
const TIMING = { readMs: 0, preprocessMs: 0, solveMs: 0, otherMs: 0, waitMs: 0 };
const FACTORS = { folder: 'run-a', windows: [], width: 2, height: 2 };

/**
 * A frame server that serves only once the run's params are in (as the factor solver), noting
 * the params each answer was solved with.
 */
function fakeServer(params: () => string | null, servedWith: string[]): FrameServer {
  let version = 0;
  return {
    setLibrary: (v) => {
      version = v;
    },
    async serve(frames) {
      const p = params();
      if (p === null) throw new Error("look-back: the run's params have not arrived.");
      servedWith.push(p);
      return { version, cells: 1, traces: new Float32Array(frames.length), timing: TIMING };
    },
    dispose: () => {},
  };
}

/** A recording reader that serves whatever it has. */
function fakeReader(): LookbackReaderLike {
  let version = 0;
  const reader: LookbackReaderLike = {
    pushRows: () => {},
    setBackState: () => {},
    setSession: () => {},
    setKeep: () => {},
    useKeep: () => {},
    framesWithMissing: 0,
    setParams: () => {},
    setFlatField: () => {},
    setLibrary: (v) => {
      version = v;
    },
    applyLibrary: () => {},
    prepare: (frames, out): Promise<LookbackPrepared> =>
      Promise.resolve({ count: frames.length, out, timing: TIMING }),
    solve: (p) => ({ version, cells: 1, traces: new Float32Array(p.count), timing: TIMING }),
    serve: async (frames, out) => reader.solve(await reader.prepare(frames, out)),
    dispose: () => {},
  };
  return reader;
}

/** One look-back worker thread: the shell of `lookback-worker.ts` around a real `LookbackService`. */
class FakeLookbackThread implements Partial<LookbackWorkerLike> {
  /** The main thread's messages not yet delivered. */
  readonly inbox: MainToLookback[] = [];
  /** The slow worker's port, once `connect` is delivered. */
  port: FakePort | null = null;
  readonly toSlow: LookbackToSlow[] = [];
  /** The params each factor answer was solved with. */
  readonly servedWith: string[] = [];
  readonly service: LookbackService;
  onmessage = null;
  onerror = null;

  constructor() {
    let params: string | null = null;
    this.service = new LookbackService({
      open: (msg) =>
        Promise.resolve(
          'factors' in msg.source
            ? {
                server: fakeServer(() => params, this.servedWith),
                reader: null,
                pool: new StagePool(2, 4),
              }
            : (() => {
                const reader = fakeReader();
                return { server: reader, reader, pool: new StagePool(2, 4) };
              })(),
        ),
      factorServer: () => fakeServer(() => params, this.servedWith),
      params: (p) => {
        params = p;
      },
      postSlow: (m) => this.toSlow.push(m),
      postMain: () => {},
    });
  }

  postMessage(msg: MainToLookback): void {
    this.inbox.push(msg);
  }

  terminate(): void {}

  /** Deliver one message (the port's first, if it has any), as one task. */
  step(): boolean {
    const fromSlow = this.port?.queue.shift();
    if (fromSlow) {
      this.service.handleSlow(fromSlow);
      return true;
    }
    const msg = this.inbox.shift();
    if (!msg) return false;
    if (msg.type === 'connect') this.port = msg.port as unknown as FakePort;
    else if (msg.type !== 'tap') this.service.handleMain(msg);
    return true;
  }
}

/** The look-back end of a channel; the slow worker posts into it through `port1`. */
class FakePort {
  readonly queue: SlowToLookback[] = [];
}

function setup(pool = 0) {
  const threads: FakeLookbackThread[] = [];
  /** The slow worker's port to each look-back worker, by index. */
  const slowPorts: { postMessage(m: SlowToLookback): void }[] = [];
  let poolAnnounced: (() => void) | null = null;
  const client = createLookbackClient({
    slow: {
      connectLookback: (port, i = 0) => {
        slowPorts[i] = port as unknown as { postMessage(m: SlowToLookback): void };
      },
      settlePool: () => poolAnnounced?.(),
    },
    pool,
    source: () => ({ entries: [] }),
    blocked: () => null,
    makeWorker: () => {
      const t = new FakeLookbackThread();
      threads.push(t);
      return t as unknown as LookbackWorkerLike;
    },
    makeChannel: () => {
      const end = new FakePort();
      const port1 = { postMessage: (m: SlowToLookback) => end.queue.push(m) };
      return { port1: port1 as unknown as MessagePort, port2: end as unknown as MessagePort };
    },
  });
  /** Run every thread until nothing is left to deliver, a task at a time. */
  const run = async () => {
    for (let moved = true; moved;) {
      moved = false;
      for (const t of threads) {
        if (t.step()) moved = true;
        await later();
      }
    }
    for (const t of threads) await t.service.idle();
  };
  /** The slow worker's first settle request to worker `i`, right after it hears of it. */
  const ask = (i: number, session: number, id: number) => {
    slowPorts[i].postMessage({ type: 'library', session, version: 3, bytes: new Uint8Array(0) });
    slowPorts[i].postMessage({
      type: 'request',
      session,
      id,
      items: Float64Array.of(0, -1, 0, 1, -1, 0),
    });
  };
  return {
    client,
    threads,
    run,
    ask,
    onPool: (fn: () => void) => {
      poolAnnounced = fn;
    },
  };
}

describe('look-back wiring: a request the slow worker sends at once is served', () => {
  it("a stream's factor settle on a fresh worker 0 (beginFactors)", async () => {
    const t = setup();
    t.client.beginFactors!(4, FACTORS, 'P');
    // The slow worker starts the settle as soon as it has the port.
    t.ask(0, 4, 1);
    await t.run();
    expect(t.threads[0].toSlow).toEqual([
      expect.objectContaining({ type: 'frames', session: 4, id: 1, version: 3, count: 2 }),
    ]);
  });

  it('a recording run on a fresh worker 0 (begin)', async () => {
    const t = setup();
    expect(t.client.begin(2)).toBe(true);
    t.ask(0, 2, 1);
    await t.run();
    expect(t.threads[0].toSlow).toEqual([
      expect.objectContaining({ type: 'frames', session: 2, id: 1, version: 3 }),
    ]);
  });

  it("the Final settle's pool on the factors (startFactorPool)", async () => {
    const t = setup(1);
    t.client.begin(5);
    t.client.params(5, 'P');
    await t.run();
    // Announced at once: the slow worker sends the pool worker its first request then.
    t.onPool(() => t.ask(1, 5, 9));
    expect(t.client.startFactorPool!(5, FACTORS)).toBe(1);
    await t.run();
    expect(t.threads[1].toSlow).toEqual([
      expect.objectContaining({ type: 'frames', session: 5, id: 9, version: 3 }),
    ]);
  });

  it('the settle pool below Max (startPool), announced at the next back state', async () => {
    const t = setup(1);
    t.client.begin(6);
    t.client.params(6, 'P');
    await t.run();
    t.onPool(() => t.ask(1, 6, 7));
    expect(t.client.startPool!(6)).toBe(1);
    t.client.backState(6, { frame: 8, state: Uint8Array.of(1) } as never);
    await t.run();
    expect(t.threads[1].toSlow).toEqual([
      expect.objectContaining({ type: 'frames', session: 6, id: 7, version: 3 }),
    ]);
  });

  it("a stream's factor settle on a reused worker 0 is solved with its own run's params", async () => {
    const t = setup();
    t.client.beginFactors!(1, FACTORS, 'OLD');
    t.ask(0, 1, 1);
    await t.run();
    t.client.reset(1);
    await t.run();
    // Worker 0 stays, port and all: the next run's request may come before its begin.
    t.client.beginFactors!(2, FACTORS, 'NEW');
    t.ask(0, 2, 2);
    await t.run();
    expect(t.threads).toHaveLength(1);
    expect(t.threads[0].toSlow.map((m) => [m.type, m.id])).toEqual([
      ['frames', 1],
      ['frames', 2],
    ]);
    expect(t.threads[0].servedWith).toEqual(['OLD', 'NEW']);
  });
});

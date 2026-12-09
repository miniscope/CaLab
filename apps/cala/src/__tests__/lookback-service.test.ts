// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { FrameServer } from '../lib/factor-reader.ts';
import type { LookbackPrepared } from '../lib/lookback-reader.ts';
import { LookbackService, streamServer, type LookbackReaderLike } from '../lib/lookback-service.ts';
import { StagePool } from '../lib/stage-pool.ts';
import type { FlatFieldMap } from '../lib/flat-field.ts';
import type {
  LookbackToMain,
  LookbackToSlow,
  MainToLookback,
  SlowToLookback,
} from '../workers/lookback-types.ts';

/** A macrotask later (a message from another thread arriving later). */
const later = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * A fake reader: what a frame is preprocessed from (the newest back state
 * and flat map it had then), and libraries as `LookbackReader` keeps them
 * (the newest in hand is applied by `applyLibrary`).
 */
function fakeReader() {
  let back = 'none';
  let flat = 'none';
  let pending: number[] = [];
  let version = 0;
  const prepared: { frames: number[]; back: string; flat: string }[] = [];
  const events: string[] = [];
  const reader: LookbackReaderLike = {
    pushRows: () => {},
    setBackState: (s) => {
      back = `back${s[0]}`;
    },
    setSession: () => {},
    setKeep: () => {},
    useKeep: () => {},
    framesWithMissing: 0,
    setParams: (p) => events.push(`params:${p}`),
    setFlatField: (m) => {
      flat = m ? `flat${m.dark}` : 'none';
    },
    setLibrary: (v) => {
      if (v > (pending.at(-1) ?? version)) pending.push(v);
    },
    applyLibrary: (upTo = Infinity) => {
      for (const v of pending) if (v <= upTo) version = v;
      pending = pending.filter((v) => v > upTo);
    },
    async prepare(frames, out): Promise<LookbackPrepared> {
      // Reading takes a while (the file), as in the worker.
      await later();
      prepared.push({ frames: frames.map((f) => f.frame), back, flat });
      events.push(`prepare:${frames[0]?.frame}`);
      return {
        count: frames.length,
        out,
        timing: { readMs: 0, preprocessMs: 0, solveMs: 0, otherMs: 0, waitMs: 0 },
      };
    },
    solve(p) {
      events.push(`solve:v${version}`);
      return {
        version,
        cells: 1,
        traces: new Float32Array(p.count),
        timing: { readMs: 0, preprocessMs: 0, solveMs: 0, otherMs: 0, waitMs: 0 },
      };
    },
    async serve(frames, out, skip) {
      reader.applyLibrary();
      return reader.solve(await reader.prepare(frames, out), skip);
    },
    dispose: () => {},
  };
  return { reader, prepared, events };
}

async function setup() {
  const f = fakeReader();
  const toSlow: LookbackToSlow[] = [];
  const pool = new StagePool(3, 4);
  const s: LookbackService = new LookbackService({
    open: () => Promise.resolve({ server: f.reader, reader: f.reader, pool }),
    factorServer: () => {
      throw new Error('no factors here');
    },
    postSlow: (m) => {
      toSlow.push(m);
      // The slow worker observes an answer and gives its buffer back.
      if (m.type === 'frames')
        setTimeout(() => s.handleSlow({ type: 'release', session: m.session, frames: m.frames }));
    },
    postMain: () => {},
  });
  const main = (m: Exclude<MainToLookback, { type: 'connect' | 'tap' }>) => s.handleMain(m);
  main({ type: 'begin', session: 1, source: { entries: [] } });
  // (The worker has taken in the `begin` before any request: the main thread sent it at the start.)
  await settle();
  let id = 0;
  const request = (
    frames: number[],
    opts: { final?: boolean; hold?: boolean; version?: number } = {},
  ) => {
    const items = Float64Array.from(frames.flatMap((fr) => [fr, -1, 0]));
    const m: SlowToLookback = { type: 'request', session: 1, id: ++id, items, ...opts };
    s.handleSlow(m);
    return id;
  };
  const backState = (k: number) =>
    main({ type: 'back-state', session: 1, frame: 100, state: Uint8Array.of(k) });
  const flatMap = (k: number) =>
    main({ type: 'flat', session: 1, map: { dark: k } as unknown as FlatFieldMap, seq: k });
  return { s, ...f, toSlow, pool, main, request, backState, flatMap };
}

/** Wait until the service has nothing left that can move (a few macrotasks). */
async function settle() {
  for (let k = 0; k < 20; k++) await later();
}

describe('LookbackService: the run params', () => {
  it('reach the reader of the run that began and the factor servers', async () => {
    const f = fakeReader();
    const seen: (string | null)[] = [];
    const s = new LookbackService({
      open: () =>
        Promise.resolve({ server: f.reader, reader: f.reader, pool: new StagePool(1, 4) }),
      factorServer: () => {
        throw new Error('no factors here');
      },
      params: (p) => seen.push(p),
      postSlow: () => {},
      postMain: () => {},
    });
    s.handleMain({ type: 'begin', session: 1, source: { entries: [] } });
    // Sent right after the pipeline resolved them: possibly before the recording is open.
    s.handleMain({ type: 'params', session: 1, params: 'P1' });
    // A late message of an earlier run is dropped.
    s.handleMain({ type: 'params', session: 0, params: 'old' });
    await settle();
    expect(f.events).toEqual(['params:P1']);
    // Cleared at the begin (it carried none), then the run's own.
    expect(seen).toEqual([null, 'P1']);
  });

  it("a begin that carries the run's params puts them in force before its first request", async () => {
    const f = fakeReader();
    const seen: (string | null)[] = [];
    const s = new LookbackService({
      open: () =>
        Promise.resolve({ server: f.reader, reader: f.reader, pool: new StagePool(1, 4) }),
      factorServer: () => {
        throw new Error('no factors here');
      },
      params: (p) => seen.push(p),
      postSlow: () => {},
      postMain: () => {},
    });
    s.handleMain({ type: 'begin', session: 1, source: { entries: [] }, params: 'P1' });
    await settle();
    expect(seen).toEqual(['P1']);
    expect(f.events).toEqual(['params:P1']);
  });
});

describe('LookbackService: the end settle waits for final inputs', () => {
  /**
   * Discover's last back state and the flat field's last map reach the worker
   * at some time during the settle, depending on the machine; with `final`
   * the settle's frames are preprocessed from the same inputs whatever that time.
   */
  async function settleRun(delayMs: number | null, gate: boolean) {
    const t = await setup();
    t.backState(1);
    t.flatMap(1);
    await settle();
    const send = async () => {
      // The last ones (stage C's final state; the estimator's last refine), then `final`.
      t.backState(2);
      t.flatMap(2);
      t.main({ type: 'final', session: 1 });
    };
    if (delayMs === 0) await send();
    for (let k = 0; k < 4; k++) t.request([16 * k, 16 * k + 1], { final: gate });
    if (delayMs !== null && delayMs > 0) {
      await later(delayMs);
      await send();
    }
    await settle();
    return t;
  }

  it('preprocesses every settle frame from the final inputs, however late they arrive', async () => {
    const early = await settleRun(0, true);
    const late = await settleRun(5, true);
    expect(late.prepared).toEqual(early.prepared);
    expect(early.prepared).toHaveLength(4);
    for (const p of early.prepared) expect([p.back, p.flat]).toEqual(['back2', 'flat2']);
    expect(late.toSlow.map((m) => m.type)).toEqual(['frames', 'frames', 'frames', 'frames']);
    // The wait is reported with the answer (instrumentation).
    const first = late.toSlow[0];
    expect(first.type === 'frames' && first.timing?.finalWaitMs).toBeGreaterThan(0);
  });

  it('without the gate the late inputs reach only the later frames (the race it removes)', async () => {
    const early = await settleRun(0, false);
    const late = await settleRun(5, false);
    expect(late.prepared).not.toEqual(early.prepared);
    expect(late.prepared[0]).toMatchObject({ back: 'back1', flat: 'flat1' });
  });

  it('a request without `final` does not wait', async () => {
    const t = await setup();
    t.backState(1);
    t.request([3]);
    await settle();
    expect(t.toSlow).toHaveLength(1);
    expect(t.prepared[0].back).toBe('back1');
  });

  it('a reset lets a request waiting for final inputs go, and the next run is served', async () => {
    const t = await setup();
    t.request([1], { final: true });
    await settle();
    expect(t.toSlow).toHaveLength(0);
    t.main({ type: 'reset', session: 1 });
    t.main({ type: 'begin', session: 2, source: { entries: [] } });
    await settle();
    t.s.handleSlow({ type: 'request', session: 2, id: 9, items: Float64Array.of(5, -1, 0) });
    await settle();
    expect(t.toSlow.map((m) => [m.type, m.id])).toEqual([['frames', 9]]);
  });
});

describe('LookbackService: requests that name their library', () => {
  it('a request waiting behind another is solved with its library, not a newer one that came meanwhile', async () => {
    const t = await setup();
    const lib = (version: number) =>
      t.s.handleSlow({ type: 'library', session: 1, version, bytes: new Uint8Array(0) });
    lib(1);
    // (Without a version a request takes the newest in hand when its turn comes: `c`.)
    const first = t.request([0], { version: 1 });
    const a = t.request([8], { version: 1 });
    lib(2);
    const b = t.request([16], { version: 2 });
    const c = t.request([24]);
    await settle();
    expect(t.toSlow.map((m) => [m.id, m.type === 'frames' && m.version])).toEqual([
      [first, 1],
      [a, 1],
      [b, 2],
      [c, 2],
    ]);
  });
});

describe('LookbackService: held requests', () => {
  it('prepares at once, solves on its cue with the newest library that came before the cue', async () => {
    const t = await setup();
    t.main({ type: 'final', session: 1 });
    t.s.handleSlow({ type: 'library', session: 1, version: 5, bytes: new Uint8Array(0) });
    const a = t.request([0], { final: true });
    const b = t.request([16], { final: true, hold: true });
    await settle();
    // `a` answered with version 5; `b` prepared, waiting.
    expect(t.toSlow.map((m) => [m.id, m.type === 'frames' && m.version])).toEqual([[a, 5]]);
    expect(t.events).toEqual(['prepare:0', 'solve:v5', 'prepare:16']);
    t.s.handleSlow({ type: 'library', session: 1, version: 6, bytes: new Uint8Array(0) });
    t.s.handleSlow({ type: 'solve', session: 1, id: b });
    // A library after the cue is not this request's.
    t.s.handleSlow({ type: 'library', session: 1, version: 7, bytes: new Uint8Array(0) });
    await settle();
    expect(t.toSlow.map((m) => [m.id, m.type === 'frames' && m.version])).toEqual([
      [a, 5],
      [b, 6],
    ]);
  });

  it('a cue that comes while the request is still being prepared takes the libraries before it', async () => {
    const t = await setup();
    t.main({ type: 'final', session: 1 });
    t.s.handleSlow({ type: 'library', session: 1, version: 3, bytes: new Uint8Array(0) });
    const b = t.request([16], { final: true, hold: true });
    t.s.handleSlow({ type: 'solve', session: 1, id: b });
    t.s.handleSlow({ type: 'library', session: 1, version: 4, bytes: new Uint8Array(0) });
    await settle();
    expect(t.toSlow.map((m) => [m.id, m.type === 'frames' && m.version])).toEqual([[b, 3]]);
  });

  it('a dropped request is never answered, its buffer goes back, and the next one is served', async () => {
    const t = await setup();
    t.main({ type: 'final', session: 1 });
    const b = t.request([16], { final: true, hold: true });
    const c = t.request([32], { final: true });
    await settle();
    t.s.handleSlow({ type: 'drop', session: 1, id: b });
    await settle();
    expect(t.toSlow.map((m) => m.id)).toEqual([c]);
    // All three buffers are free again (the dropped request's too).
    const bufs = await Promise.all([t.pool.acquire(), t.pool.acquire(), t.pool.acquire()]);
    expect(new Set(bufs).size).toBe(3);
  });
});

/** A factor server (`FactorReader`): libraries applied in `serve`, nothing to prepare ahead. */
function fakeFactorServer(tag: string) {
  let pending = 0;
  let version = 0;
  const served: { tag: string; frames: number[]; version: number }[] = [];
  let disposed = false;
  const server: FrameServer = {
    setLibrary: (v) => {
      if (v > version && v > pending) pending = v;
    },
    async serve(frames) {
      await later();
      if (pending > version) version = pending;
      pending = 0;
      served.push({ tag, frames: frames.map((f) => f.frame), version });
      return {
        version,
        cells: 1,
        traces: new Float32Array(frames.length),
        timing: { readMs: 0, preprocessMs: 0, solveMs: 0, otherMs: 0, waitMs: 0 },
      };
    },
    async serveWindow(w, library) {
      await later();
      const v = library?.version ?? 0;
      served.push({ tag: `${tag}:window`, frames: [w.start], version: v });
      return {
        version: v,
        start: w.start,
        count: w.frames,
        cells: 1,
        factors: Uint8Array.of(w.index),
        traces: new Float32Array(w.frames),
        projected: true,
        cropPx: 0,
        timing: { readMs: 0, preprocessMs: 0, solveMs: 0, otherMs: 0, waitMs: 0 },
      };
    },
    dispose: () => {
      disposed = true;
    },
  };
  return { server, served, disposed: () => disposed };
}

const SRC = { folder: 'run-a', windows: [], width: 2, height: 2 };

describe('LookbackService on factors', () => {
  /** A service whose `begin` opens the recording (the fake reader) or a stream's factors. */
  async function factorSetup(onFactors: boolean) {
    const rec = fakeReader();
    const live = fakeFactorServer('begin');
    const swapped = fakeFactorServer('swap');
    const toSlow: LookbackToSlow[] = [];
    const pool = new StagePool(2, 4);
    const s: LookbackService = new LookbackService({
      open: () =>
        Promise.resolve(
          onFactors
            ? { server: live.server, reader: null, pool }
            : { server: rec.reader, reader: rec.reader, pool },
        ),
      factorServer: () => swapped.server,
      postSlow: (m) => {
        toSlow.push(m);
        if (m.type === 'frames')
          setTimeout(() => s.handleSlow({ type: 'release', session: m.session, frames: m.frames }));
      },
      postMain: () => {},
    });
    s.handleMain({
      type: 'begin',
      session: 1,
      source: onFactors ? { factors: SRC } : { entries: [] },
    });
    await settle();
    let id = 0;
    const request = (frames: number[], opts: { final?: boolean; hold?: boolean } = {}) => {
      const items = Float64Array.from(frames.flatMap((fr) => [fr, -1, 0]));
      s.handleSlow({ type: 'request', session: 1, id: ++id, items, ...opts });
      return id;
    };
    return { s, rec, live, swapped, toSlow, pool, request };
  }

  it("a stream's factor run (no recording, no `final` ever sent) answers every request and releases its buffers", async () => {
    const t = await factorSetup(true);
    t.s.handleSlow({ type: 'library', session: 1, version: 4, bytes: new Uint8Array(0) });
    // More requests than the pool has buffers: each answer's release lets the next one go.
    // A `final` flag never makes a factor request wait (the main thread sends no `final` here).
    for (let k = 0; k < 5; k++) t.request([16 * k], { final: k % 2 === 0 });
    await settle();
    expect(t.toSlow.map((m) => m.type)).toEqual(Array(5).fill('frames'));
    expect(t.live.served.map((s) => s.version)).toEqual([4, 4, 4, 4, 4]);
    // The recording's inputs go nowhere (there is no reader) and break nothing.
    t.s.handleMain({ type: 'back-state', session: 1, frame: 3, state: Uint8Array.of(1) });
    t.s.handleMain({ type: 'final', session: 1 });
    t.request([99]);
    await settle();
    expect(t.toSlow).toHaveLength(6);
    for (const m of t.toSlow) expect(m.type === 'frames' && m.timing?.finalWaitMs).toBeFalsy();
  });

  it('a held request on a factor server is served whole on its cue, or dropped without a buffer', async () => {
    const t = await factorSetup(true);
    t.s.handleSlow({ type: 'library', session: 1, version: 2, bytes: new Uint8Array(0) });
    const a = t.request([0], { hold: true });
    await settle();
    expect(t.toSlow).toHaveLength(0);
    t.s.handleSlow({ type: 'library', session: 1, version: 3, bytes: new Uint8Array(0) });
    t.s.handleSlow({ type: 'solve', session: 1, id: a });
    await settle();
    expect(t.toSlow.map((m) => [m.id, m.type === 'frames' && m.version])).toEqual([[a, 3]]);
    const b = t.request([16], { hold: true });
    t.s.handleSlow({ type: 'drop', session: 1, id: b });
    const c = t.request([32]);
    await settle();
    expect(t.toSlow.map((m) => m.id)).toEqual([a, c]);
    const bufs = await Promise.all([t.pool.acquire(), t.pool.acquire()]);
    expect(new Set(bufs).size).toBe(2);
  });

  it("a recording's switch to factors: requests after it never wait for `final`, the one before it does", async () => {
    const t = await factorSetup(false);
    t.s.handleSlow({ type: 'library', session: 1, version: 7, bytes: new Uint8Array(0) });
    // Before the switch (the file): waits for final inputs.
    const a = t.request([0], { final: true });
    t.s.handleSlow({ type: 'factors', session: 1, factors: SRC });
    const b = t.request([16], { final: true });
    await settle();
    expect(t.toSlow).toHaveLength(0);
    t.s.handleMain({ type: 'final', session: 1 });
    await settle();
    expect(t.toSlow.map((m) => m.id)).toEqual([a, b]);
    expect(t.rec.prepared.map((p) => p.frames)).toEqual([[0]]);
    // The new server got the newest library at the switch and solved with it.
    expect(t.swapped.served).toEqual([{ tag: 'swap', frames: [16], version: 7 }]);
    // Switched before any request: no wait at all.
    const u = await factorSetup(false);
    u.s.handleSlow({ type: 'factors', session: 1, factors: SRC });
    u.request([5], { final: true });
    await settle();
    expect(u.toSlow.map((m) => m.type)).toEqual(['frames']);
  });

  it('a window request is served whole by the factor server, in turn with the frame requests', async () => {
    const t = await factorSetup(false);
    t.s.handleSlow({ type: 'library', session: 1, version: 5, bytes: new Uint8Array(0) });
    // On the recording's reader: refused (the window engine reads factors only).
    t.s.handleSlow({
      type: 'window',
      session: 1,
      id: 50,
      window: { index: 0, start: 0, frames: 8 },
      library: null,
    });
    await settle();
    expect(t.toSlow.map((m) => [m.id, m.type])).toEqual([[50, 'error']]);
    t.s.handleSlow({ type: 'factors', session: 1, factors: SRC });
    t.s.handleSlow({ type: 'library', session: 1, version: 7, bytes: new Uint8Array(0) });
    // Solved with the request's own library, not the newest that came on its own.
    t.s.handleSlow({
      type: 'window',
      session: 1,
      id: 51,
      window: { index: 2, start: 16, frames: 8 },
      library: { version: 6, bytes: new Uint8Array(0) },
    });
    await settle();
    const m = t.toSlow.at(-1)!;
    expect(m.type).toBe('window');
    if (m.type !== 'window') return;
    expect([m.id, m.version, m.start, m.count, m.cells, m.factors[0]]).toEqual([
      51, 6, 16, 8, 1, 2,
    ]);
    expect(m.traces).toHaveLength(8);
    expect(t.swapped.served).toEqual([{ tag: 'swap:window', frames: [16], version: 6 }]);
    // A window request of a run that is not here is refused at once.
    t.s.handleSlow({
      type: 'window',
      session: 0,
      id: 52,
      window: { index: 0, start: 0, frames: 8 },
      library: null,
    });
    expect(t.toSlow.at(-1)).toMatchObject({ type: 'error', id: 52 });
  });

  it('a reset disposes the recording and the server the switch put in its place', async () => {
    const t = await factorSetup(false);
    let readerDisposed = false;
    t.rec.reader.dispose = () => {
      readerDisposed = true;
    };
    t.s.handleSlow({ type: 'factors', session: 1, factors: SRC });
    await settle();
    t.s.handleMain({ type: 'reset', session: 1 });
    await settle();
    expect(readerDisposed).toBe(true);
    expect(t.swapped.disposed()).toBe(true);
  });
});

describe("LookbackService: the slow worker's messages before the run's begin", () => {
  /**
   * The slow worker's port and the main thread's channel are two channels:
   * a request of a run can arrive before that run's `begin` does.
   */
  function bare() {
    const f = fakeReader();
    const toSlow: LookbackToSlow[] = [];
    const s: LookbackService = new LookbackService({
      open: () =>
        Promise.resolve({ server: f.reader, reader: f.reader, pool: new StagePool(2, 4) }),
      factorServer: () => {
        throw new Error('no factors here');
      },
      postSlow: (m) => toSlow.push(m),
      postMain: () => {},
    });
    const request = (session: number, id: number): SlowToLookback => ({
      type: 'request',
      session,
      id,
      items: Float64Array.of(0, -1, 0),
    });
    return { s, f, toSlow, request };
  }

  it('a request (and its library) that comes before its begin waits for it and is served', async () => {
    const t = bare();
    t.s.handleSlow({ type: 'library', session: 1, version: 5, bytes: new Uint8Array(0) });
    t.s.handleSlow(t.request(1, 1));
    await settle();
    expect(t.toSlow).toEqual([]);
    t.s.handleMain({ type: 'begin', session: 1, source: { entries: [] } });
    await settle();
    expect(t.toSlow).toEqual([
      expect.objectContaining({ type: 'frames', session: 1, id: 1, version: 5 }),
    ]);
  });

  it("a reused worker: the next run's request before its begin waits; a stale one is refused at once", async () => {
    const t = bare();
    t.s.handleMain({ type: 'begin', session: 1, source: { entries: [] } });
    t.s.handleMain({ type: 'reset', session: 1 });
    await settle();
    t.s.handleSlow(t.request(2, 1));
    // Run 1 is over: its late request is refused, not kept.
    t.s.handleSlow(t.request(1, 2));
    await settle();
    expect(t.toSlow).toEqual([
      expect.objectContaining({
        type: 'error',
        session: 1,
        id: 2,
        message: expect.stringMatching(/not set up/),
      }),
    ]);
    t.s.handleMain({ type: 'begin', session: 2, source: { entries: [] } });
    await settle();
    expect(t.toSlow.slice(1)).toEqual([
      expect.objectContaining({ type: 'frames', session: 2, id: 1 }),
    ]);
  });

  it('a waiting request whose run never began is refused once a later run begins or resets', async () => {
    const t = bare();
    t.s.handleSlow(t.request(3, 1));
    t.s.handleSlow(t.request(5, 2));
    t.s.handleMain({ type: 'begin', session: 4, source: { entries: [] } });
    await settle();
    expect(t.toSlow).toEqual([
      expect.objectContaining({
        type: 'error',
        session: 3,
        id: 1,
        message: expect.stringMatching(/not set up/),
      }),
    ]);
    t.s.handleMain({ type: 'reset', session: 5 });
    await settle();
    expect(t.toSlow.slice(1)).toEqual([
      expect.objectContaining({
        type: 'error',
        session: 5,
        id: 2,
        message: expect.stringMatching(/not set up/),
      }),
    ]);
    expect(t.f.prepared).toEqual([]);
  });
});

describe('LookbackService: a throw in a handler is reported', () => {
  async function throwing(opts: { applyLibrary?: boolean; pushRows?: boolean }) {
    const f = fakeReader();
    const reader: LookbackReaderLike = {
      ...f.reader,
      pushRows: () => {
        if (opts.pushRows) throw new Error('rows are broken');
      },
      applyLibrary: (upTo) => {
        if (opts.applyLibrary) throw new Error('library cannot be built');
        f.reader.applyLibrary(upTo);
      },
    };
    const toSlow: LookbackToSlow[] = [];
    const toMain: LookbackToMain[] = [];
    const s = new LookbackService({
      open: () => Promise.resolve({ server: reader, reader, pool: new StagePool(2, 4) }),
      factorServer: () => {
        throw new Error('no factors here');
      },
      postSlow: (m) => toSlow.push(m),
      postMain: (m) => toMain.push(m),
    });
    s.handleMain({ type: 'begin', session: 1, source: { entries: [] } });
    await settle();
    return { s, toSlow, toMain };
  }

  it('a throw in a main-thread message reaches the main thread with its cause', async () => {
    const t = await throwing({ pushRows: true });
    t.s.handleMain({
      type: 'rows',
      session: 1,
      start: 0,
      dy: new Float32Array(1),
      dx: new Float32Array(1),
      flags: new Uint8Array(1),
      flickerOffset: new Float32Array(1),
      flickerGain: new Float32Array(1),
    });
    await settle();
    expect(t.toMain).toEqual([{ type: 'error', session: 1, message: 'rows are broken' }]);
  });

  it('a held request whose library cannot be applied is answered with the error at once', async () => {
    const t = await throwing({ applyLibrary: true });
    const items = Float64Array.from([0, -1, 0]);
    t.s.handleSlow({ type: 'request', session: 1, id: 7, items, hold: true });
    await settle();
    t.s.handleSlow({ type: 'solve', session: 1, id: 7 });
    await settle();
    expect(t.toSlow).toEqual([
      { type: 'error', session: 1, id: 7, message: 'library cannot be built' },
    ]);
    // The request carries the cause; nothing else is reported.
    expect(t.toMain).toEqual([]);
  });
});

describe("LookbackService: Discover's look-back on factors", () => {
  /**
   * A recording's run (or, with `stream`, a live stream's) with `discover-factors`; the tap
   * server rebuilds frame f as f + 0.5, the settle's factor server as f + 0.25.
   */
  async function tapSetup(stream = false) {
    const rec = fakeReader();
    const toSlow: LookbackToSlow[] = [];
    const pool = new StagePool(3, 4);
    const tapServed: { frames: number[]; at: number | undefined }[] = [];
    const settleServed: number[][] = [];
    let taps = 0;
    const s: LookbackService = new LookbackService({
      open: () =>
        Promise.resolve(
          stream
            ? { server: streamServer(), reader: null, pool }
            : { server: rec.reader, reader: rec.reader, pool },
        ),
      factorServer: () => {
        if (!stream) throw new Error('no settle on factors here');
        return {
          setLibrary: () => {},
          async serve(frames, out) {
            settleServed.push(frames.map((f) => f.frame));
            frames.forEach((f, i) => (out[i] = f.frame + 0.25));
            return {
              version: 0,
              cells: 0,
              traces: new Float32Array(0),
              timing: { readMs: 0, preprocessMs: 0, solveMs: 0, otherMs: 0, waitMs: 0 },
            };
          },
          dispose: () => {},
        };
      },
      tapServer: (tap) => {
        taps++;
        const server: FrameServer = {
          setLibrary: () => {},
          async serve(frames, out, _skip, opts) {
            await tap.reach(opts!.at!);
            if (tap.gone !== null) {
              const { FactorsUnavailable } = await import('../lib/factor-tap.ts');
              throw new FactorsUnavailable(`given up (${tap.gone})`);
            }
            tapServed.push({ frames: frames.map((f) => f.frame), at: opts?.at });
            frames.forEach((f, i) => (out[i] = f.frame + 0.5));
            return {
              version: 0,
              cells: 0,
              traces: new Float32Array(0),
              timing: { readMs: 0, preprocessMs: 0, solveMs: 0, otherMs: 0, waitMs: 0 },
              from: { written: 0, open: frames.length },
            };
          },
          dispose: () => {},
        };
        return server;
      },
      postSlow: (m) => {
        toSlow.push(m);
        if (m.type === 'frames')
          setTimeout(() => s.handleSlow({ type: 'release', session: m.session, frames: m.frames }));
      },
      postMain: () => {},
    });
    s.handleMain({
      type: 'begin',
      session: 1,
      source: stream ? { stream: { width: 2, height: 1 } } : { entries: [] },
    });
    s.handleMain({ type: 'discover-factors', session: 1 });
    await settle();
    let id = 0;
    const request = (frames: number[], at?: number, final = false) => {
      const items = Float64Array.from(frames.flatMap((fr) => [fr, -1, 0]));
      s.handleSlow({
        type: 'request',
        session: 1,
        id: ++id,
        items,
        ...(at !== undefined ? { at } : {}),
        ...(final ? { final } : {}),
      });
    };
    const tapFrames = (start: number, count: number) =>
      s.handleTap({
        type: 'frames',
        session: 1,
        start,
        count,
        quant: 1,
        data: new Int16Array(count * 2),
      });
    return { s, rec, toSlow, request, tapServed, settleServed, tapFrames, taps: () => taps };
  }

  it('a live stream: Discover reads the tap; a request the factors cannot serve fails (no file); the settle reads the factors after the swap', async () => {
    const t = await tapSetup(true);
    t.tapFrames(0, 4);
    t.request([1, 2], 4);
    await settle();
    expect(t.tapServed).toEqual([{ frames: [1, 2], at: 4 }]);
    expect(t.toSlow[0]).toMatchObject({ type: 'frames', from: { written: 0, open: 2 } });
    t.s.handleTap({ type: 'gone', session: 1, reason: 'backlog' });
    t.request([3], 4);
    await settle();
    expect(t.toSlow[1]).toMatchObject({ type: 'error', session: 1 });
    expect(t.toSlow[1].type === 'error' && t.toSlow[1].message).toMatch(/backlog/);
    expect(t.rec.prepared).toEqual([]);
    // Discover's end: the slot swaps to the stream's factors for the Final settle.
    t.s.handleSlow({
      type: 'factors',
      session: 1,
      factors: { folder: 'f', windows: [], width: 2, height: 1 },
    });
    t.request([0, 3]);
    await settle();
    expect(t.settleServed).toEqual([[0, 3]]);
    expect(t.toSlow[2]).toMatchObject({ type: 'frames', count: 2 });
  });

  it('serves requests with `at` from the tap once it reaches them, and the Final settle from the recording', async () => {
    const t = await tapSetup();
    t.request([1, 2], 4);
    await settle();
    // The tap has not reached frame 4 yet: nothing is answered.
    expect(t.toSlow).toHaveLength(0);
    t.tapFrames(0, 4);
    await settle();
    expect(t.tapServed).toEqual([{ frames: [1, 2], at: 4 }]);
    const a = t.toSlow[0];
    expect(a.type === 'frames' && a.from).toEqual({ written: 0, open: 2 });
    // A settle request (no `at`) reads the recording.
    t.s.handleMain({ type: 'final', session: 1 });
    t.request([3], undefined, true);
    await settle();
    expect(t.rec.prepared.map((p) => p.frames)).toEqual([[3]]);
    expect(t.taps()).toBe(1);
  });

  it('reads the recording from the request the factors cannot serve on, and says why once', async () => {
    const t = await tapSetup();
    t.tapFrames(0, 2);
    t.s.handleTap({ type: 'gone', session: 1, reason: 'backlog' });
    t.request([1], 2);
    t.request([0], 2);
    await settle();
    expect(t.tapServed).toEqual([]);
    expect(t.rec.prepared.map((p) => p.frames)).toEqual([[1], [0]]);
    const [a, b] = t.toSlow;
    expect(a.type === 'frames' && a.fileReason).toMatch(/backlog/);
    expect(b.type === 'frames' && b.fileReason).toBeFalsy();
    expect(b.type === 'frames' && b.from).toBeFalsy();
  });

  it('holds a tap message of a run whose begin has not been handled yet', async () => {
    const t = await tapSetup();
    // Session 2's frames come before its begin.
    t.s.handleTap({
      type: 'frames',
      session: 2,
      start: 0,
      count: 3,
      quant: 1,
      data: new Int16Array(6),
    });
    t.s.handleMain({ type: 'begin', session: 2, source: { entries: [] } });
    t.s.handleMain({ type: 'discover-factors', session: 2 });
    await settle();
    t.s.handleSlow({
      type: 'request',
      session: 2,
      id: 50,
      items: Float64Array.of(1, -1, 0),
      at: 3,
    });
    await settle();
    expect(t.tapServed).toEqual([{ frames: [1], at: 3 }]);
  });
});

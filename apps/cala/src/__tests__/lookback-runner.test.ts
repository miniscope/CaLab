// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { FACTOR_NO_ANSWER, framesFrom, SlowRunner } from '../lib/slow-runner.ts';
import { lookbackFrames } from '../lib/lookback-reader.ts';
import { SETTLE } from '../lib/settle.ts';
import type { LookbackToSlow, SlowToLookback } from '../workers/lookback-types.ts';
import type {
  FastToSlow,
  OwnerToVisit,
  SlowInit,
  SlowToFast,
  SlowToMain,
  VisitToOwner,
} from '../workers/slow-types.ts';
import { fakeLib, INIT, stubSlowLoop } from './slow-fixtures.ts';
import { DEFAULT_RUN } from './params-fixtures.ts';
import { factorWindows, frameParams, windowParams } from './settle-fixtures.ts';
import { initTestWasm } from './wasm-test.ts';

beforeAll(initTestWasm);

function frames(start: number, count = 2): Extract<FastToSlow, { type: 'frames' }> {
  return {
    type: 'frames',
    session: 1,
    start,
    count,
    version: 0,
    cells: 0,
    frames: new Float32Array(2 * count),
    traces: new Float32Array(0),
  };
}

/** A fake loop with a look-back scheduler: `need` frames wanted, 1 id each. */
function fakeLoop(need: number) {
  let credit = 0;
  let left = need;
  const calls: string[] = [];
  const observed: { stream: number; ids: number[] }[] = [];
  const streams: (number | undefined)[] = [];
  let version = 10;
  const loop = stubSlowLoop({
    observe: (_f, _v, _t, _b, stream) => {
      streams.push(stream);
      calls.push('observe');
      return true;
    },
    finalize: vi.fn(() => fakeLib(++version)),
    publishedLibrary: vi.fn(() => fakeLib(version)),
    setEditScope: vi.fn((s: string) => void calls.push(`scope:${s}`)),
    cellCount: 1,
    lookbackNote: vi.fn((_seen: number, n: number) => {
      credit += 2 * n;
    }),
    lookbackTake: vi.fn((max: number) => {
      const out: number[] = [];
      for (let k = 0; k < max; k++) {
        if (left === 0) break;
        if (credit < 1) break;
        credit--;
        out.push(need - left, 0, 1, 7);
        left--;
      }
      return Float64Array.from(out);
    }),
    observeLookback: vi.fn((_f, _v, _t, _b, stream: number, ids: Float64Array) => {
      observed.push({ stream, ids: [...ids] });
      return true;
    }),
    markAllDue: vi.fn(() => void calls.push('markAllDue')),
    lookbackStats: () => Float64Array.of(need - left, observed.length, 0, 0, 1, left, 8),
    footprintNoise: vi.fn(() => Float64Array.of(1, 0.1)),
    footprintNoiseOn: vi.fn(() => 0.1),
  });
  return { loop, calls, observed, streams };
}

function setup(
  need: number,
  opts: {
    visits?: number;
    lookback?: boolean;
    timer?: (fn: () => void, ms: number) => () => void;
  } = {},
) {
  const f = fakeLoop(need);
  const toMain: SlowToMain[] = [];
  const toFast: SlowToFast[] = [];
  const toLb: SlowToLookback[] = [];
  const toVisit: OwnerToVisit[][] = Array.from({ length: opts.visits ?? 0 }, () => []);
  const deferred: (() => void)[] = [];
  const created: SlowInit[] = [];
  const r = new SlowRunner({
    create: (init) => {
      created.push(init);
      return f.loop;
    },
    toFast: { postMessage: (m) => toFast.push(m) },
    toMain: { postMessage: (m) => toMain.push(m) },
    visits: toVisit.map((q) => ({ postMessage: (m: OwnerToVisit) => q.push(m) })),
    ...(opts.lookback === false ? {} : { lookback: { postMessage: (m) => toLb.push(m) } }),
    now: () => 0,
    defer: (fn) => deferred.push(fn),
    timer: opts.timer ?? (() => () => {}),
  });
  const answered = new Set<number>();
  /** A held request is answered only after its `solve` (never after a `drop`). */
  const cued = (id: number, cue: 'solve' | 'drop') =>
    toLb.some((m) => m.type === cue && m.id === id);
  const pending = () =>
    toLb.find(
      (m) =>
        m.type === 'request' &&
        !answered.has(m.id) &&
        (!m.hold || (cued(m.id, 'solve') && !cued(m.id, 'drop'))),
    ) as Extract<SlowToLookback, { type: 'request' }> | undefined;
  /** Answer the oldest unanswered request with one frame per item. */
  const answer = () => {
    const req = pending();
    if (!req) throw new Error('no request');
    answered.add(req.id);
    const n = lookbackFrames(req.items).length;
    const reply: LookbackToSlow = {
      type: 'frames',
      session: 1,
      id: req.id,
      version: 10,
      count: n,
      cells: 1,
      frames: new Float32Array(2 * n),
      traces: new Float32Array(n),
    };
    r.handleLookback(reply);
    return reply;
  };
  /** Run deferred steps and answer requests until settled (or `max` rounds). */
  const run = (max = 100_000) => {
    for (let k = 0; k < max; k++) {
      if (deferred.length) deferred.shift()!();
      else if (pending()) answer();
      else return;
    }
  };
  return { r, ...f, toMain, toFast, toLb, toVisit, deferred, created, answer, run };
}

const statuses = (t: { toMain: SlowToMain[] }) =>
  t.toMain.flatMap((m) => (m.type === 'status' ? [m.status] : []));
const finals = (t: { toMain: SlowToMain[] }) => statuses(t).filter((s) => s.final);

describe('SlowRunner look-back in a Joint run (fake loop)', () => {
  it('drops look-back frames before a floor, request by request', () => {
    const flat = Float64Array.of(3, 0, 1, 7, 5, 0, 2, 7, 8, 9, 0, 0);
    expect(Array.from(framesFrom(flat, 0))).toEqual(Array.from(flat));
    expect(Array.from(framesFrom(flat, 4))).toEqual([5, 0, 2, 7, 8, 9, 0, 0]);
    expect(Array.from(framesFrom(flat, 6))).toEqual([9, 0, 0]);
    expect(framesFrom(flat, 10).length).toBe(0);
  });

  it('moves the floor to the session being read (also past a dropped first batch) and asks only for its frames', () => {
    const t = setup(1000);
    const floor = vi.fn();
    t.loop.setLookbackFloor = floor;
    t.r.handle({ ...INIT, lookback: true, sessionStarts: [4, 10] });
    expect(t.created[0].sessionStarts).toEqual([4, 10]);
    t.r.handle(frames(0));
    t.r.handle(frames(2));
    expect(floor).not.toHaveBeenCalled();
    t.run();
    // The forward pool dropped the batch at 4: the batch at 6 is session 1 all the same.
    t.r.handle(frames(6));
    expect(floor.mock.calls).toEqual([[4]]);
    t.run();
    // A scheduler that still hands out earlier frames (a build without the floor): they never go out.
    t.loop.lookbackTake = vi.fn(() => Float64Array.of(2, 0, 1, 7, 5, 0, 1, 7));
    const requests = () =>
      t.toLb.filter((m): m is Extract<SlowToLookback, { type: 'request' }> => m.type === 'request');
    t.r.handle(frames(8));
    expect(lookbackFrames(requests().at(-1)!.items).map((f) => f.frame)).toEqual([5]);
    t.r.handle(frames(10));
    expect(floor.mock.calls).toEqual([[4], [10]]);
    // Only earlier frames on offer: the answer is not followed by another request.
    const n = requests().length;
    t.answer();
    expect(requests().length).toBe(n);
  });
});

describe('SlowRunner look-back (fake loop)', () => {
  it('without look-back: no look-back calls or messages; observe still gets the stream index', () => {
    const t = setup(5);
    t.r.handle(INIT);
    expect(t.created[0]).not.toHaveProperty('lookback');
    t.r.handle(frames(0));
    t.r.handle(frames(2));
    t.r.handle({ type: 'end', session: 1 });
    expect(t.streams).toEqual([0, 1, 2, 3]);
    expect(t.loop.lookbackNote).not.toHaveBeenCalled();
    expect(t.loop.lookbackTake).not.toHaveBeenCalled();
    expect(t.loop.setEditScope).not.toHaveBeenCalled();
    expect(t.toLb).toEqual([]);
    expect(finals(t)).toHaveLength(1);
    expect(statuses(t).every((s) => s.lookback === undefined)).toBe(true);
  });

  it('notes each batch, keeps one request out, and observes the answer', () => {
    const t = setup(10);
    t.r.handle({ ...INIT, lookback: true });
    expect(t.created[0].lookback).toBe(true);
    t.r.handle(frames(0, 2));
    expect(t.loop.lookbackNote).toHaveBeenLastCalledWith(2, 2);
    const reqs = () => t.toLb.filter((m) => m.type === 'request');
    expect(reqs()).toHaveLength(1);
    // 2 frames observed x rate 2 = 4 frames of budget.
    expect(reqs()[0].type === 'request' && reqs()[0].items.length).toBe(16);
    // Outstanding: the next batch adds budget but sends nothing.
    t.r.handle(frames(2, 2));
    expect(reqs()).toHaveLength(1);
    const reply = t.answer();
    expect(t.observed.map((o) => o.stream)).toEqual([0, 1, 2, 3]);
    expect(t.observed[0].ids).toEqual([7]);
    // The buffer goes back for reuse, and the leftover budget is asked for at once.
    const release = t.toLb.find((m) => m.type === 'release');
    expect(release?.type === 'release' && release.frames).toBe(reply.frames);
    expect(reqs()).toHaveLength(2);
    // A stale answer (old id) is ignored.
    t.r.handleLookback({ ...reply, id: 1 });
    expect(t.observed).toHaveLength(4);
    const st = statuses(t).at(-1)!;
    expect(st.lookback).toMatchObject({ settling: false, requested: 4 });
  });

  it('on factors: each need request carries the frames seen, each batch says them, the answers count by source', () => {
    const t = setup(10);
    t.r.handle({ ...INIT, lookback: true, lookbackFactors: true });
    expect(t.created[0].lookbackFactors).toBe(true);
    t.r.handle(frames(0, 2));
    const reqs = () => t.toLb.flatMap((m) => (m.type === 'request' ? [m] : []));
    expect(t.toLb.filter((m) => m.type === 'seen')).toEqual([{ type: 'seen', session: 1, at: 2 }]);
    expect(reqs()[0].at).toBe(2);
    t.r.handle(frames(2, 2));
    expect(t.toLb.filter((m) => m.type === 'seen').at(-1)).toMatchObject({ at: 4 });
    const reply = (
      req: Extract<SlowToLookback, { type: 'request' }>,
      from?: { written: number; open: number },
    ) => {
      const n = lookbackFrames(req.items).length;
      t.r.handleLookback({
        type: 'frames',
        session: 1,
        id: req.id,
        version: 10,
        count: n,
        cells: 1,
        frames: new Float32Array(2 * n),
        traces: new Float32Array(n),
        ...(from ? { from } : {}),
      });
      return n;
    };
    const n = reply(reqs()[0], { written: 1, open: 3 });
    expect(reqs()[1].at).toBe(4);
    const m = reply(reqs()[1]);
    // The second answer came without `from`: the file. (The next batch's status says so.)
    t.r.handle(frames(4, 2));
    expect(statuses(t).at(-1)!.lookback?.source).toEqual({ written: 1, open: n - 1, file: m });
  });

  it('on the file: need requests carry no frames seen and no batch says them', () => {
    const t = setup(10);
    t.r.handle({ ...INIT, lookback: true });
    t.r.handle(frames(0, 2));
    expect(t.toLb.some((m) => m.type === 'seen')).toBe(false);
    expect(t.toLb.find((m) => m.type === 'request')).not.toHaveProperty('at');
  });

  it('publishes libraries to the look-back worker too', () => {
    const t = setup(0);
    t.r.handle({ ...INIT, lookback: true });
    t.r.handle(frames(0));
    t.r.handle({ type: 'end', session: 1 });
    t.run();
    const libs = t.toLb.filter((m) => m.type === 'library');
    expect(libs.length).toBeGreaterThan(0);
  });

  /** The settle requests (frames without ids) sent so far, as frames. */
  const settleReqs = (t: { toLb: SlowToLookback[] }) =>
    t.toLb.flatMap((m) =>
      m.type === 'request' && m.items[2] === 0 ? [lookbackFrames(m.items)] : [],
    );

  it('settles after the last frame: refine scope, one pass through observe, last visits, final once', () => {
    const t = setup(0);
    t.r.handle({ ...INIT, lookback: true });
    t.r.handle(frames(0, 20));
    t.r.handle(frames(20, 20));
    const discoverObserves = t.streams.length;
    t.r.handle({ type: 'end', session: 1 });
    expect(t.loop.setEditScope).toHaveBeenCalledWith('refine');
    expect(finals(t)).toHaveLength(0);
    const first = statuses(t).at(-1)!;
    expect(first.lookback?.settling).toBe(true);
    expect(first.lookback?.settle).toMatchObject({ fed: 0, total: 40, recording: 40, done: false });
    // Requests of SETTLE.batch frames, in order, one preprocessor block (no gap): the first
    // out, the next held (prepared ahead, solved on its cue).
    const reqs = settleReqs(t);
    expect(reqs).toHaveLength(2);
    expect(reqs.flat().map((f) => f.frame)).toEqual([...Array(2 * SETTLE.batch).keys()]);
    expect(new Set(reqs.flat().map((f) => f.block))).toEqual(new Set([-1]));
    const sent = t.toLb.filter((m) => m.type === 'request');
    expect(sent.map((m) => [m.final, m.hold ?? false])).toEqual([
      [true, false],
      [true, true],
    ]);
    t.run();
    // Every frame once, through the ordinary observe with its stream index.
    expect(t.streams.slice(discoverObserves)).toEqual([...Array(40).keys()]);
    expect(t.observed).toHaveLength(0);
    expect(finals(t)).toHaveLength(1);
    const last = statuses(t).at(-1)!;
    expect(last.editScope).toBe('refine');
    expect(last.lookback).toMatchObject({ settling: false });
    expect(last.lookback?.settle).toMatchObject({ fed: 40, total: 40, done: true, stopped: false });
    // Steps earn the frames' budget (16 + 16 + 8), then one last round on every tile.
    const steps = (t.loop.step as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    const settleSteps = steps.slice(-4);
    expect(settleSteps).toEqual([16 * 123, 16 * 123, 8 * 123, SETTLE.finalSteps * 123]);
    expect(t.calls.filter((c) => c === 'markAllDue')).toHaveLength(1);
    // The final status carries the cells' noise (the Refine readout).
    expect(finals(t)[0].footprintNoise).toEqual(Float64Array.of(1, 0.1));
  });

  it('the next request is cued before the answer is observed, and the one after goes out held', () => {
    const t = setup(0);
    t.r.handle({ ...INIT, lookback: true });
    t.r.handle(frames(0, 48));
    t.r.handle({ type: 'end', session: 1 });
    const before = t.calls.length;
    t.answer();
    const reqs = t.toLb.filter((m) => m.type === 'request');
    expect(reqs).toHaveLength(3);
    // The second request's cue and the third (held) went out while the first answer had not
    // been observed yet (the buffer goes back after it is).
    expect(t.calls.slice(before).filter((c) => c === 'observe')).toHaveLength(SETTLE.batch);
    const order = t.toLb.map((m) => m.type);
    expect(order.lastIndexOf('solve')).toBeLessThan(order.lastIndexOf('request'));
    expect(order.lastIndexOf('request')).toBeLessThan(order.lastIndexOf('release'));
    const solve = t.toLb.find((m) => m.type === 'solve');
    expect(solve?.type === 'solve' && solve.id).toBe(reqs[1].type === 'request' && reqs[1].id);
  });

  it('checkpoints publish the library and count the cells still moving', () => {
    const t = setup(0);
    t.r.handle({ ...INIT, lookback: true });
    t.r.handle(frames(0, 2 * SETTLE.checkEvery));
    t.r.handle({ type: 'end', session: 1 });
    const finalize = t.loop.finalize as ReturnType<typeof vi.fn>;
    const atStart = finalize.mock.calls.length;
    t.run();
    // The start, two checkpoints, and the final library.
    expect(finalize.mock.calls.length - atStart).toBe(3);
    // The fake's footprint never changes: no cell moves.
    expect(statuses(t).at(-1)!.lookback?.settle?.moving).toEqual({ cells: 1, above: 0 });
  });

  it('a ?factors init reaches the loop with its settle level; a plain one carries neither key', () => {
    const t = setup(0);
    t.r.handle({ ...INIT, factorSettle: true, settleFraction: 0.6 });
    expect(t.created[0]).toMatchObject({ factorSettle: true, settleFraction: 0.6 });
    const u = setup(0);
    u.r.handle(INIT);
    expect(u.created[0]).not.toHaveProperty('factorSettle');
    expect(u.created[0]).not.toHaveProperty('settleFraction');
  });

  it('a Final-settle level stops the pass early: the plan keeps its first share, Thorough is untouched', () => {
    const t = setup(0);
    t.r.handle({ ...INIT, lookback: true, settleFraction: 0.5 });
    expect(t.created.at(-1)).toMatchObject({ settleFraction: 0.5 });
    t.r.handle(frames(0, 80));
    t.r.handle({ type: 'end', session: 1 });
    const discoverObserves = t.streams.length;
    t.run();
    const st = statuses(t).at(-1)!.lookback!.settle!;
    expect(st).toMatchObject({ fed: 40, total: 40, recording: 80, done: true, stopped: false });
    expect(t.streams.slice(discoverObserves)).toEqual([...Array(40).keys()]);
    expect(finals(t)).toHaveLength(1);
    // No fraction (Thorough): the whole recording, and the init carries no field.
    const u = setup(0);
    u.r.handle({ ...INIT, lookback: true });
    expect(u.created.at(-1)).not.toHaveProperty('settleFraction');
    u.r.handle(frames(0, 80));
    u.r.handle({ type: 'end', session: 1 });
    u.run();
    expect(statuses(u).at(-1)!.lookback!.settle).toMatchObject({ fed: 80, total: 80 });
  });

  it('sends the still-moving hint with the status after a checkpoint, once', () => {
    const t = setup(0);
    t.r.handle({ ...INIT, lookback: true });
    t.r.handle(frames(0, 2 * SETTLE.checkEvery));
    t.r.handle({ type: 'end', session: 1 });
    t.run();
    const hints = statuses(t).filter((s) => s.stillMoving);
    // At most one per checkpoint (statuses are throttled), never with the final library alone.
    expect(hints.length).toBeGreaterThanOrEqual(1);
    expect(hints.length).toBeLessThanOrEqual(2);
    for (const h of hints) expect([...h.stillMoving!]).toEqual([1, 0]);
    // Region noise was asked for the core and the edge of the cell.
    expect(t.loop.footprintNoiseOn).toHaveBeenCalled();
  });

  it('a long recording is sampled up to the cap', () => {
    const t = setup(0);
    t.r.handle({ ...INIT, lookback: true });
    const cap = DEFAULT_RUN.engine.settle.final_max_frames;
    const n = cap + 6400;
    t.r.handle(frames(0, n));
    t.r.handle({ type: 'end', session: 1 });
    t.run();
    const st = statuses(t).at(-1)!.lookback!.settle!;
    expect(st.recording).toBe(n);
    expect(st.total).toBeLessThanOrEqual(cap + SETTLE.block);
    expect(st.fed).toBe(st.total);
    // Blocks restart the preprocessor at each gap.
    const blocks = new Set(settleReqs(t).flatMap((r) => r.map((f) => f.block)));
    expect(blocks.size).toBeGreaterThan(1);
  });

  it('stop settling publishes the final library with what was fed', () => {
    const t = setup(0);
    t.r.handle({ ...INIT, lookback: true });
    t.r.handle(frames(0, 1000));
    t.r.handle({ type: 'end', session: 1 });
    t.answer();
    t.answer();
    expect(finals(t)).toHaveLength(0);
    t.r.stopSettling(1);
    t.run();
    expect(finals(t)).toHaveLength(1);
    const st = statuses(t).at(-1)!.lookback!.settle!;
    expect(st.stopped).toBe(true);
    expect(st.fed).toBe(2 * SETTLE.batch);
    // A late answer to the dropped request changes nothing.
    t.r.stopSettling(1);
    expect(finals(t)).toHaveLength(1);
  });

  it('a look-back error ends look-back, and settling still ends', () => {
    const t = setup(50);
    t.r.handle({ ...INIT, lookback: true });
    t.r.handle(frames(0, 1));
    const req = t.toLb.find((m) => m.type === 'request')!;
    const id = req.type === 'request' ? req.id : 0;
    t.r.handleLookback({ type: 'error', session: 1, id, message: 'no file' });
    t.r.handle(frames(1, 1));
    expect(t.toLb.filter((m) => m.type === 'request')).toHaveLength(1);
    t.r.handle({ type: 'end', session: 1 });
    t.run();
    expect(finals(t)).toHaveLength(1);
    expect(statuses(t).at(-1)!.lookback?.error).toBe('no file');
  });

  it("a look-back error and a live stream's timeout are recorded as dropped work; a frame-indexed run starts no timeout", () => {
    const errored = setup(50);
    errored.r.handle({ ...INIT, lookback: true });
    errored.r.handle(frames(0, 1));
    const req = errored.toLb.find((m) => m.type === 'request')!;
    const id = req.type === 'request' ? req.id : 0;
    errored.r.handleLookback({ type: 'error', session: 1, id, message: 'no file' });
    errored.r.handle(frames(1, 1));
    expect(statuses(errored).at(-1)!.drops).toEqual([{ cause: 'worker-failed', frame: 1 }]);

    const fns: (() => void)[] = [];
    const slow = setup(50, { timer: (fn) => (fns.push(fn), () => {}) });
    slow.r.handle({ ...INIT, lookback: true });
    slow.r.handle(frames(0, 1));
    expect(fns.length).toBeGreaterThan(0);
    // The request goes unanswered for the timeout: the last timer armed is its.
    fns.at(-1)!();
    slow.r.handle(frames(1, 1));
    expect(statuses(slow).at(-1)!.drops).toEqual([{ cause: 'lookback-timeout', frame: 1 }]);

    // The frame-indexed schedule waits for its requests with no timeout.
    const waits: (() => void)[] = [];
    const indexed = setup(50, { timer: (fn) => (waits.push(fn), () => {}) });
    indexed.r.handle({ ...INIT, lookback: true, repeatable: true });
    void indexed.r.handleAsync(frames(0, 8), () => Promise.resolve());
    expect(indexed.toLb.some((m) => m.type === 'request')).toBe(true);
    expect(waits).toHaveLength(0);

    // Not a frame-indexed run: no repeatable block.
    const plain = setup(50);
    plain.r.handle({ ...INIT, lookback: true });
    plain.r.handle(frames(0, 1));
    expect(statuses(plain).every((s) => s.repeatable === undefined)).toBe(true);
    expect(statuses(plain).every((s) => s.drops.length === 0)).toBe(true);
  });

  it('a crash of look-back worker 0 told to the slow worker ends look-back with its cause at once', () => {
    const fns: (() => void)[] = [];
    const t = setup(50, { timer: (fn) => (fns.push(fn), () => {}) });
    t.r.handle({ ...INIT, lookback: true });
    t.r.handle(frames(0, 1));
    expect(t.toLb.some((m) => m.type === 'request')).toBe(true);
    // A crash of another session's worker is not this run's.
    t.r.lookbackWorkerFailed(99, 'stale');
    t.r.handle(frames(1, 1));
    expect(statuses(t).at(-1)!.lookback?.error).toBeUndefined();
    t.r.lookbackWorkerFailed(1, 'script failed to load');
    t.r.handle(frames(2, 1));
    const last = statuses(t).at(-1)!;
    expect(last.lookback?.error).toBe('script failed to load');
    expect(last.drops).toEqual([{ cause: 'worker-failed', frame: expect.any(Number) }]);
    // The request out on it does not wait for its timeout: no more requests go out.
    expect(t.toLb.filter((m) => m.type === 'request')).toHaveLength(1);
  });

  it('without a look-back worker the run still settles and ends', () => {
    const t = setup(50, { lookback: false });
    t.r.handle({ ...INIT, lookback: true });
    t.r.handle(frames(0, 1));
    t.r.handle({ type: 'end', session: 1 });
    t.run();
    expect(finals(t)).toHaveLength(1);
    expect(statuses(t).at(-1)!.lookback?.error).toMatch(/not connected/);
  });

  it('with visit workers: due tiles go out as frames come in, and the last round waits for them', () => {
    const t = setup(0, { visits: 2 });
    let due = 0;
    t.loop.takeJob = () => (due-- > 0 ? Uint8Array.of(1) : undefined);
    t.loop.applyJob = vi.fn();
    t.loop.housekeep = () => undefined;
    t.r.handle({ ...INIT, lookback: true });
    t.r.handle(frames(0, 20));
    t.r.handle({ type: 'end', session: 1 });
    const jobs = () => t.toVisit.flat().filter((m) => m.type === 'job').length;
    due = 2;
    t.answer();
    expect(jobs()).toBe(2);
    t.run();
    // Every frame fed, but the visits out hold the final library.
    expect(statuses(t).at(-1)!.lookback?.settle?.fed).toBe(20);
    expect(finals(t)).toHaveLength(0);
    const res: VisitToOwner = { type: 'result', session: 1, bytes: Uint8Array.of(1), ms: 1 };
    t.r.handleVisit(0, res);
    t.r.handleVisit(1, res);
    t.run();
    expect(finals(t)).toHaveLength(1);
    expect(t.loop.step).not.toHaveBeenCalled();
  });

  it("with visit workers: Discover's visits out and its banked credit land before the cell set freezes", () => {
    const t = setup(0, { visits: 2 });
    // One visit can go out while the frames come in (the others conflict with it); at the end
    // the credit the frames banked allows two more.
    let allowed = 1;
    t.loop.takeJob = () => (allowed-- > 0 ? Uint8Array.of(0) : undefined);
    t.loop.applyJob = vi.fn((b: Uint8Array) => void t.calls.push(`apply:${b[0]}`));
    t.loop.housekeep = () => undefined;
    // The visit cap is on (rate 0.2): the engine bounds the hand-outs by the credit.
    t.loop.visitRateStats = () => Float64Array.of(0.2, 3.2, 20, 1, 0, 3);
    t.r.handle({ ...INIT, lookback: true });
    t.r.handle(frames(0, 20));
    const jobs = () => t.toVisit.flat().filter((m) => m.type === 'job').length;
    expect(jobs()).toBe(1);
    // The recording ends (the fast loop may say so more than once) before the visit is back:
    // nothing is frozen or published yet.
    t.r.handle({ type: 'end', session: 1 });
    t.r.handle({ type: 'end', session: 1 });
    t.run();
    expect(t.calls).not.toContain('scope:refine');
    expect(finals(t)).toHaveLength(0);
    expect(jobs()).toBe(1);
    // Its result comes back: the banked credit goes out, one visit per worker.
    allowed = 2;
    const res = (b: number): VisitToOwner => ({
      type: 'result',
      session: 1,
      bytes: Uint8Array.of(b),
      ms: 1,
    });
    t.r.handleVisit(0, res(1));
    expect(jobs()).toBe(3);
    expect(t.calls).not.toContain('scope:refine');
    // Results arriving out of order are applied in slot order, then the settle starts.
    t.r.handleVisit(1, res(3));
    expect(t.calls.filter((c) => c.startsWith('apply'))).toEqual(['apply:1']);
    t.r.handleVisit(0, res(2));
    expect(t.calls.filter((c) => c.startsWith('apply'))).toEqual(['apply:1', 'apply:2', 'apply:3']);
    expect(t.calls.indexOf('scope:refine')).toBeGreaterThan(t.calls.indexOf('apply:3'));
    t.run();
    expect(finals(t)).toHaveLength(1);
  });

  it('with visit workers: the last round ends at its work cap even when tiles stay due', () => {
    const t = setup(0, { visits: 1 });
    let work = 0;
    t.loop.takeJob = () => Uint8Array.of(1);
    t.loop.applyJob = vi.fn(() => {
      work += 123 * 16;
    });
    t.loop.housekeep = () => undefined;
    Object.defineProperty(t.loop, 'work', { get: () => work });
    t.r.handle({ ...INIT, lookback: true });
    t.r.handle(frames(0, 16));
    t.r.handle({ type: 'end', session: 1 });
    t.run();
    const res: VisitToOwner = { type: 'result', session: 1, bytes: Uint8Array.of(1), ms: 1 };
    for (let k = 0; k < 100 && finals(t).length === 0; k++) {
      t.r.handleVisit(0, res);
      t.run();
    }
    expect(finals(t)).toHaveLength(1);
    // About SETTLE.finalSteps budgets of visits after the frames, not more.
    expect(work).toBeLessThanOrEqual(123 * (SETTLE.finalSteps + 3 * 16));
  });

  it('a reset drops the settling run', () => {
    const t = setup(1000);
    t.r.handle({ ...INIT, lookback: true });
    t.r.handle(frames(0, 100));
    t.answer();
    t.r.handle({ type: 'end', session: 1 });
    t.answer();
    t.r.handle({ type: 'reset', session: 2 });
    t.run();
    expect(finals(t)).toHaveLength(0);
    // An answer that arrives after the reset is ignored (its buffer still goes back).
    expect(statuses(t).at(-1)!.lookback?.settle?.done).toBe(false);
  });

  it('a settle error from the look-back worker ends the settle with what was fed', () => {
    const t = setup(0);
    t.r.handle({ ...INIT, lookback: true });
    t.r.handle(frames(0, 100));
    t.r.handle({ type: 'end', session: 1 });
    t.answer();
    // The request out is the one cued (the newest request is held behind it).
    const cue = t.toLb.filter((m) => m.type === 'solve').at(-1)!;
    const held = t.toLb.filter((m) => m.type === 'request').at(-1)!;
    t.r.handleLookback({
      type: 'error',
      session: 1,
      id: cue.type === 'solve' ? cue.id : 0,
      message: 'disk',
    });
    t.run();
    expect(finals(t)).toHaveLength(1);
    // The held request is given up (never answered).
    expect(
      t.toLb.some((m) => m.type === 'drop' && held.type === 'request' && m.id === held.id),
    ).toBe(true);
    const st = statuses(t).at(-1)!.lookback!;
    expect(st.error).toBe('disk');
    expect(st.settle).toMatchObject({ fed: SETTLE.batch, done: true });
  });
});

describe("SlowRunner settle on a stream's factors (fake loop)", () => {
  const FINIT = { ...INIT, factorSettle: true, params: frameParams() } as const;
  const ready = (n: number) => ({ type: 'factors', session: 1, ready: true, frames: n }) as const;
  const requests = (t: { toLb: SlowToLookback[] }) => t.toLb.filter((m) => m.type === 'request');

  it('waits after the last frame, then settles on the factors through port 0 with the current library first', () => {
    const t = setup(0);
    t.r.handle(FINIT);
    t.r.handle(frames(0, 20));
    t.r.handle(frames(20, 20));
    const observes = t.streams.length;
    // Discover asks look-back nothing; every frame is observed with its stream index.
    expect(requests(t)).toHaveLength(0);
    expect(t.streams).toEqual([...Array(40).keys()]);
    t.r.handle({ type: 'end', session: 1 });
    expect(finals(t)).toHaveLength(0);
    expect(statuses(t).at(-1)!.lookback).toMatchObject({
      settling: true,
      settle: { waiting: true, source: 'factors', fed: 0 },
    });
    expect(requests(t)).toHaveLength(0);
    t.r.factors(ready(39)); // one-frame tail left out
    // The worker gets the library before the first request.
    const kinds = t.toLb.map((m) => m.type);
    expect(kinds.indexOf('library')).toBeGreaterThanOrEqual(0);
    expect(kinds.indexOf('library')).toBeLessThan(kinds.indexOf('request'));
    expect(t.loop.setEditScope).toHaveBeenCalledWith('refine');
    t.run();
    expect(t.streams.slice(observes)).toEqual([...Array(39).keys()]);
    expect(finals(t)).toHaveLength(1);
    expect(statuses(t).at(-1)!.lookback!.settle).toMatchObject({
      fed: 39,
      total: 39,
      recording: 39,
      done: true,
      source: 'factors',
    });
  });

  it('its requests neither wait for final inputs (no recording: none is ever sent) nor are held', () => {
    const t = setup(0);
    t.r.handle(FINIT);
    t.r.handle(frames(0, 20));
    t.r.handle(frames(20, 20));
    t.r.handle({ type: 'end', session: 1 });
    t.r.factors(ready(40));
    t.run();
    expect(finals(t)).toHaveLength(1);
    const reqs = t.toLb.filter((m) => m.type === 'request');
    expect(reqs.length).toBeGreaterThan(1);
    for (const q of reqs) expect([q.final, q.hold]).toEqual([undefined, undefined]);
    expect(t.toLb.some((m) => m.type === 'solve' || m.type === 'drop')).toBe(false);
  });

  it('with the window engine it asks for whole windows of the factors named in `factors`', () => {
    const t = setup(0);
    t.r.handle({ ...FINIT, params: windowParams() });
    t.r.handle(frames(0, 20));
    t.r.handle(frames(20, 20));
    t.r.handle({ type: 'end', session: 1 });
    const observed: number[][] = [];
    (t.loop.observeWindow as ReturnType<typeof vi.fn>).mockImplementation(
      (f: Uint8Array, v: number, tr: Float32Array) => {
        observed.push([f[0], v, tr.length]);
        return tr.length;
      },
    );
    let published = 0;
    (t.loop.finalize as ReturnType<typeof vi.fn>).mockImplementation(() => fakeLib(++published));
    (t.loop.publishedLibrary as ReturnType<typeof vi.fn>).mockImplementation(() =>
      published > 0 ? fakeLib(published) : undefined,
    );
    t.r.factors({
      ...ready(40),
      source: { folder: 'f', windows: factorWindows(40, 16), width: 2, height: 1 },
    });
    // One window out at a time, answered with its traces, solved with the library it carries;
    // the next goes out as the one before is taken up.
    for (let k = 0; k < 10; k++) {
      const w = t.toLb.filter((m) => m.type === 'window').at(-1);
      if (!w || w.type !== 'window' || observed.length > w.window.index) break;
      t.r.handleLookback({
        type: 'window',
        session: 1,
        id: w.id,
        version: w.library?.version ?? 0,
        projected: true,
        cropPx: 0,
        start: w.window.start,
        count: w.window.frames,
        cells: 1,
        factors: Uint8Array.of(w.window.index),
        traces: new Float32Array(w.window.frames),
      });
    }
    expect(requests(t)).toHaveLength(0);
    expect(observed.map(([i, , n]) => [i, n])).toEqual([
      [0, 16],
      [1, 16],
      [2, 8],
    ]);
    // Windows 0 and 1 with the library the settle started from, window 2 with the one published
    // after window 0's visits.
    const v = observed.map(([, ver]) => ver);
    expect(v[0]).toBe(v[1]);
    expect(v[2]).toBeGreaterThan(v[1]);
    expect(t.loop.holdLibrary).toHaveBeenLastCalledWith(0);
    expect(finals(t)).toHaveLength(1);
    expect(statuses(t).at(-1)!.lookback!.settle).toMatchObject({
      fed: 40,
      total: 40,
      engine: 'window',
      source: 'factors',
      done: true,
    });
  });

  it("factors that cannot be read end the wait with Discover's library as the final one", () => {
    const t = setup(0);
    t.r.handle(FINIT);
    t.r.handle(frames(0, 20));
    t.r.handle({ type: 'end', session: 1 });
    t.r.factors({
      type: 'factors',
      session: 1,
      ready: false,
      reason: 'The factors do not cover the stream.',
    });
    expect(finals(t)).toHaveLength(1);
    expect(requests(t)).toHaveLength(0);
    expect(statuses(t).at(-1)!.lookback!.settle).toMatchObject({
      fed: 0,
      done: true,
      error: 'The factors do not cover the stream.',
    });
  });

  it('Stop settling while waiting publishes the final library; a late "ready" changes nothing', () => {
    const t = setup(0);
    t.r.handle(FINIT);
    t.r.handle(frames(0, 20));
    t.r.handle({ type: 'end', session: 1 });
    t.r.stopSettling(1);
    expect(finals(t)).toHaveLength(1);
    expect(statuses(t).at(-1)!.lookback!.settle).toMatchObject({
      stopped: true,
      done: true,
      fed: 0,
    });
    t.r.factors(ready(20));
    expect(requests(t)).toHaveLength(0);
    expect(finals(t)).toHaveLength(1);
  });

  it('with look-back: Discover asks on factors; at the end it drops its requests, waits, and swaps worker 0 to the factors', () => {
    const t = setup(10);
    t.r.handle({ ...FINIT, lookback: true, lookbackFactors: true });
    expect(t.created[0]).toMatchObject({ factorSettle: true, lookback: true });
    t.r.handle(frames(0, 20));
    const reqs = () => t.toLb.flatMap((m) => (m.type === 'request' ? [m] : []));
    const discover = reqs();
    expect(discover.length).toBeGreaterThan(0);
    expect(discover[0].at).toBe(20);
    // A Discover request fails (a stream has no file to fall back on): look-back stops for Discover.
    t.r.handleLookback({
      type: 'error',
      session: 1,
      id: discover[0].id,
      message: 'the factors were given up (backlog)',
    });
    expect(statuses(t).at(-1)!.lookback!.error).toBe('the factors were given up (backlog)');
    t.r.handle(frames(20, 20));
    // Look-back has stopped, but the tap still hears what the slow loop has seen (it prunes).
    expect(t.toLb.filter((m) => m.type === 'seen').at(-1)).toMatchObject({ at: 40 });
    t.r.handle({ type: 'end', session: 1 });
    expect(finals(t)).toHaveLength(0);
    expect(statuses(t).at(-1)!.lookback!.settle).toMatchObject({
      waiting: true,
      source: 'factors',
    });
    const before = t.toLb.length;
    t.r.factors({
      ...ready(40),
      source: { folder: 'f', windows: factorWindows(40, 16), width: 2, height: 1 },
    });
    // The same worker run swaps to the factors, gets the library, then the settle's requests.
    const after = t.toLb.slice(before).map((m) => m.type);
    expect(after.slice(0, 2)).toEqual(['factors', 'library']);
    expect(after).toContain('request');
    for (const q of reqs().filter((q) => !discover.includes(q))) expect(q.at).toBeUndefined();
    t.run();
    expect(finals(t)).toHaveLength(1);
    const st = statuses(t).at(-1)!.lookback!;
    // Discover's error is still shown, and did not stop the settle.
    expect(st.error).toBe('the factors were given up (backlog)');
    expect(st.settle).toMatchObject({ fed: 40, done: true, source: 'factors' });
  });

  it('a stream without factorSettle ends at once, as today', () => {
    const t = setup(0);
    t.r.handle(INIT);
    t.r.handle(frames(0, 20));
    t.r.handle({ type: 'end', session: 1 });
    expect(finals(t)).toHaveLength(1);
    expect(statuses(t).at(-1)!.lookback).toBeUndefined();
  });
});

describe("SlowRunner settle on a recording's factors (?factors=file, fake loop)", () => {
  const FINIT = { ...INIT, lookback: true, factorFile: true, params: frameParams() } as const;
  const SRC = {
    folder: 'run-a',
    windows: [{ index: 0, start: 0, frames: 40 }],
    width: 2,
    height: 1,
  };
  // A fake timer the tests fire by hand.
  const withTimer = () => {
    const timers: (() => void)[] = [];
    const t = setup(0, {
      timer: (fn: () => void) => {
        timers.push(fn);
        return () => {};
      },
    });
    return { ...t, timers };
  };
  const settleReqs = (t: { toLb: SlowToLookback[] }) =>
    t.toLb.flatMap((m) =>
      m.type === 'request' && m.items[2] === 0 ? [lookbackFrames(m.items)] : [],
    );

  it('asks at the last frame, then switches worker 0 to the factors before any settle request', () => {
    const t = withTimer();
    t.r.handle(FINIT);
    t.r.handle(frames(0, 20));
    t.r.handle(frames(20, 20));
    const before = t.toLb.filter((m) => m.type === 'request').length;
    t.r.handle({ type: 'end', session: 1 });
    expect(statuses(t).at(-1)!.lookback!.settle).toMatchObject({ waiting: true });
    // Nothing is asked of worker 0 while the slow loop waits for the answer.
    expect(t.toLb.filter((m) => m.type === 'request')).toHaveLength(before);
    t.r.factors({ type: 'factors', session: 1, ready: true, frames: 40, source: SRC });
    const kinds = t.toLb.map((m) => m.type);
    const sw = kinds.indexOf('factors');
    expect(sw).toBeGreaterThanOrEqual(0);
    expect(kinds.lastIndexOf('library')).toBeGreaterThan(sw);
    // Every request from here on is the settle's, sent after the switch.
    expect(kinds.slice(0, sw).filter((k) => k === 'request')).toHaveLength(before);
    expect(kinds.indexOf('request', sw)).toBeGreaterThan(sw);
    t.run();
    // On factors (worker 0 alone here) the settle is not gated or relayed: plain requests.
    const after = t.toLb.slice(sw);
    for (const m of after)
      if (m.type === 'request') expect([m.final, m.hold]).toEqual([undefined, undefined]);
    expect(after.some((m) => m.type === 'solve' || m.type === 'drop')).toBe(false);
    expect(finals(t)).toHaveLength(1);
    expect(statuses(t).at(-1)!.lookback!.settle).toMatchObject({
      source: 'factors',
      done: true,
      fed: 40,
    });
  });

  it('not ready: settles on the file at once and keeps the reason; no switch', () => {
    const t = withTimer();
    t.r.handle(FINIT);
    t.r.handle(frames(0, 20));
    t.r.handle({ type: 'end', session: 1 });
    t.r.factors({ type: 'factors', session: 1, ready: false, reason: 'behind' });
    expect(t.toLb.some((m) => m.type === 'factors')).toBe(false);
    expect(settleReqs(t).length).toBeGreaterThan(0);
    t.run();
    expect(finals(t)).toHaveLength(1);
    expect(statuses(t).at(-1)!.lookback!.settle).toMatchObject({
      source: 'file',
      fileReason: 'behind',
      done: true,
      fed: 20,
    });
  });

  it('no answer within FACTOR_ASK_MS: the file, with that reason', () => {
    const t = withTimer();
    t.r.handle(FINIT);
    t.r.handle(frames(0, 20));
    t.r.handle({ type: 'end', session: 1 });
    t.timers.at(-1)!();
    expect(settleReqs(t).length).toBeGreaterThan(0);
    expect(statuses(t).at(-1)!.lookback!.settle!.fileReason).toBe(FACTOR_NO_ANSWER);
  });

  it("Stop settling while it asks: Discover's library is final; a late answer changes nothing", () => {
    const t = withTimer();
    t.r.handle(FINIT);
    t.r.handle(frames(0, 20));
    t.r.handle({ type: 'end', session: 1 });
    t.r.stopSettling(1);
    expect(finals(t)).toHaveLength(1);
    t.r.factors({ type: 'factors', session: 1, ready: true, frames: 20, source: SRC });
    expect(t.toLb.some((m) => m.type === 'factors')).toBe(false);
    expect(finals(t)).toHaveLength(1);
  });

  it('a new run while it asks clears the ask; a late answer for the old session is ignored', () => {
    const t = withTimer();
    t.r.handle(FINIT);
    t.r.handle(frames(0, 20));
    t.r.handle({ type: 'end', session: 1 });
    t.r.handle({ ...FINIT, session: 2 });
    t.r.factors({ type: 'factors', session: 1, ready: true, frames: 20, source: SRC });
    expect(t.toLb.some((m) => m.type === 'factors')).toBe(false);
  });

  it('a look-back run without factorFile settles at once, as today', () => {
    const t = withTimer();
    t.r.handle({ ...INIT, lookback: true });
    t.r.handle(frames(0, 20));
    t.r.handle({ type: 'end', session: 1 });
    expect(settleReqs(t).length).toBeGreaterThan(0);
    expect(statuses(t).at(-1)!.lookback!.settle!.source).toBeUndefined();
  });
});

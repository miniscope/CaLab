// @vitest-environment node
/**
 * The frame-indexed schedule (`RunCells.repeatable`): the apply barrier's ledger, the slow worker
 * handing out and applying at batch ends whatever order and time results arrive in and whatever
 * the speed, and the fast loop adopting stamped libraries at a fixed frame.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  APPLY_LAG_BATCHES,
  APPLY_LAG_FRAMES,
  ApplyBarrier,
  VISIT_APPLY_LAG_FRAMES,
  VISIT_SLOTS,
} from '../lib/apply-barrier.ts';
import { scheduleConstants } from '../lib/cala-wasm.ts';
import { FastLoop, type TraceBackend } from '../lib/fast-loop.ts';
import { PACE_BATCH } from '../lib/pipeline-plan.ts';
import { SlowRunner } from '../lib/slow-runner.ts';
import type { LookbackToSlow, SlowToLookback } from '../workers/lookback-types.ts';
import type {
  FastToSlow,
  OwnerToVisit,
  SlowToFast,
  SlowToMain,
  VisitToOwner,
} from '../workers/slow-types.ts';
import { fakeLib, fakeTraceLibrary, INIT, stubSlowLoop } from './slow-fixtures.ts';
import { DEFAULT_PARAMS } from './params-fixtures.ts';
import { initTestWasm } from './wasm-test.ts';

beforeAll(initTestWasm);

describe('ApplyBarrier', () => {
  it("states the engine's schedule constants", () => {
    expect(Array.from(scheduleConstants())).toEqual([
      PACE_BATCH,
      VISIT_APPLY_LAG_FRAMES,
      APPLY_LAG_BATCHES,
      VISIT_SLOTS,
    ]);
  });

  it('applies in hand-out order at the due frame, whatever order answers arrive in', () => {
    const b = new ApplyBarrier<string>(16);
    const v0 = b.issue('visit', 0, 56);
    const l0 = b.issue('lookback', 0, 56, 7);
    const v1 = b.issue('visit', 1, 64);
    expect(b.ready(64)).toBe(true);
    expect(b.ready(72)).toBe(false);
    expect(b.arrive('visit', 1, 'v1')).toBe(true);
    expect(b.arrive('lookback', 0, 'l0', 8)).toBe(false);
    expect(b.arrive('lookback', 0, 'l0', 7)).toBe(true);
    expect(b.ready(72)).toBe(false);
    expect(b.arrive('visit', 0, 'v0')).toBe(true);
    expect(b.ready(72)).toBe(true);
    expect(b.takeDue(72).map((it) => [it.seq, it.result])).toEqual([
      [v0, 'v0'],
      [l0, 'l0'],
    ]);
    expect(b.takeDue(80).map((it) => it.seq)).toEqual([v1]);
    expect(b.size).toBe(0);
  });

  it('waits until everything due is back, and stops waiting on abort or cancel', async () => {
    const b = new ApplyBarrier<string>(16);
    b.issue('visit', 0, 0);
    b.issue('lookback', 0, 0, 3);
    let done = false;
    const w = b.wait(16).then(() => {
      done = true;
    });
    b.arrive('visit', 0, 'v');
    await Promise.resolve();
    expect(done).toBe(false);
    b.cancel('lookback', 0, 3);
    await w;
    expect(done).toBe(true);
    b.issue('visit', 1, 16);
    const w2 = b.wait(32);
    b.abort();
    await w2;
    expect(b.ready(Infinity)).toBe(true);
  });

  it('gives visits and look-back requests each their own lag', () => {
    const b = new ApplyBarrier<string>(32, 16);
    const v = b.issue('visit', 0, 8);
    const l = b.issue('lookback', 0, 8, 1);
    b.arrive('visit', 0, 'v');
    b.arrive('lookback', 0, 'l', 1);
    expect(b.takeDue(24).map((it) => it.seq)).toEqual([l]);
    expect(b.takeDue(32)).toEqual([]);
    expect(b.takeDue(40).map((it) => it.seq)).toEqual([v]);
  });

  it('refuses to take an answer that is not back', () => {
    const b = new ApplyBarrier<string>(16);
    b.issue('visit', 0, 0);
    expect(() => b.takeDue(16)).toThrow();
  });
});

type Frames = Extract<FastToSlow, { type: 'frames' }>;

function frames(start: number, count = 8): Frames {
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

/**
 * A runner with `workers` visit workers (default 2) and a look-back worker that never answer by
 * themselves: the test delivers what they were sent (`deliver`). Every slow-loop call is logged in
 * `calls`.
 */
function setup(o: { repeatable?: boolean; lookback?: boolean; workers?: number } = {}) {
  const calls: string[] = [];
  let job = 0;
  let housekeeps = 0;
  let version = 0;
  const loop = stubSlowLoop({
    observe: vi.fn((_f, _v, _t, _b, stream?: number) => {
      calls.push(`o${stream ?? ''}`);
      return true;
    }),
    takeJob: vi.fn(() => {
      job++;
      calls.push(`t${job}`);
      return Uint8Array.of(job);
    }),
    applyJob: vi.fn((bytes: Uint8Array) => {
      calls.push(`a${bytes[0]}`);
    }),
    housekeep: vi.fn(() => {
      housekeeps++;
      if (housekeeps % 3 !== 0) return undefined;
      calls.push(`p${++version}`);
      return fakeLib(version);
    }),
    lookbackTake: vi.fn(() => {
      calls.push('k');
      return Float64Array.of(job, 0, 1, 7);
    }),
    observeLookback: vi.fn((_f, _v, _t, _b, stream: number) => {
      calls.push(`l${stream}`);
      return true;
    }),
  });
  const sentVisits: { slot: number; bytes: Uint8Array }[] = [];
  const sentLb: Extract<SlowToLookback, { type: 'request' }>[] = [];
  const visitKeeps: { slot: number; mask: number[] }[] = [];
  const lbKeeps: { version: number; mask: number[] }[] = [];
  const released: number[] = [];
  /** Timeouts started (look-back requests), fired by the test. */
  const timers: { fn: () => void; cancelled: boolean }[] = [];
  const toFast: SlowToFast[] = [];
  const toMain: SlowToMain[] = [];
  const visits = Array.from({ length: o.workers ?? 2 }, (_, slot) => ({
    postMessage: (m: OwnerToVisit) => {
      if (m.type === 'job') sentVisits.push({ slot, bytes: m.bytes });
      if (m.type === 'keep') visitKeeps.push({ slot, mask: Array.from(m.mask) });
    },
  }));
  const r = new SlowRunner({
    create: () => loop,
    toFast: { postMessage: (m) => toFast.push(m) },
    toMain: { postMessage: (m) => toMain.push(m) },
    visits,
    lookback: {
      postMessage: (m) => {
        if (m.type === 'request') sentLb.push(m);
        if (m.type === 'keep') lbKeeps.push({ version: m.version, mask: Array.from(m.mask) });
        if (m.type === 'release') released.push(m.frames.length);
      },
    },
    now: () => 0,
    epochNow: () => 0,
    defer: (fn) => fn(),
    timer: (fn) => {
      const t = { fn, cancelled: false };
      timers.push(t);
      return () => {
        t.cancelled = true;
      };
    },
  });
  r.handle({
    ...INIT,
    ...(o.lookback !== false ? { lookback: true } : {}),
    ...(o.repeatable !== false ? { repeatable: true } : {}),
  });
  /**
   * Send back what the workers were sent so far (`order`: as sent, or the reverse). A visit worker
   * answers its own jobs in the order it got them (it is one queue), so `reverse` reverses the
   * order across workers and kinds only.
   */
  function deliver(order: 'sent' | 'reverse'): void {
    const sent = sentVisits.splice(0);
    const byWorker = [...new Set(sent.map((x) => x.slot))].reverse();
    const v =
      order === 'reverse' ? byWorker.flatMap((w) => sent.filter((x) => x.slot === w)) : sent;
    const l = sentLb.splice(0);
    if (order === 'reverse') l.reverse();
    const visitAnswers: (() => void)[] = v.map(({ slot, bytes }) => () => {
      const m: VisitToOwner = { type: 'result', session: 1, bytes, ms: 1 };
      r.handleVisit(slot, m);
    });
    const lbAnswers: (() => void)[] = l.map((req) => () => {
      const n = req.items.length / 4;
      const m: LookbackToSlow = {
        type: 'frames',
        session: 1,
        id: req.id,
        version: 1,
        count: n,
        cells: 0,
        frames: new Float32Array(2 * n),
        traces: new Float32Array(0),
      };
      r.handleLookback(m, 0);
    });
    const answers =
      order === 'reverse' ? [...lbAnswers, ...visitAnswers] : [...visitAnswers, ...lbAnswers];
    for (const a of answers) a();
  }
  return {
    r,
    loop,
    calls,
    toFast,
    toMain,
    deliver,
    sentVisits,
    sentLb,
    visitKeeps,
    lbKeeps,
    released,
    timers,
  };
}

const pause = () => Promise.resolve();
/** `[p1, p2, ..., pn]`. */
const seq = (p: string, n: number) => Array.from({ length: n }, (_, k) => `${p}${k + 1}`);
const tick = () => new Promise<void>((res) => setTimeout(res, 0));

/**
 * Ten batches. `eager`: every answer comes right after the batch that sent it, in order. `late`:
 * answers come only once the next batch is being handled, in reverse order, so the barrier
 * often has to wait for them.
 */
async function drive(policy: 'eager' | 'late', o: Parameters<typeof setup>[0] = {}) {
  const t = setup(o);
  for (let b = 0; b < 10; b++) {
    const p = t.r.handleAsync(frames(48 + 8 * b), pause);
    if (policy === 'late') {
      await tick();
      t.deliver('reverse');
    }
    await p;
    if (policy === 'eager') t.deliver('sent');
  }
  return t;
}

describe('SlowRunner apply barrier', () => {
  it('makes the same slow-loop calls whatever order and time results arrive in', async () => {
    const a = await drive('eager');
    const b = await drive('late');
    expect(a.calls.filter((c) => c.startsWith('a')).length).toBeGreaterThan(4);
    expect(a.calls.filter((c) => c.startsWith('l')).length).toBeGreaterThan(2);
    expect(b.calls).toEqual(a.calls);
    // Libraries are stamped with the batch they were published at, the same in both.
    const stamps = (t: typeof a) =>
      t.toFast.flatMap((m) => (m.type === 'library' ? [[m.version, m.frame]] : []));
    expect(stamps(a).length).toBeGreaterThan(0);
    expect(stamps(b)).toEqual(stamps(a));
    for (const [, frame] of stamps(a)) expect((frame! - 48) % 8).toBe(0);
  });

  it('applies results the lag after hand-out, not on arrival', async () => {
    const t = setup();
    await t.r.handleAsync(frames(48), pause);
    // Every logical slot gets a visit, in turn on two workers.
    expect(t.calls.filter((c) => c.startsWith('t'))).toEqual(seq('t', VISIT_SLOTS));
    expect(t.sentVisits.map((v) => v.slot)).toEqual(seq('', VISIT_SLOTS).map((_, i) => i % 2));
    t.deliver('sent');
    expect(t.calls.some((c) => c.startsWith('a') || c.startsWith('l'))).toBe(false);
    // Handed out at the batch end 56: look-back answers apply `APPLY_LAG_FRAMES` later, visits
    // `VISIT_APPLY_LAG_FRAMES` later, each at its batch end however early it came.
    expect(APPLY_LAG_FRAMES).toBeLessThan(VISIT_APPLY_LAG_FRAMES);
    for (let start = 56; start + 8 <= 56 + VISIT_APPLY_LAG_FRAMES; start += 8) {
      const before = t.calls.length;
      await t.r.handleAsync(frames(start), pause);
      t.deliver('sent');
      const now = t.calls.slice(before);
      const end = start + 8;
      expect(now.some((c) => c.startsWith('l'))).toBe(end >= 56 + APPLY_LAG_FRAMES);
      if (end < 56 + VISIT_APPLY_LAG_FRAMES) {
        expect(now.some((c) => c.startsWith('a'))).toBe(false);
        // No new hand-out while every slot is out.
        expect(now.some((c) => c.startsWith('t'))).toBe(false);
        continue;
      }
      // Due: applied in hand-out order, then the slots go out again.
      const a = now.findIndex((c) => c.startsWith('a'));
      expect(now.slice(a, a + VISIT_SLOTS)).toEqual(seq('a', VISIT_SLOTS));
      expect(now.slice(a + VISIT_SLOTS).find((c) => c.startsWith('t'))).toBe(`t${VISIT_SLOTS + 1}`);
    }
  });

  it('makes the same slow-loop calls on 1, 2 or 4 visit workers (fixed logical slots)', async () => {
    const one = await drive('late', { workers: 1 });
    const two = await drive('eager', { workers: 2 });
    const four = await drive('late', { workers: 4 });
    expect(one.calls.filter((c) => c.startsWith('a')).length).toBeGreaterThan(4);
    expect(two.calls).toEqual(one.calls);
    expect(four.calls).toEqual(one.calls);
  });

  it('waits at the batch end for a late result', async () => {
    const t = setup();
    await t.r.handleAsync(frames(48), pause);
    await t.r.handleAsync(frames(56), pause);
    let done = false;
    const p = t.r.handleAsync(frames(64), pause).then(() => {
      done = true;
    });
    await tick();
    expect(done).toBe(false);
    // The ack of the waiting batch is not sent yet.
    expect(t.toFast.filter((m) => m.type === 'ack')).toHaveLength(2);
    t.deliver('reverse');
    await p;
    expect(done).toBe(true);
    const status = t.toMain.filter((m) => m.type === 'status').at(-1);
    expect(status?.type === 'status' && status.status.repeatable?.barrierWaits).toBe(1);
  });

  it('stops waiting when the run is reset', async () => {
    const t = setup();
    await t.r.handleAsync(frames(48), pause);
    await t.r.handleAsync(frames(56), pause);
    const p = t.r.handleAsync(frames(64), pause);
    await tick();
    t.r.abortBarrier(1);
    await p;
    t.r.handle({ type: 'reset', session: 2 });
    expect(t.calls.some((c) => c.startsWith('a'))).toBe(false);
  });

  it("at Discover's end applies the visits out in order before the final library", async () => {
    const t = setup({ lookback: false });
    await t.r.handleAsync(frames(48), pause);
    const end = t.r.handleAsync({ type: 'end', session: 1 }, pause);
    await tick();
    t.deliver('reverse');
    await end;
    const fin = t.calls.length;
    expect(t.calls.slice(fin - VISIT_SLOTS)).toEqual(seq('a', VISIT_SLOTS));
    const libs = t.toFast.filter((m) => m.type === 'library');
    // The final library is not stamped (the fast loop is done with Discover).
    expect(libs.at(-1)).not.toHaveProperty('frame');
  });

  it('applies on arrival from a dropped batch on', async () => {
    const t = setup();
    await t.r.handleAsync(frames(48), pause);
    // Frames 56..63 never came: the batch from 64 ends the barrier, after the items out.
    const p = t.r.handleAsync(frames(64), pause);
    await tick();
    t.deliver('sent');
    await p;
    expect(t.calls.filter((c) => c.startsWith('a'))).toEqual(seq('a', VISIT_SLOTS));
    t.deliver('sent');
    // Applied on arrival now.
    expect(t.calls.filter((c) => c.startsWith('a'))).toEqual(seq('a', 2 * VISIT_SLOTS));
    const status = t.toMain.filter((m) => m.type === 'status').at(-1);
    expect(status?.type === 'status' && status.status.repeatable?.lostAt).toBe(56);
  });

  it('holds the barrier whether answers come late or at once', async () => {
    const late = await drive('late');
    const max = await drive('eager');
    expect(max.calls).toEqual(late.calls);
    expect(max.toFast.some((m) => m.type === 'library' && m.frame !== undefined)).toBe(true);
  });

  it('applies on arrival when the run is not frame-indexed (a live stream)', async () => {
    const o = { repeatable: false };
    const t = setup(o);
    await t.r.handleAsync(frames(48), pause);
    t.deliver('sent');
    expect(t.calls.filter((c) => c.startsWith('a'))).toEqual(['a1', 'a2']);
    const a = await drive('eager', o);
    const b = await drive('late', o);
    // (Without the barrier the arrival schedule shows in the calls.)
    expect(b.calls).not.toEqual(a.calls);
    expect(a.toFast.some((m) => m.type === 'library' && m.frame !== undefined)).toBe(false);
  });
});

describe('SlowRunner apply barrier: look-back requests', () => {
  /** A look-back answer to `req` (frames of `n` pixels each). */
  function answer(req: Extract<SlowToLookback, { type: 'request' }>): LookbackToSlow {
    const n = req.items.length / 4;
    return {
      type: 'frames',
      session: 1,
      id: req.id,
      version: 1,
      count: n,
      cells: 0,
      frames: new Float32Array(2 * n),
      traces: new Float32Array(0),
    };
  }

  it('sends one at every batch end, naming the library, and applies them in order', async () => {
    const t = setup({ lookback: true });
    await t.r.handleAsync(frames(48), pause);
    await t.r.handleAsync(frames(56), pause);
    const [a, b] = t.sentLb.splice(0);
    expect([a.id, b.id]).toEqual([1, 2]);
    // The library each was taken with (none published yet).
    expect([a.version, b.version]).toEqual([0, 0]);
    // Answered in reverse order: still applied one per batch end, in request order.
    t.r.handleLookback(answer(b), 0);
    t.r.handleLookback(answer(a), 0);
    const seen = () => t.calls.filter((c) => c.startsWith('l'));
    expect(seen()).toEqual([]);
    t.deliver('sent');
    await t.r.handleAsync(frames(64), pause);
    expect(seen()).toEqual([`l${VISIT_SLOTS}`]);
    expect(t.released).toHaveLength(1);
    const sent = t.sentLb.splice(0);
    t.deliver('sent');
    t.sentLb.push(...sent);
    await t.r.handleAsync(frames(72), pause);
    expect(seen()).toEqual([`l${VISIT_SLOTS}`, `l${VISIT_SLOTS}`]);
    expect(t.released).toHaveLength(2);
    // Two out on the worker again (the ones sent at 64 and 72, after library 1 at 64).
    expect(t.sentLb.map((q) => [q.id, q.version])).toEqual([
      [3, 1],
      [4, 1],
    ]);
  });

  it('names the live inputs of the batch it was issued at (flat-field map, back-state snapshot)', async () => {
    const t = setup({ lookback: true });
    await t.r.handleAsync({ ...frames(48), pins: { flat: 0, state: 32 } }, pause);
    await t.r.handleAsync({ ...frames(56), pins: { flat: 2, state: 56 } }, pause);
    expect(t.sentLb.map((q) => q.pins)).toEqual([
      { flat: 0, state: 32 },
      { flat: 2, state: 56 },
    ]);
  });

  it('pins nothing when the run is not repeatable', async () => {
    const t = setup({ lookback: true, repeatable: false });
    await t.r.handleAsync({ ...frames(48), pins: { flat: 1, state: 32 } }, pause);
    expect(t.sentLb.length).toBeGreaterThan(0);
    expect(t.sentLb.every((q) => q.pins === undefined)).toBe(true);
  });

  it('starts no timeout; a failed look-back worker ends the wait and is recorded', async () => {
    const t = setup({ lookback: true });
    await t.r.handleAsync(frames(48), pause);
    await t.r.handleAsync(frames(56), pause);
    expect(t.timers).toHaveLength(0);
    t.sentLb.splice(0);
    t.deliver('sent');
    // The batch at 64 waits for the request sent at 48, which never comes.
    let done = false;
    const p = t.r.handleAsync(frames(64), pause).then(() => {
      done = true;
    });
    await tick();
    expect(done).toBe(false);
    // The worker crashed: the main thread says so; the batch goes on without its answers.
    t.r.lookbackWorkerFailed(1, 'Look-back worker 0 crashed.');
    await p;
    expect(t.calls.filter((c) => c.startsWith('l'))).toEqual([]);
    const status = t.toMain.filter((m) => m.type === 'status').at(-1);
    expect(status?.type === 'status' && status.status.lookback?.error).toMatch(/crashed/);
    expect(status?.type === 'status' && status.status.drops).toEqual([
      { cause: 'worker-failed', frame: 72 },
    ]);
  });

  it("at Discover's end waits for the answers out and applies them in order", async () => {
    const t = setup({ lookback: true });
    await t.r.handleAsync(frames(48), pause);
    await t.r.handleAsync(frames(56), pause);
    const [a, b] = t.sentLb.splice(0);
    t.r.handleLookback(answer(b), 0);
    t.deliver('sent');
    let ended = false;
    const end = t.r.handleAsync({ type: 'end', session: 1 }, pause).then(() => {
      ended = true;
    });
    await tick();
    // `a` is not back: the end waits for it.
    expect(ended).toBe(false);
    t.r.handleLookback(answer(a), 0);
    // (Only the visits: the Final settle's requests are not this test's.)
    t.sentLb.splice(0);
    t.deliver('sent');
    await end;
    // Both observed, in request order, and both buffers back.
    expect(t.calls.filter((c) => c.startsWith('l'))).toEqual([
      `l${VISIT_SLOTS}`,
      `l${VISIT_SLOTS}`,
    ]);
    expect(t.released).toHaveLength(2);
  });
});

describe('SlowRunner keep region', () => {
  const keep = (version: number, mask: number[]): FastToSlow => ({
    type: 'keep',
    session: 1,
    version,
    mask: Uint8Array.from(mask),
  });

  it('hands a keep change to the loop, every visit worker and the look-back worker', () => {
    const t = setup();
    t.r.handle(keep(2, [1, 0]));
    expect(t.loop.setKeep).toHaveBeenCalledTimes(1);
    expect(Array.from((t.loop.setKeep as ReturnType<typeof vi.fn>).mock.calls[0][0])).toEqual([
      1, 0,
    ]);
    expect((t.loop.setKeep as ReturnType<typeof vi.fn>).mock.calls[0][1]).toBe(2);
    expect(t.visitKeeps).toEqual([
      { slot: 0, mask: [1, 0] },
      { slot: 1, mask: [1, 0] },
    ]);
    expect(t.lbKeeps.at(-1)).toEqual({ version: 2, mask: [1, 0] });
  });

  it('names the keep version in force in a look-back request, and the newest after a change', async () => {
    const t = setup();
    t.r.handle(keep(2, [1, 0]));
    await t.r.handleAsync(frames(48), pause);
    expect(t.sentLb.length).toBeGreaterThan(0);
    for (const req of t.sentLb) expect(req.keepVersion).toBe(2);
    t.sentLb.length = 0;
    t.r.handle(keep(3, [1, 1]));
    await t.r.handleAsync(frames(56), pause);
    expect(t.lbKeeps.map((k) => k.version).slice(-2)).toEqual([2, 3]);
    for (const req of t.sentLb) expect(req.keepVersion).toBe(3);
  });

  it("an init's keep version is the one requests name before any keep message", async () => {
    const t = setup();
    await t.r.handleAsync(frames(48), pause);
    expect(t.sentLb.length).toBeGreaterThan(0);
    for (const req of t.sentLb) expect(req.keepVersion).toBe(INIT.keepVersion ?? 0);
  });
});

describe('FastLoop keep region', () => {
  function fastLoop() {
    const sent: FastToSlow[] = [];
    const backend: TraceBackend = {
      libraryFromBytes: (bytes) => fakeTraceLibrary(bytes[0], [1]),
      newEngine: () => ({
        setLibrary: () => {},
        processFrames: (_f, count) => new Float32Array(count),
        lastBackground: () => new Float32Array(0),
        free() {},
      }),
    };
    const fl = new FastLoop(
      {
        width: 2,
        height: 2,
        batchSize: 8,
        session: 5,
        params: DEFAULT_PARAMS,
        poolSize: 4,
        qc: false,
      },
      { postMessage: (m: FastToSlow) => void sent.push(m) },
      backend,
    );
    return { fl, sent };
  }
  const calibration = {
    fovMask: () => new Uint8Array(4).fill(1),
    noiseSigma: () => new Float32Array(4).fill(1),
  };

  it('sends a keep change before the frames solved under it, which carry the cropped version', () => {
    const { fl, sent } = fastLoop();
    const px = new Float32Array(32);
    fl.process(px, 48, 8, calibration);
    fl.handleSlow({ type: 'library', session: 5, version: 2, bytes: Uint8Array.of(2) });
    fl.process(px, 56, 8, calibration);
    const before = sent.length;
    const mask = Uint8Array.of(1, 1, 0, 0);
    fl.setKeep(mask, 3, 1);
    // Nothing is posted by the frames' path until the next batch, and the mask is a copy.
    mask.fill(0);
    const { version } = fl.process(px, 64, 8, calibration);
    const posted = sent.slice(before);
    expect(posted.map((m) => m.type)).toEqual(['keep', 'frames']);
    const [k, f] = posted as [
      Extract<FastToSlow, { type: 'keep' }>,
      Extract<FastToSlow, { type: 'frames' }>,
    ];
    expect(k).toMatchObject({ session: 5, version: 3, sessionStart: 1 });
    expect(Array.from(k.mask)).toEqual([1, 1, 0, 0]);
    // The published version 2 under keep version 3.
    expect(f.version).toBe(2 + 3 * 2 ** 32);
    // The library version the batch reports stays the published one.
    expect(version).toBe(2);
  });

  it('sends no keep message before the init, and none for a library already within it', () => {
    const { fl, sent } = fastLoop();
    fl.setKeep(Uint8Array.of(1, 1, 1, 1), 1);
    expect(sent).toEqual([]);
    const px = new Float32Array(32);
    fl.process(px, 48, 8, calibration);
    fl.handleSlow({ type: 'library', session: 5, version: 2, bytes: Uint8Array.of(2) });
    fl.process(px, 56, 8, calibration);
    fl.setKeep(Uint8Array.of(1, 1, 1, 1), 2);
    // A library reading only inside the new keep is not cropped: its version stays.
    expect(fl.process(px, 64, 8, calibration).version).toBe(2);
    expect(sent.filter((m) => m.type === 'keep')).toHaveLength(1);
  });
});

describe('FastLoop stamped libraries', () => {
  function fastLoop() {
    const swaps: number[] = [];
    const backend: TraceBackend = {
      libraryFromBytes: (bytes) => fakeTraceLibrary(bytes[0], [1]),
      newEngine(l) {
        swaps.push(l.version);
        return {
          setLibrary: (n) => swaps.push(n.version),
          processFrames: (_f, count) => new Float32Array(count),
          lastBackground: () => new Float32Array(0),
          free() {},
        };
      },
    };
    const port = { postMessage: vi.fn() };
    const fl = new FastLoop(
      {
        width: 2,
        height: 2,
        batchSize: 8,
        session: 5,
        params: DEFAULT_PARAMS,
        poolSize: 2,
        qc: false,
      },
      port,
      backend,
    );
    return { fl, swaps, port };
  }
  const calibration = {
    fovMask: () => new Uint8Array(4).fill(1),
    noiseSigma: () => new Float32Array(4).fill(1),
  };

  it('adopts a stamped library at its frame, the newest due one first', () => {
    const { fl } = fastLoop();
    const px = new Float32Array(32);
    expect(fl.adoptFrame(56)).toBe(56 + 3 * 8);
    fl.process(px, 48, 8, calibration);
    fl.handleSlow({ type: 'library', session: 5, version: 2, bytes: Uint8Array.of(2), frame: 56 });
    fl.handleSlow({ type: 'library', session: 5, version: 3, bytes: Uint8Array.of(3), frame: 64 });
    const versions: number[] = [];
    for (let s = 56; s < 104; s += 8) versions.push(fl.process(px, s, 8, calibration).version);
    // 56 + 24 = 80 for v2, 64 + 24 = 88 for v3.
    expect(versions).toEqual([0, 0, 0, 2, 3, 3]);
  });

  it('adopts a late stamped library at the next batch and counts it', () => {
    const { fl, port } = fastLoop();
    const px = new Float32Array(32);
    for (let s = 48; s < 96; s += 8) {
      fl.process(px, s, 8, calibration);
      fl.handleSlow({
        type: 'ack',
        session: 5,
        frames: px.slice(),
        start: s,
        count: 8,
        observed: 8,
      });
    }
    fl.handleSlow({ type: 'library', session: 5, version: 2, bytes: Uint8Array.of(2), frame: 56 });
    expect(fl.process(px, 96, 8, calibration).version).toBe(2);
    const sent = port.postMessage.mock.calls
      .map((c) => c[0] as FastToSlow)
      .filter((m) => m.type === 'frames');
    expect(sent.at(-1)).toMatchObject({ lateLibraries: 1 });
  });

  it('waiting for a forward buffer, no batch is dropped and no stamped library is late', async () => {
    const swaps: number[] = [];
    const backend: TraceBackend = {
      libraryFromBytes: (bytes) => fakeTraceLibrary(bytes[0], [1]),
      newEngine(l) {
        swaps.push(l.version);
        return {
          setLibrary: (n) => swaps.push(n.version),
          processFrames: (_f, count) => new Float32Array(count),
          lastBackground: () => new Float32Array(0),
          free() {},
        };
      },
    };
    const posted: Frames[] = [];
    const fl = new FastLoop(
      {
        width: 2,
        height: 2,
        batchSize: 8,
        session: 5,
        params: DEFAULT_PARAMS,
        poolSize: 2,
        qc: false,
        repeatable: true,
      },
      { postMessage: (m: FastToSlow) => void (m.type === 'frames' && posted.push(m)) },
      backend,
    );
    const calibration = {
      fovMask: () => new Uint8Array(4).fill(1),
      noiseSigma: () => new Float32Array(4).fill(1),
    };
    // A slow worker that answers each batch a few ticks later, as slowly as it likes: a library
    // stamped at the batch's end, then the ack (the order on the real port).
    let version = 1;
    const slow = (m: Frames) =>
      setTimeout(() => {
        fl.handleSlow({
          type: 'library',
          session: 5,
          version: ++version,
          bytes: Uint8Array.of(version),
          frame: m.start + m.count,
        });
        fl.handleSlow({
          type: 'ack',
          session: 5,
          frames: m.frames,
          start: m.start,
          count: m.count,
          observed: m.count,
        });
      }, 3);
    const px = new Float32Array(32);
    let waited = 0;
    for (let s = 48; s < 48 + 8 * 20; s += 8) {
      const room = fl.forwardRoom();
      if (room) {
        waited++;
        await room;
      }
      const sent = posted.length;
      const batch = fl.process(px, s, 8, calibration);
      expect(batch.droppedFrames).toBe(0);
      for (const m of posted.slice(sent)) slow(m);
    }
    expect(waited).toBeGreaterThan(5);
    expect(posted.every((m) => m.lateLibraries === undefined)).toBe(true);
    fl.dispose();
  });

  it('adopts an unstamped library at the next batch, as before', () => {
    const { fl } = fastLoop();
    const px = new Float32Array(32);
    fl.process(px, 48, 8, calibration);
    fl.handleSlow({ type: 'library', session: 5, version: 2, bytes: Uint8Array.of(2) });
    expect(fl.process(px, 56, 8, calibration).version).toBe(2);
  });
});

// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  factorHeader,
  HistoryReview,
  quantizeTiles,
  tileLayout,
  SlowLoop,
  TileCompressor,
  TraceLibraryBuilder,
} from '../lib/cala-wasm.ts';
import { createCompressClient } from '../lib/compress-client.ts';
import { CompressFeed } from '../lib/compress-feed.ts';
import { CompressRunner } from '../lib/compress-runner.ts';
import { BandRunner, type BandToMain, type MainToBand } from '../lib/review-band.ts';
import {
  createPeriodicReview,
  REVIEW_PARTS,
  reviewWorkers,
  runBands,
  type BandJob,
  type BandWorkerLike,
} from '../lib/review-pool.ts';
import {
  candidateCentres,
  candidateCount,
  historyFrames,
  recentWindows,
  REVIEW_HISTORY_S,
  REVIEW_ROWS_PER_STEP,
} from '../lib/review-history.ts';
import { createReviewStore, REVIEW_EVERY_WINDOWS, reviewEvery } from '../lib/review-store.ts';
import { createSlowClient } from '../lib/slow-client.ts';
import { SlowRunner } from '../lib/slow-runner.ts';
import { memoryStore } from '../lib/window-store.ts';
import type { CompressToMain, FastToCompress } from '../workers/compress-types.ts';
import type { CompressToReview, ReviewStatus, ReviewToMain } from '../workers/review-types.ts';
import type { FastToSlow, OwnerToVisit, SlowToMain, VisitToOwner } from '../workers/slow-types.ts';
import { initTestWasm } from './wasm-test.ts';
import { fakeLib, INIT, stubSlowLoop } from './slow-fixtures.ts';
import { paramsHandle } from '../lib/params-handle.ts';
import { DEFAULT_PARAMS } from './params-fixtures.ts';

beforeAll(initTestWasm);

/** One candidate in the layout of `HistoryReview.finish`: a 2 x 2 footprint at `(y0, x0)`. */
function candidate(y0: number, x0: number): number[] {
  return [y0, x0, 2, 2, 9, 7, 1, 0.5, 0.5, 0.25];
}

/** Band workers that answer at once (a microtask later): a band with its part number as statistics, the merge with `candidates`. */
function fakeBands(o: { running?: boolean; fail?: number; candidates?: Float32Array } = {}) {
  const made: { sent: MainToBand[]; terminated: boolean }[] = [];
  let inFlight = 0;
  let most = 0;
  const makeWorker = (): BandWorkerLike => {
    const rec = { sent: [] as MainToBand[], terminated: false };
    made.push(rec);
    const w = {
      onmessage: null as ((e: MessageEvent<BandToMain>) => void) | null,
      onerror: null,
      postMessage: (m: MainToBand) => {
        rec.sent.push(m);
        if (m.type === 'band') most = Math.max(most, ++inFlight);
        queueMicrotask(() => {
          if (rec.terminated) return;
          const reply = (r: BandToMain) => w.onmessage?.({ data: r } as MessageEvent<BandToMain>);
          if (m.type === 'band') {
            inFlight--;
            if (o.fail === m.part) {
              reply({ type: 'error', session: m.session, message: 'OPFS gone' });
              return;
            }
            reply({
              type: 'stats',
              session: m.session,
              part: m.part,
              stats: Float32Array.of(m.part),
              running: o.running ?? true,
              factorBytes: 10 + m.part,
            });
          } else {
            reply({
              type: 'candidates',
              session: m.session,
              candidates:
                o.candidates ?? Float32Array.from([...candidate(3, 4), ...candidate(20, 9)]),
            });
          }
        });
      },
      terminate: () => void (rec.terminated = true),
    };
    return w as unknown as BandWorkerLike;
  };
  return { makeWorker, made, most: () => most };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 200; i++) await Promise.resolve();
};

const JOB: BandJob = {
  session: 3,
  folder: 'run-7',
  names: ['f0.bin', 'f1.bin', 'f2.bin', 'f3.bin'],
  width: 40,
  height: 24,
  params: DEFAULT_PARAMS,
  library: Uint8Array.of(1, 2, 3),
  concurrency: 2,
};

describe('review pool (fake band workers)', () => {
  it('runs the bands at most `concurrency` at a time, reuses workers, merges on band 0 in band order', async () => {
    const f = fakeBands();
    const done = vi.fn();
    const fail = vi.fn();
    runBands(JOB, f.makeWorker, { done, fail });
    await flush();
    expect(f.most()).toBe(2);
    // Band 0's worker waits for the merge; two others are reused for bands 1 to 7.
    expect(f.made).toHaveLength(3);
    const bands = f.made.flatMap((w) => w.sent.filter((m) => m.type === 'band'));
    expect(bands.map((m) => m.type === 'band' && m.part).sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(
      bands.every((m) => m.type === 'band' && m.parts === REVIEW_PARTS && m.folder === 'run-7'),
    ).toBe(true);
    const merge = f.made[0].sent.at(-1);
    expect(merge?.type === 'merge' && Array.from(merge.stats)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(fail).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0][0]).toMatchObject({ reviewed: true, bandBytes: 17 });
    expect(candidateCount(done.mock.calls[0][0].candidates)).toBe(2);
    expect(f.made.every((w) => w.terminated)).toBe(true);
  });

  it('a band error fails the review and ends every worker; cancel ends it without a callback', async () => {
    const f = fakeBands({ fail: 1 });
    const done = vi.fn();
    const fail = vi.fn();
    runBands(JOB, f.makeWorker, { done, fail });
    await flush();
    expect(fail).toHaveBeenCalledWith('OPFS gone');
    expect(done).not.toHaveBeenCalled();
    expect(f.made.every((w) => w.terminated)).toBe(true);

    const g = fakeBands();
    const cancel = runBands(JOB, g.makeWorker, { done, fail });
    cancel();
    await flush();
    expect(done).not.toHaveBeenCalled();
    expect(g.made.every((w) => w.terminated)).toBe(true);
  });

  it('nothing to review: done at once, no worker', () => {
    const f = fakeBands();
    const done = vi.fn();
    runBands({ ...JOB, names: [] }, f.makeWorker, { done, fail: vi.fn() });
    expect(done).toHaveBeenCalledWith({
      candidates: new Float32Array(0),
      reviewed: false,
      bandBytes: 0,
    });
    expect(f.made).toHaveLength(0);
  });

  function periodic(o: Parameters<typeof fakeBands>[0] = {}) {
    const f = fakeBands(o);
    const toMain: ReviewToMain[] = [];
    const p = createPeriodicReview({
      makeWorker: f.makeWorker,
      concurrency: 2,
      toMain: (m) => toMain.push(m),
      now: (() => {
        let t = 0;
        return () => (t += 500);
      })(),
    });
    p.handle({ type: 'init', session: 3, width: 40, height: 24, params: DEFAULT_PARAMS });
    const due = (n = 4, session = 3): CompressToReview => ({
      type: 'review',
      session,
      version: 5,
      library: Uint8Array.of(1, 2, 3),
      folder: 'run-7',
      names: Array.from({ length: n }, (_, i) => `f${i}.bin`),
    });
    const statuses = (): ReviewStatus[] =>
      toMain.flatMap((m) => (m.type === 'status' ? [m.status] : []));
    return { f, p, toMain, due, statuses };
  }

  it('a periodic review posts running, its candidates and its status', async () => {
    const t = periodic();
    t.p.handle(t.due(4));
    expect(t.statuses().at(-1)).toMatchObject({ running: true, reviews: 0 });
    await t.p.handle(t.due(5));
    expect(t.statuses().at(-1)).toMatchObject({ running: true, skipped: 1 });
    await flush();
    const found = t.toMain.find((m) => m.type === 'candidates');
    expect(found).toMatchObject({ session: 3, version: 5 });
    const last = t.statuses().at(-1)!;
    expect(last).toMatchObject({
      reviews: 1,
      skipped: 1,
      candidates: 2,
      running: false,
      windows: 4,
      factorBytes: 17,
      heapBytes: 0,
    });
    expect(last.seconds).toBeGreaterThan(0);
    // Busy time per band worker slot (2 at a time), none open once the review ended.
    expect(last.busy?.open).toEqual([false, false]);
    expect(last.busy!.ms.every((ms) => ms > 0)).toBe(true);
    // While it ran, a status showed its workers open.
    expect(t.statuses().some((st) => st.busy?.open.some(Boolean))).toBe(true);
    expect(t.p.running()).toBe(false);
  });

  it('too little history is no review; an error is reported and the next one runs', async () => {
    const t = periodic({ running: false, candidates: new Float32Array(0) });
    t.p.handle(t.due(2));
    await flush();
    expect(t.toMain.some((m) => m.type === 'candidates')).toBe(false);
    expect(t.statuses().at(-1)).toMatchObject({ reviews: 0, running: false });

    const u = periodic({ fail: 0 });
    u.p.handle(u.due());
    await flush();
    expect(u.toMain.some((m) => m.type === 'error' && m.message === 'OPFS gone')).toBe(true);
    expect(u.p.running()).toBe(false);
  });

  it('a reset or a stop ends the running review; another session is ignored', async () => {
    const t = periodic();
    t.p.handle(t.due(4, 99));
    // Only the status of the run's start: the band workers idle, nothing reviewed.
    expect(t.statuses()).toEqual([
      expect.objectContaining({
        reviews: 0,
        running: false,
        busy: { ms: [0, 0], open: [false, false] },
      }),
    ]);
    t.p.handle(t.due());
    t.p.stop(99);
    expect(t.p.running()).toBe(true);
    t.p.stop(3);
    expect(t.p.running()).toBe(false);
    expect(t.f.made.every((w) => w.terminated)).toBe(true);
    // A stop posts the idle status, with the time the workers had worked.
    expect(t.statuses().at(-1)).toMatchObject({ running: false, busy: { open: [false, false] } });
    const before = t.toMain.length;
    await flush();
    expect(t.toMain.length).toBe(before);
    t.p.handle({ type: 'reset', session: 3 });
    t.p.handle(t.due());
    expect(t.toMain.length).toBe(before);
  });

  it('band workers while Discover runs: what the visit workers and loops leave, 1 to 4', () => {
    expect([4, 8, 10, 12, 16, 32].map(reviewWorkers)).toEqual([1, 1, 2, 4, 4, 4]);
    expect(reviewWorkers(undefined)).toBe(1);
  });

  it('looks back over the last REVIEW_HISTORY_S of windows, in stream order', () => {
    expect(historyFrames(JSON.stringify({ engine: { fps: 20 } }))).toBe(REVIEW_HISTORY_S * 20);
    expect(historyFrames('not json')).toBe(REVIEW_HISTORY_S * 20);
    expect(historyFrames(JSON.stringify({ engine: { fps: 30 } }))).toBe(REVIEW_HISTORY_S * 30);
    const w = (index: number, frames = 600) => ({ index, start: index * 600, frames });
    // Out of order (a compress pool), the last ones covering 1,500 frames.
    expect(recentWindows([w(2), w(0), w(3), w(1)], 1500)).toEqual([1, 2, 3]);
    expect(recentWindows([w(0), w(1)], 10_000)).toEqual([0, 1]);
    expect(recentWindows([w(0), w(1, 5)], 1)).toEqual([1]);
    expect(recentWindows([], 100)).toEqual([]);
  });
});

const W = 40;
const H = 24;
const PX = W * H;

function batch(start: number, count: number): Float32Array {
  const out = new Float32Array(count * PX);
  for (let i = 0; i < out.length; i++) out[i] = 10 + 5 * Math.sin((start + i) / 7);
  return out;
}

/** `DEFAULT_PARAMS` with the history review on (`factors.history_review`). */
const REVIEW_PARAMS = (() => {
  const p = JSON.parse(DEFAULT_PARAMS) as { engine: { factors: Record<string, unknown> } };
  p.engine.factors.history_review = true;
  return JSON.stringify(p);
})();

describe('CompressRunner feeding the review worker', () => {
  function run(
    every: number,
    tiling: 'plain' | 'offset' = 'plain',
    o: { params?: string; force?: boolean } = {},
  ) {
    const sent: FastToCompress[] = [];
    const feed = new CompressFeed(
      {
        width: W,
        height: H,
        session: 7,
        tile: 16,
        window: 10,
        quant: 64,
        params: o.params ?? REVIEW_PARAMS,
        tiling,
      },
      { postMessage: (m) => sent.push(m) },
    );
    const toReview: CompressToReview[] = [];
    const toMain: CompressToMain[] = [];
    const store = memoryStore();
    const r = new CompressRunner({
      store,
      quantize: quantizeTiles,
      layout: tileLayout,
      header: factorHeader,
      create: (quant) => new TileCompressor(quant),
      toMain: { postMessage: (m) => toMain.push(m) },
      review: {
        port: { postMessage: (m) => toReview.push(m) },
        every,
        ...(o.force !== undefined ? { force: o.force } : {}),
      },
      yieldNow: () => Promise.resolve(),
    });
    return { feed, sent, toReview, store, r };
  }

  it("each run's factors.history_review decides; the URL's force wins", async () => {
    const asked = async (o: { params?: string; force?: boolean }) => {
      const t = run(1, 'plain', o);
      t.feed.push(batch(0, 20), 0, 20);
      for (const m of t.sent) await t.r.handle(m);
      await t.r.idle();
      return t.toReview.filter((m) => m.type === 'review').length;
    };
    expect(await asked({ params: DEFAULT_PARAMS })).toBe(0);
    expect(await asked({ params: REVIEW_PARAMS })).toBe(2);
    expect(await asked({ params: DEFAULT_PARAMS, force: true })).toBe(2);
    expect(await asked({ params: REVIEW_PARAMS, force: false })).toBe(0);
  });

  it('every few windows asks for a review of the recent factor files, with the newest library', async () => {
    const t = run(2);
    t.feed.push(batch(0, 20), 0, 20);
    t.feed.library(4, Uint8Array.of(4, 4));
    t.feed.push(batch(20, 30), 20, 30);
    for (const m of t.sent) await t.r.handle(m);
    await t.r.idle();
    // No factors are sent: the review worker reads the files it is named.
    expect(t.toReview.map((m) => m.type)).toEqual(['init', 'review', 'review']);
    expect(t.toReview[0]).toEqual({
      type: 'init',
      session: 7,
      width: W,
      height: H,
      params: REVIEW_PARAMS,
    });
    const reviews = t.toReview.flatMap((m) => (m.type === 'review' ? [m] : []));
    expect(reviews.map((m) => m.names)).toEqual([
      ['f0.bin', 'f1.bin'],
      ['f0.bin', 'f1.bin', 'f2.bin', 'f3.bin'],
    ]);
    expect(reviews[0].folder).toBe(t.store.folder);
    for (const m of reviews) for (const n of m.names) expect(t.store.files.has(n)).toBe(true);
    expect(reviews.map((m) => m.version)).toEqual([4, 4]);
    expect(reviews[0].library).toEqual(Uint8Array.of(4, 4));
    // Each request has its own copy (it is transferred).
    expect(reviews[0].library).not.toBe(reviews[1].library);

    await t.r.handle({ type: 'reset', session: 7 });
    expect(t.toReview.at(-1)).toEqual({ type: 'reset', session: 7 });
  });

  it('asks for a review without a library when none is out yet', async () => {
    const t = run(1);
    t.feed.push(batch(0, 10), 0, 10);
    for (const m of t.sent) await t.r.handle(m);
    await t.r.idle();
    expect(t.toReview.at(-1)).toMatchObject({
      type: 'review',
      session: 7,
      version: 0,
      library: null,
      names: ['f0.bin'],
    });
  });

  it('asks for reviews of the offset-grid windows as well', async () => {
    const t = run(1, 'offset');
    t.feed.push(batch(0, 20), 0, 20);
    for (const m of t.sent) await t.r.handle(m);
    await t.r.idle();
    expect(t.store.files.size).toBe(2);
    expect(t.toReview.map((m) => m.type)).toEqual(['init', 'review', 'review']);
    await t.r.handle({ type: 'reset', session: 7 });
    expect(t.toReview.at(-1)).toEqual({ type: 'reset', session: 7 });
  });

  it('the WASM review takes offset windows, one tiling per session', async () => {
    const off = run(1, 'offset');
    off.feed.push(batch(0, 10), 0, 10);
    for (const m of off.sent) await off.r.handle(m);
    await off.r.idle();
    const plain = run(1);
    plain.feed.push(batch(0, 10), 0, 10);
    for (const m of plain.sent) await plain.r.handle(m);
    await plain.r.idle();
    const review = new HistoryReview(W, H, paramsHandle(DEFAULT_PARAMS));
    try {
      expect(review.addWindow(off.store.files.get('f0.bin')!)).toBe(1);
      expect(() => review.addWindow(plain.store.files.get('f0.bin')!)).toThrow(/offset/);
      expect(review.windows).toBe(1);
    } finally {
      review.free();
    }
  });

  it('sends nothing once the recording ended', async () => {
    const t = run(1);
    t.feed.push(batch(0, 14), 0, 14);
    t.feed.end();
    // The end arrives before the first window is compressed.
    for (const m of t.sent) await t.r.handle(m);
    await t.r.idle();
    expect(t.store.files.size).toBe(2);
    expect(t.toReview.map((m) => m.type)).toEqual(['init']);
  });
});

const FRAMES: Extract<FastToSlow, { type: 'frames' }> = {
  type: 'frames',
  session: 1,
  start: 0,
  count: 2,
  version: 0,
  cells: 0,
  frames: new Float32Array(4),
  traces: new Float32Array(0),
};

describe('SlowRunner taking reviewed cells', () => {
  function setup(visitWorkers: number) {
    const log: string[] = [];
    const toMain: SlowToMain[] = [];
    let due = 4;
    const loop = stubSlowLoop({
      finalize: () => fakeLib(9),
      takeJob: () => (due-- > 0 ? (log.push('take'), Uint8Array.of(due)) : undefined),
      applyJob: () => void log.push('apply'),
      addReviewed: (c) => (log.push(`add ${c[0]}`), 1),
      cellCount: 0,
      stats: () => Float64Array.from({ length: 17 }, (_, i) => (i === 16 ? 5 : 0)),
    });
    const r = new SlowRunner({
      create: () => loop,
      toFast: { postMessage: () => {} },
      toMain: { postMessage: (m) => toMain.push(m) },
      visits: Array.from({ length: visitWorkers }, () => ({
        postMessage: (_m: OwnerToVisit) => {},
      })),
      now: () => 0,
    });
    r.handle(INIT);
    const reviewed = (y0: number, session = 1) =>
      r.handleReviewed({
        type: 'reviewed',
        session,
        candidates: Float32Array.from(candidate(y0, 0)),
      });
    const result: VisitToOwner = { type: 'result', session: 1, bytes: Uint8Array.of(0), ms: 1 };
    return { r, log, toMain, reviewed, result };
  }

  it('adds them at once when it visits tiles itself, and counts them in its status', () => {
    const t = setup(0);
    t.reviewed(11);
    expect(t.log).toEqual(['add 11']);
    t.reviewed(12, 2); // another session
    expect(t.log).toEqual(['add 11']);
    t.r.handle(FRAMES);
    const status = t.toMain.at(-1);
    expect(status?.type === 'status' && status.status.counters.reviewAdds).toBe(5);
  });

  it('waits for the visits out and hands out no new one meanwhile', () => {
    const t = setup(2);
    t.r.handle(FRAMES);
    expect(t.log).toEqual(['take', 'take']);
    t.reviewed(11);
    t.reviewed(12);
    expect(t.log).toEqual(['take', 'take']);
    // The first result frees a worker, which stays idle: a visit is still out.
    t.r.handleVisit(0, t.result);
    expect(t.log).toEqual(['take', 'take', 'apply']);
    // The last one back: the cells go in, then visits go out again.
    t.r.handleVisit(1, t.result);
    expect(t.log).toEqual(['take', 'take', 'apply', 'apply', 'add 11', 'add 12', 'take', 'take']);
  });

  it('adds them at once with idle visit workers, and not after the end', () => {
    const t = setup(2);
    t.reviewed(11);
    expect(t.log).toEqual(['add 11', 'take', 'take']);
    t.r.handleVisit(0, t.result);
    t.r.handleVisit(1, t.result);
    t.r.handle({ type: 'end', session: 1 });
    const before = t.log.length;
    t.reviewed(12);
    expect(t.log.length).toBe(before);
  });
});

describe('review store and readout', () => {
  const status = (s: Partial<ReviewStatus>): ReviewStatus => ({
    reviews: 0,
    skipped: 0,
    candidates: 0,
    running: false,
    windows: 0,
    seconds: 0,
    factorBytes: 0,
    heapBytes: 0,
    ...s,
  });

  it('reads the URL switch', () => {
    expect(reviewEvery(null)).toBeNull();
    expect(reviewEvery('')).toBe(REVIEW_EVERY_WINDOWS);
    expect(reviewEvery('3')).toBe(3);
    expect(reviewEvery('0')).toBe(REVIEW_EVERY_WINDOWS);
    expect(reviewEvery('x')).toBe(REVIEW_EVERY_WINDOWS);
    expect(REVIEW_EVERY_WINDOWS).toBe(8);
  });

  it('passes the candidates of its session to the slow loop', () => {
    const applied: [number, number][] = [];
    const store = createReviewStore(8, (session, c) => applied.push([session, c.length]));
    store.reset(4);
    const candidates = Float32Array.from(candidate(1, 1));
    store.onMessage({ type: 'candidates', session: 3, version: 2, candidates });
    expect(applied).toEqual([]);
    store.onMessage({ type: 'candidates', session: 4, version: 2, candidates });
    expect(applied).toEqual([[4, 10]]);
    store.onMessage({ type: 'status', session: 3, status: status({ reviews: 9 }) });
    expect(store.status()).toBeNull();
    store.onMessage({ type: 'status', session: 4, status: status({ reviews: 1 }) });
    expect(store.status()?.reviews).toBe(1);
    store.onMessage({ type: 'error', session: -1, message: 'crashed' });
    expect(store.error()).toBe('History review: crashed');
    store.reset(5);
    expect(store.status()).toBeNull();
    expect(store.error()).toBeNull();
  });
});

describe('clients', () => {
  const fakeWorker = () => ({
    postMessage: vi.fn(),
    terminate: vi.fn(),
    onmessage: null,
    onerror: null,
  });

  it("hands the compress worker the port to the main thread's review", () => {
    const channel = new MessageChannel();
    const compressWorker = fakeWorker();
    const frames = { connectCompress: vi.fn(() => Promise.resolve()) };
    createCompressClient(
      frames,
      () => {},
      () => compressWorker,
      { port: channel.port1, every: 8 },
    );
    const [msg, ports] = compressWorker.postMessage.mock.calls[0];
    expect(msg.review.port).toBe(channel.port1);
    expect(msg.review.every).toBe(8);
    expect(ports.length).toBe(2);
    expect(ports[1]).toBe(channel.port1);
    channel.port1.close();
    channel.port2.close();
  });

  it('sends reviewed candidates to the slow worker', () => {
    const worker = fakeWorker();
    const slow = createSlowClient(
      { connectSlow: () => Promise.resolve() },
      () => {},
      () => worker,
    );
    const candidates = Float32Array.from(candidate(2, 3));
    slow.addReviewed(6, candidates);
    const [msg, transfer] = worker.postMessage.mock.calls.at(-1)!;
    expect(msg).toEqual({ type: 'reviewed', session: 6, candidates });
    expect(transfer).toEqual([candidates.buffer]);
    slow.dispose();
  });
});

/** Band workers running `BandRunner` on the real WASM in this thread, reading `store`'s files. */
function wasmBandWorkers(store: ReturnType<typeof memoryStore>): () => BandWorkerLike {
  return () => {
    const w = {
      onmessage: null as ((e: MessageEvent<BandToMain>) => void) | null,
      onerror: null,
      terminated: false,
      postMessage: (m: MainToBand) => {
        queue = queue.then(() => (w.terminated ? undefined : runner.handle(m)));
      },
      terminate: () => void (w.terminated = true),
    };
    let queue: Promise<void> = Promise.resolve();
    const runner = new BandRunner({
      create: (wd, h, params) => new HistoryReview(wd, h, paramsHandle(params)),
      files: () => ({ read: async (name) => store.files.get(name)!.slice() }),
      toMain: {
        postMessage: (m) => {
          if (!w.terminated) w.onmessage?.({ data: m } as MessageEvent<BandToMain>);
        },
      },
      yieldNow: () => Promise.resolve(),
    });
    return w as unknown as BandWorkerLike;
  };
}

describe('history review on real factors (WASM)', () => {
  const N = 96;
  const WINDOW = 200;
  const WINDOWS = 8;

  /** Uniform in (0, 1). */
  function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (((t ^ (t >>> 14)) >>> 0) + 0.5) / 4294967296;
    };
  }

  /** A Gaussian soma (sigma 2.5 px, peak 1): frame pixels and values. */
  function soma(cy: number, cx: number): { pix: number[]; val: number[] } {
    const pix: number[] = [];
    const val: number[] = [];
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const r2 = (y - cy) ** 2 + (x - cx) ** 2;
        if (r2 <= 64) {
          pix.push(y * N + x);
          val.push(Math.exp(-r2 / 12.5));
        }
      }
    }
    return { pix, val };
  }

  /** Calcium-like trace: events at random times, decaying over about 8 frames. */
  function trace(next: () => number, frames: number, amp: number): Float32Array {
    const out = new Float32Array(frames);
    let level = 0;
    for (let t = 0; t < frames; t++) {
      if (next() < 0.02) level += amp;
      out[t] = level;
      level *= 0.88;
    }
    return out;
  }

  /** A footprint on a 17 x 17 canvas around `(cy, cx)`. */
  function addSoma(b: TraceLibraryBuilder, id: number, cy: number, cx: number): void {
    const values = new Float32Array(17 * 17);
    for (let y = 0; y < 17; y++) {
      for (let x = 0; x < 17; x++) {
        const r2 = (y - 8) ** 2 + (x - 8) ** 2;
        if (r2 <= 64) values[y * 17 + x] = Math.exp(-r2 / 12.5);
      }
    }
    b.addFootprint(id, cy - 8, cx - 8, 17, 17, values);
  }

  it('bands over separate workers give the candidates of one whole review (offset grids)', async () => {
    const next = rng(11);
    const frames = WINDOWS * WINDOW;
    const cells = [
      { ...soma(30, 30), c: trace(next, frames, 8) },
      { ...soma(60, 62), c: trace(next, frames, 4) },
    ];
    const sent: FastToCompress[] = [];
    const feed = new CompressFeed(
      {
        width: N,
        height: N,
        session: 1,
        params: DEFAULT_PARAMS,
        tile: 64,
        window: WINDOW,
        quant: 64,
        tiling: 'offset',
      },
      { postMessage: (m) => sent.push(m) },
    );
    const BATCH = 50;
    const buf = new Float32Array(BATCH * N * N);
    for (let s = 0; s < frames; s += BATCH) {
      for (let i = 0; i < buf.length; i += 2) {
        const r = Math.sqrt(-2 * Math.log(next()));
        const a = 2 * Math.PI * next();
        buf[i] = r * Math.cos(a);
        buf[i + 1] = r * Math.sin(a);
      }
      for (let k = 0; k < BATCH; k++) {
        for (const cell of cells) {
          const amp = cell.c[s + k];
          for (let j = 0; j < cell.pix.length; j++)
            buf[k * N * N + cell.pix[j]] += amp * cell.val[j];
        }
      }
      feed.push(buf, s, BATCH);
    }
    const store = memoryStore();
    const compress = new CompressRunner({
      store,
      quantize: quantizeTiles,
      layout: tileLayout,
      header: factorHeader,
      create: (quant) => new TileCompressor(quant),
      toMain: { postMessage: () => {} },
      yieldNow: () => Promise.resolve(),
    });
    for (const m of sent) await compress.handle(m);
    await compress.idle();
    const names = Array.from({ length: WINDOWS }, (_, i) => `f${i}.bin`);
    expect(names.every((n) => store.files.has(n))).toBe(true);
    const builder = new TraceLibraryBuilder(N, N);
    addSoma(builder, 1, 30, 30);
    const lib = builder.buildUnfiltered();
    const library = lib.toBytes();
    lib.free();

    // One whole review, as the periodic review runs it.
    const whole = new HistoryReview(N, N, paramsHandle(DEFAULT_PARAMS));
    for (const n of names) whole.addWindow(store.files.get(n)!);
    let left = whole.begin(library);
    while (left > 0) left = whole.scan(REVIEW_ROWS_PER_STEP);
    const want = whole.finish();
    whole.free();
    expect(candidateCount(want)).toBe(1);

    // The same review in three bands, each on its own runner (worker), merged by band 0.
    const parts = 3;
    const out: BandToMain[] = [];
    const runners = Array.from(
      { length: parts },
      () =>
        new BandRunner({
          create: (w, h, params) => new HistoryReview(w, h, paramsHandle(params)),
          files: () => ({ read: async (name) => store.files.get(name)!.slice() }),
          toMain: { postMessage: (m) => out.push(m) },
          yieldNow: () => Promise.resolve(),
        }),
    );
    for (let part = 0; part < parts; part++) {
      await runners[part].handle({
        type: 'band',
        session: 1,
        folder: 'run',
        names,
        width: N,
        height: N,
        params: DEFAULT_PARAMS,
        library: library.slice(),
        part,
        parts,
      });
    }
    const stats = out.flatMap((m) => (m.type === 'stats' ? [m] : []));
    expect(stats.map((m) => [m.part, m.running])).toEqual([
      [0, true],
      [1, true],
      [2, true],
    ]);
    // A band holds only its rows' tiles (on this small frame the middle band needs them all).
    const wholeBytes = (() => {
      const r = new HistoryReview(N, N, paramsHandle(DEFAULT_PARAMS));
      for (const n of names) r.addWindow(store.files.get(n)!);
      const b = r.factorBytes;
      r.free();
      return b;
    })();
    for (const m of stats) expect(m.factorBytes).toBeLessThanOrEqual(wholeBytes);
    expect(Math.min(...stats.map((m) => m.factorBytes))).toBeLessThan(wholeBytes);
    const all = new Float32Array(stats.reduce((n, m) => n + m.stats.length, 0));
    let at = 0;
    for (const m of stats) {
      all.set(m.stats, at);
      at += m.stats.length;
    }
    await runners[0].handle({ type: 'merge', session: 1, stats: all });
    const got = out.find((m) => m.type === 'candidates');
    expect(got?.type === 'candidates' && Array.from(got.candidates)).toEqual(Array.from(want));
  });

  it('finds the cell the library lacks and the slow loop takes it', async () => {
    // Unit noise, a bright cell the library has and a dimmer one on a tile edge that it lacks.
    const next = rng(11);
    const frames = WINDOWS * WINDOW;
    const cells = [
      { ...soma(30, 30), c: trace(next, frames, 8) },
      { ...soma(60, 62), c: trace(next, frames, 4) },
    ];
    const sent: FastToCompress[] = [];
    const feed = new CompressFeed(
      {
        width: N,
        height: N,
        session: 1,
        params: DEFAULT_PARAMS,
        tile: 64,
        window: WINDOW,
        quant: 64,
      },
      { postMessage: (m) => sent.push(m) },
    );
    const BATCH = 50;
    const buf = new Float32Array(BATCH * N * N);
    for (let s = 0; s < frames; s += BATCH) {
      for (let i = 0; i < buf.length; i += 2) {
        const r = Math.sqrt(-2 * Math.log(next()));
        const a = 2 * Math.PI * next();
        buf[i] = r * Math.cos(a);
        buf[i + 1] = r * Math.sin(a);
      }
      for (let k = 0; k < BATCH; k++) {
        for (const cell of cells) {
          const amp = cell.c[s + k];
          for (let j = 0; j < cell.pix.length; j++)
            buf[k * N * N + cell.pix[j]] += amp * cell.val[j];
        }
      }
      feed.push(buf, s, BATCH);
    }

    // Compress worker -> periodic review (band workers reading the run folder) -> slow loop, as in the app.
    const toMain: ReviewToMain[] = [];
    const store = memoryStore();
    const review = createPeriodicReview({
      makeWorker: wasmBandWorkers(store),
      concurrency: 3,
      toMain: (m) => toMain.push(m),
    });
    const compress = new CompressRunner({
      store,
      quantize: quantizeTiles,
      layout: tileLayout,
      header: factorHeader,
      create: (quant) => new TileCompressor(quant),
      toMain: { postMessage: () => {} },
      review: { port: { postMessage: (m) => review.handle(m) }, every: WINDOWS, force: true },
      yieldNow: () => Promise.resolve(),
    });
    const builder = new TraceLibraryBuilder(N, N);
    addSoma(builder, 1, 30, 30);
    const lib = builder.buildUnfiltered();
    builder.free();
    const libBytes = lib.toBytes();
    lib.free();
    await compress.handle(sent[0]);
    await compress.handle({ type: 'library', session: 1, version: 1, bytes: libBytes });
    for (const m of sent.slice(1)) await compress.handle(m);
    await compress.idle();
    for (let i = 0; i < 2000 && review.running(); i++) await new Promise((r) => setTimeout(r, 1));
    expect(review.running()).toBe(false);

    const status = toMain.findLast((m) => m.type === 'status');
    expect(status).toMatchObject({
      status: { reviews: 1, candidates: 1, windows: WINDOWS, running: false },
    });
    const found = toMain.find((m) => m.type === 'candidates');
    expect(found?.type).toBe('candidates');
    if (found?.type !== 'candidates') return;
    const c = found.candidates;
    expect(candidateCount(c)).toBe(1);
    // The footprint's peak is at the hidden cell.
    const [y0, x0, h, w] = c;
    let peak = 6;
    for (let i = 6; i < c.length; i++) if (c[i] > c[peak]) peak = i;
    expect(c[peak]).toBe(1);
    expect(Math.abs(y0 + Math.floor((peak - 6) / w) - 60)).toBeLessThanOrEqual(2);
    expect(Math.abs(x0 + ((peak - 6) % w) - 62)).toBeLessThanOrEqual(2);
    expect(c.length).toBe(6 + h * w);

    const fov = new Uint8Array(N * N).fill(1);
    const noise = new Float32Array(N * N).fill(1);
    const slow = new SlowLoop(N, N, fov, noise, paramsHandle(DEFAULT_PARAMS));
    try {
      expect(slow.addReviewed(c)).toBe(1);
      expect(slow.cellCount).toBe(1);
      expect(slow.stats()[16]).toBe(1);
      // The same spot again is taken.
      expect(slow.addReviewed(c)).toBe(0);
      expect(() => slow.addReviewed(c.subarray(0, c.length - 1))).toThrow(/malformed/);
      const out = slow.finalize();
      expect(out.ids().length).toBe(1);
      out.free();
    } finally {
      slow.free();
    }
  }, 120_000);
});

describe('candidateCentres', () => {
  it("gives each candidate its footprint's weighted centre in frame px and its scores", () => {
    // Two candidates: a 2 x 2 at (10, 20) weighted to its right column, a 1 x 3 at (5, 7) peaked in the middle.
    const wire = Float32Array.of(10, 20, 2, 2, 9, 7, 0, 1, 0, 1, 5, 7, 1, 3, 4, 3, 0, 1, 0);
    expect(candidateCentres(wire)).toEqual([
      { y: 10.5, x: 21, gainZ: 9, eventsZ: 7 },
      { y: 5, x: 8, gainZ: 4, eventsZ: 3 },
    ]);
    expect(candidateCentres(new Float32Array(0))).toEqual([]);
  });
});

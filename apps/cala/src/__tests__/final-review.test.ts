import { describe, expect, it, vi } from 'vitest';
import { createRoot } from 'solid-js';
import {
  createFinalReview,
  FINAL_REVIEW_STALL_MS,
  finalBands,
  type BandWorkerLike,
  type FinalReviewStart,
} from '../lib/final-review.ts';
import type { BandToMain, MainToBand } from '../lib/review-band.ts';

/** One candidate in the layout of `HistoryReview.finish`: a 2 x 2 footprint. */
const ONE = Float32Array.of(0, 0, 2, 2, 9, 7, 1, 0.5, 0.5, 0.25);

function setup() {
  const workers: { sent: MainToBand[]; w: BandWorkerLike; terminated: boolean }[] = [];
  const applied: [number, Float32Array][] = [];
  let timer: (() => void) | null = null;
  let timers = 0;
  let t = 0;
  const fr = createRoot(() =>
    createFinalReview({
      makeWorker: () => {
        const rec = {
          sent: [] as MainToBand[],
          terminated: false,
          w: null as unknown as BandWorkerLike,
        };
        rec.w = {
          postMessage: (m: MainToBand) => void rec.sent.push(m),
          terminate: () => void (rec.terminated = true),
          onmessage: null,
          onerror: null,
        } as unknown as BandWorkerLike;
        workers.push(rec);
        return rec.w;
      },
      // As the slow client does: the array goes to the worker, transferred.
      apply: (session, c) => {
        applied.push([session, c.slice()]);
        structuredClone(c.buffer, { transfer: [c.buffer as ArrayBuffer] });
      },
      now: () => t,
      setTimer: (fn) => {
        timer = fn;
        timers++;
        return () => (timer = null);
      },
    }),
  );
  const reply = (i: number, msg: BandToMain) =>
    (workers[i].w.onmessage as (e: MessageEvent<BandToMain>) => void)({
      data: msg,
    } as MessageEvent<BandToMain>);
  const start = (over: Partial<FinalReviewStart> = {}): FinalReviewStart => ({
    session: 3,
    folder: 'run-1',
    names: ['f0.bin', 'f1.bin', 'f2.bin', 'f3.bin'],
    width: 96,
    height: 96,
    params: '{}',
    library: Uint8Array.of(7, 7),
    bands: 3,
    ...over,
  });
  return {
    fr,
    workers,
    applied,
    reply,
    start,
    fire: () => timer?.(),
    timers: () => timers,
    advance: (ms: number) => (t += ms),
  };
}

const stats = (part: number, values: number[]): BandToMain => ({
  type: 'stats',
  session: 3,
  part,
  stats: Float32Array.from(values),
  running: true,
  factorBytes: 1,
});

describe('final review over band workers', () => {
  it('runs 8 bands over its workers, merges on band 0 in band order, then lets the settle go', () => {
    const t = setup();
    expect(t.fr.gate(3, true, false, () => t.start())).toBe(true);
    // Three workers at a time, bands 0, 1 and 2 first.
    expect(t.workers).toHaveLength(3);
    t.workers.forEach((w, part) =>
      expect(w.sent[0]).toMatchObject({
        type: 'band',
        session: 3,
        part,
        parts: 8,
        folder: 'run-1',
      }),
    );
    // Each band gets its own copy of the library.
    expect((t.workers[0].sent[0] as { library: Uint8Array }).library).not.toBe(
      (t.workers[1].sent[0] as { library: Uint8Array }).library,
    );
    // Still waiting; the gate does not start a second review.
    expect(t.fr.gate(3, true, false, () => t.start())).toBe(true);
    // Band 2's worker takes band 3, band 1's band 4, and so on; band 0's worker waits for the merge.
    t.reply(2, stats(2, [2]));
    expect(t.workers[2].sent.at(-1)).toMatchObject({ type: 'band', part: 3 });
    t.reply(0, stats(0, [0]));
    expect(t.workers).toHaveLength(4);
    expect(t.workers[3].sent[0]).toMatchObject({ type: 'band', part: 4 });
    t.reply(1, stats(1, [1]));
    t.reply(2, stats(3, [3]));
    t.reply(3, stats(4, [4]));
    t.reply(1, stats(5, [5]));
    t.reply(2, stats(6, [6]));
    expect(t.workers[0].sent).toHaveLength(1);
    t.reply(3, stats(7, [7]));
    const merge = t.workers[0].sent[1];
    expect(merge.type === 'merge' && Array.from(merge.stats)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    t.advance(42_000);
    t.reply(0, { type: 'candidates', session: 3, candidates: ONE.slice() });
    expect(t.applied).toEqual([[3, ONE]]);
    expect(t.workers.every((w) => w.terminated)).toBe(true);
    expect(t.fr.result()).toMatchObject({
      session: 3,
      bands: 3,
      windows: 4,
      candidates: 1,
      seconds: 42,
      error: null,
    });
    expect(t.fr.gate(3, true, false, () => t.start())).toBe(false);
  });

  it('does not hold the settle with nothing to review, before the wait or after the final library', () => {
    const t = setup();
    expect(t.fr.gate(3, false, false, () => t.start())).toBe(false);
    expect(t.fr.gate(3, true, true, () => t.start())).toBe(false);
    expect(t.workers).toHaveLength(0);
    const begin = vi.fn(() => null);
    expect(t.fr.gate(3, true, false, begin)).toBe(false);
    expect(begin).toHaveBeenCalledTimes(1);
    expect(t.fr.gate(3, true, false, begin)).toBe(false);
    expect(begin).toHaveBeenCalledTimes(1);
    expect(t.fr.gate(4, true, false, () => t.start({ session: 4, names: [] }))).toBe(false);
    expect(t.workers).toHaveLength(0);
  });

  it('a worker error or the time limit ends it without cells, and late answers are ignored', () => {
    const t = setup();
    t.fr.gate(3, true, false, () => t.start());
    t.reply(1, { type: 'error', session: 3, message: 'OPFS gone' });
    expect(t.fr.result()?.error).toMatch(/OPFS gone/);
    expect(t.fr.gate(3, true, false, () => t.start())).toBe(false);
    t.reply(0, { type: 'candidates', session: 3, candidates: ONE });
    expect(t.applied).toEqual([]);

    const u = setup();
    u.fr.gate(3, true, false, () => u.start());
    u.fire();
    expect(u.fr.result()?.error).toContain(
      `no band finished within ${FINAL_REVIEW_STALL_MS / 1000} s`,
    );
    expect(u.workers.every((w) => w.terminated)).toBe(true);
    expect(u.fr.gate(3, true, false, () => u.start())).toBe(false);
  });

  it('waits as long as bands finish: each band restarts the stall timer', () => {
    const t = setup();
    t.fr.gate(3, true, false, () => t.start());
    expect(t.timers()).toBe(1);
    t.reply(1, stats(1, [1]));
    t.reply(2, stats(2, [2]));
    expect(t.timers()).toBe(3);
    expect(t.fr.state(3)).toBe('running');
    // Then a stall: the latest timer fires and drops the review.
    t.fire();
    expect(t.fr.result()?.error).toMatch(/no band finished/);
    expect(t.workers.every((w) => w.terminated)).toBe(true);
  });

  it('a new run stops the workers and starts over', () => {
    const t = setup();
    t.fr.gate(3, true, false, () => t.start());
    t.fr.reset();
    expect(t.workers.every((w) => w.terminated)).toBe(true);
    expect(t.fr.state(3)).toBe('idle');
    t.reply(0, { type: 'candidates', session: 3, candidates: ONE });
    expect(t.applied).toEqual([]);
  });

  it('sizes the bands from the cores', () => {
    expect([2, 3, 4, 8, 16].map(finalBands)).toEqual([1, 1, 2, 4, 4]);
    expect(finalBands(undefined)).toBe(2);
  });
});

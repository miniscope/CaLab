// @vitest-environment node
/**
 * The Final settle's window engine (`settle.on_factors.engine` `window`, `FinalSettleDriver`):
 * whole factor windows to look-back worker 0, one out at a time, each observed once with
 * `observeWindow` (frame-major traces); window j is solved with the library published after
 * window j-2's visits (the settle's first library for j < 2) under any timing; a window's visits
 * (its `settle.on_factors.window_refines` budget, in sweeps) are all back before the next window
 * is taken up, the frame engine's visit rate plays no part, and a repeatable run makes the same
 * slow-loop calls under any timing.
 *
 * Runs use the fakes of `settle-fixtures.ts` (see there).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { windowPlan } from '../lib/settle.ts';
import { LOOKBACK, lookbackTimeoutMs } from '../lib/slow-runner.ts';
import { windowCuts } from '../lib/window-cuts.ts';
import { FRAMES, factorWindows, settleRun, type Schedule } from './settle-fixtures.ts';
import { initTestWasm } from './wasm-test.ts';

beforeAll(initTestWasm);

const WINDOW = 64;
const WINDOWS = Math.ceil(FRAMES / WINDOW);

function timings(base: Omit<Schedule, 'seed' | 'visitMs' | 'answerMs'>): Schedule[] {
  return [
    { ...base, seed: 51, visitMs: 1, answerMs: 1 },
    { ...base, seed: 52, visitMs: 25, answerMs: 1 },
    { ...base, seed: 53, visitMs: 2, answerMs: 12 },
    { ...base, seed: 54, visitMs: 9, answerMs: 6 },
  ];
}

describe('window engine Final settle', () => {
  it('feeds whole windows in order, each once, window j solved with the library published after window j-2', async () => {
    for (const sch of timings({ pool: true, visitWorkers: 2, window: WINDOW }))
      await feedsInOrder(sch);
  }, 40_000);

  async function feedsInOrder(sch: Schedule) {
    const { st, pass, count } = await settleRun(sch);
    expect(count.windows).toBe(WINDOWS);
    // No frame request went out: nothing came back through the frame path.
    expect(count.answers).toBe(0);
    expect(pass.windows.map((w) => w.index)).toEqual(
      factorWindows(FRAMES, WINDOW).map((w) => w.index),
    );
    expect(pass.windows.map((w) => w.frames)).toEqual(
      factorWindows(FRAMES, WINDOW).map((w) => w.frames),
    );
    // `published`: the newest library when the window was observed (after the window before
    // paid). Window j carries the one window j-1 was observed with.
    const ws = pass.windows;
    expect(ws[0].version).toBe(ws[0].published);
    for (let k = 1; k < ws.length; k++) expect(ws[k].version).toBe(ws[k - 1].published);
    // And a new library was published between windows.
    for (let k = 2; k < ws.length; k++) expect(ws[k].version).toBeGreaterThan(ws[k - 1].version);
    expect(st.fed).toBe(FRAMES);
    expect(st.total).toBe(FRAMES);
    expect(st.engine).toBe('window');
    expect(st.workers).toBe(1);
    expect(st.done).toBe(true);
  }

  it('makes every tile due after each window and has its visits back before the next window', async () => {
    const { st, log } = await settleRun({
      seed: 62,
      visitWorkers: 2,
      visitMs: 4,
      answerMs: 2,
      pool: true,
      window: WINDOW,
    });
    // Between two windows: `due`, then visits handed out and applied, all back before the next.
    const at = log.map((c, i) => (c.startsWith('w') ? i : -1)).filter((i) => i >= 0);
    expect(at).toHaveLength(WINDOWS);
    // (A Discover visit may still be out as the settle starts: it is applied after the first window.)
    const before = log.slice(0, at[0]);
    let carried =
      before.filter((c) => c.startsWith('t')).length -
      before.filter((c) => c.startsWith('a')).length;
    for (let k = 0; k < at.length; k++) {
      expect(log[at[k] + 1]).toBe('due');
      const between = log.slice(at[k] + 1, k + 1 < at.length ? at[k + 1] : undefined);
      const taken = between.filter((c) => c.startsWith('t')).length;
      const applied = between.filter((c) => c.startsWith('a')).length;
      if (k + 1 < at.length) {
        expect(taken).toBeGreaterThan(0);
        expect(applied).toBe(taken + carried);
        carried = 0;
      }
    }
    // No visit rate: nothing is earned per frame, owed or paid at the end.
    const v = st.visits!;
    expect(v.rate).toBe(0);
    expect(v.handed).toBeGreaterThan(0);
    // Every visit after the first window's take-up is counted: the windows' or the last round's.
    const settleTakes = log.slice(at[0]).filter((c) => c.startsWith('t')).length;
    expect(v.handed + v.finalRound).toBe(settleTakes);
    expect(v.unpaid).toBe(0);
    expect(v.paidAtEnd).toBe(0);
    // The fake look-back worker solves even windows by projection, odd ones on rebuilt frames.
    // Every window made its sweeps (the default: 1 refining visit, 2 sweeps).
    expect(st.windows).toEqual({
      projected: Math.ceil(WINDOWS / 2),
      rebuilt: Math.floor(WINDOWS / 2),
      cropPx: 4,
      refines: 1,
      sweeps: 2 * WINDOWS,
      sweepsPlanned: 2 * WINDOWS,
    });
  }, 20_000);

  /** Per window but the last, its sweeps: the tiles handed out after each `due`. */
  function windowSweeps(log: string[]): { sweeps: string[][]; markedWithVisitsOut: number }[] {
    const at = log.map((c, i) => (c.startsWith('w') ? i : -1)).filter((i) => i >= 0);
    const out = [];
    for (let k = 0; k + 1 < at.length; k++) {
      // (The last window is followed by the settle's last round, which makes every tile due.)
      const sweeps: string[][] = [];
      let busy = 0;
      let markedWithVisitsOut = 0;
      for (const c of log.slice(at[k] + 1, at[k + 1])) {
        if (c === 'due') {
          if (busy > 0) markedWithVisitsOut++;
          sweeps.push([]);
        } else if (c.startsWith('t')) {
          busy++;
          sweeps[sweeps.length - 1].push(c);
        } else if (c.startsWith('a')) busy--;
      }
      out.push({ sweeps, markedWithVisitsOut });
    }
    return out;
  }

  it('sweeps each window exactly the resolved sweeps per window, each tile once per sweep, the next sweep with visits still out', async () => {
    for (const budget of [undefined, { refines: 2, sweeps: 4 }]) {
      const { st, log } = await settleRun({
        seed: 64,
        visitWorkers: 4,
        visitMs: 6,
        answerMs: 2,
        pool: true,
        window: WINDOW,
        ...(budget ? { windowBudget: budget } : {}),
      });
      const want = budget?.sweeps ?? 2;
      const ws = windowSweeps(log);
      expect(ws).toHaveLength(WINDOWS - 1);
      for (const w of ws) {
        expect(w.sweeps).toHaveLength(want);
        for (const sw of w.sweeps) expect(new Set(sw).size).toBe(sw.length);
      }
      expect(ws.reduce((n, w) => n + w.markedWithVisitsOut, 0)).toBeGreaterThan(0);
      expect(st.windows).toMatchObject({
        refines: budget?.refines ?? 1,
        sweeps: want * WINDOWS,
        sweepsPlanned: want * WINDOWS,
      });
    }
  }, 40_000);

  it('makes the same visits whatever the frame engine visit rate (repeatable)', async () => {
    const runs = [];
    for (const rate of [0, 0.05, 0.4])
      runs.push(
        await settleRun({
          seed: 65,
          visitWorkers: 2,
          visitMs: 3,
          answerMs: 2,
          pool: true,
          repeatable: true,
          window: WINDOW,
          rate,
        }),
      );
    for (const r of runs.slice(1)) {
      expect(r.log).toEqual(runs[0].log);
      expect(r.st.visits!.handed).toBe(runs[0].st.visits!.handed);
    }
    for (const w of windowSweeps(runs[0].log)) expect(w.sweeps).toHaveLength(2);
  }, 40_000);

  it('a repeatable run makes the same slow-loop calls in the same order under any timing', async () => {
    for (const visitWorkers of [1, 4]) {
      const runs = [];
      for (const sch of timings({ pool: true, visitWorkers, repeatable: true, window: WINDOW }))
        runs.push(await settleRun(sch));
      for (const r of runs.slice(1)) expect(r.log).toEqual(runs[0].log);
      expect(runs[0].log.filter((c) => c.startsWith('w'))).toHaveLength(WINDOWS);
      expect(runs[0].log.some((c) => c.startsWith('a'))).toBe(true);
    }
  }, 60_000);

  it('a Stop while a window or its visits are out ends the settle', async () => {
    const { st, count } = await settleRun({
      seed: 63,
      visitWorkers: 2,
      visitMs: 25,
      answerMs: 10,
      pool: true,
      repeatable: true,
      window: WINDOW,
      stopAfterMs: 40,
    });
    expect(st.stopped).toBe(true);
    expect(st.done).toBe(true);
    expect(st.fed).toBeLessThan(FRAMES);
    expect(st.fed % WINDOW).toBe(0);
    expect(count.releases).toBe(count.answers);
  }, 20_000);
});

describe('window engine Final settle on a Joint run', () => {
  it('feeds windows of unequal length cut at a session start, each once and whole, in order', async () => {
    // A session starts 3 frames past a window end: a 3-frame window ends the first session.
    const start = WINDOW * 4 + 3;
    const cuts = windowCuts([start], FRAMES, WINDOW)!;
    expect(new Set(cuts.map((c) => c.frames)).size).toBeGreaterThan(2);
    expect(cuts.some((c) => c.start === start)).toBe(true);
    const windows = cuts.map((c, index) => ({ index, ...c }));
    for (const sch of timings({ pool: true, visitWorkers: 2, window: WINDOW, windows })) {
      const { st, pass, count } = await settleRun(sch);
      expect(count.windows).toBe(windows.length);
      expect(pass.windows.map((w) => [w.index, w.frames])).toEqual(
        windows.map((w) => [w.index, w.frames]),
      );
      expect(st.fed).toBe(FRAMES);
      expect(st.done).toBe(true);
    }
  }, 40_000);

  it('the settle changes no noise map, on the factors as on the file: every session is solved and visited with the map Discover ended with', async () => {
    const base = { visitWorkers: 2, visitMs: 1, answerMs: 1, liveNoise: true };
    for (const sch of [
      { ...base, seed: 61, pool: false },
      { ...base, seed: 62, pool: true, window: WINDOW },
    ] as Schedule[]) {
      const { log } = await settleRun(sch);
      const end = log.indexOf('end');
      expect(end).toBeGreaterThan(-1);
      // Discover's map reached the loop and both visit workers (posted, delivered later)...
      expect(log.slice(0, end)).toContain('noise');
      expect(log.filter((e) => e === 'noise')).toHaveLength(1);
      expect(log.filter((e) => e.startsWith('noise@visit')).sort()).toEqual([
        'noise@visit0',
        'noise@visit1',
      ]);
      // ...and the settle sent no other.
      expect(log.slice(end).filter((e) => e === 'noise')).toEqual([]);
    }
  }, 40_000);

  it('windowPlan under a cap takes whole windows of either session', () => {
    const windows = windowCuts([650], 1251, 600)!.map((c, index) => ({ index, ...c }));
    expect(windowPlan(windows, 5000)).toEqual(windows);
    // The cap counts in the largest window: two of the four, spread over the run.
    expect(windowPlan(windows, 1200).map((w) => w.start)).toEqual([0, 650]);
  });
});

describe('windowPlan', () => {
  const windows = factorWindows(1000, 100);

  it('takes every window, whole and in stream order, when their frames fit in the cap', () => {
    expect(windowPlan([...windows].reverse(), 1000)).toEqual(windows);
    expect(windowPlan(windows, 5000)).toEqual(windows);
    expect(windowPlan([], 100)).toEqual([]);
  });

  it('spreads floor(cap / window) whole windows over the recording, never more than the cap', () => {
    expect(windowPlan(windows, 400).map((w) => w.index)).toEqual([0, 2, 5, 7]);
    expect(windowPlan(windows, 499).map((w) => w.index)).toEqual([0, 2, 5, 7]);
    expect(windowPlan(windows, 50).map((w) => w.index)).toEqual([0]);
    // A short last window: the cap is counted in the largest window.
    const ragged = factorWindows(950, 100);
    expect(windowPlan(ragged, 900).length).toBe(9);
  });

  it('ends a level below Thorough at the window holding its last frame', () => {
    expect(windowPlan(windows, 1000, 0.25).map((w) => w.index)).toEqual([0, 1, 2]);
    expect(windowPlan(windows, 400, 0.5).map((w) => w.index)).toEqual([0, 2]);
    expect(windowPlan(windows, 1000, 0)).toEqual([]);
  });

  it("with spread, keeps the level's share of the windows spread evenly over the plan", () => {
    expect(windowPlan(windows, 1000, 0.6, true).map((w) => w.index)).toEqual([0, 1, 3, 5, 6, 8]);
    // Under the cap: the spread is over the capped plan's windows (0, 2, 5, 7).
    expect(windowPlan(windows, 400, 0.5, true).map((w) => w.index)).toEqual([0, 5]);
    expect(windowPlan(windows, 1000, 0.01, true).map((w) => w.index)).toEqual([0]);
    expect(windowPlan(windows, 1000, 0, true)).toEqual([]);
    expect(windowPlan(windows, 1000, 1, true)).toEqual(windows);
  });
});

describe('lookbackTimeoutMs', () => {
  it('gives a window request its frames times the per-frame allowance, never less than a frame request', () => {
    expect(lookbackTimeoutMs({})).toBe(LOOKBACK.timeoutMs);
    expect(lookbackTimeoutMs({ window: { index: 0, start: 0, frames: 600 } })).toBe(
      600 * LOOKBACK.windowFrameMs,
    );
    expect(lookbackTimeoutMs({ window: { index: 0, start: 0, frames: 1 } })).toBe(
      LOOKBACK.timeoutMs,
    );
  });
});

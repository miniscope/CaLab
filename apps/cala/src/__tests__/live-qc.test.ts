import { beforeAll, describe, expect, it } from 'vitest';
import { spanStatsWasm } from '../lib/extract-qc-wasm.ts';
import { LiveSpanQc, type LiveQcContext } from '../lib/live-qc.ts';
import {
  FLAG_LIKELY_DUPLICATE,
  FLAG_LOW_SNR,
  FLAG_UNMEASURED,
  type CellQcRow,
  type QcSnapshot,
} from '../lib/qc.ts';
import { snrSpanText } from '../lib/qc-view.ts';
import { TraceHistory } from '../lib/trace-history.ts';
import { lcg } from './blob-movie.ts';
import { DEFAULT_PARAMS } from './params-fixtures.ts';
import { initTestWasm } from './wasm-test.ts';

beforeAll(initTestWasm);

const FPS = 20;

/** Clipped calcium trace: a transient every `every` frames in `[from, to)`, noise elsewhere. */
function trace(n: number, every: number, from: number, to: number, seed: number): Float32Array {
  const u = lcg(seed);
  const x = new Float32Array(n);
  let v = 0;
  for (let t = 0; t < n; t++) {
    v *= Math.exp(-1 / 12);
    if (t >= from && t < to && t % every === 7) v += 12;
    x[t] = Math.max(0, v + 1.2 * (u() - 0.5));
  }
  return x;
}

/** A history holding `cols[c]` for cell id `ids[c]` on frames [start, start + n). */
function historyOf(ids: number[], cols: Float32Array[], start = 0): TraceHistory {
  const h = new TraceHistory();
  const n = cols[0].length;
  const m = new Float32Array(n * ids.length);
  for (let t = 0; t < n; t++)
    for (let c = 0; c < ids.length; c++) m[t * ids.length + c] = cols[c][t];
  h.push(start, n, ids, m);
  return h;
}

/** A monitor row: the window statistics say low SNR (a quiet last minute). */
function row(id: number, slot: number, extra: Partial<CellQcRow> = {}): CellQcRow {
  return {
    id,
    slot,
    ageFrames: 5000,
    frames: 1200,
    peakSnr: 3,
    eventRate: 0,
    projR: 0.9,
    vif: 1,
    maxOverlap: 0,
    maxNeighbourR: NaN,
    maxNeighbourId: -1,
    fpError: 0,
    motionR2: NaN,
    nNeighbours: 0,
    fpLastR: NaN,
    slowFrac: 0,
    zeroFrac: 0,
    diffSkew: 0,
    fpRadiusPx: 4,
    flags: FLAG_LOW_SNR,
    pass: false,
    ...extra,
  };
}

function snapshot(frame: number, rows: CellQcRow[]): QcSnapshot {
  return {
    frame,
    version: 1,
    rows,
    byId: new Map(rows.map((r) => [r.id, r])),
    neighbours: new Map(rows.map((r) => [r.id, []])),
    global: {
      frames: frame,
      cells: rows.length,
      cellsMeasured: rows.length,
      explained: 0.8,
      residualExcess: 0,
      addsPerMin: 0,
      removesPerMin: 0,
      footprintChangesPerMin: 0,
      snrMedian: 3,
      passFrac: 0,
      pairFrac: 0,
      stableCells: 0,
      fpStability: 0,
      traceSigmaChange: 0,
      stableFrac: 0,
    },
    residual: { blocksWide: 0, blocksHigh: 0, blockPx: 1, values: new Float32Array(0) },
    buildMs: 7,
  };
}

/** One session, or a Joint run whose sessions start at `starts`. */
function ctx(starts: number[] = [0]): LiveQcContext {
  return {
    backend: spanStatsWasm(DEFAULT_PARAMS),
    sessionAt: (frame) => ({ start: starts.filter((s) => s <= frame).at(-1) ?? 0, fps: FPS }),
  };
}

describe('live span QC', () => {
  it('a clean cell quiet in the last minute passes on the session so far', () => {
    // Fires in the first 2000 of 4000 frames: the monitor's last 60 s are noise.
    const x = trace(4000, 90, 0, 2000, 3);
    const h = historyOf([5], [x]);
    const live = new LiveSpanQc();
    const got = live.apply(snapshot(4000, [row(5, 0)]), h, ctx(), true).byId.get(5)!;
    expect(got.pass).toBe(true);
    expect(got.flags & FLAG_LOW_SNR).toBe(0);
    expect(got.frames).toBe(4000);
    expect(got.snrSpan).toEqual({ scope: 'live', start: 0, end: 4000 });
    // The Extract definition: the same function over the same frames.
    expect(got.peakSnr).toBe(spanStatsWasm(DEFAULT_PARAMS).stats(x, FPS).peakSnr);
    // The other metrics and the duplicate rule stay the monitor's.
    expect(got.projR).toBe(0.9);
  });

  it('keeps the duplicate flag and recomputes the global counts', () => {
    const x = trace(4000, 90, 0, 4000, 1);
    const h = historyOf([1, 2], [x, x]);
    const rows = [row(1, 0), row(2, 1, { flags: FLAG_LOW_SNR | FLAG_LIKELY_DUPLICATE })];
    const snap = new LiveSpanQc().apply(snapshot(4000, rows), h, ctx(), true);
    expect(snap.byId.get(1)!.pass).toBe(true);
    expect(snap.byId.get(2)!.pass).toBe(false);
    expect(snap.byId.get(2)!.flags).toBe(FLAG_LIKELY_DUPLICATE);
    expect(snap.global.passFrac).toBe(0.5);
    expect(snap.global.snrMedian).toBeGreaterThan(10);
    expect(snap.global.explained).toBe(0.8);
    expect(snap.buildMs).toBe(7);
  });

  it('leaves the snapshot as it is when no row is replaced; globals as the monitor counts them', () => {
    const young = row(2, 1, { peakSnr: NaN, flags: FLAG_UNMEASURED, frames: 50 });
    const before = snapshot(4000, [row(1, 0), young]);
    const empty = new LiveSpanQc().apply(before, new TraceHistory(), ctx(), true);
    expect(empty).toBe(before);
    // One cell measured on its session, one unmeasured: the pass fraction is over measured cells.
    const x = trace(4000, 90, 0, 4000, 9);
    const snap = new LiveSpanQc().apply(before, historyOf([1], [x]), ctx(), true);
    expect(snap.global.cellsMeasured).toBe(1);
    expect(snap.global.passFrac).toBe(1);
    expect(snap.global.snrMedian).toBe(snap.byId.get(1)!.peakSnr);
    expect(snap.byId.get(2)).toBe(young);
  });

  it('refreshes ceil(n / every) cells per snapshot, round-robin', () => {
    const ids = Array.from({ length: 30 }, (_, i) => i + 1);
    const cols = ids.map((id) => trace(2000, 90, 0, 2000, id));
    const h = historyOf(ids, cols);
    const live = new LiveSpanQc(15);
    const rows = ids.map((id, s) => row(id, s));
    const spanned = (snap: QcSnapshot) => snap.rows.filter((r) => r.snrSpan).length;
    expect(spanned(live.apply(snapshot(2000, rows), h, ctx()))).toBe(2);
    let last = snapshot(2000, rows);
    for (let k = 1; k < 15; k++) last = live.apply(snapshot(2000, rows), h, ctx());
    expect(spanned(last)).toBe(30);
  });

  it('stops a snapshot at the sample budget, but always reads one cell', () => {
    const ids = Array.from({ length: 30 }, (_, i) => i + 1);
    const h = historyOf(
      ids,
      ids.map((id) => trace(2000, 90, 0, 2000, id)),
    );
    const rows = ids.map((id, s) => row(id, s));
    const spanned = (snap: QcSnapshot) => snap.rows.filter((r) => r.snrSpan).length;
    // 2 cells would be due, 2000 samples each: a budget of 3000 reads one.
    expect(spanned(new LiveSpanQc(15, 3000).apply(snapshot(2000, rows), h, ctx()))).toBe(1);
    expect(spanned(new LiveSpanQc(15, 10).apply(snapshot(2000, rows), h, ctx()))).toBe(1);
    expect(spanned(new LiveSpanQc(15, 10).apply(snapshot(2000, rows), h, ctx(), true))).toBe(30);
  });

  it('starts over at a Joint session boundary', () => {
    // Session 0 = frames 0..3000 (cell active), session 1 = 3000..6000 (quiet).
    const x = trace(6000, 90, 0, 3000, 4);
    const joint = ctx([0, 3000]);
    const live = new LiveSpanQc(1000);
    // End of session 0: measured on 0..3000.
    const s0 = live.apply(
      snapshot(3000, [row(1, 0)]),
      historyOf([1], [x.slice(0, 3000)]),
      joint,
      true,
    );
    expect(s0.byId.get(1)!.snrSpan).toEqual({ scope: 'live', start: 0, end: 3000 });
    expect(s0.byId.get(1)!.pass).toBe(true);
    // Early in session 1 (50 frames in, under a window): session 0's value is not carried
    // over, the monitor's row stands.
    const early = live
      .apply(snapshot(3050, [row(1, 0)]), historyOf([1], [x.slice(0, 3050)]), joint, true)
      .byId.get(1)!;
    expect(early.snrSpan).toBeUndefined();
    expect(early.peakSnr).toBe(3);
    const h = historyOf([1], [x]);
    // End of session 1: only its own frames count.
    const s1 = live.apply(snapshot(6000, [row(1, 0)]), h, joint, true).byId.get(1)!;
    expect(s1.snrSpan).toEqual({ scope: 'live', start: 3000, end: 6000 });
    expect(s1.peakSnr).toBe(spanStatsWasm(DEFAULT_PARAMS).stats(x.slice(3000), FPS).peakSnr);
    expect(s1.pass).toBe(false);
  });

  it('a cell found in the session starts at its first frame; under a window (60 s) keeps the monitor', () => {
    const x = trace(3000, 90, 0, 3000, 6);
    const h = historyOf([7], [x], 1000);
    const live = new LiveSpanQc();
    const got = live.apply(snapshot(4000, [row(7, 0)]), h, ctx(), true).byId.get(7)!;
    expect(got.snrSpan).toEqual({ scope: 'live', start: 1000, end: 4000 });
    // 1000 frames at 20 Hz: under the monitor's 1200-frame window.
    const young = historyOf([8], [x.slice(0, 1000)], 3000);
    const r = live.apply(snapshot(4000, [row(8, 0)]), young, ctx(), true).byId.get(8)!;
    expect(r.snrSpan).toBeUndefined();
    expect(r.peakSnr).toBe(3);
  });

  it('drops cells that left the library', () => {
    const x = trace(2000, 90, 0, 2000, 2);
    const h = historyOf([1, 2], [x, x]);
    const live = new LiveSpanQc();
    live.apply(snapshot(2000, [row(1, 0), row(2, 1)]), h, ctx(), true);
    const snap = live.apply(snapshot(2000, [row(2, 0)]), h, ctx());
    expect(snap.rows.map((r) => r.id)).toEqual([2]);
    expect(snap.byId.get(2)!.snrSpan?.scope).toBe('live');
  });

  it('labels the span the SNR was measured on', () => {
    expect(snrSpanText(row(1, 0, { snrSpan: { scope: 'live', start: 35757, end: 38000 } }))).toBe(
      'Measured on the session so far, frames 35,757–37,999 (Discover traces); it settles when Extract finishes.',
    );
    expect(snrSpanText(row(1, 0, { snrSpan: { scope: 'session', start: 0, end: 100 } }))).toBe(
      'Measured on frames 0–99 (Extract traces).',
    );
    expect(snrSpanText(row(1, 0))).toBe(
      "Measured on the QC monitor's last 60 s of Discover traces.",
    );
  });
});

describe('TraceHistory.samples', () => {
  it('reads finite samples on a frame range, leaving gaps out', () => {
    const h = new TraceHistory();
    h.push(10, 5, [4], Float32Array.from([1, 2, 3, 4, 5]));
    h.push(18, 2, [4], Float32Array.from([8, 9]));
    expect(Array.from(h.samples(4, 0, 100))).toEqual([1, 2, 3, 4, 5, 8, 9]);
    expect(Array.from(h.samples(4, 12, 19))).toEqual([3, 4, 5, 8]);
    expect(h.samples(4, 30, 40).length).toBe(0);
    expect(h.samples(9, 0, 10).length).toBe(0);
  });

  it('matches the per-frame read through ring wrap, gaps and a shrink', () => {
    const h = new TraceHistory(2500);
    h.push(
      10,
      1200,
      [4],
      Float32Array.from({ length: 1200 }, (_, i) => i),
    );
    h.push(
      1215,
      1500,
      [4],
      Float32Array.from({ length: 1500 }, (_, i) => 2000 + i),
    );
    const finite = (a: Float64Array) => Array.from(a).filter(Number.isFinite);
    for (const [a, b] of [
      [0, 3000],
      [1198, 1218],
      [215, 2715],
      [2000, 2700],
    ])
      expect(Array.from(h.samples(4, a, b))).toEqual(finite(h.range(4, a, b)));
    // A second cell in a small budget halves the share and cuts the ring back.
    const s = new TraceHistory(4096, 10, 4 * 3000);
    s.push(
      0,
      2500,
      [1],
      Float32Array.from({ length: 2500 }, (_, i) => i),
    );
    s.push(2500, 100, [1, 2], new Float32Array(200).fill(7));
    expect(Array.from(s.samples(1, 0, 3000))).toEqual(finite(s.range(1, 0, 3000)));
  });
});

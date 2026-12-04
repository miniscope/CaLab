import { describe, expect, it } from 'vitest';
import { sessionKernelCheck, subsetKernelMedians } from '../session-check.ts';
import {
  cellAlphaRatios,
  finalResults,
  medianKernel,
  qcPassCount,
  sessionActivity,
  sessionAlphaRatios,
  sessionAxisPositions,
  sessionColor,
  sessionLabel,
  sessionStartLabels,
  sessionTauSpreads,
} from '../session-view.ts';
import type { SessionSpan } from '../session-store.ts';
import type { SessionFit, TraceResultEntry } from '../iteration-store.ts';

function span(start: number, frames: number, fs = 10, kernelRows: Uint8Array | null = null) {
  return { ref: `s${start}/img`, start, frames, fs, kernelRows, nonFinite: null } as SessionSpan;
}

function fit(alpha: number): SessionFit {
  return { alpha, baseline: 0, threshold: 0, pve: 0.5, pveCeiling: null };
}

function final(cell: number, counts: number[], sessions?: (SessionFit | null)[]): TraceResultEntry {
  return {
    cellIndex: cell,
    subsetIdx: -1,
    sCounts: Float32Array.from(counts),
    alpha: 1,
    baseline: 0,
    threshold: 0,
    pve: 0.5,
    sessions,
  };
}

describe('session readout', () => {
  // Two sessions of 600 frames at 10 Hz: one minute each.
  const spans = [span(0, 600), span(600, 600)];

  it('counts events per solved cell per minute of each session', () => {
    const a = new Array(1200).fill(0);
    a[10] = 3;
    a[700] = 1;
    const b = new Array(1200).fill(0);
    b[20] = 1;
    b[800] = 5;
    const finals = new Map([
      [0, final(0, a, [fit(1), fit(1)])],
      // Cell 1 was not solved in session 1: its counts there do not count.
      [1, final(1, b, [fit(1), null])],
    ]);
    expect(sessionActivity(finals, spans)).toEqual([2, 1]);
  });

  it('has no activity for a session no cell was solved in, or of unknown rate', () => {
    const finals = new Map([[0, final(0, new Array(1200).fill(1), [fit(1), null])]]);
    expect(sessionActivity(finals, spans)).toEqual([600, null]);
    expect(sessionActivity(finals, [span(0, 600, 0), span(600, 600, 0)])).toEqual([null, null]);
  });

  it('keeps only the final-pass results', () => {
    const subset = { ...final(1, [1]), subsetIdx: 3 };
    const finals = finalResults(
      new Map([
        [0, final(0, [1])],
        [1, subset],
      ]),
    );
    expect([...finals.keys()]).toEqual([0]);
  });

  it('reads each session alpha over the cell own median', () => {
    const finals = new Map([
      [0, final(0, [], [fit(2), fit(4)])],
      [1, final(1, [], [fit(1), fit(1)])],
    ]);
    // Cell 0: ratios 2/3 and 4/3; cell 1: 1 and 1. Medians over cells: 5/6 and 7/6.
    const r = sessionAlphaRatios(finals, 2, 2);
    expect(r[0]).toBeCloseTo(5 / 6, 9);
    expect(r[1]).toBeCloseTo(7 / 6, 9);
    expect(cellAlphaRatios(finals.get(0)!).map((x) => x!.toFixed(4))).toEqual(['0.6667', '1.3333']);
    expect(cellAlphaRatios(final(0, [], [fit(2), null]))).toEqual([1, null]);
    expect(cellAlphaRatios(final(0, []))).toEqual([]);
  });

  it('counts the rows that pass QC in a session', () => {
    expect(qcPassCount(span(0, 10, 10, Uint8Array.from([1, 0, 1, 1])), 4)).toBe(3);
    expect(qcPassCount(span(0, 10), 4)).toBe(4);
  });
});

describe('session kernel readout', () => {
  const rects = Array.from({ length: 6 }, (_, i) => ({ session: Math.floor(i / 3) }));
  const history = [
    {
      subsets: [0.5, 0.52, 0.54, 0.4, 0.42, 0.44].map((d, subsetIdx) => ({
        subsetIdx,
        trustworthy: true,
        tauRise: d / 10,
        tauDecay: d,
      })),
    },
  ];

  it('reads the same session medians as the recorded check', () => {
    const per = subsetKernelMedians(history, rects, 1);
    const spreads = sessionTauSpreads(per, 2);
    const check = sessionKernelCheck(history, rects, 2, 1);
    expect(spreads.map((s) => s.median)).toEqual(check.sessions.map((s) => s.tau_decay));
    expect(spreads.map((s) => s.subsets)).toEqual([3, 3]);
    expect(spreads[0].spread).toBeCloseTo(1.4826 * 0.02, 9);
  });

  it('has no median or spread for a session without subsets', () => {
    expect(sessionTauSpreads(subsetKernelMedians(history, rects, 1), 3)[2]).toEqual({
      subsets: 0,
      median: null,
      spread: null,
    });
  });

  it('takes the pointwise median of peak-normalized kernels', () => {
    const k = medianKernel([
      [0, 2, 1],
      [0, 4, 4, 2],
      [0, 1, 0.25],
    ]);
    expect(k.slice(0, 3)).toEqual([0, 1, 0.5]);
    expect(k[3]).toBe(0.5);
    expect(medianKernel([])).toEqual([]);
  });
});

describe('session axis and names', () => {
  it('places sessions by their true start when every start is known', () => {
    const d = (h: number) => new Date(2026, 11, 24, h);
    expect(sessionAxisPositions([d(10), d(11), d(14)])).toEqual({
      pos: [0, 0.25, 1],
      byTime: true,
    });
    expect(sessionAxisPositions([d(10), null, d(14)])).toEqual({ pos: [0, 0.5, 1], byTime: false });
    expect(sessionAxisPositions([d(10), d(10)]).byTime).toBe(false);
  });

  it('labels starts by time of day on one day, with the day otherwise', () => {
    const a = new Date(2026, 11, 24, 10, 31);
    const b = new Date(2026, 11, 24, 11, 7);
    expect(sessionStartLabels([a, b])).toEqual(['10:31', '11:07']);
    const later = sessionStartLabels([a, new Date(2026, 11, 31, 9, 5)]);
    expect(later[1]).toMatch(/31/);
    expect(later[1]).toMatch(/09:05$/);
  });

  it('names a session by its stream ref and colours it by order', () => {
    expect(sessionLabel('10_31_33/img')).toBe('10_31_33');
    expect(sessionLabel('plain')).toBe('plain');
    expect(sessionColor(0, 4)).not.toBe(sessionColor(3, 4));
    expect(sessionColor(0, 1)).toBe(sessionColor(0, 1));
  });
});

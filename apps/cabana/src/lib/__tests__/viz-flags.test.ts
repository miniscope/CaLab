import { describe, expect, it } from 'vitest';
import { annotationSpans, ringFrames, type FlagSpan } from '../viz-flags.ts';
import type { BehaviorQcResult } from '../../workers/cabana-types.ts';
import type { NeuralEpochSet } from '../prepare-behavior.ts';

const times = Float64Array.from({ length: 10 }, (_, i) => i);
const spans = (...a: [number, number][]): FlagSpan[] =>
  a.map(([start_s, stop_s]) => ({ kind: 'jump', start_s, stop_s }));

describe('ringFrames', () => {
  it('marks the first known position inside each span', () => {
    const x = Float64Array.from([0, 1, NaN, NaN, 4, 5, 6, 7, 8, 9]);
    expect(ringFrames(spans([2, 6]), times, x, x)).toEqual([4]);
  });

  it('marks a span shorter than a frame at its start', () => {
    const x = Float64Array.from({ length: 10 }, (_, i) => i);
    expect(ringFrames(spans([3.2, 3.4]), times, x, x)).toEqual([4]);
  });

  it('skips a span with no known position and a frame marked twice', () => {
    const x = Float64Array.from([0, NaN, NaN, NaN, 4, 5, 6, 7, 8, 9]);
    expect(ringFrames(spans([1, 3], [4, 5], [4, 6]), times, x, x)).toEqual([4]);
  });
});

describe('annotationSpans', () => {
  const set: NeuralEpochSet = {
    name: 'a',
    exclusive: false,
    bouts: [
      { label: 'x', start_s: 1, stop_s: 2 },
      { label: 'x', start_s: 5, stop_s: 4 },
    ],
  };
  const qc = (flags: string[][]): BehaviorQcResult =>
    ({
      epochs: [
        {
          name: 'a',
          qc: { epochs: flags.map((f) => ({ flags: f, short: false, gap_to_next_s: null })) },
        },
      ],
    }) as unknown as BehaviorQcResult;

  it('lists each flagged bout once', () => {
    expect(annotationSpans([set], qc([[], ['stop_not_after_start']]))).toEqual([
      { kind: 'annotation', start_s: 5, stop_s: 4 },
    ]);
  });

  it('is empty without a result or when the file could not be checked', () => {
    expect(annotationSpans([set], null)).toEqual([]);
    const bad = { epochs: [{ name: 'a', qc: { error: 'x' } }] } as unknown as BehaviorQcResult;
    expect(annotationSpans([set], bad)).toEqual([]);
  });
});

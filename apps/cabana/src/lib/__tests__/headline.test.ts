import { describe, expect, it } from 'vitest';
import { headline, runTypeText } from '../headline.ts';

describe('headline', () => {
  it('says one sentence per analysis from its record', () => {
    expect(headline({ analysis: 'place', cells: 30, n_shuffles: 1000, place_cells: 12 })).toBe(
      '12 of 30 cells are place cells.',
    );
    expect(
      headline({
        analysis: 'auroc',
        cells: 30,
        n_shuffles: 1000,
        selective_cells: 5,
        comparisons: [{}, {}],
      }),
    ).toBe('5 of 30 cells differ between behaviors in at least one of 2 comparisons.');
    expect(
      headline({
        analysis: 'peth',
        cells: 1,
        n_shuffles: 1000,
        responsive_cells: 1,
        n_events: 14,
        enough_events: true,
        events: { source: 'epoch_onsets', set: 'zone', value: 'center' },
      }),
    ).toBe('1 of 1 cell respond to center (epoch onsets), over 14 time markers.');
  });

  it('says when PETH kept too few events to test', () => {
    expect(
      headline({
        analysis: 'peth',
        cells: 3,
        n_shuffles: 50,
        enough_events: false,
        events: { source: 'markers', set: 'tone', value: null },
      }),
    ).toBe('Too few time markers of tone (markers) were kept to test: no p-values.');
  });

  it('labels the run type with its shuffle count', () => {
    expect(runTypeText(1000, false)).toBe('Full analysis · 1,000 shuffles');
    expect(runTypeText(50, true)).toBe('Quick look · 50 shuffles');
  });
});

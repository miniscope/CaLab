import { describe, expect, it } from 'vitest';
import { boutShuffleRows } from '../../components/AurocView.tsx';

describe('boutShuffleRows', () => {
  it('has no rows under the shift nulls', () => {
    expect(boutShuffleRows(null, 100)).toEqual([]);
  });

  it('lists the null, bouts moved and gap', () => {
    const rows = boutShuffleRows(
      { n_moved: 12, n_fixed: 0, gap_samples: 40, n_overlapped: 0 },
      100,
    );
    expect(rows).toEqual([
      ['Null', 'Bout shuffle'],
      ['Bouts moved', '12'],
      ['Gap between moved bouts', '40 samples'],
    ]);
  });

  it('adds the left-in-place and overlap notes only when they apply', () => {
    const rows = Object.fromEntries(
      boutShuffleRows({ n_moved: 10, n_fixed: 2, gap_samples: 20, n_overlapped: 7 }, 100),
    );
    expect(rows['Bouts moved']).toBe('10, 2 left in place (mostly unscored)');
    expect(rows['Overlapping bouts']).toContain('7 of 100 surrogates');
  });
});

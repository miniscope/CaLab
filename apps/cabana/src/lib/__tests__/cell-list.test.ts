import { describe, expect, it } from 'vitest';
import { sortRows } from '@calab/ui';
import { aurocCellList, num, pethCellList, placeCellList } from '../cell-list.ts';
import type { AurocResults } from '../auroc-results.ts';
import type { PethResults } from '../peth-results.ts';
import type { PlaceResults } from '../place-results.ts';

const ids = Uint32Array.from([7, 3, 12]);

describe('cell list', () => {
  it('writes numbers the table sorts as numbers and leaves undefined values empty', () => {
    expect(num(0.000123456)).toBe('0.000123');
    expect(num(Number.NaN)).toBe('');
    const place = placeCellList(
      {
        information: Float64Array.from([0.5, 2.25, Number.NaN]),
        informationPAdj: Float64Array.from([0.2, 0.001, Number.NaN]),
        informationBiasCorrected: Float64Array.from([0.1, 1.75, Number.NaN]),
        nEventsUsed: Float64Array.from([40, 120, Number.NaN]),
        stability: Float64Array.from([0.1, 0.9, Number.NaN]),
        stabilityPAdj: Float64Array.from([0.5, 0.002, Number.NaN]),
        fieldRatio: Float64Array.from([1, 3.5, Number.NaN]),
        fieldPAdj: Float64Array.from([0.4, 0.003, Number.NaN]),
        isPlace: Uint8Array.from([0, 1, 0]),
      } as unknown as PlaceResults,
      ids,
    );
    expect(place.rows[1]).toEqual([
      '3',
      'yes',
      '2.25',
      '0.001',
      '1.75',
      '120',
      '0.9',
      '0.002',
      '3.5',
      '0.003',
    ]);
    expect(place.rows[2][5]).toBe('');
    const byInfo = sortRows(place.rows, 2, 'desc', true).map((r) => r[0]);
    expect(byInfo).toEqual(['3', '7', '12']);
  });

  it('shows each cell in its comparison with the smallest corrected p-value', () => {
    const cmp = (name: string, pAdj: number[], sel: number[]) => ({
      name,
      auroc: Float64Array.from([0.8, 0.3, Number.NaN]),
      pAdj: Float64Array.from(pAdj),
      selective: Int8Array.from(sel),
      correctedMagnitude: Float64Array.from([0.25, 0.1, Number.NaN]),
    });
    const list = aurocCellList(
      {
        comparisons: [
          cmp('a vs rest', [0.01, Number.NaN, Number.NaN], [1, 0, 0]),
          cmp('b vs rest', [0.01, 0.02, Number.NaN], [1, -1, 0]),
        ],
      } as unknown as AurocResults,
      ids,
    );
    expect(list.rows.map((r) => [r[1], r[4], r[5]])).toEqual([
      ['a vs rest', 'higher', '0.25'],
      ['b vs rest', 'lower', '0.1'],
      ['a vs rest', 'neither', ''],
    ]);
  });

  it('calls PETH cells by the direction of a significant response', () => {
    const list = pethCellList(
      {
        response: Float64Array.from([0.2, -0.1, 0.05]),
        responsePAdj: Float64Array.from([0.01, 0.02, 0.6]),
        responsive: Uint8Array.from([1, 1, 0]),
        latencyS: Float64Array.from([0.3, 1.2, Number.NaN]),
      } as unknown as PethResults,
      ids,
    );
    expect(list.rows.map((r) => r[1])).toEqual(['excited', 'inhibited', 'not responsive']);
    expect(list.rows[2][4]).toBe('');
  });
});

import { describe, expect, it } from 'vitest';
import { csvCell, toCsv } from '../csv-write.ts';
import { parseCsv } from '../behavior/csv.ts';

describe('toCsv', () => {
  it('writes notes, the header and rows, quoting where needed', () => {
    const text = toCsv(
      ['cell', 'name', 'p'],
      [
        [1, 'a,b', 0.5],
        [2, 'say "hi"', Number.NaN],
      ],
      ['alpha 0.05', 'two\nlines'],
    );
    expect(text).toBe('# alpha 0.05\n# two lines\ncell,name,p\n1,"a,b",0.5\n2,"say ""hi""",\n');
  });

  it('writes null, undefined and non-finite numbers as empty cells', () => {
    expect([null, undefined, Infinity, true, 0].map(csvCell)).toEqual(['', '', '', 'true', '0']);
  });
});

describe('toCsv and parseCsv', () => {
  it('read back the same table once the notes are dropped', () => {
    const text = toCsv(
      ['a', 'b'],
      [
        ['x,y', 'line\nbreak'],
        ['1', ''],
      ],
      ['n1'],
    );
    const body = text.split('\n').slice(1).join('\n');
    expect(parseCsv(body)).toMatchObject({
      header: ['a', 'b'],
      rows: [
        ['x,y', 'line\nbreak'],
        ['1', ''],
      ],
    });
  });
});

import { describe, expect, it } from 'vitest';
import {
  CsvError,
  columnIndex,
  parseCsv,
  parseEpochsCsv,
  parseFrameLabels,
  parseMarkersCsv,
  parsePositionCsv,
  requireColumn,
} from '../index.ts';

describe('parseCsv', () => {
  it('reads LF and CRLF files alike and skips blank and comment lines', () => {
    const lf = parseCsv('# settings: bin 3 cm\na,b\n1,2\n\n3,4\n');
    const crlf = parseCsv('# settings: bin 3 cm\r\na,b\r\n1,2\r\n\r\n3,4\r\n');
    expect(lf.rows).toEqual([
      ['1', '2'],
      ['3', '4'],
    ]);
    expect(crlf).toEqual(lf);
    expect(lf.lines).toEqual([3, 5]);
  });

  it('drops a byte-order mark and keeps quoted commas, quotes and line breaks', () => {
    const t = parseCsv('﻿label,note\n"a, b","say ""hi"""\n"two\nlines",x\n');
    expect(t.header).toEqual(['label', 'note']);
    expect(t.rows).toEqual([
      ['a, b', 'say "hi"'],
      ['two\nlines', 'x'],
    ]);
  });

  it('reports the line of a ragged row, an unclosed quote and an empty file', () => {
    expect(() => parseCsv('a,b\n1,2\n3\n')).toThrow(/line 3: 1 fields, the header has 2/);
    expect(() => parseCsv('a,b\n"1,2\n')).toThrow(CsvError);
    expect(() => parseCsv('# only a comment\n')).toThrow(/no header/);
  });

  it('keeps a quoted empty row and a last row without a line end', () => {
    const t = parseCsv('a\n""\nz');
    expect(t.rows).toEqual([[''], ['z']]);
  });

  it('matches whole header names, case and spacing aside, never a substring', () => {
    const header = ['Frame  Number', 'Time Stamp (ms)', 'max_x'];
    expect(columnIndex(header, 'frame number')).toBe(0);
    expect(columnIndex(header, 'x')).toBe(-1);
    expect(() => requireColumn(header, 'x', 'ex')).toThrow(/no column "x" or "ex"/);
  });
});

describe('the lab CSV readers on edge cases', () => {
  it('position: a lost row is -1,-1 or blank; frames or times are required', () => {
    const p = parsePositionCsv('frame,x,y\n0,1.5,2\n1,-1,-1\n2,,3\n3,-1,4\n');
    expect(p.x).toEqual([1.5, null, null, -1]);
    expect(p.y).toEqual([2, null, null, 4]);
    expect(p.n_lost).toBe(2);
    expect(p.frames).toEqual([0, 1, 2, 3]);
    expect(p.t_s).toBeNull();
    expect(parsePositionCsv('time_s,x,y\n0.5,1,2\n').t_s).toEqual([0.5]);
    expect(() => parsePositionCsv('x,y\n1,2\n')).toThrow(/frame/);
    expect(() => parsePositionCsv('frame,x,y\n2,1,1\n1,1,1\n')).toThrow(/increasing/);
    expect(() => parsePositionCsv('frame,x,y\n0,abc,1\n')).toThrow(/line 2.*not a number/);
  });

  it('epochs: stop before start is an error, overlap and tiny epochs are kept', () => {
    const e = parseEpochsCsv('label,start_s,stop_s\nA,1,3\nA,2,2.02\nB,-0.5,0\n');
    expect(e).toHaveLength(3);
    expect(() => parseEpochsCsv('label,start_s,stop_s\nA,3,1\n')).toThrow(/stops before/);
    expect(() => parseEpochsCsv('label,start_s,stop_s\n,1,2\n')).toThrow(/label is blank/);
  });

  it('markers: labels and times', () => {
    expect(parseMarkersCsv('label,time_s\ntone,40\n"shock, mild",179.5\n')).toEqual([
      { label: 'tone', time_s: 40 },
      { label: 'shock, mild', time_s: 179.5 },
    ]);
  });

  it('frame labels: blank is missing, kinds are inferred, x and y are not labels', () => {
    const t = parseFrameLabels(
      'frame,x,y,groom,speed,behavior\n0,1,2,0,0.5,\n2,1,2,1,,rear\n3,1,2,,1.5,groom\n',
    );
    expect(t.frames).toEqual([0, 2, 3]);
    const by = Object.fromEntries(t.columns.map((c) => [c.name, c]));
    expect(Object.keys(by)).toEqual(['groom', 'speed', 'behavior']);
    expect(by.groom).toEqual({ name: 'groom', kind: 'binary', values: [0, 1, null] });
    expect(by.speed.kind).toBe('signal');
    expect(by.speed.values).toEqual([0.5, null, 1.5]);
    expect(by.behavior).toEqual({
      name: 'behavior',
      kind: 'categorical',
      values: [null, 'rear', 'groom'],
    });
    expect(() => parseFrameLabels('frame,x,y\n0,1,2\n')).toThrow(/no label columns/);
  });
});

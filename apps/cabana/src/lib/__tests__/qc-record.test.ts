import { describe, expect, it } from 'vitest';
import {
  boxesOf,
  emptyRecord,
  parseRecord,
  recordPath,
  recordText,
  withBoxes,
} from '../qc-record.ts';

describe('QC record', () => {
  it('names a file per session as run artifacts do', () => {
    expect(recordPath('.')).toBe('qc/_root.json');
    expect(recordPath('day1/s2')).toBe('qc/day1__s2.json');
  });

  it('counts a box reviewed only when all its tests are', () => {
    const r = { ...emptyRecord(), reviewed: ['position', 'cells', 'footprints'] };
    expect(boxesOf(r)).toEqual(['footprints', 'arena']);
  });

  it('writes the tests of the marked boxes and keeps ids it does not know', () => {
    const r = { ...emptyRecord(), reviewed: ['timing', 'cells'] };
    expect(withBoxes(r, ['neural', 'behavior']).reviewed).toEqual([
      'timing',
      'cells',
      'decon',
      'zone_annotations',
      'behavior_annotations',
    ]);
  });

  it('reads back what it writes, with short arrays on one line', () => {
    const r = {
      reviewed: ['position'],
      continued_without_fixing: [],
      position_jumps: { kept_frames: [10, 11] },
    };
    const text = recordText(r);
    expect(text).toContain('"kept_frames": [10, 11]');
    expect(parseRecord(JSON.parse(text))).toEqual(r);
  });

  it('reads a damaged record as empty parts', () => {
    expect(
      parseRecord({ reviewed: 'position', position_jumps: { kept_frames: [1.5, 2] } }),
    ).toEqual({ ...emptyRecord(), position_jumps: { kept_frames: [2] } });
    expect(parseRecord(null)).toEqual(emptyRecord());
  });
});

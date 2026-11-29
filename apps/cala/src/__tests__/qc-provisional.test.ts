import { describe, expect, it } from 'vitest';
import { FLAG_LOW_SNR, FLAG_UNMEASURED, verdict } from '../lib/qc.ts';
import { FAIL_PROVISIONAL_RGB, FAIL_RGB, PASS_RGB, qcColor } from '../lib/qc-colors.ts';
import { extractQcLanded, qcBasis } from '../lib/qc-view.ts';
import { qcRow } from './qc-fixtures.ts';

const low = qcRow({ id: 2, flags: FLAG_LOW_SNR, pass: false, peakSnr: 3 });
const ramp = () => [0, 0, 0] as [number, number, number];
const U = { lo: 0, hi: 1 };

describe('QC basis (provisional until Extract)', () => {
  it('recording with Extract: provisional through Discover and Extract, final once its QC lands', () => {
    const base = { extractExpected: true, extractQcLanded: false };
    expect(qcBasis({ ...base, ended: false })).toBe('provisional');
    // Discover has ended but Extract's QC has not landed: still provisional.
    expect(qcBasis({ ...base, ended: true })).toBe('provisional');
    expect(qcBasis({ ...base, ended: true, extractQcLanded: true })).toBe('extract');
  });

  it('Discover-only and live runs: provisional while running, final from Discover at the end', () => {
    const base = { extractExpected: false, extractQcLanded: false };
    expect(qcBasis({ ...base, ended: false })).toBe('provisional');
    expect(qcBasis({ ...base, ended: true })).toBe('discover');
  });

  it('a Joint session boundary starts provisional again', () => {
    const first = {};
    const second = {};
    expect(extractQcLanded(first, first)).toBe(true);
    // The second session's Extract result is a new object: the first's QC no longer counts.
    expect(extractQcLanded(first, second)).toBe(false);
    // No result yet (cleared at a new run): nothing has landed.
    expect(extractQcLanded(first, null)).toBe(false);
    expect(extractQcLanded(null, null)).toBe(false);
  });
});

describe('provisional verdicts', () => {
  it('labels a fail provisional and leaves the data and the pass kind alone', () => {
    const v = verdict(low, true);
    expect(v.kind).toBe('fail');
    expect(v.provisional).toBe(true);
    expect(v.label).toBe('low SNR · provisional');
    expect(verdict(low).label).toBe('low SNR');
    expect(verdict(low).provisional).toBe(false);
    expect(verdict(qcRow({}), true)).toMatchObject({ kind: 'pass', provisional: false });
    expect(verdict(qcRow({ flags: FLAG_UNMEASURED }), true).provisional).toBe(false);
  });

  it('the FOV pass/fail colour mutes a provisional fail only', () => {
    expect(qcColor('pass', low, undefined, U, ramp)).toEqual(FAIL_RGB);
    expect(qcColor('pass', low, undefined, U, ramp, undefined, true)).toEqual(FAIL_PROVISIONAL_RGB);
    expect(qcColor('pass', qcRow({}), undefined, U, ramp, undefined, true)).toEqual(PASS_RGB);
  });
});

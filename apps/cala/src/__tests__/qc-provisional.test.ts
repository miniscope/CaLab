import { describe, expect, it } from 'vitest';
import { FLAG_LOW_SNR, FLAG_UNMEASURED, verdict } from '../lib/qc.ts';
import { FAIL_PROVISIONAL_RGB, FAIL_RGB, PASS_RGB, qcColor } from '../lib/qc-colors.ts';
import {
  exportQcGate,
  extractQcError,
  extractQcLanded,
  provisionalNote,
  PROVISIONAL_NOTE,
  QC_FAILED_NOTE,
  qcBasis,
  type ExtractQcRun,
} from '../lib/qc-view.ts';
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
    const landed: ExtractQcRun = { of: first, state: 'landed' };
    expect(extractQcLanded(landed, first)).toBe(true);
    // The second session's Extract result is a new object: the first's QC no longer counts.
    expect(extractQcLanded(landed, second)).toBe(false);
    // No result yet (cleared at a new run): nothing has landed.
    expect(extractQcLanded(landed, null)).toBe(false);
    expect(extractQcLanded(null, null)).toBe(false);
  });

  it('only a landed QC counts: pending, failed and none leave the verdicts provisional', () => {
    const r = {};
    for (const state of ['pending', 'failed', 'none'] as const)
      expect(extractQcLanded({ of: r, state }, r)).toBe(false);
  });

  it("names a failure of the current result's QC only", () => {
    const r = {};
    const failed: ExtractQcRun = { of: r, state: 'failed', error: 'out of memory' };
    expect(extractQcError(failed, r)).toBe('out of memory');
    expect(extractQcError(failed, {})).toBeNull();
    expect(extractQcError({ of: r, state: 'landed' }, r)).toBeNull();
    expect(provisionalNote('out of memory')).toBe(QC_FAILED_NOTE);
    expect(provisionalNote(null)).toBe(PROVISIONAL_NOTE);
  });
});

describe('export QC gate', () => {
  const result = {};
  it("waits while Extract's QC of the exported result is computing", () => {
    expect(exportQcGate({ of: result, state: 'pending' }, result)).toEqual({ kind: 'wait' });
  });

  it('lets the export through once the QC has landed or finished without a snapshot', () => {
    expect(exportQcGate({ of: result, state: 'landed' }, result)).toEqual({ kind: 'ready' });
    expect(exportQcGate({ of: result, state: 'none' }, result)).toEqual({ kind: 'ready' });
  });

  it('lets the export through after a failure, and says why', () => {
    expect(exportQcGate({ of: result, state: 'failed', error: 'boom' }, result)).toEqual({
      kind: 'failed',
      error: 'boom',
    });
  });

  it('never holds a result with no Extract QC of its own (live, Discover-only, none started)', () => {
    const live = {};
    expect(exportQcGate({ of: result, state: 'pending' }, live)).toEqual({ kind: 'ready' });
    expect(exportQcGate(null, live)).toEqual({ kind: 'ready' });
    expect(exportQcGate({ of: result, state: 'pending' }, null)).toEqual({ kind: 'ready' });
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

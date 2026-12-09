import { describe, expect, it } from 'vitest';
import {
  BENCHMARK_OK_TEXT,
  WHO_SEES_TEXT,
  emptyForm,
  missingFields,
  type ShareForm,
} from '../lib/share-form.ts';

function filled(over: Partial<ShareForm> = {}): ShareForm {
  return {
    ...emptyForm(20, 'rec-1'),
    indicator: 'GCaMP8m',
    species: 'mouse',
    brain_region: 'M1',
    scope: 'UCLA v4',
    credit_name: 'Jane Doe',
    credit_lab: 'Doe Lab',
    rights_attested: true,
    protocol_attested: true,
    ...over,
  };
}

describe('share form', () => {
  it('starts with the known frame rate, the recording name as title, personal space, benchmark off', () => {
    const f = emptyForm(20, 'rec-1');
    expect(f.fps).toBe('20');
    expect(f.title).toBe('rec-1');
    expect(f.lab_id).toBe('');
    expect(f.benchmark_ok).toBe(false);
    expect(emptyForm(null).fps).toBe('');
    expect(emptyForm(null, 'x'.repeat(300)).title).toHaveLength(200);
  });

  it('a complete form needs nothing; benchmark_ok is optional', () => {
    expect(missingFields(filled())).toEqual([]);
    expect(missingFields(filled({ benchmark_ok: true }))).toEqual([]);
  });

  it('an empty form lists every required field', () => {
    expect(missingFields(emptyForm(null))).toEqual([
      'a title',
      'indicator',
      'species',
      'brain region',
      'scope',
      'frame rate',
      'your name (for credit)',
      'your lab (for credit)',
      'both confirmations',
    ]);
  });

  it('keeps the existing checks', () => {
    expect(missingFields(filled({ title: '  ' }))).toContain('a title');
    expect(missingFields(filled({ indicator: ' ' }))).toContain('indicator');
    expect(missingFields(filled({ fps: '0' }))).toContain('frame rate');
    expect(missingFields(filled({ depth_um: '20000' }))).toContain('a depth of 0 to 10000 um');
    expect(missingFields(filled({ credit_lab: '' }))).toContain('your lab (for credit)');
    expect(missingFields(filled({ protocol_attested: false }))).toContain('both confirmations');
    expect(missingFields(filled({ notes: 'x'.repeat(4001) }))).toContain(
      'notes of at most 4000 characters',
    );
  });

  it('says who sees a share, that nothing is public and it can be deleted', () => {
    expect(WHO_SEES_TEXT).toMatch(/lab/);
    expect(WHO_SEES_TEXT).toMatch(/CaLab team/);
    expect(WHO_SEES_TEXT).toMatch(/Nothing is public/);
    expect(WHO_SEES_TEXT).toMatch(/reviews .* backs it up to the lab server/);
    expect(WHO_SEES_TEXT).toMatch(/delete it at any time/);
    expect(BENCHMARK_OK_TEXT).toBe(
      'The CaLab team may use this recording to develop and benchmark CaLab tools',
    );
    expect(`${WHO_SEES_TEXT} ${BENCHMARK_OK_TEXT}`).not.toMatch(/donat|DANDI/i);
  });
});

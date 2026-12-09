import { describe, expect, it } from 'vitest';
import { SHARE_USE_TEXT } from '@calab/community';
import { REVIEW_TEXT, emptyForm, missingFields, type ShareForm } from '../lib/share-form.ts';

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
  it('starts with the known frame rate, the recording name as title, personal space', () => {
    const f = emptyForm(20, 'rec-1');
    expect(f.fps).toBe('20');
    expect(f.title).toBe('rec-1');
    expect(f.lab_id).toBe('');
    expect('benchmark_ok' in f).toBe(false);
    expect(emptyForm(null).fps).toBe('');
    expect(emptyForm(null, 'x'.repeat(300)).title).toHaveLength(200);
  });

  it('a complete form needs nothing', () => {
    expect(missingFields(filled())).toEqual([]);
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
      'confirm that you are authorized to share the data',
      'confirm the animal protocol',
    ]);
  });

  it('keeps the existing checks', () => {
    expect(missingFields(filled({ title: '  ' }))).toContain('a title');
    expect(missingFields(filled({ indicator: ' ' }))).toContain('indicator');
    expect(missingFields(filled({ fps: '0' }))).toContain('frame rate');
    expect(missingFields(filled({ depth_um: '20000' }))).toContain('a depth of 0 to 10000 um');
    expect(missingFields(filled({ credit_lab: '' }))).toContain('your lab (for credit)');
    expect(missingFields(filled({ credit_name: '   ' }))).toContain('your name (for credit)');
    expect(missingFields(filled({ credit_name: 'x'.repeat(121) }))).toContain(
      'a name of at most 120 characters',
    );
    expect(missingFields(filled({ credit_lab: 'x'.repeat(201) }))).toContain(
      'a lab name of at most 200 characters',
    );
    expect(missingFields(filled({ rights_attested: false }))).toEqual([
      'confirm that you are authorized to share the data',
    ]);
    expect(missingFields(filled({ protocol_attested: false }))).toEqual([
      'confirm the animal protocol',
    ]);
    expect(missingFields(filled({ notes: 'x'.repeat(4001) }))).toContain(
      'notes of at most 4000 characters',
    );
  });

  it('says the data stays inside CaLab, is reviewed, and can be deleted', () => {
    expect(SHARE_USE_TEXT).toMatch(/only inside the CaLab team, to develop and test/);
    expect(SHARE_USE_TEXT).toMatch(/never published or shared with anyone outside CaLab/);
    expect(SHARE_USE_TEXT).toMatch(/Members of the lab you share into/);
    expect(REVIEW_TEXT).toMatch(/reviews .* backs it up to the lab server/);
    expect(REVIEW_TEXT).toMatch(/delete it at any time/);
    expect(`${SHARE_USE_TEXT} ${REVIEW_TEXT}`).not.toMatch(/donat|DANDI/i);
  });
});

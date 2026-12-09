import { describe, expect, it } from 'vitest';
import {
  CALAB_ONLY_TEXT,
  emptyForm,
  missingFields,
  type DonationForm,
} from '../lib/donation-form.ts';

function filled(over: Partial<DonationForm> = {}): DonationForm {
  return {
    ...emptyForm(20),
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

describe('donation form', () => {
  it('starts with the known frame rate', () => {
    expect(emptyForm(20).fps).toBe('20');
    expect(emptyForm(null).fps).toBe('');
  });

  it('a complete form needs nothing', () => {
    expect(missingFields(filled())).toEqual([]);
  });

  it('an empty form lists every required field', () => {
    expect(missingFields(emptyForm(null))).toEqual([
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
    expect(missingFields(filled({ indicator: ' ' }))).toContain('indicator');
    expect(missingFields(filled({ fps: '0' }))).toContain('frame rate');
    expect(missingFields(filled({ depth_um: '20000' }))).toContain('a depth of 0 to 10000 um');
    expect(missingFields(filled({ credit_lab: '' }))).toContain('your lab (for credit)');
    expect(missingFields(filled({ protocol_attested: false }))).toContain('both confirmations');
  });

  it('has the CaLab-only text', () => {
    expect(CALAB_ONLY_TEXT).toMatch(/^Only the CaLab team uses your recording/);
    expect(CALAB_ONLY_TEXT).not.toMatch(/DANDI|public/);
  });
});

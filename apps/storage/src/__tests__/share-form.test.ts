import { describe, expect, it } from 'vitest';
import { SHARE_META_MAX_BYTES } from '@calab/community';
import {
  allowedKinds,
  consentReady,
  draftOf,
  emptyForm,
  formMissing,
  LONG_TEXT_MAX,
  metaOf,
  type FormState,
} from '../lib/share-form.ts';

function filled(over: Partial<FormState> = {}): FormState {
  return {
    ...emptyForm(),
    title: 'Session 1',
    raw: true,
    credit_name: 'Jane Doe',
    credit_lab: 'Doe Lab',
    rights_attested: true,
    protocol_attested: true,
    ...over,
  };
}

describe('share form', () => {
  it('a complete form needs nothing', () => {
    expect(formMissing(filled())).toEqual([]);
    expect(consentReady(filled())).toBe(true);
  });

  it('an empty form lists every required part', () => {
    expect(formMissing(emptyForm())).toEqual([
      'give the share a title',
      'say what you are sharing',
      'your name',
      'your lab',
      'confirm that you are authorized to share the data',
      'confirm the animal protocol',
    ]);
    expect(consentReady(emptyForm())).toBe(false);
  });

  it('needs credit (trimmed) and both confirmations', () => {
    expect(formMissing(filled({ credit_name: '  ' }))).toEqual(['your name']);
    expect(formMissing(filled({ credit_lab: 'x'.repeat(201) }))).toEqual([
      'a lab name of at most 200 characters',
    ]);
    expect(consentReady(filled({ credit_lab: ' ' }))).toBe(false);
    expect(consentReady(filled({ rights_attested: false }))).toBe(false);
    expect(consentReady(filled({ protocol_attested: false }))).toBe(false);
  });

  it('allows the kinds of the checked sections, plus other; all while none is checked', () => {
    expect(allowedKinds(emptyForm())).toEqual([
      'raw-imaging',
      'behavior',
      'traces',
      'results',
      'other',
    ]);
    expect(allowedKinds(filled())).toEqual(['raw-imaging', 'other']);
    expect(allowedKinds(filled({ raw: false, analyzed: true }))).toEqual([
      'traces',
      'results',
      'other',
    ]);
  });

  it('keeps only the fields of the checked sections in meta', () => {
    const f = filled({
      raw: true,
      behavior: false,
      analyzed: true,
      indicator: 'GCaMP6f',
      fps: '30',
      task: 'open field', // behavior not checked: left out
      analysis_tool: ' CaImAn ',
      analysis_settings: 'K=20',
      deconvolved: 'no',
      deconvolution_method: 'MLspike', // only with deconvolved = yes
    });
    expect(metaOf(f)).toEqual({
      data_types: ['raw', 'analyzed'],
      indicator: 'GCaMP6f',
      fps: 30,
      analysis_tool: 'CaImAn',
      analysis_settings: 'K=20',
      deconvolved: false,
    });
    expect(
      metaOf(
        filled({ raw: false, analyzed: true, deconvolved: 'yes', deconvolution_method: 'CASCADE' }),
      ),
    ).toEqual({
      data_types: ['analyzed'],
      deconvolved: true,
      deconvolution_method: 'CASCADE',
    });
  });

  it('keeps meta under its limit', () => {
    const long = '€'.repeat(LONG_TEXT_MAX); // 3 bytes each in UTF-8
    const f = filled({
      behavior: true,
      analyzed: true,
      task_details: long,
      analysis_settings: long,
    });
    expect(formMissing(f)).toEqual(['shorter task details or settings (attach a file instead)']);
    const ascii = filled({
      behavior: true,
      analyzed: true,
      task_details: 'x'.repeat(LONG_TEXT_MAX),
      analysis_settings: 'x'.repeat(LONG_TEXT_MAX),
    });
    expect(JSON.stringify(metaOf(ascii)).length).toBeLessThan(SHARE_META_MAX_BYTES);
    expect(formMissing(ascii)).toEqual([]);
  });

  it('sends app general, benchmark_ok true and trimmed credit', () => {
    const d = draftOf(filled({ credit_name: ' Jane Doe ', notes: '  ' }), 'lab-1');
    expect(d).toMatchObject({
      lab_id: 'lab-1',
      app: 'general',
      title: 'Session 1',
      notes: null,
      benchmark_ok: true,
      credit_name: 'Jane Doe',
      credit_lab: 'Doe Lab',
    });
  });
});

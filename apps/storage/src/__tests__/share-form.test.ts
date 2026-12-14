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
  rawMissing,
  type FormState,
} from '../lib/share-form.ts';

function filled(over: Partial<FormState> = {}): FormState {
  return {
    ...emptyForm(),
    title: 'Session 1',
    raw: true,
    fps: '30',
    indicator: 'GCaMP6f',
    species: 'mouse',
    brain_region: 'CA1',
    scope: 'UCLA Miniscope v4',
    credit_name: 'Jane Doe',
    credit_lab: 'Doe Lab',
    terms_accepted: true,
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
      'agree to the sharing terms',
      'confirm that you are authorized to share the data',
      'confirm the animal protocol and that there is no human data',
    ]);
    expect(consentReady(emptyForm())).toBe(false);
  });

  it('starts with the contact box on (optional)', () => {
    expect(emptyForm().contact_ok).toBe(true);
    expect(formMissing(filled({ contact_ok: false }))).toEqual([]);
  });

  it('requires frame rate, indicator, species, brain region and scope for Raw imaging', () => {
    const bare = filled({ fps: '', indicator: '', species: ' ', brain_region: '', scope: '' });
    expect(formMissing(bare)).toEqual([
      'the frame rate',
      'the indicator',
      'the species',
      'the brain region',
      'the scope',
    ]);
    // Not asked when Raw imaging is not checked.
    expect(formMissing({ ...bare, raw: false, behavior: true })).toEqual([]);
    expect(rawMissing(filled({ fps: '0' }))).toEqual(['a frame rate above 0 and at most 1000 Hz']);
    expect(rawMissing(filled({ fps: 'abc' }))).toEqual([
      'a frame rate above 0 and at most 1000 Hz',
    ]);
    expect(rawMissing(filled({ pixel_size_um: '0', depth_um: '-3' }))).toEqual([
      'a pixel size above 0 and at most 100 µm',
      'a depth of 0 to 10000 µm',
    ]);
    expect(rawMissing(filled({ pixel_size_um: '1.2', depth_um: '0' }))).toEqual([]);
  });

  it('needs credit (trimmed), the terms and both confirmations', () => {
    expect(formMissing(filled({ credit_name: '  ' }))).toEqual(['your name']);
    expect(formMissing(filled({ credit_lab: 'x'.repeat(201) }))).toEqual([
      'a lab name of at most 200 characters',
    ]);
    expect(consentReady(filled({ credit_lab: ' ' }))).toBe(false);
    expect(consentReady(filled({ terms_accepted: false }))).toBe(false);
    expect(formMissing(filled({ terms_accepted: false }))).toEqual(['agree to the sharing terms']);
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

  it('keeps the behavior measures in their list order', () => {
    const f = filled({
      raw: false,
      behavior: true,
      measures: ['trial events', 'position'],
      task: 'linear track',
    });
    expect(metaOf(f)).toMatchObject({
      behavior_measures: ['position', 'trial events'],
      task: 'linear track',
    });
    expect(metaOf({ ...f, measures: [] })).not.toHaveProperty('behavior_measures');
  });

  it('keeps only the fields of the checked sections in meta', () => {
    const f = filled({
      raw: true,
      behavior: false,
      analyzed: true,
      fps: '30',
      species: '',
      brain_region: ' ',
      scope: '',
      pixel_size_um: '1.1',
      depth_um: '250',
      preparation: 'GRIN lens',
      expression: '',
      led_power: ' 12 % ',
      gain: 'High',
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
      pixel_size_um: 1.1,
      depth_um: 250,
      preparation: 'GRIN lens',
      led_power: '12 %',
      gain: 'High',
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
    const d = draftOf(filled({ credit_name: ' Jane Doe ', notes: '  ' }));
    expect(d).toMatchObject({
      app: 'general',
      title: 'Session 1',
      notes: null,
      benchmark_ok: true,
      credit_name: 'Jane Doe',
      credit_lab: 'Doe Lab',
    });
  });
});

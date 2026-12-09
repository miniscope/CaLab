// The New share form's fields, its "What are you sharing?" sections and the
// checks before upload, kept out of the component so they can be tested
// without a DOM. The Storage page shares general data: `app` is always
// 'general' (cala's in-app share sends 'cala').

import {
  SHARE_CREDIT_LAB_MAX,
  SHARE_CREDIT_NAME_MAX,
  SHARE_KINDS,
  SHARE_META_MAX_BYTES,
  SHARE_NOTES_MAX,
  SHARE_TITLE_MAX,
  type ShareKind,
} from '@calab/community';
import type { ShareDraft } from './upload-job.ts';

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

export const SECTIONS = ['raw', 'behavior', 'analyzed'] as const;
export type Section = (typeof SECTIONS)[number];

export const SECTION_LABEL: Record<Section, string> = {
  raw: 'Raw imaging',
  behavior: 'Behavior',
  analyzed: 'Analyzed data',
};

/** The file kinds each section allows. */
export const SECTION_KINDS: Record<Section, readonly ShareKind[]> = {
  raw: ['raw-imaging'],
  behavior: ['behavior'],
  analyzed: ['traces', 'results'],
};

/** What CaLab wants most, shown above the sections. */
export const WANTED: readonly { title: string; detail: string }[] = [
  {
    title: 'Raw calcium imaging, unprocessed',
    detail: 'straight from the scope, e.g. Miniscope AVI/TIFF + timestamps',
  },
  {
    title: 'Annotated behavior files',
    detail: 'plus the task details of the experiment',
  },
  { title: 'Analyzed data', detail: 'with the tool and settings used' },
];

/** Behavior task (preset dropdown; "Other…" for anything else). */
export const TASK_OPTIONS = [
  'open field',
  'elevated plus maze',
  'novel object',
  'social interaction',
  'fear conditioning',
  'linear track',
  'T-maze / Y-maze',
  'head-fixed task',
  'sleep',
  'home cage',
];

export const ANNOTATION_TOOL_OPTIONS = [
  'DeepLabCut',
  'SLEAP',
  'BORIS',
  'Keypoint-MoSeq',
  'manual scoring',
];

export const ANALYSIS_TOOL_OPTIONS = [
  'cala',
  'CaImAn',
  'Minian',
  'suite2p',
  'CaDecon',
  'CaTune',
  'CaBaNA',
];

export const DECONVOLUTION_METHOD_OPTIONS = ['CaDecon', 'CaTune/OASIS', 'MLspike', 'CASCADE'];

/** Longest task details / analysis settings, characters (meta stays under its 16 kB cap). */
export const LONG_TEXT_MAX = 4000;

// ---------------------------------------------------------------------------
// Form
// ---------------------------------------------------------------------------

export interface FormState {
  title: string;
  notes: string;
  /** Which sections are checked. */
  raw: boolean;
  behavior: boolean;
  analyzed: boolean;
  // Raw imaging
  indicator: string;
  species: string;
  brain_region: string;
  scope: string;
  fps: string;
  // Behavior
  task: string;
  annotation_tool: string;
  task_details: string;
  // Analyzed data
  analysis_tool: string;
  analysis_settings: string;
  /** '' not given. */
  deconvolved: '' | 'no' | 'yes';
  deconvolution_method: string;
  // Credit and consent
  credit_name: string;
  credit_lab: string;
  rights_attested: boolean;
  protocol_attested: boolean;
  contact_ok: boolean;
}

export const emptyForm = (): FormState => ({
  title: '',
  notes: '',
  raw: false,
  behavior: false,
  analyzed: false,
  indicator: '',
  species: '',
  brain_region: '',
  scope: '',
  fps: '',
  task: '',
  annotation_tool: '',
  task_details: '',
  analysis_tool: '',
  analysis_settings: '',
  deconvolved: '',
  deconvolution_method: '',
  credit_name: '',
  credit_lab: '',
  rights_attested: false,
  protocol_attested: false,
  contact_ok: false,
});

/** The checked sections, in order. */
export function checkedSections(f: FormState): Section[] {
  return SECTIONS.filter((s) => f[s]);
}

/**
 * The file kinds the form allows: those of the checked sections, plus `other`
 * (notes and protocols go with any share). Every kind while no section is
 * checked, so files can be picked first.
 */
export function allowedKinds(f: FormState): ShareKind[] {
  const sections = checkedSections(f);
  if (sections.length === 0) return [...SHARE_KINDS];
  const set = new Set<ShareKind>(['other', ...sections.flatMap((s) => SECTION_KINDS[s])]);
  return SHARE_KINDS.filter((k) => set.has(k));
}

const trimmed = (s: string): string | null => (s.trim() === '' ? null : s.trim());

/** The `meta` of the share: the fields of the checked sections, given ones only. */
export function metaOf(f: FormState): Record<string, unknown> {
  const meta: Record<string, unknown> = { data_types: checkedSections(f) };
  const put = (key: string, value: string) => {
    const v = trimmed(value);
    if (v) meta[key] = v;
  };
  if (f.raw) {
    put('indicator', f.indicator);
    put('species', f.species);
    put('brain_region', f.brain_region);
    put('scope', f.scope);
    if (f.fps.trim() !== '') meta.fps = Number(f.fps);
  }
  if (f.behavior) {
    put('task', f.task);
    put('annotation_tool', f.annotation_tool);
    put('task_details', f.task_details);
  }
  if (f.analyzed) {
    put('analysis_tool', f.analysis_tool);
    put('analysis_settings', f.analysis_settings);
    if (f.deconvolved !== '') meta.deconvolved = f.deconvolved === 'yes';
    if (f.deconvolved === 'yes') put('deconvolution_method', f.deconvolution_method);
  }
  return meta;
}

/** True once your name, your lab and both confirmations are given (the button needs them). */
export function consentReady(f: FormState): boolean {
  return (
    f.credit_name.trim() !== '' &&
    f.credit_lab.trim() !== '' &&
    f.rights_attested &&
    f.protocol_attested
  );
}

/** Why the form (apart from the files) cannot be sent yet. */
export function formMissing(f: FormState): string[] {
  const out: string[] = [];
  if (f.title.trim() === '') out.push('give the share a title');
  else if (f.title.trim().length > SHARE_TITLE_MAX) {
    out.push(`a title of at most ${SHARE_TITLE_MAX} characters`);
  }
  if (checkedSections(f).length === 0) out.push('say what you are sharing');
  if (f.raw && f.fps.trim() !== '' && !(Number(f.fps) > 0 && Number(f.fps) <= 1000)) {
    out.push('the frame rate must be a number between 0 and 1000');
  }
  if (f.notes.length > SHARE_NOTES_MAX) out.push(`notes of at most ${SHARE_NOTES_MAX} characters`);
  if (new TextEncoder().encode(JSON.stringify(metaOf(f))).length > SHARE_META_MAX_BYTES) {
    out.push('shorter task details or settings (attach a file instead)');
  }
  if (f.credit_name.trim() === '') out.push('your name');
  else if (f.credit_name.trim().length > SHARE_CREDIT_NAME_MAX) {
    out.push(`a name of at most ${SHARE_CREDIT_NAME_MAX} characters`);
  }
  if (f.credit_lab.trim() === '') out.push('your lab');
  else if (f.credit_lab.trim().length > SHARE_CREDIT_LAB_MAX) {
    out.push(`a lab name of at most ${SHARE_CREDIT_LAB_MAX} characters`);
  }
  if (!f.rights_attested) out.push('confirm that you are authorized to share the data');
  if (!f.protocol_attested) out.push('confirm the animal protocol');
  return out;
}

/** The share to create (files and kinds come from the staged files). */
export function draftOf(f: FormState, labId: string | null): ShareDraft {
  return {
    lab_id: labId,
    app: 'general',
    title: f.title.trim(),
    notes: trimmed(f.notes),
    meta: metaOf(f),
    // The use disclaimer above the button covers developing and testing the tools.
    benchmark_ok: true,
    rights_attested: f.rights_attested,
    protocol_attested: f.protocol_attested,
    credit_name: f.credit_name.trim(),
    credit_lab: f.credit_lab.trim(),
    contact_ok: f.contact_ok,
  };
}

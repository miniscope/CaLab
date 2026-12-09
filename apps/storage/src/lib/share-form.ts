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
  SHARE_TERMS_VERSION,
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
    detail:
      'straight from the scope, e.g. Miniscope AVI/TIFF + timestamps; several sessions of the same animal are especially useful',
  },
  {
    title: 'Behavior extracted from video',
    detail:
      'position, speed, head direction, pose keypoints, behavior labels or syllables, trial events; plus the task details',
  },
  {
    title: 'Analyzed data',
    detail: 'with the tool and settings used; hand-curated cells are especially welcome',
  },
  {
    title: 'Electrophysiology recorded together with imaging',
    detail: 'ground truth for spike inference; rare and very valuable',
  },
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

/** What was extracted from the behavior video (multiple choice), in this order. */
export const BEHAVIOR_MEASURES = [
  'position',
  'speed',
  'head direction',
  'pose keypoints',
  'behavior labels',
  'behavioral syllables',
  'trial events',
  'video only',
] as const;
export type BehaviorMeasure = (typeof BEHAVIOR_MEASURES)[number];

/** How each measure is explained next to its checkbox. */
export const BEHAVIOR_MEASURE_HINT: Record<BehaviorMeasure, string> = {
  position: 'x, y tracking of the animal',
  speed: 'locomotion, running wheel',
  'head direction': 'head orientation or angle',
  'pose keypoints': 'body parts, e.g. DeepLabCut or SLEAP',
  'behavior labels': 'scored bouts, e.g. freezing, grooming, rearing',
  'behavioral syllables': 'unsupervised motifs, e.g. MoSeq',
  'trial events': 'cues, rewards, licks, shocks',
  'video only': 'the behavior video, nothing extracted yet',
};

export const ANNOTATION_TOOL_OPTIONS = [
  'DeepLabCut',
  'SLEAP',
  'Keypoint-MoSeq',
  'BORIS',
  'EthoVision',
  'ezTrack',
  'Bonsai',
  'manual scoring',
  'custom script',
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

/** A yes / no question; '' not given. */
export type YesNo = '' | 'no' | 'yes';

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
  pixel_size_um: string;
  depth_um: string;
  preparation: string;
  expression: string;
  led_power: string;
  gain: string;
  animal_id: string;
  session_label: string;
  /** Electrophysiology recorded at the same time; '' not given. */
  ephys: YesNo;
  // Behavior
  /** What was extracted from the video. */
  measures: BehaviorMeasure[];
  task: string;
  annotation_tool: string;
  task_details: string;
  /** Timestamps of the scope and the behavior camera included; '' not given. */
  synced: YesNo;
  // Analyzed data
  analysis_tool: string;
  analysis_settings: string;
  /** '' not given. */
  deconvolved: YesNo;
  deconvolution_method: string;
  /** Cells curated by hand; '' not given. */
  curated: YesNo;
  // Credit and consent
  credit_name: string;
  credit_lab: string;
  terms_accepted: boolean;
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
  pixel_size_um: '',
  depth_um: '',
  preparation: '',
  expression: '',
  led_power: '',
  gain: '',
  animal_id: '',
  session_label: '',
  ephys: '',
  measures: [],
  task: '',
  annotation_tool: '',
  task_details: '',
  synced: '',
  analysis_tool: '',
  analysis_settings: '',
  deconvolved: '',
  curated: '',
  deconvolution_method: '',
  credit_name: '',
  credit_lab: '',
  terms_accepted: false,
  rights_attested: false,
  protocol_attested: false,
  // Optional, on by default: the team can ask about the data.
  contact_ok: true,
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
  const yesNo = (key: string, value: YesNo) => {
    if (value !== '') meta[key] = value === 'yes';
  };
  const num = (key: string, value: string) => {
    if (value.trim() !== '') meta[key] = Number(value);
  };
  if (f.raw) {
    put('indicator', f.indicator);
    put('species', f.species);
    put('brain_region', f.brain_region);
    put('scope', f.scope);
    num('fps', f.fps);
    num('pixel_size_um', f.pixel_size_um);
    num('depth_um', f.depth_um);
    put('preparation', f.preparation);
    put('expression', f.expression);
    put('led_power', f.led_power);
    put('gain', f.gain);
    put('animal_id', f.animal_id);
    put('session_label', f.session_label);
    yesNo('ephys_simultaneous', f.ephys);
  }
  if (f.behavior) {
    // In BEHAVIOR_MEASURES order, whatever order they were checked in.
    const measures = BEHAVIOR_MEASURES.filter((m) => f.measures.includes(m));
    if (measures.length > 0) meta.behavior_measures = measures;
    put('task', f.task);
    put('annotation_tool', f.annotation_tool);
    put('task_details', f.task_details);
    yesNo('timestamps_synced', f.synced);
  }
  if (f.analyzed) {
    put('analysis_tool', f.analysis_tool);
    put('analysis_settings', f.analysis_settings);
    if (f.deconvolved !== '') meta.deconvolved = f.deconvolved === 'yes';
    if (f.deconvolved === 'yes') put('deconvolution_method', f.deconvolution_method);
    yesNo('curated', f.curated);
  }
  return meta;
}

/** Optional numbers of Raw imaging: their range, for "Still needed". */
const inRange = (value: string, min: number, max: number, minOpen = false): boolean => {
  if (value.trim() === '') return true;
  const n = Number(value);
  return Number.isFinite(n) && (minOpen ? n > min : n >= min) && n <= max;
};

/**
 * What Raw imaging still needs: frame rate, indicator, species, brain region
 * and scope are required (the same set as cala's in-app share); pixel size and
 * depth, when given, must be plausible numbers.
 */
export function rawMissing(f: FormState): string[] {
  const out: string[] = [];
  if (f.fps.trim() === '') out.push('the frame rate');
  else if (!inRange(f.fps, 0, 1000, true)) {
    out.push('a frame rate above 0 and at most 1000 Hz');
  }
  if (f.indicator.trim() === '') out.push('the indicator');
  if (f.species.trim() === '') out.push('the species');
  if (f.brain_region.trim() === '') out.push('the brain region');
  if (f.scope.trim() === '') out.push('the scope');
  if (!inRange(f.pixel_size_um, 0, 100, true)) out.push('a pixel size above 0 and at most 100 µm');
  if (!inRange(f.depth_um, 0, 10000)) out.push('a depth of 0 to 10000 µm');
  return out;
}

/** True once your name, your lab, the terms and both confirmations are given (the button needs them). */
export function consentReady(f: FormState): boolean {
  return (
    f.credit_name.trim() !== '' &&
    f.credit_lab.trim() !== '' &&
    f.terms_accepted &&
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
  if (f.raw) out.push(...rawMissing(f));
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
  if (!f.terms_accepted) out.push('agree to the sharing terms');
  if (!f.rights_attested) out.push('confirm that you are authorized to share the data');
  if (!f.protocol_attested) out.push('confirm the animal protocol and that there is no human data');
  return out;
}

/** The share to create (files and kinds come from the staged files). */
export function draftOf(f: FormState): ShareDraft {
  return {
    app: 'general',
    title: f.title.trim(),
    notes: trimmed(f.notes),
    meta: metaOf(f),
    // The use disclaimer above the button covers developing and testing the tools.
    benchmark_ok: true,
    terms_accepted: f.terms_accepted,
    rights_attested: f.rights_attested,
    protocol_attested: f.protocol_attested,
    credit_name: f.credit_name.trim(),
    credit_lab: f.credit_lab.trim(),
    contact_ok: f.contact_ok,
    // The terms the agree checkbox accepts (the server refuses any other).
    terms_version: SHARE_TERMS_VERSION,
  };
}

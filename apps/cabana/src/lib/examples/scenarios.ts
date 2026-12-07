/**
 * The built-in example projects: one generator (`example-project.ts`) with the options of each
 * scenario. Every scenario is a 10 min, two-session animal with the tuned cells of the rich
 * example (place, tone and center-zone cells); each plants one problem that CaBaNA shows.
 */
import { FPS, HEAVY_TRACKING, type ExampleOptions } from './example-project.ts';

/** Length of every example session, s: the default `inference.short_session_s`, so no warning. */
export const EXAMPLE_SECONDS = 600;
/** Frames of every example session. */
export const EXAMPLE_FRAMES = EXAMPLE_SECONDS * FPS;

/** Camera clock of the drift example: 0.35 s ahead, running 0.04 % slow. */
export const DRIFT_CLOCK = { offset_s: 0.35, scale: 1.0004 };
/** The tone marker of the late-marker example, s on the neural clock: 15 s after the end. */
export const LATE_TONE_S = EXAMPLE_SECONDS + 15;

/** Ids of the built-in examples. */
export type ExampleId = 'tuned' | 'tracking' | 'drift' | 'late-marker' | 'no-position';

/** A built-in example: what the menu says and how the generator makes it. */
export interface ExampleScenario {
  id: ExampleId;
  /** Menu title. */
  title: string;
  /** One line: what is planted and where CaBaNA shows it. */
  planted: string;
  /** The animal folder's name. */
  folder: string;
  options: ExampleOptions;
}

const base: ExampleOptions = { frames: EXAMPLE_FRAMES, rich: true };

/** The built-in examples, in menu order; the first is the default. */
export const EXAMPLE_SCENARIOS: readonly ExampleScenario[] = [
  {
    id: 'tuned',
    title: 'Tuned open field',
    planted:
      'Place, tone and center-zone cells, and a few tracking faults: every analysis finds something.',
    folder: 'example-tuned',
    options: base,
  },
  {
    id: 'tracking',
    title: 'Poor tracking',
    planted:
      'A 70 s tracker dropout, lost frames every few seconds and ten position jumps: Position QC flags them.',
    folder: 'example-tracking',
    options: { ...base, tracking: HEAVY_TRACKING },
  },
  {
    id: 'drift',
    title: 'Camera clock drift',
    planted: `The behavior camera runs ${DRIFT_CLOCK.offset_s} s ahead and 0.04 % slow; the project's clock setting maps it back.`,
    folder: 'example-drift',
    options: { ...base, tracking: null, cameraClock: DRIFT_CLOCK },
  },
  {
    id: 'late-marker',
    title: 'Tone after the session',
    planted: 'One tone marker 15 s after the recording ends: the PETH time markers table drops it.',
    folder: 'example-late-marker',
    options: { ...base, tracking: null, extraTones: [LATE_TONE_S] },
  },
  {
    id: 'no-position',
    title: 'No position',
    planted: 'Epochs and time markers only, no tracking: Place cells says why it cannot run.',
    folder: 'example-no-position',
    options: { ...base, tracking: null, position: false },
  },
];

/** The scenario of `id`. */
export function exampleScenario(id: ExampleId): ExampleScenario {
  const s = EXAMPLE_SCENARIOS.find((x) => x.id === id);
  if (!s) throw new Error(`No example "${id}".`);
  return s;
}

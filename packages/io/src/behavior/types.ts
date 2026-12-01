/**
 * What the behaviour parsers return: plain tables in the units of the file (seconds, not
 * milliseconds; a lost sample is `null`, never a sentinel). Normalising them into one
 * `calab-behavior` artifact is `@calab/project`'s `buildBehavior`.
 */

/** The readers, by the `format` string registered on a session file. */
export const BEHAVIOR_FORMATS = [
  'miniscope-timestamps',
  'miniscope-head-orientation',
  'position-csv',
  'epochs-csv',
  'markers-csv',
  'frame-labels-csv',
] as const;

/** One of {@link BEHAVIOR_FORMATS}. */
export type BehaviorFormat = (typeof BEHAVIOR_FORMATS)[number];

/** The session-file role of each reader's files (`packages/project/README.md`). */
export const BEHAVIOR_ROLES = {
  'miniscope-timestamps': 'behavior-timestamps',
  'miniscope-head-orientation': 'behavior-head-orientation',
  'position-csv': 'behavior-position',
  'epochs-csv': 'behavior-epochs',
  'markers-csv': 'behavior-markers',
  'frame-labels-csv': 'behavior-frame-labels',
} as const satisfies Record<BehaviorFormat, string>;

/** Frame numbers and times of one camera (or of the miniscope). */
export interface FrameTimes {
  /** The frame number of each row, as the DAQ counted them. */
  frames: number[];
  /** Seconds on the recording device's own clock; may start below zero. */
  t_s: number[];
}

/** Head orientation as a unit quaternion per sample, on the miniscope clock. */
export interface HeadOrientationTable {
  t_s: number[];
  qw: number[];
  qx: number[];
  qy: number[];
  qz: number[];
}

/** Tracked position: where the animal was in each camera frame. */
export interface PositionTable {
  /** The camera frame of each row; null when the file has times instead. */
  frames: number[] | null;
  /** The time of each row in seconds; null when the file has frames instead. */
  t_s: number[] | null;
  /** `null` is a lost sample. */
  x: (number | null)[];
  y: (number | null)[];
  /** Rows the tracker lost (the lab's `-1, -1` marker, or blank). */
  n_lost: number;
}

/** One row of an epochs file: a labelled stretch of time. */
export interface Epoch {
  label: string;
  start_s: number;
  stop_s: number;
}

/** One row of a markers file: a labelled instant. */
export interface Marker {
  label: string;
  time_s: number;
}

/** How the values of a frame-label column are read. */
export type FrameLabelKind = 'binary' | 'categorical' | 'signal';

/** One column of a frame-labels file. */
export interface FrameLabelColumn {
  name: string;
  kind: FrameLabelKind;
  /** One value per row: 0 or 1 (binary), text (categorical) or a number (signal); `null` is blank. */
  values: (number | string | null)[];
}

/** Labels per camera frame; frames the file lacks are unscored, not labelled 0. */
export interface FrameLabelsTable {
  frames: number[];
  columns: FrameLabelColumn[];
}

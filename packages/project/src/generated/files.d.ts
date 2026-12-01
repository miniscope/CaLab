// Generated from packages/project/src/schema/*.schema.json by `npm run gen:types -w packages/project`.
// Do not edit: change the schema and regenerate.

/**
 * `calab-project.json`: the intent of a CaLab project (one animal). Authoritative and hand-editable: identity, per-app default params, per-stream overrides, the plan, hand-set current results and the cell-match files.
 */
export interface ProjectFile {
  format: 'calab-project';
  /**
   * Envelope version.
   */
  version: 2;
  project: ProjectIdentity;
  /**
   * Every session of the animal, in start-time order.
   */
  sessions: ProjectSession[];
  /**
   * Per app: the project's default params (a partial params object of that app's schema).
   */
  defaults: Record<string, AppDefaults>;
  plan: Plan;
  /**
   * Results picked by hand as current, at most one per app and target. A target with no pick takes the app's newest result.
   */
  current: CurrentPick[];
  /**
   * Cell-match files under `identity/` (`calab-cell-match`), by path relative to the project folder.
   */
  identity: string[];
}

export interface ProjectIdentity {
  /**
   * Random, made once (`p-` and 8 hex digits).
   */
  id: string;
  /**
   * For people: the animal folder's name by default.
   */
  name: string;
  subject: Subject;
  /**
   * ISO time.
   */
  created: string;
  /**
   * ISO time.
   */
  updated: string;
}

export interface Subject {
  id: string | null;
  species: string | null;
  notes: string;
}

export interface ProjectSession {
  /**
   * The recording folder below the data root, e.g. `2026_11_10/09_00_00`; `.` for the root.
   */
  id: string;
  /**
   * `recordingStartTime`, ISO.
   */
  start: string | null;
  /**
   * Typed by the user.
   */
  label: string | null;
  streams: ProjectStream[];
  /**
   * Files registered on the session that are not a stream's video: behaviour tracking, events, a lab's own timestamps.
   */
  files: SessionFile[];
}

export interface ProjectStream {
  /**
   * The device folder below the session folder; `.` when the session folder holds the videos.
   */
  id: string;
  /**
   * miniscope: a Miniscope's video; behavior-camera: a behaviour camera's video; live: a live stream (no files).
   */
  role: 'miniscope' | 'behavior-camera' | 'live';
  frames: number | null;
  /**
   * Stream refs it had before a renamed folder was matched to it.
   */
  previous_ids: string[];
  /**
   * Per app: partial params for runs of this stream alone.
   */
  overrides?: Record<string, Record<string, unknown>>;
}

export interface AppDefaults {
  params_version: number;
  params: Record<string, unknown>;
}

export interface Plan {
  /**
   * Set when the plan is first started.
   */
  id: string | null;
  steps: PlanStep[];
}

export interface PlanStep {
  /**
   * Unique within the plan (`a`, `b`, ...).
   */
  id: string;
  app: string;
  /**
   * One of the step kinds its app registers (`registerApp`): cala `separate`, `joint`, `apply`; CaDecon `session`; CaBaNA `session`, `across-sessions`; behaviour `import`.
   */
  kind: string;
  /**
   * Stream refs, in run order.
   */
  streams: string[];
  /**
   * Partial params of the app's schema for this step.
   */
  params?: Record<string, unknown>;
  /**
   * What the step's run will link to: a run id, or an earlier step of this plan.
   */
  links?: StepLink[];
  /**
   * A finished step leaves the plan; its run file keeps a copy of the step.
   */
  status: 'pending' | 'running' | 'stopped';
  /**
   * Runs started for this step (a stopped step keeps its stopped run).
   */
  runs: string[];
}

export interface StepLink {
  /**
   * seed: cells to start from; library: a library applied as it is; traces: a cala run's traces; config: settings taken from a run; activity: a CaDecon run's activity; footprints: a cala run's footprints; behavior: a behaviour import's artifact; results: an analysis run's results (a cohort run reading a project's).
   */
  role:
    'seed' | 'library' | 'traces' | 'config' | 'activity' | 'footprints' | 'behavior' | 'results';
  run?: string;
  step?: string;
  stream?: string | null;
  [key: string]: unknown;
}

export interface SessionFile {
  /**
   * Relative to the data root (the animal folder).
   */
  path: string;
  /**
   * What it holds, `behavior-` and a kind: `behavior-position`, `behavior-events`, `behavior-states`, `behavior-timestamps`, ...
   */
  role: string;
  /**
   * The reader that reads it (`deeplabcut-csv`, `boris-csv`, `miniscope-head-orientation`, ...); null when not known yet.
   */
  format: string | null;
  bytes: number | null;
  /**
   * Hex digest of the file when it was registered; null when not computed.
   */
  sha256: string | null;
  /**
   * The stream ref it was made from (a behaviour camera's tracking), or null.
   */
  stream: string | null;
  /**
   * ISO time.
   */
  added: string;
}

export interface CurrentPick {
  app: string;
  /**
   * What the result covers: one stream (`stream`), one session or several (`sessions`), or the whole project.
   */
  scope: 'stream' | 'session' | 'sessions' | 'project';
  /**
   * The stream ref of a `stream` result; null otherwise.
   */
  stream: string | null;
  /**
   * The session ids of a `session` or `sessions` result; empty otherwise.
   */
  sessions: string[];
  /**
   * The run whose result is current.
   */
  run: string;
}

/**
 * `calab-run.json`: the truth of one run of one app (one config). Written before the run starts and at each change; never edited by hand. `run`, `inputs`, `links`, `config`, `stages` and `results` are app-neutral; `derived`, `frame` and `record` belong to the app, as do any keys an app adds to an input, link, stage or result.
 */
export interface RunFile {
  format: 'calab-run';
  /**
   * Envelope version.
   */
  version: 2;
  run: RunHeader;
  inputs: RunInput[];
  links: RunLink[];
  config: RunConfig;
  /**
   * JSON pointer -> what the data set for that param during the run (app-specific).
   */
  derived: Record<string, unknown>;
  /**
   * The frame the results are stored in (app-specific; cala: sensor size and crop).
   */
  frame?: Record<string, unknown> | null;
  stages: RunStage[];
  results: RunResult[];
  /**
   * How the run was made beyond its config: machine, flags, speed, work (app-specific).
   */
  record: Record<string, unknown>;
}

export interface RunHeader {
  /**
   * `<local time>_<app>`, e.g. `2026-11-28_09-14-03_cala`; the run folder's name.
   */
  id: string;
  app: string;
  app_version: string;
  engine_version: string | null;
  git_commit: string | null;
  /**
   * The project's id; null outside a project.
   */
  project: string | null;
  /**
   * The plan step the run was made for.
   */
  plan: RunPlanRef | null;
  status: 'planned' | 'running' | 'finished' | 'stopped';
  /**
   * Why the run stopped.
   */
  stopped: string | null;
  /**
   * ISO time.
   */
  created: string;
  /**
   * ISO time.
   */
  updated: string;
}

export interface RunPlanRef {
  id: string;
  step: string;
  /**
   * The step's kind (one its app registers).
   */
  kind: string;
}

/**
 * What the run read that is not another run (those are `links`): a stream's video, or a file registered on a session.
 */
export interface RunInput {
  /**
   * `video`, `live`, or `behavior-` and a kind for a session file.
   */
  role: string;
  /**
   * Stream ref, relative to the data root; null for a session file.
   */
  stream: string | null;
  /**
   * A session file: its path relative to the data root.
   */
  path?: string;
  bytes?: number | null;
  sha256?: string | null;
  recording_start?: string | null;
  frames?: number | null;
  files?: number | null;
  width?: number | null;
  height?: number | null;
  bit_depth?: number | null;
  fps?: RunFps | null;
  /**
   * A video: its first frame on the run's frame axis.
   */
  start_frame?: number;
  [key: string]: unknown;
}

export interface RunFps {
  /**
   * Unit: Hz.
   */
  value: number | null;
  /**
   * `timestamps`, `metadata`, `none`, `live`.
   */
  source: string;
}

/**
 * A typed edge to something an earlier run made. Apps may add fields (`select`, `alignment`, ...).
 */
export interface RunLink {
  /**
   * seed: cells to start from; library: a library applied as it is; traces: a cala run's traces; config: settings taken from a run; activity: a CaDecon run's activity; footprints: a cala run's footprints; behavior: a behaviour import's artifact; results: an analysis run's results (a cohort run reading a project's).
   */
  role:
    'seed' | 'library' | 'traces' | 'config' | 'activity' | 'footprints' | 'behavior' | 'results';
  run: string;
  /**
   * The stream of the target's result, when it is a stream result.
   */
  stream: string | null;
  artifact?: string;
  id_space?: string;
  source_fingerprint?: string | null;
  /**
   * The sessions of the target's result, when it is a session or sessions result.
   */
  sessions?: string[];
  /**
   * The target run's project id, when it is not this run's project (a cohort run).
   */
  project?: string;
  [key: string]: unknown;
}

export interface RunConfig {
  /**
   * The app's params schema, e.g. `cala-params`.
   */
  schema: string;
  params_version: number;
  /**
   * Every value any layer set (partial params), including values equal to their default.
   */
  requested: Record<string, unknown>;
  /**
   * JSON pointer -> the layer that set it (`default`, `project`, `step`, `stream`, `preset:<id>`, `detected:<id>` (the microscope the recording names), `file:<name>`, `ui`, `url`).
   */
  sources: Record<string, string>;
  /**
   * JSON pointers of requested keys that are not params of the schema.
   */
  ignored: string[];
  /**
   * The complete params the run was built with.
   */
  resolved: Record<string, unknown>;
  /**
   * Hash of the result-affecting part of `resolved`.
   */
  fingerprint: string | null;
}

export interface RunStage {
  stage: string;
  outcome: string;
  started_at?: string | null;
  ended_at?: string | null;
  [key: string]: unknown;
}

export interface RunResult {
  /**
   * What the result covers: one stream (`stream`), one session or several (`sessions`), or the whole project.
   */
  scope: 'stream' | 'session' | 'sessions' | 'project';
  /**
   * The stream ref of a `stream` result; null otherwise.
   */
  stream: string | null;
  /**
   * The session ids of a `session` or `sessions` result; empty otherwise.
   */
  sessions: string[];
  status: 'pending' | 'written' | 'skipped' | 'failed';
  /**
   * Why it was skipped or failed.
   */
  note?: string;
  /**
   * The artifact kind (one its app registers, e.g. `cala-export`).
   */
  artifact: string;
  /**
   * The artifact, relative to the run folder; null until written.
   */
  path: string | null;
  /**
   * Where the result's cell ids come from: `<app>:<run id>` of the run that made them; null for a result without cells.
   */
  id_space: string | null;
  cells?: number | null;
  /**
   * cala: the library version the result was written with.
   */
  library_version?: number | null;
  /**
   * [start, end) on the run's frame axis.
   */
  frame_range?: number[] | null;
  /**
   * cala, Joint, streams 2..: the health flag of the boundary the stream starts with.
   */
  boundary?: Record<string, unknown> | null;
  /**
   * When it was written, ISO.
   */
  created?: string | null;
  [key: string]: unknown;
}

/**
 * `calab-index.json`: a cache of the run files and the stream scan. Safe to delete: it is rebuilt from `runs/*\/calab-run.json`.
 */
export interface IndexFile {
  format: 'calab-index';
  /**
   * Envelope version.
   */
  version: 2;
  /**
   * ISO time.
   */
  built: string;
  streams: IndexStream[];
  runs: IndexRun[];
  results: IndexResult[];
}

export interface IndexStream {
  ref: string;
  role: string;
  start: string | null;
  frames: number | null;
  fps: number | null;
  width: number | null;
  height: number | null;
  bit_depth: number | null;
  /**
   * Its folder is gone and no renamed folder matched it.
   */
  missing: boolean;
  previous_refs: string[];
}

export interface IndexRun {
  id: string;
  app: string;
  /**
   * The plan step's kind; null for a run made outside a plan.
   */
  kind: string | null;
  status: 'planned' | 'running' | 'finished' | 'stopped';
  /**
   * Relative to the project folder.
   */
  folder: string;
  plan: {
    id: string;
    step: string;
  } | null;
  fingerprint: string | null;
  created: string;
  updated: string;
  stopped: string | null;
  links: {
    role: string;
    run: string;
    stream: string | null;
    sessions?: string[];
    project?: string;
  }[];
  /**
   * The run's inputs with what became of each.
   */
  streams: IndexRunStream[];
  /**
   * The run's stage log, as its run file has it.
   */
  stages: Record<string, unknown>[];
}

export interface IndexRunStream {
  stream: string;
  status: 'pending' | 'written' | 'skipped' | 'failed';
  note?: string;
  boundary?: Record<string, unknown> | null;
}

export interface IndexResult {
  run: string;
  /**
   * The app of the run that wrote it.
   */
  app: string;
  scope: 'stream' | 'session' | 'sessions' | 'project';
  stream: string | null;
  sessions: string[];
  artifact: string;
  /**
   * The artifact, relative to the project folder.
   */
  path: string;
  id_space: string | null;
  cells: number | null;
  library_version: number | null;
  created: string;
}

/**
 * A config file (`calab-config`): the partial params of one app a user asked for, without session ids, so one file moves between recordings and animals. Read leniently (`config-file.ts`: a run file or a bare params object also reads as a config); written checked against this schema.
 */
export interface ConfigFile {
  format: 'calab-config';
  /**
   * Envelope version.
   */
  version: 2;
  /**
   * The app whose params these are (`cala`, `cadecon`, ...).
   */
  app: string;
  /**
   * The app's params layout version.
   */
  params_version: number;
  note?: string;
  /**
   * Partial params of the app's schema (unknown keys kept as they were loaded).
   */
  params: Record<string, unknown>;
  /**
   * JSON pointer -> where the value came from when it was saved (`ui`, `file:<name>`, `preset:<id>`, ...).
   */
  sources: Record<string, string>;
}

/**
 * A cell-match file (`identity/m-NNNN.json`): pairs of cell ids that name the same cell in two id spaces. Listed in the project file's `identity`.
 */
export interface CellMatchFile {
  format: 'calab-cell-match';
  /**
   * Envelope version.
   */
  version: 2;
  /**
   * `m-NNNN`, the file's name without `.json`.
   */
  id: string;
  /**
   * seed: the lineage of a seeded run; registration: matched by footprint registration.
   */
  method: 'seed' | 'registration';
  /**
   * The run that made the match.
   */
  made_by: string;
  /**
   * The first id space (`<app>:<run id>`).
   */
  a: string;
  /**
   * The second id space.
   */
  b: string;
  /**
   * `[id in a, id in b]`, one per matched cell.
   */
  pairs: number[][];
  /**
   * One score per pair, or null when the method has none.
   */
  scores: number[] | null;
}

/**
 * `calab-cohort.json`: a cohort, the level above the animal. It lists animal projects by folder and labels each with its groups; the projects are not changed by being listed. Its own runs (statistics across animals) go in `runs/` beside it.
 */
export interface CohortFile {
  format: 'calab-cohort';
  /**
   * Envelope version.
   */
  version: 2;
  cohort: CohortIdentity;
  /**
   * The grouping factors, each with its levels (`genotype`: `WT`, `KO`).
   */
  factors: CohortFactor[];
  /**
   * The animals, in the order the user listed them.
   */
  projects: CohortProject[];
}

export interface CohortIdentity {
  /**
   * Random, made once (`c-` and 8 hex digits).
   */
  id: string;
  name: string;
  notes: string;
  /**
   * ISO time.
   */
  created: string;
  /**
   * ISO time.
   */
  updated: string;
}

export interface CohortFactor {
  /**
   * The factor's name, a key of each project's `groups`.
   */
  id: string;
  levels: string[];
}

export interface CohortProject {
  /**
   * The animal's project folder (the one holding `calab-project.json`), relative to the cohort file's folder and below it.
   */
  path: string;
  /**
   * The project's id as last read: a folder whose project has another id was replaced or moved. Null until first read.
   */
  project: string | null;
  /**
   * For people; the project's name when null.
   */
  label?: string | null;
  /**
   * Factor id -> level.
   */
  groups: Record<string, string>;
}

/**
 * `calab-behavior`: one session's behaviour, normalised from the files it was imported from (Miniscope DAQ files, tracking, scored epochs, markers, per-frame labels). Every series carries the clock its times are on (`camera`: the behaviour camera's own clock, `neural`: the miniscope's); aligning them to the neural frames is preprocessing, not part of the artifact. Times are seconds, positions are in the units named by `position.units`, and a lost position sample is `null`. Arrays of one series have equal length (checked by `behaviorProblems`).
 */
export interface BehaviorFile {
  format: 'calab-behavior';
  /**
   * Artifact version.
   */
  version: 1;
  /**
   * ISO time.
   */
  created: string;
  /**
   * The session id this behaviour belongs to.
   */
  session: string;
  /**
   * The behaviour camera's stream ref (`<session id>/<stream id>`) when the tracking was made from a registered camera, or null.
   */
  stream: string | null;
  /**
   * The files this artifact was made from, as they are registered on the session.
   */
  sources: BehaviorSource[];
  /**
   * The behaviour camera's frame times, or null when none were given.
   */
  camera: BehaviorFrameTimes | null;
  /**
   * Tracked position, or null.
   */
  position: BehaviorPosition | null;
  /**
   * The miniscope IMU's head orientation, or null.
   */
  head_orientation: BehaviorHeadOrientation | null;
  /**
   * Labelled stretches of time, one set per file (zones, investigation, freezing, ...).
   */
  epochs: BehaviorEpochSet[];
  /**
   * Labelled instants, one set per file (tones, TTLs, ...).
   */
  markers: BehaviorMarkerSet[];
  /**
   * Labels per behaviour-camera frame, or null.
   */
  frame_labels: BehaviorFrameLabels | null;
}

/**
 * The clock a series' times are on: the behaviour `camera`'s or the miniscope's (`neural`).
 */
export type BehaviorClock = 'camera' | 'neural';

export interface BehaviorSource {
  /**
   * Relative to the data root, as in the session's file list.
   */
  path: string;
  /**
   * The session-file role (`behavior-position`, ...).
   */
  role: string;
  /**
   * The reader (`position-csv`, ...).
   */
  format: string;
  bytes: number | null;
  sha256: string | null;
}

export interface BehaviorFrameTimes {
  /**
   * The frame number of each row, as the DAQ counted them.
   */
  frames: number[];
  /**
   * Seconds on the camera's clock; strictly increasing; may start below zero.
   */
  t_s: number[];
}

export interface BehaviorPosition {
  /**
   * The units of `x` and `y`: image pixels or centimetres. Pixels become centimetres through the arena scale, which is set at preprocessing.
   */
  units: 'px' | 'cm';
  clock: BehaviorClock;
  /**
   * The camera frame of each row, when the file had frame numbers.
   */
  frames: number[] | null;
  /**
   * The time of each row in seconds; strictly increasing.
   */
  t_s: number[];
  /**
   * `null` is a lost sample.
   */
  x: (number | null)[];
  /**
   * `null` exactly where `x` is.
   */
  y: (number | null)[];
}

export interface BehaviorHeadOrientation {
  clock: BehaviorClock;
  /**
   * Seconds; strictly increasing.
   */
  t_s: number[];
  qw: number[];
  qx: number[];
  qy: number[];
  qz: number[];
}

export interface BehaviorEpoch {
  label: string;
  start_s: number;
  /**
   * At or after `start_s`.
   */
  stop_s: number;
}

export interface BehaviorEpochSet {
  /**
   * The set's name (the file's name without its extension unless the importer was told another).
   */
  name: string;
  clock: BehaviorClock;
  /**
   * True when at most one label holds at a time (zones), false when labels may overlap, null when not said.
   */
  exclusive: boolean | null;
  /**
   * The file's path, when the set came from one.
   */
  source: string | null;
  /**
   * In the file's order. Overlapping, very short and out-of-session epochs are kept.
   */
  bouts: BehaviorEpoch[];
}

export interface BehaviorMarker {
  label: string;
  time_s: number;
}

export interface BehaviorMarkerSet {
  name: string;
  clock: BehaviorClock;
  source: string | null;
  /**
   * In the file's order.
   */
  events: BehaviorMarker[];
}

export interface BehaviorFrameLabelColumn {
  name: string;
  /**
   * How the values read: 0 or 1, text, or a number.
   */
  kind: 'binary' | 'categorical' | 'signal';
  /**
   * One per row of `frames`; `null` is missing, never 0 or an empty label.
   */
  values: (number | string | null)[];
}

export interface BehaviorFrameLabels {
  /**
   * The camera frames the file scored, strictly increasing. A frame not listed is unscored.
   */
  frames: number[];
  columns: BehaviorFrameLabelColumn[];
}

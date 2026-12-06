// Generated from crates/cala/schema/cala-params.schema.json by `npm run gen:params`.
// Do not edit: change the Rust structs in crates/cala/src/params and regenerate.

/** The params layout version this file describes. */
export type CalaParamsVersion = 6;

/**
 * All run parameters of cala.
 */
export interface CalaParams {
  /**
   * The microscope's optics: they turn sizes at the sample into pixels.
   */
  optics: Optics;
  /**
   * Spatial scales: the footprint diameter, which sets the detection scales, and the background and smoothing lengths, which do not follow it.
   */
  scales: Scales;
  /**
   * The recording's frame rate.
   */
  time: Time;
  /**
   * Which part of the frame is processed.
   */
  input: Input;
  /**
   * Footprints a run starts from.
   */
  seed: Seed;
  /**
   * Which stages run.
   */
  stages: Stages;
  /**
   * Calibration, flicker, line and background corrections of each frame.
   */
  preprocess: Preprocess;
  /**
   * Motion correction.
   */
  motion: Motion;
  /**
   * The sensor flat field estimated from the recording's own motion.
   */
  flat_field: FlatField;
  /**
   * Cell discovery (the slow loop).
   */
  discover: Discover;
  /**
   * Re-reading past frames for the slow loop during Discover.
   */
  lookback: Lookback;
  /**
   * Background settle and Final settle.
   */
  settle: Settle;
  /**
   * The per-frame trace solve.
   */
  trace: Trace;
  /**
   * Online quality control of the cells.
   */
  qc: Qc;
  /**
   * Windowed low-rank factors of the preprocessed frames.
   */
  factors: Factors;
  /**
   * What is written to the export.
   */
  export: Export;
  /**
   * How much compute the run uses, and whether its results may depend on it.
   */
  compute: Compute;
}

/**
 * The microscope's optics. The size of one frame pixel at the sample is `sensor_pixel_um × binning ÷ magnification`. Without the sensor pixel size and the magnification, the microscope named by `x-assumed-preset` (Miniscope V4) is assumed, at binning 1.
 */
export interface Optics {
  /**
   * Side of one sensor pixel. `null`: not known.
   * Unit: um.
   */
  sensor_pixel_um: number | null;
  /**
   * Magnification from the sample to the sensor. `null`: not known.
   * Unit: ratio.
   */
  magnification: number | null;
  /**
   * Sensor pixels per frame pixel along each side. `null`: the sensor width over the frame width when the sensor width is known and that ratio is within 3 % of a whole number of at least 2 (a binned frame), else 1 (a full or cropped frame: a crop can be any width).
   * Unit: count.
   */
  binning: number | null;
  /**
   * Width of the full sensor. `null`: not known.
   * Unit: px.
   */
  sensor_width_px: number | null;
}

/**
 * Spatial scales. The detection scales of the engine (detection blur, seed disk, same-spot radius, zone guard) follow the footprint diameter: the cell body diameter × the footprint spread, in pixels. The lengths that set a footprint's zero level and shape (the flattener σ, the background ring, the footprint smoothing, the point-spread σ) are lengths at the sample of their own, resolved through the same optics.
 */
export interface Scales {
  /**
   * The diameter of the cells' bodies at the sample: what you would measure under a microscope. With the optics known, the footprint diameter in pixels is this × `footprint_spread` ÷ µm per pixel.
   * Unit: um.
   */
  cell_body_diameter_um: number;
  /**
   * How much larger a cell's footprint appears than its body, mostly from scattering: deeper or blurrier imaging spreads more. The engine works on the footprint. When unsure, err large: a footprint set too small costs far more cells than one set too large.
   * Unit: ratio.
   */
  footprint_spread: number;
  /**
   * The footprint diameter in pixels of the recording as saved (divided by `input.spatial_binning`), set directly. When set it overrides the diameter from the cell body, the spread and the optics. Detection and every cell-scale radius follow the resolved diameter. `null`: the cell body diameter × the spread ÷ µm per pixel, of the optics when they are known, else of the assumed microscope (Miniscope V4, `x-assumed-preset`).
   * Unit: px.
   */
  cell_diameter_px: number | null;
  /**
   * The point-spread σ at the sample: the blur of the imaging (optics, scattering and defocus in the tissue) as a Gaussian σ. Light is smoothed at this scale before a footprint's support is traced, and the smallest support is a multiple of it. A microscope preset sets its own. `null`: the assumed microscope's 2.4 µm (Miniscope V4) through the optics.
   * Unit: um.
   */
  psf_sigma_um: number | null;
  /**
   * The point-spread σ in pixels of the recording as saved (divided by `input.spatial_binning`), set directly; overrides `psf_sigma_um` and the optics. A params file of layout version 6 or older that sets it keeps its value, so it reproduces its runs. `null`: `psf_sigma_um` through the optics.
   * Unit: px.
   */
  psf_sigma_px: number | null;
  /**
   * σ of the flattening low-pass at the sample: the length beyond which light counts as background. It does not follow the cell diameter.
   * Unit: um.
   */
  flatten_sigma_um: number;
  /**
   * σ of the flattening low-pass in pixels of the recording as saved (divided by `input.spatial_binning`); overrides the length above. `null`: `flatten_sigma_um` through the optics.
   * Unit: px.
   */
  flatten_sigma_px: number | null;
  /**
   * σ of the blur a footprint estimated from few frames gets before it is published, at the sample: the scale of the optics, so the blur removes pixel noise and keeps the footprint's shape. It does not follow the cell diameter.
   * Unit: um.
   */
  smooth_sigma_um: number;
}

/**
 * The recording's frame rate. Every duration of the params is converted to frames at it.
 */
export interface Time {
  /**
   * The frame rate to use instead of the one read from the file; for a file that has none or a wrong one. `null`: the file's frame rate.
   * Unit: Hz.
   */
  fps_override: number | null;
}

/**
 * Which part of the frame is processed, and at what resolution.
 */
export interface Input {
  /**
   * The rectangle of the motion-corrected frame that is processed. `null`: the full frame.
   * Unit: px.
   */
  crop: CropRect | null;
  /**
   * Average each 2 × 2 block of the recording's pixels into one as the frames are read, before every stage: a quarter of the pixels, so faster and lighter, with a small loss on small or dim cells. Lengths at the sample stay the same and halve in pixels; the slow-loop tile and margin and every pixel-valued field count pixels of the recording as saved, so they halve too. Footprints, traces and exports are on the binned grid. A run is refused when the binned footprint is under 4 px or the point-spread σ under 0.6 px; it was measured down to 5 px footprints. Binning at acquisition is `optics.binning`.
   * Unit: count.
   */
  spatial_binning: 1 | 2;
}

/**
 * A rectangle of the frame, in pixels from the top-left corner.
 */
export interface CropRect {
  /**
   * Left edge, px.
   */
  x: number;
  /**
   * Top edge, px.
   */
  y: number;
  /**
   * Width, px.
   */
  width: number;
  /**
   * Height, px.
   */
  height: number;
}

/**
 * Footprints a run starts from.
 */
export interface Seed {
  /**
   * The past result whose footprints the run starts from. `null`: start from an empty library.
   */
  from: SeedFrom | null;
  /**
   * Which of that result's cells are taken.
   */
  select: SeedSelect;
  /**
   * The cell ids taken when `select` is `ids`.
   */
  ids: number[];
  /**
   * Apply: trace those cells unchanged through the recording (no Discover edits, the source's cell ids). Off: a seeded run, which refines them and finds new cells.
   */
  apply: boolean;
}

/**
 * Where seed footprints come from: a run of the project and its stream, or an export file outside it.
 */
export interface SeedFrom {
  /**
   * The past run's id (`calab-run.json` `run.id`).
   */
  run: string | null;
  /**
   * The stream ref of that run's result.
   */
  stream: string | null;
  /**
   * An export file's name, when the footprints come from a file picked outside the project.
   */
  file: string | null;
}

/**
 * Which cells of a seed run are taken.
 */
export type SeedSelect = 'all' | 'qc_pass' | 'ids';

/**
 * Which stages run.
 */
export interface Stages {
  /**
   * Look for new cells during Discover. Off: only the seed footprints are refined and traced.
   */
  find_new_cells: boolean;
  /**
   * Run Extract after Discover: final traces of every frame with the footprints frozen.
   */
  extract: boolean;
}

/**
 * Calibration, flicker, line and background corrections of each frame.
 */
export interface Preprocess {
  /**
   * Frames at the start of the recording used for the calibration (field of view, hot pixels, first noise map). A sample count: it sets how reliable those estimates are, so it does not follow the frame rate.
   * Unit: frames.
   */
  warmup_frames: number;
  /**
   * Which flicker components are removed from each frame.
   */
  flicker: Flicker;
  /**
   * Which line artifacts are removed from each frame.
   */
  lines: Lines;
  /**
   * The lens field of view.
   */
  fov: Fov;
  /**
   * A pixel is hot or cold when it differs from its neighbourhood by this many noise σ.
   * Unit: sigma.
   */
  hot_pixel_k_sigma: number;
  /**
   * The background floor subtracted from each pixel.
   */
  background: Background;
}

/**
 * Which flicker components are removed.
 */
export type Flicker = 'off' | 'additive' | 'multiplicative' | 'both';

/**
 * Which line artifacts are removed.
 */
export type Lines = 'off' | 'rows' | 'columns' | 'both';

/**
 * The lens field of view.
 */
export interface Fov {
  /**
   * A pixel is inside the field of view when its mean brightness is at least this share of the bright end of the frame.
   * Unit: ratio.
   */
  rel_threshold: number;
  /**
   * Fit a disk to the field of view instead of keeping its traced shape.
   */
  fit_disk: boolean;
  /**
   * Pixels of the recording as saved removed from the field of view's edge (divided by `input.spatial_binning`, rounded up).
   * Unit: px.
   */
  margin_px: number;
}

/**
 * The background floor subtracted from each pixel.
 */
export interface Background {
  /**
   * Frames in the running-mean boxcar the floor is tracked on. It averages out per-frame sensor noise before the running minimum, so it is a frame count and does not follow the frame rate.
   * Unit: frames.
   */
  boxcar_frames: number;
  /**
   * Time constant of the floor's upward relaxation.
   * Unit: s.
   */
  relax_s: number;
}

/**
 * Motion correction.
 */
export interface Motion {
  /**
   * The largest rigid shift searched, at the sample: brain motion is a tissue distance. It must come to at least 1 frame pixel.
   * Unit: um.
   */
  max_shift_um: number;
  /**
   * A frame's shift is taken from its correlation peak only when noise alone would produce a peak that high with at most this probability per frame. Otherwise the frame has nothing to register against and keeps the previous frame's shift. 1 accepts every peak.
   */
  false_peak_chance: number;
  /**
   * Time constant of the registration template's running average (the tissue's memory, so it follows the frame rate). 0 keeps the warm-up template.
   * Unit: s.
   */
  template_tau_s: number;
  /**
   * Frames between updates of the registration template: a compute cadence, not a duration.
   * Unit: frames.
   */
  template_refresh_frames: number;
  /**
   * Frames averaged into the first registration template: a sample count.
   * Unit: frames.
   */
  warmup_frames: number;
  /**
   * Piecewise-rigid registration on a grid of patches.
   */
  nonrigid: NonRigid;
  /**
   * At a session boundary of a Joint run, re-register the new session and carry the preprocessing state into it.
   */
  session_fix: boolean;
}

/**
 * Piecewise-rigid registration on a grid of patches.
 */
export interface NonRigid {
  /**
   * Refine the rigid shift per patch.
   */
  enabled: boolean;
  /**
   * Patches per side of the grid.
   * Unit: count.
   */
  grid: number;
  /**
   * The largest shift of a patch beyond the rigid shift, at the sample. With non-rigid registration on, it must come to at least half a frame pixel.
   * Unit: um.
   */
  max_patch_shift_um: number;
}

/**
 * The sensor flat field estimated from the recording's own motion.
 */
export interface FlatField {
  /**
   * Estimate the sensor's per-pixel gain and divide it out.
   */
  enabled: boolean;
  /**
   * Half-life of the gain estimate's forgetting.
   * Unit: s.
   */
  gain_half_life_s: number;
  /**
   * Half-life of the offset estimate's forgetting.
   * Unit: s.
   */
  offset_half_life_s: number;
  /**
   * Recording time before the first gain map.
   * Unit: s.
   */
  first_map_s: number;
  /**
   * Recording time between later gain maps.
   * Unit: s.
   */
  refine_every_s: number;
}

/**
 * Cell discovery (the slow loop).
 */
export interface Discover {
  /**
   * A new cell must improve the held-out fit over a noise column by this many standard deviations of that null.
   * Unit: sigma.
   */
  accept_z: number;
  /**
   * A trace value counts as an event above this many noise σ.
   * Unit: sigma.
   */
  event_z: number;
  /**
   * Held-out events a new cell needs.
   * Unit: count.
   */
  min_events: number;
  /**
   * Shortest transient that counts as an event; never fewer than 3 frames, whatever the frame rate, since the run length is also what keeps white noise from making events.
   * Unit: s.
   */
  event_s: number;
  /**
   * A cell with no event in this time after its birth is deleted.
   * Unit: s.
   */
  probation_s: number;
  /**
   * Half-life of the running footprint statistics.
   * Unit: s.
   */
  stats_half_life_s: number;
  /**
   * Base cooldown of a spot where a proposed cell was rejected.
   * Unit: s.
   */
  reject_cooldown_s: number;
  /**
   * Half-life of an event slot's priority in the reservoir.
   * Unit: s.
   */
  event_half_life_s: number;
  /**
   * Shortest time between two keep-test probes of one cell.
   * Unit: s.
   */
  probe_gap_s: number;
  /**
   * A cell is refined from the reservoir only within this time after its birth; later, from its running statistics alone.
   * Unit: s.
   */
  reservoir_refine_s: number;
  /**
   * Merge tests.
   */
  merge: Merge;
  /**
   * The joint footprint update of overlapping cells.
   */
  cluster: Cluster;
  /**
   * The local background ring of each footprint.
   */
  ring: Ring;
  /**
   * Side of a slow-loop tile, in pixels of the recording as saved: at `input.spatial_binning` K the tile is `ceil(tile_px / K)` processed pixels, the same tissue.
   * Unit: px.
   */
  tile_px: number;
  /**
   * Margin stored around each tile, in pixels of the recording as saved (divided by `input.spatial_binning` and rounded up, as the tile); it must cover the background ring's outer radius. `null`: derived from that radius.
   * Unit: px.
   */
  margin_px: number | null;
  /**
   * Frames stored per tile for the add, merge and keep tests.
   * Unit: frames.
   */
  frames_per_tile: number;
  /**
   * Memory cap of the frame reservoir; fewer frames per tile are kept when the full count does not fit.
   * Unit: MB.
   */
  reservoir_max_mb: number;
  /**
   * How often tiles are visited.
   */
  visit: Visit;
  /**
   * Fast-loop work units per frame the slow loop paces itself against.
   * Unit: work_per_frame.
   */
  budget: number;
  /**
   * Fewest frames between two published library versions.
   * Unit: frames.
   */
  commit_interval_frames: number;
  /**
   * Seed of the held-out split and the reservoir's random sample.
   */
  seed: number;
  /**
   * Family-wise error rate of one support construction: the chance that it admits at least one pixel without light.
   * Unit: ratio.
   */
  support_alpha: number;
  /**
   * Refinements from the running statistics.
   */
  refine: Refine;
  /**
   * The background model of the published libraries.
   */
  background: BackgroundModel;
  /**
   * Start each solve in a visit's comparisons at the reference model's solution.
   */
  warm_start: boolean;
  /**
   * Classification of adds as new, re-added or churned (display only).
   */
  churn: Churn;
}

/**
 * Merge tests.
 */
export interface Merge {
  /**
   * Trace correlation above which a merge of two cells is tested.
   * Unit: r.
   */
  corr: number;
  /**
   * Two cells are kept apart when separating them beats the best single cell on held-out frames by this many standard deviations.
   * Unit: sigma.
   */
  z: number;
  /**
   * Which merge tests may merge.
   */
  rule: MergeRule;
  /**
   * Pairs whose centres are at least this many cell diameters apart get the shape gate whatever their overlap. `null`: off.
   * Unit: d.
   */
  guard_min_sep_d: number | null;
  /**
   * The neighbour guards of a merge test apply to pairs whose footprints overlap (cosine) by less than this.
   * Unit: ratio.
   */
  guard_max_ovl: number;
  /**
   * The same bound for the refitted-pair baseline alone.
   * Unit: ratio.
   */
  refit_max_ovl: number;
}

/**
 * Which merge tests may merge.
 */
export type MergeRule = 'legacy' | 'split_half';

/**
 * The joint footprint update of overlapping cells.
 */
export interface Cluster {
  /**
   * Where overlapping cells are refitted jointly from a replay of their stored history.
   */
  update: ClusterUpdate;
  /**
   * Sign rule of the joint footprint step.
   */
  sign: ClusterSign;
  /**
   * Cells join a cluster along whitened overlaps of at least this.
   * Unit: r.
   */
  rho_min: number;
  /**
   * Most cells per cluster.
   * Unit: cells.
   */
  max: number;
  /**
   * L1 weight of the replay's trace step, in trace-noise σ.
   * Unit: sigma.
   */
  l1: number;
  /**
   * In the add test, also check the candidate's trace against the nearby cells' traces jointly.
   */
  neighbours: boolean;
}

/**
 * Where overlapping cells are refitted jointly.
 */
export type ClusterUpdate = 'off' | 'refine' | 'all';

/**
 * Sign rule of the joint footprint step.
 */
export type ClusterSign = 'off' | 'all';

/**
 * The local background ring of each footprint: its light is the level a footprint is measured above. The radii are lengths at the sample and do not follow the cell diameter.
 */
export interface Ring {
  /**
   * Inner radius of the ring. A footprint whose support reaches past it gets its ring just outside the support.
   * Unit: um.
   */
  inner_um: number;
  /**
   * Outer radius of the ring.
   * Unit: um.
   */
  outer_um: number;
}

/**
 * How often tiles are visited.
 */
export interface Visit {
  /**
   * Fixed: always the target rate. Auto: lower while visits stop finding new cells.
   */
  mode: VisitMode;
  /**
   * Tile visits per Discover frame.
   * Unit: visits_per_frame.
   */
  target: number;
}

/**
 * The Discover visit schedule.
 */
export type VisitMode = 'fixed' | 'auto';

/**
 * Refinements from the running statistics.
 */
export interface Refine {
  /**
   * When the statistics path proposes a refinement.
   */
  gate: RefineGate;
  /**
   * A refinement is accepted when its held-out gains have a paired z above this.
   * Unit: sigma.
   */
  z: number;
}

/**
 * When the statistics path proposes a refinement.
 */
export type RefineGate = 'legacy' | 'split_half';

/**
 * The background model of the published libraries.
 */
export type BackgroundModel = 'none' | 'ring';

/**
 * Classification of adds (display only; changes no decision).
 */
export interface Churn {
  /**
   * Removed cells are remembered this long for the re-add test.
   * Unit: s.
   */
  readd_window_s: number;
  /**
   * A cell removed within this time of its add is churn.
   * Unit: s.
   */
  churn_s: number;
}

/**
 * Re-reading past frames for the slow loop during Discover.
 */
export interface Lookback {
  /**
   * Re-read earlier frames of the recording for each new cell.
   */
  enabled: boolean;
  /**
   * How far before a cell's birth its frames are re-read.
   * Unit: s.
   */
  horizon_s: number;
  /**
   * Look-back frames read per Discover frame.
   * Unit: ratio.
   */
  rate: number;
}

/**
 * Background settle and Final settle.
 */
export interface Settle {
  /**
   * Background settle during Discover.
   */
  background: BackgroundSettle;
  /**
   * The Final settle at the end of Discover.
   */
  final: FinalSettle;
  /**
   * The slow-loop options of a Final settle on factors.
   */
  on_factors: OnFactors;
}

/**
 * Background settle during Discover.
 */
export interface BackgroundSettle {
  /**
   * Most frames re-read per live frame to settle footprints. 0: off.
   * Unit: ratio.
   */
  cap: 0 | 0.5 | 1 | 2;
}

/**
 * The Final settle at the end of Discover.
 */
export interface FinalSettle {
  /**
   * How much of the final settle pass is read.
   */
  level: FinalSettleLevel;
  /**
   * The most recording time the pass reads; a longer recording is sampled in blocks. `null`: three footprint-statistics half-lives.
   * Unit: s.
   */
  max_s: number | null;
}

/**
 * How much of the final settle pass is read.
 */
export type FinalSettleLevel = 'thorough' | 'standard' | 'quick';

/**
 * The slow-loop options of a Final settle on factors.
 */
export interface OnFactors {
  /**
   * Where overlapping cells are refitted jointly.
   */
  cluster_update: ClusterUpdate;
  /**
   * The merge guard separation on factors. `null`: off.
   * Unit: d.
   */
  guard_min_sep_d: number | null;
  /**
   * How a Final settle on factors feeds the slow loop (default: window; frame stays selectable).
   */
  engine: SettleEngine;
  /**
   * The window engine's budget: refining visits each tile gets per factor window, in sweeps over every tile after the window is observed. Applies with visit workers; the frame engine is budgeted per frame instead.
   * Unit: count.
   */
  window_refines: number;
}

/**
 * How a Final settle on factors feeds the slow loop.
 */
export type SettleEngine = 'frame' | 'window';

/**
 * The per-frame trace solve.
 */
export interface Trace {
  /**
   * A solve has converged when a sweep moves no trace by more than this share of its noise σ.
   * Unit: ratio.
   */
  tol: number;
  /**
   * Most sweeps per frame.
   * Unit: count.
   */
  max_sweeps: number;
}

/**
 * Online quality control of the cells.
 */
export interface Qc {
  /**
   * Compute the per-cell QC during the run.
   */
  enabled: boolean;
  /**
   * The per-cell pass rule.
   */
  pass: PassRule;
}

/**
 * The per-cell pass rule.
 */
export interface PassRule {
  /**
   * Smallest peak SNR of a passing cell.
   * Unit: ratio.
   */
  min_snr: number;
  /**
   * Trace correlation above which two overlapping cells are a correlated pair.
   * Unit: r.
   */
  pair_r: number;
  /**
   * Share of a trace's variance explained by the frame's shift above which the cell is flagged as following motion.
   * Unit: ratio.
   */
  motion_r2_flag: number;
}

/**
 * Windowed low-rank factors of the preprocessed frames.
 */
export interface Factors {
  /**
   * Where factors come from and how they are used.
   */
  mode: FactorsMode;
  /**
   * Frames in one factor window: a compute block, so it does not follow the frame rate.
   * Unit: frames.
   */
  window_frames: number;
  /**
   * Look back over the last 10 minutes of the compressed recording, every 8 factor windows and once more before the Final settle, for cells Discover missed; they join on probation. On sims its candidates are real cells, but mostly ones Discover finds later anyway. Costs about 0.4 GB and a short wait before the Final settle. Needs factors.
   */
  history_review: boolean;
}

/**
 * Where factors come from and how they are used.
 */
export type FactorsMode = 'auto' | 'off' | 'plain' | 'file' | 'gpu';

/**
 * What is written to the export.
 */
export interface Export {
  /**
   * Export only the cells that pass QC.
   */
  pass_qc_only: boolean;
}

/**
 * How much compute the run uses.
 */
export interface Compute {
  /**
   * Identical results run to run at a target speed: results apply at fixed points in the frames, and the run waits there for a late one. The Final settle can be noticeably slower on long recordings. No effect at Max or on a live stream.
   */
  repeatable: boolean;
  /**
   * The target processing speed.
   */
  speed: Speed;
  /**
   * Visit workers. `null`: from the machine's core count.
   * Unit: count.
   */
  visit_workers: number | null;
  /**
   * Settle look-back workers besides the first. `null`: from the machine's core count.
   * Unit: count.
   */
  settle_pool: number | null;
}

/**
 * The target processing speed.
 */
export interface Speed {
  /**
   * Max: as fast as the machine goes. Fixed: a target frame rate. Curve: a target that follows a preset curve. Auto: a time budget over Max.
   */
  mode: SpeedMode;
  /**
   * The target in Fixed mode.
   * Unit: Hz.
   */
  fps: number;
  /**
   * The preset curve of Curve mode.
   */
  curve: SpeedCurve;
  /**
   * Auto's time budget: extra time over a Max run, as a share of it.
   * Unit: ratio.
   */
  auto_budget: 0.5 | 1 | 2;
}

/**
 * The speed mode.
 */
export type SpeedMode = 'max' | 'fixed' | 'curve' | 'auto';

/**
 * The preset curves of Curve mode.
 */
export type SpeedCurve = 'find-fast' | 'step-down';

// Generated from crates/cabana/schema/cabana-params.schema.json by `npm run gen:params`.
// Do not edit: change the Rust structs in crates/cabana/src/params and regenerate.

/** The params layout version this file describes. */
export type CabanaParamsVersion = 1;

/**
 * All run parameters of CaBaNA.
 */
export interface CabanaParams {
  /**
   * How null values are drawn.
   */
  null: Null;
  /**
   * How p-values are read.
   */
  inference: Inference;
  /**
   * How behaviour becomes position, speed, bins and masks on the neural clock.
   */
  preprocess: Preprocess;
  /**
   * What counts as a problem in the tracked position (lost samples, long lost stretches, jumps, dropped camera frames).
   */
  qc: PositionQc;
  /**
   * The place-cell analysis.
   */
  place: Place;
  /**
   * The auROC analysis of behaviour states.
   */
  auroc: Auroc;
  /**
   * The peri-event time histogram (PETH) analysis.
   */
  peth: Peth;
}

/**
 * How null values are drawn.
 */
export interface Null {
  /**
   * The seed of every random draw of the run. Recorded with the results: the same seed, data and parameters give the same plans and p-values in the browser and in Python.
   */
  seed: number;
  /**
   * Shuffles per test. The smallest p-value a test can give is `1 / (shuffles + 1)`.
   * Unit: count.
   */
  n_shuffles: number;
  /**
   * How the smallest circular shift of the neural signal against the behavior is set. It must exceed the slowest autocorrelation in either, or shifted copies overlap the real alignment.
   */
  min_shift_rule: MinShiftRule;
  /**
   * The smallest shift under the fixed rule, and under the autocorrelation rule when neither the neural signal nor the behavior has an autocorrelation time.
   * Unit: s.
   */
  min_shift_s: number;
  /**
   * Autocorrelation rule: the smallest shift is this many times the longer autocorrelation time of the neural signal and the behavior.
   * Unit: ratio.
   */
  min_shift_multiple: number;
  /**
   * Autocorrelation rule: the smallest shift is at least this long.
   * Unit: s.
   */
  min_shift_floor_s: number;
  /**
   * Autocorrelation rule: the smallest shift is at most this fraction of the session, so enough shifts remain.
   * Unit: ratio.
   */
  min_shift_max_fraction: number;
  /**
   * Shuffles of a quick look: a run the app shows but never saves, to check the inputs and settings before the full run. Its p-values are coarser than a full run's (the smallest is `1 / (shuffles + 1)`).
   * Unit: count.
   */
  quick_look_shuffles: number;
}

/**
 * How the smallest circular shift is set.
 */
export type MinShiftRule = 'autocorrelation' | 'fixed';

/**
 * How p-values are read.
 */
export interface Inference {
  /**
   * A cell is significant when its p-value is below this.
   * Unit: ratio.
   */
  alpha: number;
  /**
   * The auROC and PETH workspaces warn when the session is shorter than this: Benjamini-Hochberg discoveries are unreliable in short sessions where every cell may be untuned. A display setting: no statistic reads it. See `tools/cabana-eval/results/2026-12-01-shift-null-bursts.md`.
   * Unit: s.
   */
  short_session_s: number;
}

/**
 * All behavior preprocessing parameters.
 */
export interface Preprocess {
  /**
   * How the behavior camera's clock maps to the neural clock.
   */
  clock: ClockParams;
  /**
   * How lost tracking is bridged and positions are smoothed.
   */
  tracking: Tracking;
  /**
   * How positions become centimetres in the arena frame.
   */
  arena: Arena;
  /**
   * How speed is measured and which frames count as moving.
   */
  speed: Speed;
  /**
   * The grid of position bins.
   */
  grid: Grid;
  /**
   * How annotated bouts are cleaned before analyses use them.
   */
  bouts: Bouts;
}

/**
 * How the behavior camera's clock maps to the neural clock.
 */
export interface ClockParams {
  /**
   * The camera time that is neural time zero: neural time is `scale × (camera time − offset)`.
   * Unit: s.
   */
  offset_s: number;
  /**
   * Neural seconds per camera second: 1 when the clocks run at the same speed, `1.0004` when the camera clock runs 0.04 % slow.
   * Unit: ratio.
   */
  scale: number;
}

/**
 * How lost tracking is bridged and positions are smoothed.
 */
export interface Tracking {
  /**
   * The longest stretch of missing position that is bridged by a straight line, measured in time between the last and the next tracked sample. A longer stretch, a dropped-camera-frame gap included, stays missing.
   * Unit: s.
   */
  max_gap_s: number;
  /**
   * How positions are smoothed after gaps are bridged.
   */
  smoothing: Smoothing;
  /**
   * The span of frames that enter each smoothed position. It becomes an odd number of neural frames, at least one; one frame leaves the positions unchanged. The Gaussian weights fall to two standard deviations at the span's ends.
   * Unit: s.
   */
  smoothing_window_s: number;
  /**
   * Camera frame numbers whose position is left out: treated as lost before gaps are bridged, so the gap setting decides whether they are filled. A jump the user chose to interpolate lists its inner frames here.
   * Unit: frames.
   */
  exclude_frames: number[];
}

/**
 * How a position series is smoothed.
 */
export type Smoothing = 'none' | 'median' | 'gaussian';

/**
 * How positions become centimetres in the arena frame.  A position `(x, y)` in the file's units maps to arena centimetres by: subtract the origin (pixel positions only), flip `y` if asked, multiply by the scale (pixel positions only), rotate counterclockwise by the rotation, add the offset. Positions already in cm start from the arena origin.
 */
export interface Arena {
  /**
   * Centimetres per pixel, for positions in pixels. There is no default scale: positions in pixels without one are an error. Positions already in cm ignore it.
   * Unit: cm/px.
   */
  cm_per_px: number | null;
  /**
   * The pixel of the arena origin, `x`. Pixel positions only.
   * Unit: px.
   */
  origin_x_px: number;
  /**
   * The pixel of the arena origin, `y`. Pixel positions only.
   * Unit: px.
   */
  origin_y_px: number;
  /**
   * Image rows grow downward, arena `y` upward: set this for positions tracked on an image, so that `y` is measured upward from the origin. For positions in cm it negates `y` before the offset is added.
   */
  flip_y: boolean;
  /**
   * Counterclockwise rotation of the arena frame.
   * Unit: deg.
   */
  rotation_deg: number;
  /**
   * Added to `x` after the rotation.
   * Unit: cm.
   */
  offset_x_cm: number;
  /**
   * Added to `y` after the rotation.
   * Unit: cm.
   */
  offset_y_cm: number;
  /**
   * The arena's extent along `x`, from 0. Unset: the range of the tracked positions.
   * Unit: cm.
   */
  width_cm: number | null;
  /**
   * The arena's extent along `y`, from 0. Unset: the range of the tracked positions.
   * Unit: cm.
   */
  height_cm: number | null;
}

/**
 * How speed is measured and which frames count as moving.
 */
export interface Speed {
  /**
   * The span of the position difference that gives the speed. It becomes a whole number of neural frames, at least one.
   * Unit: s.
   */
  window_s: number;
  /**
   * Frames slower than this are not moving. 0 keeps every frame with a speed.
   * Unit: cm/s.
   */
  min_cm_s: number;
  /**
   * Frames faster than this are not moving (tracking jumps). Unset: no ceiling.
   * Unit: cm/s.
   */
  max_cm_s: number | null;
}

/**
 * The grid of position bins.
 */
export interface Grid {
  /**
   * The side of a square bin. The grid covers the arena from its lower-left corner; the last bin along an axis may reach past the arena's far edge.
   * Unit: cm.
   */
  bin_cm: number;
}

/**
 * How annotated bouts are cleaned before analyses use them. Both are off at 0, which leaves the bouts as annotated. The annotation files are never changed.
 */
export interface Bouts {
  /**
   * Bouts of one label that overlap or are less than this apart become one bout. 0: no merging.
   * Unit: s.
   */
  merge_gap_s: number;
  /**
   * Bouts shorter than this are removed, after merging. 0: none removed.
   * Unit: s.
   */
  min_bout_s: number;
}

/**
 * What counts as a problem in a tracked position series, by CaBaNA's rules. The checks read the raw samples, before bridging and smoothing hide them.
 */
export interface PositionQc {
  /**
   * The share of lost samples above which tracking is flagged.
   * Unit: ratio.
   */
  max_lost_fraction: number;
  /**
   * Speed between two neighboring tracked samples above this is a jump: faster than the animal plausibly runs, so the tracker moved to another place.
   * Unit: cm/s.
   */
  max_speed_cm_s: number;
  /**
   * The share of steps between tracked samples that may be jumps; above it, tracking fails.
   * Unit: ratio.
   */
  max_jump_fraction: number;
  /**
   * A lost stretch longer than this (frames lost times the mean frame interval) is flagged for review.
   * Unit: s.
   */
  max_lost_stretch_s: number;
  /**
   * An interval between camera frames longer than this many median intervals means camera frames were dropped.
   * Unit: ratio.
   */
  dropped_frame_factor: number;
}

/**
 * The place-cell analysis: spatial information and map stability, each tested against the circular-shift null.
 */
export interface Place {
  /**
   * A bin counts in a map only when the animal spent at least this long in it (in each half, for stability); rates from shorter visits are too noisy.
   * Unit: s.
   */
  min_occupancy_s: number;
  /**
   * How the width of the Gaussian that smooths every rate map is set.
   */
  smooth_rule: SmoothRule;
  /**
   * Standard deviation of the Gaussian that smooths every rate map under the fixed rule, and under the held-out rule when it cannot score, in cm (the bins are `preprocess.grid.bin_cm` wide); 0 means no smoothing.
   * Unit: cm.
   */
  smooth_sigma_cm: number;
  /**
   * How the session is cut into the two halves whose maps the stability test correlates.
   */
  stability_split: StabilitySplit;
  /**
   * Length of each block of the interleaved split: consecutive blocks alternate between the two halves.
   * Unit: s.
   */
  stability_block_s: number;
  /**
   * Which tests a place cell must pass.
   */
  rule: PlaceRule;
  /**
   * The correction of the information and stability p-values. The CaBaNA framework uses none, the usual practice for place cells.
   */
  correction: Correction;
  /**
   * A place field is a connected set of bins at or above this fraction of the map's peak rate.
   * Unit: ratio.
   */
  field_threshold: number;
  /**
   * A bin counts in the field test's map only when the animal spent at least this long in it, as in the CaBaNA framework's field metric.
   * Unit: s.
   */
  field_min_occupancy_s: number;
  /**
   * Smaller connected sets of bins are not fields.
   * Unit: cm2.
   */
  min_field_area_cm2: number;
}

/**
 * How the width of the place maps' smoothing is set.
 */
export type SmoothRule = 'held_out' | 'fixed';

/**
 * How the session is cut into two halves for the stability test.
 */
export type StabilitySplit = 'interleaved' | 'first_second_half';

/**
 * Which tests a place cell must pass, each on its corrected p-value.
 */
export type PlaceRule = 'information_and_stability' | 'information';

/**
 * A correction of p-values for the many tests of a session.
 */
export type Correction = 'none' | 'max_stat' | 'bonferroni' | 'benjamini_hochberg';

/**
 * The auROC analysis: how well each cell's neural signal separates one behavior from the rest, or from another behavior.
 */
export interface Auroc {
  /**
   * Compare every behavior with the rest of the scored time.
   */
  each_vs_rest: boolean;
  /**
   * Pairs of behaviors compared with each other, by name: the first behavior's time against the second's, so higher neural signal in the first gives an auROC above 0.5.
   */
  pairs: string[][];
  /**
   * What happens to time in more than one behavior.
   */
  overlap: OverlapPolicy;
  /**
   * A comparison is made only when each of its two groups holds at least this much time; a shorter group gives no auROC.
   * Unit: s.
   */
  min_group_s: number;
  /**
   * Which departures from chance count.
   */
  tail: AurocTail;
  /**
   * Speed-stratified auROC, the control for a speed confound: only samples in the same speed band are compared, so a cell that follows speed does not look behavior-selective because the behaviors differ in speed. It compares fewer pairs and so costs power. Calcium traces lag speed: to be calibrated under a confound they also need a time bin of 2 to 4 s (longer for a stronger confound). Off, every pair is compared.
   */
  speed_strata: boolean;
  /**
   * Width of the speed bands of the speed-stratified auROC. Narrower bands remove more of the speed effect and compare fewer pairs.
   * Unit: cm/s.
   */
  speed_stratum_cm_s: number;
  /**
   * A comparison is flagged as speed-confounded when the Kolmogorov-Smirnov distance between its two groups' speeds exceeds this; the app then suggests speed bands. The distance is reported for every comparison whatever this is set to.
   * Unit: ratio.
   */
  speed_confound_ks: number;
  /**
   * The null each auROC is tested against.
   */
  null: AurocNull;
  /**
   * Speed-matched null: how the speed a shift brings to a behavior is compared with the observed speed there.
   */
  speed_balance: SpeedBalance;
  /**
   * Speed-matched null: a shift is kept when the speed balance of every matched behavior is at most this (the CaBaNA framework's speed-matched recipe uses 0.5 on the mean difference).
   * Unit: ratio.
   */
  speed_balance_tolerance: number;
  /**
   * Speed-matched null: behaviors with less scored time are not matched and not tested. The framework counts frames (`min_frames`, 100) and tests smaller behaviors without speed control; a time stays the same when frames are binned.
   * Unit: s.
   */
  speed_match_min_s: number;
  /**
   * Speed-matched null: candidate shifts examined per shift kept before the search gives up on a behavior.
   * Unit: count.
   */
  speed_match_max_tries: number;
  /**
   * Speed-matched null: while fewer distinct shifts than this (or than the shuffles, if fewer) pass, the behavior that passes fewest is left out of the matching and not tested. Kept shifts are reused to fill the shuffles, and in simulations any reuse let untuned cells pass the test 3 to 5 times as often as the significance level; the default, the default number of shuffles, allows none.
   * Unit: count.
   */
  speed_match_min_distinct: number;
  /**
   * Bout shuffle: the smallest gap between re-placed bouts, where there is room for it (the framework's `refractory_s`).
   * Unit: s.
   */
  bout_gap_s: number;
  /**
   * Neural signal is summed over bins of this length before the auROC, and behaviors are read per bin; 0 keeps the frames.
   * Unit: s.
   */
  time_bin_s: number;
  /**
   * What a time bin partly in a behavior becomes.
   */
  mixed_bins: MixedBinsPolicy;
  /**
   * Samples this close to a behavior's own start or end, on either side, are left out of that behavior's comparisons (a pair: of its first behavior's). Smoothing spreads a response about two standard deviations across an edge into the reference time, so with smoothed neural signal set this to twice the smoothing's standard deviation; 0 leaves out nothing. Other behaviors keep these samples.
   * Unit: s.
   */
  guard_s: number;
  /**
   * A per-frame behavior label holds until the next one, but at most this long; later frames are unscored.
   * Unit: s.
   */
  label_max_gap_s: number;
  /**
   * The correction of the p-values. The CaBaNA framework uses the max-statistic across the behaviors within each cell.
   */
  correction: Correction;
}

/**
 * What happens to time in more than one behavior.
 */
export type OverlapPolicy = 'allow' | 'exclude' | 'error';

export type AurocTail = 'two_sided' | 'higher' | 'lower';

/**
 * Which departures of the auROC from its null count. The null of the auROC test.
 */
export type AurocNull = 'circular' | 'speed_matched' | 'bout_shuffle';

/**
 * How the speed-matched null compares speeds.
 */
export type SpeedBalance = 'mean' | 'ks';

/**
 * What a time bin partly in a behavior becomes.
 */
export type MixedBinsPolicy = 'drop_mixed' | 'majority';

/**
 * The peri-event time histogram (PETH) analysis: each cell's mean activity around events, and a test of its response.
 */
export interface Peth {
  /**
   * Seconds of the curve before each event.
   * Unit: s.
   */
  pre_s: number;
  /**
   * Seconds of the curve after each event.
   * Unit: s.
   */
  post_s: number;
  /**
   * Start of the baseline window, relative to the event. Each event's response is measured against its own baseline, so slow changes of the activity cancel.
   * Unit: s.
   */
  baseline_start_s: number;
  /**
   * End of the baseline window (excluded), relative to the event.
   * Unit: s.
   */
  baseline_end_s: number;
  /**
   * Start of the response window, relative to the event.
   * Unit: s.
   */
  response_start_s: number;
  /**
   * End of the response window (excluded), relative to the event.
   * Unit: s.
   */
  response_end_s: number;
  /**
   * Width of a curve bin. It sets the resolution of the curve, its null band and the latency; the response test does not depend on it.
   * Unit: s.
   */
  bin_s: number;
  /**
   * Which responses the test looks for.
   */
  direction: Direction;
  /**
   * Fewer events than this leave every result of the event set undefined.
   * Unit: count.
   */
  min_events: number;
  /**
   * What happens to an event whose window overlaps the window of the event before it.
   */
  overlap: Overlap;
  /**
   * The curve must stay outside the simultaneous null band this long for a latency to count.
   * Unit: s.
   */
  latency_hold_s: number;
  /**
   * Epochs shorter than this give no onset or offset event. Marker events are not filtered.
   * Unit: s.
   */
  min_epoch_s: number;
  /**
   * Epochs that start less than this after the previous epoch of the same behavior ended give no time marker, so each time marker follows a quiet period; 0 keeps them. Time markers of a marker set are not filtered.
   * Unit: s.
   */
  min_gap_s: number;
  /**
   * The value tested against the shift null for each cell.
   */
  statistic: PethStatistic;
  /**
   * The correction of the response p-values across cells. A PETH run tests one behavior, so there is no family within a cell; the CaBaNA framework uses none.
   */
  correction: Correction;
}

/**
 * Which responses a test looks for.
 */
export type Direction = 'two' | 'excited' | 'inhibited';

/**
 * What happens to events whose windows overlap.
 */
export type Overlap = 'drop' | 'keep';

/**
 * The value the PETH tests against the shift null.
 */
export type PethStatistic = 'studentized' | 'difference';

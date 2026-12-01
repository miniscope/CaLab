/**
 * Motion record flag bits, as the engine writes them (`FLAG_*` in
 * `crates/cala/src/motion/corrector.rs`) and the export keeps them (`motion_flags`).
 */

const MOTION_FLAG_ANOMALOUS = 2;
const MOTION_FLAG_BRIGHTNESS_OUTLIER = 16;
const MOTION_FLAG_LOW_QUALITY = 32;

/**
 * The frame kept the previous frame's shift: it had nothing to register, or its correlation peak
 * was one noise alone could give (`motion.false_peak_chance`). Not a fault: a recording without
 * motion holds most of its frames, at the right shift.
 */
export const MOTION_HELD = 4;

/**
 * The flags that mark a frame as not to be trusted: anomalous brightness or peak quality. Held is
 * not one of them. A blank frame is both held and anomalous, so it counts as both.
 */
export const MOTION_FLAGGED =
  MOTION_FLAG_ANOMALOUS | MOTION_FLAG_BRIGHTNESS_OUTLIER | MOTION_FLAG_LOW_QUALITY;

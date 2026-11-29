//! Lengths of the slow loop that follow the cell (footprint) diameter `d`, px.
//!
//! `d` is resolved from physical sizes (`params::resolve`), so every length
//! here is physical too. One name per concept: a site that needs one of these
//! lengths uses the name, never the literal.
//!
//! The helpers keep each length's exact floating-point form (a division
//! stays a division): results are bit-identical to writing the expression
//! in place.

/// Radius around a cell centre, an open rejection or a tombstone inside
/// which a candidate is the same spot, in d: no proposal, seed or rejection
/// record is placed there as a second one. Half a diameter: two somata
/// closer than that overlap over most of their area.
pub(super) const SAME_SPOT_RADIUS_PER_D: f32 = 0.5;

/// Radius of the seed disk around a proposal's peak, in d: a little wider
/// than the soma's radius, so a seed footprint is not truncated before its
/// support is measured.
pub(super) const SEED_RADIUS_PER_D: f32 = 0.75;

/// σ of the free Gaussian bump both arms of a held-out test carry at the
/// tested spot, in d: one diameter, a cell-sized blob of background that
/// neither arm can claim as signal.
pub(super) const FREE_BUMP_SIGMA_PER_D: f32 = 1.0;

/// Smallest centre separation of the two halves of a split, in d: closer
/// halves are one cell's shape, not two cells.
pub(super) const SPLIT_MIN_SEP_PER_D: f32 = 0.3;

/// Distance from an add beyond which a removed cell is not compared with it
/// for churn, in d: a conservative bound on where two supports about `d`
/// wide can still share pixels.
pub(super) const CHURN_REACH_PER_D: f32 = 3.0;

/// Smallest blur σ of the slow loop's cell-scale filters, px: above the
/// 0.5 px minimum of the recursive Gaussian's coefficient fit
/// (`preprocess::gaussian`).
pub(super) const MIN_BLUR_SIGMA_PX: f32 = 0.6;

/// Detection blur σ, px: a quarter diameter, the cell-scale blur of the
/// patch residual that proposals are scored on.
pub(super) fn detect_sigma_px(d: f32) -> f32 {
    (d / 4.0).max(MIN_BLUR_SIGMA_PX)
}

/// Smoothing blur σ of a footprint estimated from few frames, px: a tenth
/// of a diameter, the scale of the optics, so the blur removes pixel noise
/// and keeps the footprint's shape.
pub(super) fn smooth_sigma_px(d: f32) -> f32 {
    (d / 10.0).max(MIN_BLUR_SIGMA_PX)
}

/// σ of the whitened residual's blur on the coarse grid, in coarse px (the
/// grid is downsampled 2×): an eighth of a diameter, which is the detection
/// blur's quarter diameter in full-resolution px.
pub(super) fn coarse_sigma_px(d: f32) -> f32 {
    (d / 8.0).max(MIN_BLUR_SIGMA_PX)
}

/// Scale of the cell-scale Gaussian column whose variance inflation under
/// correlated noise `NoiseCorr::rho` computes, px: a quarter diameter, at
/// least 1 px.
pub(super) fn noise_corr_scale_px(d: f32) -> f32 {
    (0.25 * d).max(1.0)
}

/// How far a refinement may widen a support's radius, in d: a footprint is
/// re-estimated on a disk this much wider than its support. The zone guard
/// ([`zone_guard_px`]) and the cluster-store reach ([`refine_growth_whole_px`])
/// are defined from it, so a visit's zone always holds what its
/// refinements can create.
pub(super) const REFINE_GROWTH_PER_D: f64 = 0.2;

/// `x` px on a 1e-6 px grid (the grid of `params::resolve::PixelScale::px`),
/// so float rounding never moves a whole-pixel length across an integer
/// before it is rounded up (`0.2 × 10` is exactly 2).
fn snap_px(x: f64) -> f64 {
    (x * 1e6).round() / 1e6
}

/// The refinement growth at cell diameter `d`, px.
pub(super) fn refine_growth_px(d: f32) -> f32 {
    snap_px(REFINE_GROWTH_PER_D * f64::from(d)) as f32
}

/// The refinement growth at cell diameter `d`, rounded up to whole px: how
/// far a refined cell's bounding box, or its centre, can move past what a
/// visit copied.
pub(super) fn refine_growth_whole_px(d: f32) -> usize {
    snap_px(REFINE_GROWTH_PER_D * f64::from(d)).ceil() as usize
}

/// Extra whole px around a visit's copied cells in its zone, at cell
/// diameter `d`: twice the whole-pixel refinement growth, so the zone covers
/// one growth with as much again to spare, at every `d`.
pub(super) fn zone_guard_px(d: f32) -> usize {
    2 * refine_growth_whole_px(d)
}

//! The settings of the position quality checks ([`crate::qc`]).

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// What counts as a problem in a tracked position series, by CaBaNA's rules.
/// The checks read the raw samples, before bridging and smoothing hide them.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct PositionQc {
    /// The share of lost samples above which tracking is flagged.
    #[schemars(
        title = "Most lost",
        range(min = 0.0, max = 1.0),
        extend("x-unit" = "ratio", "x-level" = "main")
    )]
    pub max_lost_fraction: f64,
    /// Speed between two neighboring tracked samples above this is a jump:
    /// faster than the animal plausibly runs, so the tracker moved to another
    /// place.
    #[schemars(
        title = "Fastest plausible speed",
        range(min = 0.0),
        extend("x-unit" = "cm/s", "x-level" = "main")
    )]
    pub max_speed_cm_s: f64,
    /// The share of steps between tracked samples that may be jumps; above
    /// it, tracking fails.
    #[schemars(
        title = "Most jumps",
        range(min = 0.0, max = 1.0),
        extend("x-unit" = "ratio", "x-level" = "main")
    )]
    pub max_jump_fraction: f64,
    /// A lost stretch longer than this (frames lost times the mean frame
    /// interval) is flagged for review.
    #[schemars(
        title = "Longest lost stretch",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "main")
    )]
    pub max_lost_stretch_s: f64,
    /// An interval between camera frames longer than this many median
    /// intervals means camera frames were dropped.
    #[schemars(
        title = "Dropped-frame interval",
        range(min = 1.0),
        extend("x-unit" = "ratio", "x-level" = "advanced")
    )]
    pub dropped_frame_factor: f64,
}

impl Default for PositionQc {
    fn default() -> Self {
        Self {
            max_lost_fraction: 0.05,
            max_speed_cm_s: 60.0,
            max_jump_fraction: 0.0002,
            max_lost_stretch_s: 1.0,
            dropped_frame_factor: 1.5,
        }
    }
}

impl PositionQc {
    /// The first value that is out of its range, as `"<path>: <reason>"`.
    pub fn check(&self) -> Result<(), String> {
        if !(self.max_lost_fraction.is_finite() && (0.0..=1.0).contains(&self.max_lost_fraction)) {
            return Err("qc.max_lost_fraction: must be a number from 0 to 1".into());
        }
        if !(self.max_speed_cm_s.is_finite() && self.max_speed_cm_s > 0.0) {
            return Err("qc.max_speed_cm_s: must be a number above 0".into());
        }
        if !(self.max_jump_fraction.is_finite() && (0.0..=1.0).contains(&self.max_jump_fraction)) {
            return Err("qc.max_jump_fraction: must be a number from 0 to 1".into());
        }
        if !(self.max_lost_stretch_s.is_finite() && self.max_lost_stretch_s >= 0.0) {
            return Err("qc.max_lost_stretch_s: must be a number of at least 0".into());
        }
        if !(self.dropped_frame_factor.is_finite() && self.dropped_frame_factor >= 1.0) {
            return Err("qc.dropped_frame_factor: must be a number of at least 1".into());
        }
        Ok(())
    }
}

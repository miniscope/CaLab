//! The settings of the position quality checks ([`crate::qc`]).

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// What counts as a problem in a tracked position series. The checks read the
/// raw samples, before bridging and smoothing hide them.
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
    /// Speed between two tracked samples above this, and up to the jump
    /// speed, is a speed outlier: faster than the animal plausibly runs.
    #[schemars(
        title = "Fastest plausible speed",
        range(min = 0.0),
        extend("x-unit" = "cm/s", "x-level" = "main")
    )]
    pub max_speed_cm_s: f64,
    /// Speed between two tracked samples above this is a jump: the tracker
    /// moved to another place, not the animal. At least the fastest
    /// plausible speed.
    #[schemars(
        title = "Jump speed",
        range(min = 0.0),
        extend("x-unit" = "cm/s", "x-level" = "main")
    )]
    pub jump_speed_cm_s: f64,
    /// An interval between camera frames longer than this many median
    /// intervals means camera frames were dropped.
    #[schemars(
        title = "Dropped-frame interval",
        range(min = 1.0),
        extend("x-unit" = "ratio", "x-level" = "advanced")
    )]
    pub dropped_frame_factor: f64,
    /// Jumps or outliers closer together than this are one problem (a jump out
    /// and the jump back).
    #[schemars(
        title = "Problem merge window",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced")
    )]
    pub event_merge_s: f64,
}

impl Default for PositionQc {
    fn default() -> Self {
        Self {
            max_lost_fraction: 0.05,
            max_speed_cm_s: 100.0,
            jump_speed_cm_s: 300.0,
            dropped_frame_factor: 1.5,
            event_merge_s: 0.5,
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
        if !(self.jump_speed_cm_s.is_finite() && self.jump_speed_cm_s >= self.max_speed_cm_s) {
            return Err(format!(
                "qc.jump_speed_cm_s: must be a number of at least qc.max_speed_cm_s ({})",
                self.max_speed_cm_s
            ));
        }
        if !(self.dropped_frame_factor.is_finite() && self.dropped_frame_factor >= 1.0) {
            return Err("qc.dropped_frame_factor: must be a number of at least 1".into());
        }
        if !(self.event_merge_s.is_finite() && self.event_merge_s >= 0.0) {
            return Err("qc.event_merge_s: must be a number of at least 0".into());
        }
        Ok(())
    }
}

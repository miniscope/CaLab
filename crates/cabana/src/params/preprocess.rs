//! The behavior preprocessing block of the params ([`Preprocess`]): how
//! behavior recorded on its own clock and in its own units becomes
//! position, speed, grid bins and frame masks on the neural frame clock.
//!
//! Units are part of the schema: durations in seconds, arena lengths in cm,
//! speeds in cm/s, angles in degrees, image coordinates in pixels. Durations
//! become frames only through the neural frame times
//! ([`crate::preprocess::frame_rate_hz`]).

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// All behavior preprocessing parameters.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
#[schemars(title = "Behavior preprocessing")]
pub struct Preprocess {
    /// How the behavior camera's clock maps to the neural clock.
    #[schemars(title = "Clock")]
    pub clock: ClockParams,
    /// How lost tracking is bridged and positions are smoothed.
    #[schemars(title = "Tracking")]
    pub tracking: Tracking,
    /// How positions become centimetres in the arena frame.
    #[schemars(title = "Arena")]
    pub arena: Arena,
    /// How speed is measured and which frames count as moving.
    #[schemars(title = "Speed")]
    pub speed: Speed,
    /// The grid of position bins.
    #[schemars(title = "Grid")]
    pub grid: Grid,
    /// How annotated bouts are cleaned before analyses use them.
    #[schemars(title = "Bouts")]
    pub bouts: Bouts,
}

/// How the behavior camera's clock maps to the neural clock.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct ClockParams {
    /// The camera time that is neural time zero: neural time is
    /// `scale × (camera time − offset)`.
    #[schemars(
        title = "Clock offset",
        extend("x-unit" = "s", "x-level" = "advanced")
    )]
    pub offset_s: f64,
    /// Neural seconds per camera second: 1 when the clocks run at the same
    /// speed, `1.0004` when the camera clock runs 0.04 % slow.
    #[schemars(
        title = "Clock scale",
        range(min = 0.5, max = 2.0),
        extend("x-unit" = "ratio", "x-level" = "advanced")
    )]
    pub scale: f64,
}

impl Default for ClockParams {
    fn default() -> Self {
        Self {
            offset_s: 0.0,
            scale: 1.0,
        }
    }
}

/// How a position series is smoothed.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Smoothing {
    /// Positions are used as tracked.
    #[schemars(title = "None")]
    None,
    /// Running median over the window: it removes isolated tracking jumps.
    #[default]
    #[schemars(title = "Median")]
    Median,
    /// Gaussian weights over the window, which is four standard deviations
    /// wide.
    #[schemars(title = "Gaussian")]
    Gaussian,
}

/// How lost tracking is bridged and positions are smoothed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Tracking {
    /// The longest stretch of missing position that is bridged by a straight
    /// line, measured in time between the last and the next tracked sample.
    /// A longer stretch, a dropped-camera-frame gap included, stays missing.
    #[schemars(
        title = "Longest gap bridged",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "main")
    )]
    pub max_gap_s: f64,
    /// How positions are smoothed after gaps are bridged.
    #[schemars(title = "Smoothing", extend("x-unit" = "none", "x-level" = "main"))]
    pub smoothing: Smoothing,
    /// The span of frames that enter each smoothed position. It becomes an
    /// odd number of neural frames, at least one; one frame leaves the
    /// positions unchanged. The Gaussian weights fall to two standard
    /// deviations at the span's ends.
    #[schemars(
        title = "Smoothing window",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "main")
    )]
    pub smoothing_window_s: f64,
    /// Camera frame numbers whose position is left out: treated as lost
    /// before gaps are bridged, so the gap setting decides whether they are
    /// filled. A jump the user chose to interpolate lists its inner frames
    /// here.
    #[schemars(
        title = "Frames left out",
        extend("x-unit" = "frames", "x-level" = "advanced")
    )]
    pub exclude_frames: Vec<i64>,
}

impl Default for Tracking {
    fn default() -> Self {
        Self {
            max_gap_s: 0.5,
            smoothing: Smoothing::Median,
            smoothing_window_s: 0.25,
            exclude_frames: Vec::new(),
        }
    }
}

/// How positions become centimetres in the arena frame.
///
/// A position `(x, y)` in the file's units maps to arena centimetres by:
/// subtract the origin (pixel positions only), flip `y` if asked, multiply by
/// the scale (pixel positions only), rotate counterclockwise by the rotation,
/// add the offset. Positions already in cm start from the arena origin.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Arena {
    /// Centimetres per pixel, for positions in pixels. There is no default
    /// scale: positions in pixels without one are an error. Positions already
    /// in cm ignore it.
    #[schemars(
        title = "Scale",
        range(min = 0.0),
        extend("x-unit" = "cm/px", "x-level" = "main")
    )]
    pub cm_per_px: Option<f64>,
    /// The pixel of the arena origin, `x`. Pixel positions only.
    #[schemars(title = "Origin x", extend("x-unit" = "px", "x-level" = "main"))]
    pub origin_x_px: f64,
    /// The pixel of the arena origin, `y`. Pixel positions only.
    #[schemars(title = "Origin y", extend("x-unit" = "px", "x-level" = "main"))]
    pub origin_y_px: f64,
    /// Image rows grow downward, arena `y` upward: set this for positions
    /// tracked on an image, so that `y` is measured upward from the origin.
    /// For positions in cm it negates `y` before the offset is added.
    #[schemars(title = "Flip y", extend("x-unit" = "none", "x-level" = "main"))]
    pub flip_y: bool,
    /// Counterclockwise rotation of the arena frame.
    #[schemars(
        title = "Rotation",
        range(min = -360.0, max = 360.0),
        extend("x-unit" = "deg", "x-level" = "advanced")
    )]
    pub rotation_deg: f64,
    /// Added to `x` after the rotation.
    #[schemars(title = "Offset x", extend("x-unit" = "cm", "x-level" = "advanced"))]
    pub offset_x_cm: f64,
    /// Added to `y` after the rotation.
    #[schemars(title = "Offset y", extend("x-unit" = "cm", "x-level" = "advanced"))]
    pub offset_y_cm: f64,
    /// The arena's extent along `x`, from 0. Unset: the range of the tracked
    /// positions.
    #[schemars(
        title = "Arena width",
        range(min = 0.0),
        extend("x-unit" = "cm", "x-level" = "main")
    )]
    pub width_cm: Option<f64>,
    /// The arena's extent along `y`, from 0. Unset: the range of the tracked
    /// positions.
    #[schemars(
        title = "Arena height",
        range(min = 0.0),
        extend("x-unit" = "cm", "x-level" = "main")
    )]
    pub height_cm: Option<f64>,
}

impl Default for Arena {
    fn default() -> Self {
        Self {
            cm_per_px: None,
            origin_x_px: 0.0,
            origin_y_px: 0.0,
            flip_y: false,
            rotation_deg: 0.0,
            offset_x_cm: 0.0,
            offset_y_cm: 0.0,
            width_cm: None,
            height_cm: None,
        }
    }
}

/// How speed is measured and which frames count as moving.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Speed {
    /// The span of the position difference that gives the speed. It becomes
    /// a whole number of neural frames, at least one.
    #[schemars(
        title = "Speed window",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "main")
    )]
    pub window_s: f64,
    /// Frames slower than this are not moving. 0 keeps every frame with a
    /// speed.
    #[schemars(
        title = "Slowest speed",
        range(min = 0.0),
        extend("x-unit" = "cm/s", "x-level" = "main")
    )]
    pub min_cm_s: f64,
    /// Frames faster than this are not moving (tracking jumps). Unset: no
    /// ceiling.
    #[schemars(
        title = "Fastest speed",
        range(min = 0.0),
        extend("x-unit" = "cm/s", "x-level" = "advanced")
    )]
    pub max_cm_s: Option<f64>,
}

impl Default for Speed {
    fn default() -> Self {
        Self {
            window_s: 0.25,
            min_cm_s: 2.0,
            max_cm_s: None,
        }
    }
}

/// The grid of position bins.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Grid {
    /// The side of a square bin. The grid covers the arena from its
    /// lower-left corner; the last bin along an axis may reach past the
    /// arena's far edge.
    #[schemars(
        title = "Bin size",
        range(min = 0.001),
        extend("x-unit" = "cm", "x-level" = "main", "x-changes-test" = true)
    )]
    pub bin_cm: f64,
}

impl Default for Grid {
    fn default() -> Self {
        Self { bin_cm: 3.0 }
    }
}

impl Preprocess {
    /// The first value that is out of its range, as `"<path>: <reason>"`.
    /// The schema's ranges describe the form; this is what a run enforces.
    pub fn check(&self) -> Result<(), String> {
        let finite = |name: &str, v: f64| {
            if v.is_finite() {
                Ok(())
            } else {
                Err(format!("{name}: must be a number"))
            }
        };
        let at_least = |name: &str, v: f64, min: f64| {
            if v.is_finite() && v >= min {
                Ok(())
            } else {
                Err(format!("{name}: must be a number of at least {min}"))
            }
        };
        finite("clock.offset_s", self.clock.offset_s)?;
        if !(self.clock.scale.is_finite() && self.clock.scale > 0.0) {
            return Err("clock.scale: must be a number above 0".into());
        }
        at_least("tracking.max_gap_s", self.tracking.max_gap_s, 0.0)?;
        at_least(
            "tracking.smoothing_window_s",
            self.tracking.smoothing_window_s,
            0.0,
        )?;
        if let Some(s) = self.arena.cm_per_px {
            if !(s.is_finite() && s > 0.0) {
                return Err("arena.cm_per_px: must be a number above 0".into());
            }
        }
        finite("arena.origin_x_px", self.arena.origin_x_px)?;
        finite("arena.origin_y_px", self.arena.origin_y_px)?;
        finite("arena.rotation_deg", self.arena.rotation_deg)?;
        finite("arena.offset_x_cm", self.arena.offset_x_cm)?;
        finite("arena.offset_y_cm", self.arena.offset_y_cm)?;
        for (name, v) in [
            ("arena.width_cm", self.arena.width_cm),
            ("arena.height_cm", self.arena.height_cm),
        ] {
            if let Some(v) = v {
                if !(v.is_finite() && v > 0.0) {
                    return Err(format!("{name}: must be a number above 0"));
                }
            }
        }
        at_least("speed.window_s", self.speed.window_s, 0.0)?;
        at_least("speed.min_cm_s", self.speed.min_cm_s, 0.0)?;
        if let Some(m) = self.speed.max_cm_s {
            at_least("speed.max_cm_s", m, self.speed.min_cm_s)?;
        }
        if !(self.grid.bin_cm.is_finite() && self.grid.bin_cm > 0.0) {
            return Err("grid.bin_cm: must be a number above 0".into());
        }
        Ok(())
    }
}

/// How annotated bouts are cleaned before analyses use them. Both are off at
/// 0, which leaves the bouts as annotated. The annotation files are never
/// changed.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Bouts {
    /// Bouts of one label that overlap or are less than this apart become one
    /// bout. 0: no merging.
    #[schemars(
        title = "Merge bouts closer than",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "main")
    )]
    pub merge_gap_s: f64,
    /// Bouts shorter than this are removed, after merging. 0: none removed.
    #[schemars(
        title = "Remove bouts shorter than",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "main")
    )]
    pub min_bout_s: f64,
}

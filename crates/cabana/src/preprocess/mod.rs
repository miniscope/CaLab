//! Behaviour preprocessing: tracked position on the behaviour camera's clock
//! and in the file's units becomes position (cm), speed (cm/s), grid bins
//! and frame masks on the neural frame clock.
//!
//! * [`clock`]: camera time to neural time, the real frame rate.
//! * [`resample`]: alignment onto the neural frames (never extrapolates,
//!   never crosses a gap longer than the maximum).
//! * [`gaps`]: bridging short stretches of lost tracking.
//! * [`smooth`], [`speed`], [`arena`], [`grid`]: smoothing, speed and its
//!   mask, pixels to arena centimetres, position bins.
//! * [`bouts`]: merging close bouts and removing short ones (annotations,
//!   not position).
//!
//! [`preprocess_behavior`] runs them in this order: arena transform on the
//! raw samples, alignment, gap bridging, smoothing, speed, bins, masks.
//! Everything is a function of the inputs and the parameters, and uses only
//! operations that are bit-identical on every target (see [`detmath`]).
//! Nothing here panics on bad input: errors are [`PreprocessError`].

pub mod arena;
pub mod bouts;
pub mod clock;
pub mod detmath;
pub mod gaps;
pub mod grid;
pub mod resample;
pub mod smooth;
pub mod speed;

use std::collections::HashSet;
use std::fmt;

use serde::Serialize;

use crate::params::preprocess::{Preprocess, Smoothing};

pub use arena::ArenaTransform;
pub use clock::{frame_rate_hz, Clock};
pub use gaps::interpolate_gaps;
pub use grid::{bin_grid, Extent, GridBins, NO_BIN};
pub use resample::{resample_labels, resample_linear, NO_LABEL};
pub use smooth::smooth;
pub use speed::{speed, speed_mask, window_frames};

/// Slack, in seconds, when a span is compared with the maximum gap: a span
/// that is the maximum up to the rounding of its timestamps is within it.
pub(crate) const GAP_TOLERANCE_S: f64 = 1e-9;

/// Why preprocessing refused its input.
#[derive(Clone, Debug, PartialEq)]
pub enum PreprocessError {
    /// Two arrays that must be the same length are not.
    LengthMismatch(&'static str),
    /// Times that must be finite and strictly increasing are not.
    NotIncreasing(&'static str),
    /// Fewer than two frame times.
    TooShort(&'static str),
    /// Positions in pixels and no `arena.cm_per_px`.
    PixelsNeedScale,
    /// No frame has a tracked position inside the extent.
    NoTrackedFrames,
    /// A parameter is out of range.
    BadParam(String),
}

impl fmt::Display for PreprocessError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::LengthMismatch(what) => write!(f, "{what} differ in length"),
            Self::NotIncreasing(what) => {
                write!(f, "{what} must be finite and strictly increasing")
            }
            Self::TooShort(what) => write!(f, "{what} need at least two entries"),
            Self::PixelsNeedScale => write!(
                f,
                "positions are in pixels: set arena.cm_per_px (there is no default scale)"
            ),
            Self::NoTrackedFrames => write!(f, "no frame has a tracked position in the arena"),
            Self::BadParam(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for PreprocessError {}

/// The units of a file's positions.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PositionUnits {
    Px,
    Cm,
}

/// What preprocessing reads: one position series and the two clocks.
#[derive(Clone, Copy, Debug)]
pub struct BehaviorInput<'a> {
    /// The neural frame times (s), on the neural clock.
    pub neural_t: &'a [f64],
    /// The time of each position sample (s), on the behaviour camera's clock.
    pub camera_t: &'a [f64],
    /// The position samples, in `units`; a lost sample is `NaN` in either
    /// coordinate.
    pub x: &'a [f64],
    pub y: &'a [f64],
    pub units: PositionUnits,
    /// The camera frame number of each position sample, for
    /// `tracking.exclude_frames`. `None` is refused when frames are left out.
    pub frames: Option<&'a [i64]>,
}

/// Counts and derived values of a run, for the run record.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PreprocessInfo {
    /// The neural frame rate the durations were converted with (Hz).
    pub fs_hz: f64,
    pub n_frames: usize,
    /// The smoothing window in frames (odd; 1 leaves positions unchanged).
    pub smoothing_window_frames: usize,
    /// The speed window in frames.
    pub speed_window_frames: usize,
    /// Frames with a position after alignment, bridging and smoothing.
    pub n_positioned: usize,
    /// Frames whose position was filled by gap bridging.
    pub n_bridged: usize,
    /// Frames with a speed within the speed bounds.
    pub n_moving: usize,
    pub bins_x: u32,
    pub bins_y: u32,
    /// The extent the bins cover (cm): `[x0, x1, y0, y1]`.
    pub extent_cm: [f64; 4],
}

/// Position, speed, bins and masks, one entry per neural frame.
#[derive(Clone, Debug, PartialEq)]
pub struct Preprocessed {
    /// Smoothed position (cm); `NaN` where untracked.
    pub x_cm: Vec<f64>,
    pub y_cm: Vec<f64>,
    /// Speed (cm/s); `NaN` where its window holds a missing position.
    pub speed_cm_s: Vec<f64>,
    /// The grid bin, `iy × bins_x + ix` ([`NO_BIN`] outside the arena or
    /// untracked).
    pub bin: Vec<i32>,
    /// 1 where the position is tracked and inside the arena extent.
    pub tracked: Vec<u8>,
    /// 1 where the speed is within `speed.min_cm_s` and `speed.max_cm_s`.
    pub moving: Vec<u8>,
    pub info: PreprocessInfo,
}

/// Marks the samples of the frames in `exclude` as lost (`NaN`), before gaps
/// are bridged. `frames` are the samples' camera frame numbers. Frames to leave
/// out with no frame numbers to match them is an error: a sample's index is not
/// its frame number once the file skips rows.
fn leave_out_frames(
    x: &mut [f64],
    y: &mut [f64],
    frames: Option<&[i64]>,
    exclude: &[i64],
) -> Result<(), PreprocessError> {
    if exclude.is_empty() {
        return Ok(());
    }
    let frames = frames.ok_or_else(|| {
        PreprocessError::BadParam(
            "tracking.exclude_frames: needs the position file's frame numbers, which were not given"
                .into(),
        )
    })?;
    let out: HashSet<i64> = exclude.iter().copied().collect();
    for ((a, b), f) in x.iter_mut().zip(y.iter_mut()).zip(frames) {
        if out.contains(f) {
            *a = f64::NAN;
            *b = f64::NAN;
        }
    }
    Ok(())
}

/// A frame is tracked only when both coordinates are.
fn tie_missing(x: &mut [f64], y: &mut [f64]) {
    for (a, b) in x.iter_mut().zip(y.iter_mut()) {
        if !(a.is_finite() && b.is_finite()) {
            *a = f64::NAN;
            *b = f64::NAN;
        }
    }
}

/// The extent of the finite positions.
fn data_extent(x: &[f64], y: &[f64]) -> Option<Extent> {
    let range = |v: &[f64]| {
        v.iter()
            .copied()
            .filter(|a| a.is_finite())
            .fold(None, |r: Option<(f64, f64)>, a| match r {
                None => Some((a, a)),
                Some((lo, hi)) => Some((lo.min(a), hi.max(a))),
            })
    };
    let (x0, x1) = range(x)?;
    let (y0, y1) = range(y)?;
    Some(Extent { x0, x1, y0, y1 })
}

/// Runs the whole chain. See the module docs for the order and
/// [`Preprocess`] for what each parameter means.
pub fn preprocess_behavior(
    input: &BehaviorInput<'_>,
    p: &Preprocess,
) -> Result<Preprocessed, PreprocessError> {
    p.check().map_err(PreprocessError::BadParam)?;
    let n = input.neural_t.len();
    if input.camera_t.len() != input.x.len() || input.x.len() != input.y.len() {
        return Err(PreprocessError::LengthMismatch(
            "position samples and their times",
        ));
    }
    let fs = frame_rate_hz(input.neural_t)?;
    clock::check_increasing("camera times", input.camera_t)?;

    let scale = match (input.units, p.arena.cm_per_px) {
        (PositionUnits::Cm, _) => 1.0,
        (PositionUnits::Px, Some(s)) => s,
        (PositionUnits::Px, None) => return Err(PreprocessError::PixelsNeedScale),
    };
    let origin = match input.units {
        PositionUnits::Px => (p.arena.origin_x_px, p.arena.origin_y_px),
        PositionUnits::Cm => (0.0, 0.0),
    };
    let to_cm = ArenaTransform {
        scale,
        origin,
        flip_y: p.arena.flip_y,
        rotation_deg: p.arena.rotation_deg,
        offset_cm: (p.arena.offset_x_cm, p.arena.offset_y_cm),
    };
    if input.frames.is_some_and(|f| f.len() != input.x.len()) {
        return Err(PreprocessError::LengthMismatch(
            "position samples and their frame numbers",
        ));
    }
    let (mut x, mut y) = (input.x.to_vec(), input.y.to_vec());
    leave_out_frames(&mut x, &mut y, input.frames, &p.tracking.exclude_frames)?;
    tie_missing(&mut x, &mut y);
    let (x, y) = to_cm.apply(&x, &y);

    let clock = Clock {
        offset_s: p.clock.offset_s,
        scale: p.clock.scale,
    };
    let cam_t: Vec<f64> = input.camera_t.iter().map(|&t| clock.to_neural(t)).collect();
    let max_gap = p.tracking.max_gap_s;
    let x = resample_linear(&cam_t, &x, input.neural_t, max_gap)?;
    let y = resample_linear(&cam_t, &y, input.neural_t, max_gap)?;
    let (x, bridged_x) = interpolate_gaps(input.neural_t, &x, max_gap)?;
    let (y, _) = interpolate_gaps(input.neural_t, &y, max_gap)?;
    let n_bridged = bridged_x;
    let x = smooth(&x, fs, p.tracking.smoothing, p.tracking.smoothing_window_s);
    let y = smooth(&y, fs, p.tracking.smoothing, p.tracking.smoothing_window_s);

    let extent = match (p.arena.width_cm, p.arena.height_cm) {
        (Some(w), Some(h)) => Extent {
            x0: 0.0,
            x1: w,
            y0: 0.0,
            y1: h,
        },
        (w, h) => {
            let d = data_extent(&x, &y).ok_or(PreprocessError::NoTrackedFrames)?;
            Extent {
                x0: if w.is_some() { 0.0 } else { d.x0 },
                x1: w.unwrap_or(d.x1),
                y0: if h.is_some() { 0.0 } else { d.y0 },
                y1: h.unwrap_or(d.y1),
            }
        }
    };
    let GridBins { nx, ny, bins } = bin_grid(&x, &y, extent, p.grid.bin_cm)?;
    let tracked: Vec<u8> = bins.iter().map(|&b| u8::from(b != NO_BIN)).collect();
    if !tracked.contains(&1) {
        return Err(PreprocessError::NoTrackedFrames);
    }

    let sp = speed(&x, &y, input.neural_t, fs, p.speed.window_s)?;
    let moving = speed_mask(&sp, p.speed.min_cm_s, p.speed.max_cm_s);
    let info = PreprocessInfo {
        fs_hz: fs,
        n_frames: n,
        smoothing_window_frames: match p.tracking.smoothing {
            Smoothing::None => 1,
            _ => smooth::odd_frames(p.tracking.smoothing_window_s, fs),
        },
        speed_window_frames: speed::window_frames(p.speed.window_s, fs, n),
        n_positioned: x.iter().filter(|v| v.is_finite()).count(),
        n_bridged,
        n_moving: moving.iter().filter(|&&m| m == 1).count(),
        bins_x: nx,
        bins_y: ny,
        extent_cm: [extent.x0, extent.x1, extent.y0, extent.y1],
    };
    Ok(Preprocessed {
        x_cm: x,
        y_cm: y,
        speed_cm_s: sp,
        bin: bins,
        tracked,
        moving,
        info,
    })
}

#[cfg(test)]
mod tests;

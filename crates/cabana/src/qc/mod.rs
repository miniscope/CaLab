//! Quality checks of the recordings. This file checks a tracked position series: lost samples, gaps that
//! preprocessing will not bridge, tracker jumps, speed outliers and dropped
//! camera frames. [`timing`]: the recording clocks. [`behavior`]: annotated epochs; [`frame_labels`], [`labels`]: frame-label files, time markers and the label registry.
//!
//! The checks read the raw samples on the behaviour camera's own clock, before
//! bridging and smoothing hide what they report. Distances are in cm: the
//! file's units times the scale (rotation, flip and offset do not change
//! distances). Positions in pixels with no `arena.cm_per_px` leave the jump
//! and speed checks unmeasured ([`PositionQcReport::speed_measured`]) rather
//! than failing: lost samples, gaps and dropped frames need no scale.
//!
//! A lost sample is `NaN` in either coordinate. A lost run is a gap when it is
//! one preprocessing leaves missing: it reaches the start or end of the
//! series, or the time between the tracked samples around it is longer than
//! `preprocess.tracking.max_gap_s` (the same tolerance as
//! [`crate::preprocess::interpolate_gaps`]). Preprocessing measures that span
//! between neural frames, which can exceed the camera-clock span by up to one
//! neural frame interval on each side.

use serde::Serialize;

pub mod behavior;
pub mod frame_labels;
pub mod labels;
pub mod timing;

/// A check's outcome by CaBaNA's rules: fail when a share of frames, steps,
/// epochs or cells passes its limit; warn where the finding is worth review
/// but the data may be fine.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    Pass,
    Warn,
    Fail,
}

use crate::params::{preprocess::Preprocess, qc::PositionQc};
use crate::preprocess::clock::check_increasing;
use crate::preprocess::{PositionUnits, PreprocessError, GAP_TOLERANCE_S};

/// Flag bit of a lost sample inside a stretch preprocessing bridges.
pub const FLAG_LOST: u8 = 1;
/// Flag bit of a lost sample inside a gap (not bridged).
pub const FLAG_GAP: u8 = 2;
/// Flag bit of the sample a tracker jump lands on.
pub const FLAG_JUMP: u8 = 4;
/// Flag bit of the sample a speed outlier lands on.
pub const FLAG_FAST: u8 = 8;
/// Flag bit of the first sample after dropped camera frames.
pub const FLAG_DROPPED: u8 = 16;

/// What a check found.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EventKind {
    /// A lost run that preprocessing bridges.
    Lost,
    /// A lost run that stays missing.
    Gap,
    /// Camera frames dropped: one long interval between samples.
    Dropped,
    /// A tracker jump (merged with the jump back).
    Jump,
    /// A speed outlier below the jump speed.
    Fast,
}

/// One problem, located in time and in samples.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct QcEvent {
    pub kind: EventKind,
    /// Camera time of the event's first and last sample (s). For a lost run
    /// these are the lost samples; for a jump, the sample before the first
    /// jump and the last landing sample.
    pub start_s: f64,
    pub stop_s: f64,
    /// Sample indices of the same two ends.
    pub first_sample: usize,
    pub last_sample: usize,
    /// `Lost`, `Gap`: lost samples; `Dropped`: the interval (s); `Jump`:
    /// the largest distance (cm) of its transitions; `Fast`: the peak speed
    /// (cm/s). `NaN` for a jump or outlier when speed is unmeasured (never
    /// emitted then).
    pub value: f64,
}

/// Whether a check passed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Ok,
    /// The check found something (lost: more than `qc.max_lost_fraction`).
    Flagged,
    /// The check could not run (no scale for pixel positions).
    NotMeasured,
}

/// The counts of a run.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PositionQcReport {
    pub n_samples: usize,
    /// First to last sample time (s).
    pub duration_s: f64,
    /// Camera frame rate: the reciprocal of the median interval (Hz).
    pub fps_hz: f64,
    pub n_lost: usize,
    pub lost_fraction: f64,
    pub lost_status: Status,
    /// Lost runs inside a stretch preprocessing bridges, and their samples.
    pub n_bridged_runs: usize,
    pub n_bridged_samples: usize,
    /// Lost runs that stay missing, their samples and the longest one (s,
    /// first to last lost sample plus one interval).
    pub n_gaps: usize,
    pub n_gap_samples: usize,
    pub longest_gap_s: f64,
    pub gap_status: Status,
    pub n_dropped: usize,
    pub dropped_status: Status,
    /// Whether jumps and speed outliers could be measured (a scale exists).
    pub speed_measured: bool,
    pub n_jumps: usize,
    pub jump_status: Status,
    pub n_fast: usize,
    pub fast_status: Status,
}

/// The outcome: counts, the events, and one flag byte per sample (the `FLAG_`
/// bits) for drawing.
#[derive(Clone, Debug, PartialEq)]
pub struct QcResult {
    pub report: PositionQcReport,
    pub events: Vec<QcEvent>,
    pub flags: Vec<u8>,
}

/// Runs the checks. `camera_t` are the sample times (s), strictly increasing;
/// `x` and `y` the positions in `units`. `pre` supplies the scale and the
/// longest bridged gap, `qc` the thresholds.
pub fn position_qc(
    camera_t: &[f64],
    x: &[f64],
    y: &[f64],
    units: PositionUnits,
    pre: &Preprocess,
    qc: &PositionQc,
) -> Result<QcResult, PreprocessError> {
    pre.check().map_err(PreprocessError::BadParam)?;
    qc.check().map_err(PreprocessError::BadParam)?;
    if camera_t.len() != x.len() || x.len() != y.len() {
        return Err(PreprocessError::LengthMismatch(
            "position samples and their times",
        ));
    }
    if camera_t.len() < 2 {
        return Err(PreprocessError::TooShort("position samples"));
    }
    check_increasing("camera times", camera_t)?;
    let n = camera_t.len();
    let scale = match (units, pre.arena.cm_per_px) {
        (PositionUnits::Cm, _) => Some(1.0),
        (PositionUnits::Px, s) => s,
    };
    let lost: Vec<bool> = x
        .iter()
        .zip(y)
        .map(|(a, b)| !(a.is_finite() && b.is_finite()))
        .collect();
    let dts: Vec<f64> = camera_t.windows(2).map(|w| w[1] - w[0]).collect();
    let median_dt = calab_numerics::quantile::quantile(&dts, 0.5);
    let mut flags = vec![0u8; n];
    let mut events = Vec::new();

    // Lost runs.
    let (mut n_bridged_runs, mut n_bridged_samples) = (0, 0);
    let (mut n_gaps, mut n_gap_samples, mut longest_gap_s) = (0, 0, 0.0f64);
    let mut a = 0;
    while a < n {
        if !lost[a] {
            a += 1;
            continue;
        }
        let mut b = a;
        while b < n && lost[b] {
            b += 1;
        }
        let bridged = a > 0
            && b < n
            && camera_t[b] - camera_t[a - 1] <= pre.tracking.max_gap_s + GAP_TOLERANCE_S;
        let kind = if bridged {
            n_bridged_runs += 1;
            n_bridged_samples += b - a;
            EventKind::Lost
        } else {
            n_gaps += 1;
            n_gap_samples += b - a;
            longest_gap_s = longest_gap_s.max(camera_t[b - 1] - camera_t[a] + median_dt);
            EventKind::Gap
        };
        let bit = if bridged { FLAG_LOST } else { FLAG_GAP };
        for f in &mut flags[a..b] {
            *f |= bit;
        }
        events.push(QcEvent {
            kind,
            start_s: camera_t[a],
            stop_s: camera_t[b - 1],
            first_sample: a,
            last_sample: b - 1,
            value: (b - a) as f64,
        });
        a = b;
    }
    let n_lost = lost.iter().filter(|&&l| l).count();

    // Dropped camera frames.
    let mut n_dropped = 0;
    for i in 1..n {
        let dt = camera_t[i] - camera_t[i - 1];
        if dt > qc.dropped_frame_factor * median_dt {
            n_dropped += 1;
            flags[i] |= FLAG_DROPPED;
            events.push(QcEvent {
                kind: EventKind::Dropped,
                start_s: camera_t[i - 1],
                stop_s: camera_t[i],
                first_sample: i - 1,
                last_sample: i,
                value: dt,
            });
        }
    }

    // Jumps and speed outliers between tracked samples at most one bridgeable
    // stretch apart.
    let (mut n_jumps, mut n_fast) = (0, 0);
    if let Some(scale) = scale {
        let mut jumps: Vec<QcEvent> = Vec::new();
        let mut fasts: Vec<QcEvent> = Vec::new();
        let mut prev: Option<usize> = None;
        for j in 0..n {
            if lost[j] {
                continue;
            }
            if let Some(i) = prev {
                let dt = camera_t[j] - camera_t[i];
                if dt <= pre.tracking.max_gap_s + GAP_TOLERANCE_S {
                    let (dx, dy) = (x[j] - x[i], y[j] - y[i]);
                    let dist = (dx * dx + dy * dy).sqrt() * scale;
                    let speed = dist / dt;
                    let (kind, bit, bucket, value) = if speed > qc.jump_speed_cm_s {
                        (EventKind::Jump, FLAG_JUMP, &mut jumps, dist)
                    } else if speed > qc.max_speed_cm_s {
                        (EventKind::Fast, FLAG_FAST, &mut fasts, speed)
                    } else {
                        prev = Some(j);
                        continue;
                    };
                    flags[j] |= bit;
                    merge_into(bucket, kind, camera_t, i, j, value, qc.event_merge_s);
                }
            }
            prev = Some(j);
        }
        n_jumps = jumps.len();
        n_fast = fasts.len();
        events.extend(jumps);
        events.extend(fasts);
    }
    events.sort_by(|p, q| {
        p.start_s
            .total_cmp(&q.start_s)
            .then(p.first_sample.cmp(&q.first_sample))
    });

    let measured = scale.is_some();
    let count_status = |c: usize| if c == 0 { Status::Ok } else { Status::Flagged };
    let speed_status = |c: usize| {
        if measured {
            count_status(c)
        } else {
            Status::NotMeasured
        }
    };
    let lost_fraction = n_lost as f64 / n as f64;
    let report = PositionQcReport {
        n_samples: n,
        duration_s: camera_t[n - 1] - camera_t[0],
        fps_hz: 1.0 / median_dt,
        n_lost,
        lost_fraction,
        lost_status: if lost_fraction > qc.max_lost_fraction {
            Status::Flagged
        } else {
            Status::Ok
        },
        n_bridged_runs,
        n_bridged_samples,
        n_gaps,
        n_gap_samples,
        longest_gap_s,
        gap_status: count_status(n_gaps),
        n_dropped,
        dropped_status: count_status(n_dropped),
        speed_measured: measured,
        n_jumps,
        jump_status: speed_status(n_jumps),
        n_fast,
        fast_status: speed_status(n_fast),
    };
    Ok(QcResult {
        report,
        events,
        flags,
    })
}

/// Adds the transition from sample `i` to `j` to the last event of `bucket`
/// when it starts within `merge_s` of that event's end, else as a new event.
fn merge_into(
    bucket: &mut Vec<QcEvent>,
    kind: EventKind,
    t: &[f64],
    i: usize,
    j: usize,
    value: f64,
    merge_s: f64,
) {
    if let Some(last) = bucket.last_mut() {
        if t[i] - last.stop_s <= merge_s {
            last.stop_s = t[j];
            last.last_sample = j;
            last.value = last.value.max(value);
            return;
        }
    }
    bucket.push(QcEvent {
        kind,
        start_s: t[i],
        stop_s: t[j],
        first_sample: i,
        last_sample: j,
        value,
    });
}

#[cfg(test)]
mod tests;

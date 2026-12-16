//! Quality checks of the recordings. This file checks a tracked position
//! series by CaBaNA's rules: lost samples, the longest lost stretch and tracker
//! jumps. Lost runs split into bridged and not bridged, and dropped camera
//! frames, are listed for display; the dropped-frame verdict is
//! [`timing`]'s. [`timing`]: the recording clocks. [`behavior`]: annotated
//! epochs; [`frame_labels`], [`labels`]: frame-label files, time markers and
//! the label registry.
//!
//! Ported from CaBaNA's GUI (`lib/qc.ts` `positionQc`, `lib/qc-segments.ts`
//! `positionSegments`, `lib/position-corrections.ts` `jumpRows`).
//! `tests/fixtures/qc_position.json` holds CaBaNA's outputs;
//! `tests/qc_position.rs` checks this module against them.
//!
//! The checks read the raw samples on the behaviour camera's own clock, before
//! bridging and smoothing hide what they report, and before
//! `preprocess.tracking.exclude_frames`. Distances are in cm: the file's units
//! times the scale (rotation, flip and offset do not change distances).
//! Positions in pixels with no `arena.cm_per_px` leave the jump check
//! unmeasured ([`PositionQcReport::speed_measured`]) rather than failing: lost
//! samples and stretches need no scale.
//!
//! A lost sample is `NaN` in either coordinate. Speed is measured only between
//! neighboring tracked samples, never across a lost stretch, bridged or not.
//! A jump is a step faster than `qc.max_speed_cm_s`; steps at most two samples
//! apart are one jump, so a jump away and back is listed once. A lost run is
//! a gap when it is one preprocessing leaves missing: it reaches the start or
//! end of the series, or the time between the tracked samples around it is
//! longer than `preprocess.tracking.max_gap_s` (the same tolerance as
//! [`crate::preprocess::interpolate_gaps`]).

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
/// Flag bit of the sample a step faster than the speed limit lands on.
pub const FLAG_JUMP: u8 = 4;
// Bit 8 marked speed outliers below the jump speed; the tier is gone and the
// bit stays unused.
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
    /// Steps faster than the speed limit, at most two samples apart.
    Jump,
}

/// One problem, located in time and in samples.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct QcEvent {
    pub kind: EventKind,
    /// Camera time of the event's first and last sample (s). For a lost run
    /// these are the lost samples; for a jump, the sample before the first
    /// fast step and the last landing sample.
    pub start_s: f64,
    pub stop_s: f64,
    /// Sample indices of the same two ends.
    pub first_sample: usize,
    pub last_sample: usize,
    /// `Lost`, `Gap`: lost samples; `Dropped`: the interval (s); `Jump`: the
    /// fastest step (cm/s).
    pub value: f64,
}

/// The samples a jump replaces: those between the last good sample before it
/// and the first good one after it. A single step has none, because the animal
/// (or the tracker) moved and stayed. Empty for other events.
pub fn jump_rows(event: &QcEvent) -> Vec<usize> {
    if event.kind != EventKind::Jump {
        return Vec::new();
    }
    (event.first_sample + 1..event.last_sample).collect()
}

/// The counts and verdicts of a run.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PositionQcReport {
    pub n_samples: usize,
    /// First to last sample time (s).
    pub duration_s: f64,
    /// Camera frame rate: the reciprocal of the median interval (Hz).
    pub fps_hz: f64,
    /// Time between camera frames over the whole record (s); the length of a
    /// lost stretch is its samples times this.
    pub mean_interval_s: f64,
    pub n_lost: usize,
    pub lost_fraction: f64,
    /// Fail when `lost_fraction` is over `qc.max_lost_fraction`.
    pub lost_verdict: Verdict,
    /// The longest run of lost samples, bridged or not, and its length (s).
    pub longest_lost_samples: usize,
    pub longest_lost_s: f64,
    /// Warn when `longest_lost_s` is over `qc.max_lost_stretch_s`.
    pub lost_stretch_verdict: Verdict,
    /// Display only: lost runs inside a stretch preprocessing bridges, and
    /// their samples.
    pub n_bridged_runs: usize,
    pub n_bridged_samples: usize,
    /// Display only: lost runs that stay missing, and their samples.
    pub n_gaps: usize,
    pub n_gap_samples: usize,
    /// Display only: camera frames dropped (the timing check gives the
    /// verdict).
    pub n_dropped: usize,
    /// Whether the jump check could be measured (a scale exists).
    pub speed_measured: bool,
    /// Steps between neighboring tracked samples.
    pub n_steps: usize,
    /// Steps faster than `qc.max_speed_cm_s`.
    pub n_jumps: usize,
    pub jump_fraction: f64,
    /// The fastest step (cm/s); `None` when unmeasured.
    pub fastest_cm_s: Option<f64>,
    /// Fail when `jump_fraction` is over `qc.max_jump_fraction`; `None` when
    /// unmeasured.
    pub jump_verdict: Option<Verdict>,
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
    let mean_dt = (camera_t[n - 1] - camera_t[0]) / (n - 1) as f64;
    let mut flags = vec![0u8; n];
    let mut events = Vec::new();

    // Lost runs.
    let (mut n_bridged_runs, mut n_bridged_samples) = (0, 0);
    let (mut n_gaps, mut n_gap_samples, mut longest_lost) = (0, 0, 0);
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
        longest_lost = longest_lost.max(b - a);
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

    // Jumps: steps between neighboring tracked samples faster than the limit.
    let (mut n_steps, mut n_jumps, mut fastest) = (0, 0, 0.0f64);
    if let Some(scale) = scale {
        let mut jumps: Vec<QcEvent> = Vec::new();
        for i in 1..n {
            if lost[i] || lost[i - 1] {
                continue;
            }
            let dt = camera_t[i] - camera_t[i - 1];
            let dist = (x[i] - x[i - 1]).hypot(y[i] - y[i - 1]) * scale;
            let speed = dist / dt;
            n_steps += 1;
            fastest = fastest.max(speed);
            if speed <= qc.max_speed_cm_s {
                continue;
            }
            n_jumps += 1;
            flags[i] |= FLAG_JUMP;
            match jumps.last_mut() {
                Some(j) if i - j.last_sample <= 2 => {
                    j.last_sample = i;
                    j.stop_s = camera_t[i];
                    j.value = j.value.max(speed);
                }
                _ => jumps.push(QcEvent {
                    kind: EventKind::Jump,
                    start_s: camera_t[i - 1],
                    stop_s: camera_t[i],
                    first_sample: i - 1,
                    last_sample: i,
                    value: speed,
                }),
            }
        }
        events.extend(jumps);
    }
    events.sort_by(|p, q| {
        p.start_s
            .total_cmp(&q.start_s)
            .then(p.first_sample.cmp(&q.first_sample))
    });

    let measured = scale.is_some();
    let verdict = |fail: bool| if fail { Verdict::Fail } else { Verdict::Pass };
    let lost_fraction = n_lost as f64 / n as f64;
    let jump_fraction = n_jumps as f64 / n_steps.max(1) as f64;
    let longest_lost_s = longest_lost as f64 * mean_dt;
    let report = PositionQcReport {
        n_samples: n,
        duration_s: camera_t[n - 1] - camera_t[0],
        fps_hz: 1.0 / median_dt,
        mean_interval_s: mean_dt,
        n_lost,
        lost_fraction,
        lost_verdict: verdict(lost_fraction > qc.max_lost_fraction),
        longest_lost_samples: longest_lost,
        longest_lost_s,
        lost_stretch_verdict: if longest_lost_s > qc.max_lost_stretch_s {
            Verdict::Warn
        } else {
            Verdict::Pass
        },
        n_bridged_runs,
        n_bridged_samples,
        n_gaps,
        n_gap_samples,
        n_dropped,
        speed_measured: measured,
        n_steps,
        n_jumps,
        jump_fraction,
        fastest_cm_s: measured.then_some(fastest),
        jump_verdict: measured.then(|| verdict(jump_fraction > qc.max_jump_fraction)),
    };
    Ok(QcResult {
        report,
        events,
        flags,
    })
}

#[cfg(test)]
mod tests;

//! Timing checks of the recording clocks: dropped frames and jitter in a
//! timestamp series, the frame counts of the neural files against their
//! timestamps, and how much of the neural recording the behavior camera covers.
//!
//! Ported from CaBaNA's GUI (`lib/framework.ts` `timingReport`, `lib/qc.ts`
//! `timingChecks`, `alignmentChecks` and `clockProgress`), with its limits.
//! `tests/fixtures/qc_timing.json` holds CaBaNA's outputs; `tests/qc_timing.rs`
//! checks this module against them.

use serde::Serialize;

use super::Verdict;
use crate::preprocess::PreprocessError;

/// An interval longer than this many median intervals hides dropped frames.
pub const DROPPED_FACTOR: f64 = 1.5;
/// A clock warns when more than this fraction of its frames were dropped.
pub const MAX_DROPPED_FRACTION: f64 = 0.01;
/// A clock warns when its interval jitter exceeds this fraction of a frame.
pub const MAX_JITTER_FRAMES: f64 = 0.25;
/// The camera warns when more than this fraction of neural frames fall
/// outside its recording.
pub const MAX_OUTSIDE_FRACTION: f64 = 0.01;

/// How regular one clock's frame times are.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct TimingReport {
    pub n_frames: usize,
    /// The reciprocal of the median interval (Hz).
    pub fs_median_hz: f64,
    /// Frames per second over the whole record (Hz).
    pub fs_mean_hz: f64,
    /// Frames estimated lost in the gaps.
    pub n_dropped: usize,
    /// `n_dropped / (n_frames + n_dropped)`.
    pub dropped_fraction: f64,
    /// Time (s) of the frame before each gap, and the frames lost in it:
    /// `round(interval / median) - 1`, at least 1, rounding half to even.
    pub gap_start_s: Vec<f64>,
    pub gap_frames: Vec<usize>,
    /// Standard deviation of the intervals that are not gaps (s).
    pub jitter_s: f64,
    /// `MAX_JITTER_FRAMES` of a median frame (s).
    pub jitter_limit_s: f64,
    /// Warn above `MAX_DROPPED_FRACTION` dropped or `jitter_limit_s` jitter.
    pub verdict: Verdict,
}

/// The timing report of frame times `t` (s). Errors with fewer than two
/// times, or when the median interval is not positive.
pub fn timing_report(t: &[f64]) -> Result<TimingReport, PreprocessError> {
    let n = t.len();
    if n < 2 {
        return Err(PreprocessError::TooShort("time stamps"));
    }
    let dt: Vec<f64> = t.windows(2).map(|w| w[1] - w[0]).collect();
    let med = median(&dt);
    if med.is_nan() || med <= 0.0 {
        return Err(PreprocessError::NotIncreasing("time stamps"));
    }
    let (mut gap_start_s, mut gap_frames, mut regular) = (Vec::new(), Vec::new(), Vec::new());
    for (i, &d) in dt.iter().enumerate() {
        if d > DROPPED_FACTOR * med {
            gap_start_s.push(t[i]);
            gap_frames.push(((d / med).round_ties_even() - 1.0).max(1.0) as usize);
        } else {
            regular.push(d);
        }
    }
    let n_dropped: usize = gap_frames.iter().sum();
    let k = regular.len().max(1) as f64;
    let mean = regular.iter().sum::<f64>() / k;
    let jitter_s = (regular.iter().map(|d| (d - mean).powi(2)).sum::<f64>() / k).sqrt();
    let jitter_limit_s = MAX_JITTER_FRAMES * med;
    let dropped_fraction = n_dropped as f64 / (n + n_dropped) as f64;
    let warn = dropped_fraction > MAX_DROPPED_FRACTION || jitter_s > jitter_limit_s;
    Ok(TimingReport {
        n_frames: n,
        fs_median_hz: 1.0 / med,
        fs_mean_hz: if t[n - 1] > t[0] {
            (n - 1) as f64 / (t[n - 1] - t[0])
        } else {
            1.0 / med
        },
        n_dropped,
        dropped_fraction,
        gap_start_s,
        gap_frames,
        jitter_s,
        jitter_limit_s,
        verdict: if warn { Verdict::Warn } else { Verdict::Pass },
    })
}

/// The median of `v` (not empty), the mean of the middle two for an even length.
fn median(v: &[f64]) -> f64 {
    let mut s = v.to_vec();
    s.sort_by(f64::total_cmp);
    let m = s.len() / 2;
    if s.len() % 2 == 1 {
        s[m]
    } else {
        (s[m - 1] + s[m]) / 2.0
    }
}

/// Whether each neural file has one frame per timestamp row.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FrameCounts {
    pub n_timestamps: usize,
    /// Indices into the counts of the files that differ.
    pub mismatched: Vec<usize>,
    /// Fail when any file differs.
    pub verdict: Verdict,
}

/// Compares the frame count of each neural file with the timestamp rows.
pub fn frame_counts(n_timestamps: usize, counts: &[usize]) -> FrameCounts {
    let mismatched: Vec<usize> = (0..counts.len())
        .filter(|&i| counts[i] != n_timestamps)
        .collect();
    let verdict = if mismatched.is_empty() {
        Verdict::Pass
    } else {
        Verdict::Fail
    };
    FrameCounts {
        n_timestamps,
        mismatched,
        verdict,
    }
}

/// How much of the neural recording the behavior camera covers.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CameraCoverage {
    /// First and last neural and camera times (s, neural clock).
    pub neural_start_s: f64,
    pub neural_stop_s: f64,
    pub camera_start_s: f64,
    pub camera_stop_s: f64,
    /// Neural frames before the camera's first frame or after its last:
    /// they get no position.
    pub n_outside: usize,
    pub outside_fraction: f64,
    /// Warn above `MAX_OUTSIDE_FRACTION`.
    pub verdict: Verdict,
}

/// Neural frame times `neural_t` against camera times `camera_t`, both on
/// the neural clock (after the clock offset and scale). Errors when either
/// is empty.
pub fn camera_coverage(
    neural_t: &[f64],
    camera_t: &[f64],
) -> Result<CameraCoverage, PreprocessError> {
    let (Some(&n0), Some(&n1)) = (neural_t.first(), neural_t.last()) else {
        return Err(PreprocessError::TooShort("neural times"));
    };
    let (Some(&c0), Some(&c1)) = (camera_t.first(), camera_t.last()) else {
        return Err(PreprocessError::TooShort("camera times"));
    };
    let n_outside = neural_t.iter().filter(|&&t| t < c0 || t > c1).count();
    let outside_fraction = n_outside as f64 / neural_t.len() as f64;
    Ok(CameraCoverage {
        neural_start_s: n0,
        neural_stop_s: n1,
        camera_start_s: c0,
        camera_stop_s: c1,
        n_outside,
        outside_fraction,
        verdict: if outside_fraction > MAX_OUTSIDE_FRACTION {
            Verdict::Warn
        } else {
            Verdict::Pass
        },
    })
}

/// Both clocks on one time axis, for plotting each frame's place in its own
/// recording (0 to 100%). The times of `a` and `b` merged in order (`a`
/// first on ties), and per merged time the percent of the clock it came from;
/// `None` for the other clock.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ClockProgress {
    pub t: Vec<f64>,
    pub a_pct: Vec<Option<f64>>,
    pub b_pct: Vec<Option<f64>>,
}

/// See [`ClockProgress`]. `a` and `b` are sorted times.
pub fn clock_progress(a: &[f64], b: &[f64]) -> ClockProgress {
    let ka = 100.0 / a.len().saturating_sub(1).max(1) as f64;
    let kb = 100.0 / b.len().saturating_sub(1).max(1) as f64;
    let mut out = ClockProgress {
        t: Vec::with_capacity(a.len() + b.len()),
        a_pct: Vec::with_capacity(a.len() + b.len()),
        b_pct: Vec::with_capacity(a.len() + b.len()),
    };
    let (mut i, mut j) = (0, 0);
    while i < a.len() || j < b.len() {
        if j >= b.len() || (i < a.len() && a[i] <= b[j]) {
            out.t.push(a[i]);
            out.a_pct.push(Some(ka * i as f64));
            out.b_pct.push(None);
            i += 1;
        } else {
            out.t.push(b[j]);
            out.a_pct.push(None);
            out.b_pct.push(Some(kb * j as f64));
            j += 1;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn regular_clock_passes_and_gaps_count_their_frames() {
        let t: Vec<f64> = (0..100).map(|i| i as f64 / 10.0).collect();
        let r = timing_report(&t).unwrap();
        assert_eq!((r.n_dropped, r.verdict), (0, Verdict::Pass));

        // a 0.3 s interval at 10 Hz hides 2 frames: 2 of 102 is over 1%
        let mut g = t.clone();
        for v in &mut g[50..] {
            *v += 0.2;
        }
        let r = timing_report(&g).unwrap();
        assert_eq!((r.gap_frames.clone(), r.verdict), (vec![2], Verdict::Warn));
        assert_eq!(r.gap_start_s, vec![g[49]]);
    }

    #[test]
    fn errors_instead_of_panicking() {
        assert!(timing_report(&[1.0]).is_err());
        assert!(timing_report(&[1.0, 1.0, 1.0]).is_err());
        assert!(camera_coverage(&[], &[0.0]).is_err());
        assert!(camera_coverage(&[0.0], &[]).is_err());
    }

    #[test]
    fn frame_counts_fail_on_any_difference() {
        assert_eq!(frame_counts(10, &[10, 10]).verdict, Verdict::Pass);
        let c = frame_counts(10, &[10, 9, 11]);
        assert_eq!((c.mismatched, c.verdict), (vec![1, 2], Verdict::Fail));
    }

    #[test]
    fn coverage_warns_only_above_one_percent() {
        let n: Vec<f64> = (0..100).map(f64::from).collect();
        assert_eq!(
            camera_coverage(&n, &n[..99]).unwrap().verdict,
            Verdict::Pass
        );
        let c = camera_coverage(&n, &n[..98]).unwrap();
        assert_eq!((c.n_outside, c.verdict), (2, Verdict::Warn));
    }

    #[test]
    fn clock_progress_merges_both_clocks() {
        let p = clock_progress(&[0.0, 1.0], &[0.5]);
        assert_eq!(p.t, vec![0.0, 0.5, 1.0]);
        assert_eq!(p.a_pct, vec![Some(0.0), None, Some(100.0)]);
        assert_eq!(p.b_pct, vec![None, Some(0.0), None]);
    }
}

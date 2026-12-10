//! The minimum circular shift chosen from the data, as the CaBaNA framework
//! does (`AutoNullTimescale` in `cabana/_selectors_null.py`): a shift shorter
//! than the slowest structure in the neural signal or the behaviour leaves
//! shifted copies overlapping the real alignment, so the null sits too close to
//! the observed value.
//!
//! The autocorrelation time of a series is the first lag `k ≥ 1` at which its
//! normalised autocorrelation falls below `1/e`, over the frames where it is
//! valid: the series is demeaned with its valid mean, the autocovariance at
//! lag `k` is the sum of `x[t]·x[t+k]` over valid pairs divided by their
//! number, and lags with fewer than 10 valid pairs are not trusted. If it never
//! falls below `1/e` within [`MAX_LAG_S`] the time is `MAX_LAG_S`.
//!
//! The minimum shift is `multiple × max(τ_neural, τ_behaviour)`, raised to
//! `floor_s` and capped at `max_fraction` of the session, rounded to 1 ms.
//! `τ_neural` is the median over cells; `τ_behaviour` the occupancy-weighted
//! mean over the states (behaviours, or position bins).
//!
//! Differences from the framework: the sums are taken directly rather than by
//! FFT, stopping at the first lag below `1/e`, so the cost grows with the
//! autocorrelation time and native and WASM give the same bits. The result can
//! differ from the framework's only where `r[k]` lies within round-off of `1/e`.

use serde::Serialize;

use crate::params::{MinShiftRule, Null};

/// The longest lag searched, s.
pub const MAX_LAG_S: f64 = 60.0;
/// Lags with fewer valid pairs are not trusted.
const MIN_PAIRS: u64 = 10;

/// An autocorrelation time.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Tau {
    /// Seconds.
    pub s: f64,
    /// True when the autocorrelation never fell below `1/e` within
    /// [`MAX_LAG_S`], so `s` is that cap.
    pub capped: bool,
}

/// The autocorrelation time of `x` (one sample per frame) over the frames
/// where `valid` is set and `x` is finite; `None` when fewer than two frames
/// are valid or the series has no variance there.
pub fn autocorrelation_time(x: &[f64], valid: &[bool], fs: f64) -> Option<Tau> {
    let n = x.len();
    let ok: Vec<bool> = (0..n).map(|t| valid[t] && x[t].is_finite()).collect();
    let n_ok = ok.iter().filter(|&&v| v).count();
    if n_ok < 2 {
        return None;
    }
    let mean = (0..n).filter(|&t| ok[t]).map(|t| x[t]).sum::<f64>() / n_ok as f64;
    let xc: Vec<f64> = (0..n)
        .map(|t| if ok[t] { x[t] - mean } else { 0.0 })
        .collect();
    let lag_cov = |k: usize| -> Option<f64> {
        let (mut sum, mut pairs) = (0.0, 0u64);
        for t in 0..n - k {
            if ok[t] && ok[t + k] {
                sum += xc[t] * xc[t + k];
                pairs += 1;
            }
        }
        (pairs >= MIN_PAIRS).then(|| sum / pairs as f64)
    };
    let c0 = lag_cov(0)?;
    let peak = xc.iter().fold(0.0_f64, |m, v| m.max(v.abs()));
    if !(c0.is_finite() && c0 > 1e-12 * peak.powi(2).max(1.0)) {
        return None;
    }
    let max_lag = ((MAX_LAG_S * fs).round() as usize).min(n - 1);
    let threshold = libm::exp(-1.0);
    for k in 1..=max_lag {
        if lag_cov(k).is_some_and(|c| c / c0 < threshold) {
            return Some(Tau {
                s: k as f64 / fs,
                capped: false,
            });
        }
    }
    Some(Tau {
        s: MAX_LAG_S,
        capped: true,
    })
}

/// The median autocorrelation time over the cells of `activity` (`n_cells`
/// rows of `valid.len()` samples) that have one.
pub fn neural_time(activity: &[f64], n_cells: usize, valid: &[bool], fs: f64) -> Option<Tau> {
    let n = valid.len();
    let taus: Vec<Tau> = (0..n_cells)
        .filter_map(|c| autocorrelation_time(&activity[c * n..(c + 1) * n], valid, fs))
        .collect();
    if taus.is_empty() {
        return None;
    }
    let mut s: Vec<f64> = taus.iter().map(|t| t.s).collect();
    s.sort_by(f64::total_cmp);
    let m = s.len();
    let median = if m % 2 == 1 {
        s[m / 2]
    } else {
        (s[m / 2 - 1] + s[m / 2]) / 2.0
    };
    Some(Tau {
        s: median,
        capped: taus.iter().any(|t| t.capped),
    })
}

/// The occupancy-weighted mean autocorrelation time of the 0/1 indicators of
/// `n_states` states over the frames where `valid` is set; `holds(s, t)` says
/// whether state `s` holds at frame `t`. States with no variance are skipped.
pub fn state_time(
    n_states: usize,
    holds: impl Fn(usize, usize) -> bool,
    valid: &[bool],
    fs: f64,
) -> Option<Tau> {
    let n = valid.len();
    let (mut sum, mut weight, mut capped) = (0.0, 0.0, false);
    for s in 0..n_states {
        let x: Vec<f64> = (0..n).map(|t| f64::from(u8::from(holds(s, t)))).collect();
        let occ = (0..n).filter(|&t| valid[t] && x[t] != 0.0).count();
        if occ == 0 {
            continue;
        }
        if let Some(tau) = autocorrelation_time(&x, valid, fs) {
            sum += tau.s * occ as f64;
            weight += occ as f64;
            capped |= tau.capped;
        }
    }
    (weight > 0.0).then(|| Tau {
        s: sum / weight,
        capped,
    })
}

/// How the rule's bounds changed the minimum shift.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Bound {
    /// Neither bound applied.
    None,
    /// Raised to the floor.
    Floor,
    /// Capped at the fraction of the session.
    Cap,
}

/// A minimum shift chosen by the rule, with what it was chosen from.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct AutoShift {
    /// Neural autocorrelation time, s; `NaN` when no cell has one.
    pub tau_neural_s: f64,
    /// Behaviour autocorrelation time, s; `NaN` when not used or no state has one.
    pub tau_behavior_s: f64,
    /// True when an autocorrelation time stopped at [`MAX_LAG_S`].
    pub tau_capped: bool,
    /// `multiple × max(τ)`, s, before the bounds.
    pub raw_s: f64,
    /// The chosen minimum shift, s.
    pub min_shift_s: f64,
    /// Which bound applied.
    pub bound: Bound,
}

/// The rule's minimum shift from `neural` and `behavior` autocorrelation
/// times; `None` when neither exists (the caller falls back to the fixed
/// value). `duration_s` is the whole session.
pub fn auto_shift(
    neural: Option<Tau>,
    behavior: Option<Tau>,
    multiple: f64,
    floor_s: f64,
    max_fraction: f64,
    duration_s: f64,
) -> Option<AutoShift> {
    let longest = [neural, behavior]
        .iter()
        .flatten()
        .map(|t| t.s)
        .fold(None, |m: Option<f64>, s| Some(m.map_or(s, |m| m.max(s))))?;
    let raw = multiple * longest;
    let cap = max_fraction * duration_s;
    let (mut v, mut bound) = if raw < floor_s {
        (floor_s, Bound::Floor)
    } else {
        (raw, Bound::None)
    };
    if v > cap {
        (v, bound) = (cap, Bound::Cap);
    }
    Some(AutoShift {
        tau_neural_s: neural.map_or(f64::NAN, |t| t.s),
        tau_behavior_s: behavior.map_or(f64::NAN, |t| t.s),
        tau_capped: neural.is_some_and(|t| t.capped) || behavior.is_some_and(|t| t.capped),
        raw_s: raw,
        min_shift_s: (v * 1000.0).round() / 1000.0,
        bound,
    })
}

/// The smallest shift of a run, in frames and seconds, with how it was set.
#[derive(Clone, Debug, PartialEq)]
pub struct MinShift {
    /// Frames, `round(s × fs)`.
    pub frames: u32,
    /// Seconds.
    pub s: f64,
    /// What the autocorrelation rule found; `None` under the fixed rule or
    /// when it fell back to the fixed value.
    pub auto: Option<AutoShift>,
    /// One line on how the shift was set, for the results.
    pub note: String,
}

/// The smallest shift of a run under `null`. `neural` and `behavior` give the
/// autocorrelation times and are called only under the autocorrelation rule;
/// `duration_s` is the whole session.
pub fn min_shift(
    null: &Null,
    fs: f64,
    duration_s: f64,
    neural: impl FnOnce() -> Option<Tau>,
    behavior: impl FnOnce() -> Option<Tau>,
) -> MinShift {
    let fixed = |note: String| MinShift {
        frames: (null.min_shift_s * fs).round().max(0.0) as u32,
        s: null.min_shift_s,
        auto: None,
        note,
    };
    if null.min_shift_rule == MinShiftRule::Fixed {
        return fixed(format!("{} s, fixed", null.min_shift_s));
    }
    let Some(a) = auto_shift(
        neural(),
        behavior(),
        null.min_shift_multiple,
        null.min_shift_floor_s,
        null.min_shift_max_fraction,
        duration_s,
    ) else {
        return fixed(format!(
            "{} s, fixed: neither the neural signal nor the behaviour has an \
             autocorrelation time",
            null.min_shift_s
        ));
    };
    let taus = [("neural", a.tau_neural_s), ("behaviour", a.tau_behavior_s)]
        .iter()
        .filter(|(_, t)| t.is_finite())
        .map(|(w, t)| format!("{w} {t:.3} s"))
        .collect::<Vec<_>>()
        .join(", ");
    let bound = match a.bound {
        Bound::None => String::new(),
        Bound::Floor => format!(", raised to the {} s floor", null.min_shift_floor_s),
        Bound::Cap => format!(", capped at {} of the session", null.min_shift_max_fraction),
    };
    let capped = if a.tau_capped {
        format!("; an autocorrelation did not fall below 1/e within {MAX_LAG_S} s")
    } else {
        String::new()
    };
    MinShift {
        frames: (a.min_shift_s * fs).round() as u32,
        s: a.min_shift_s,
        auto: Some(a),
        note: format!(
            "{} s: {} × the longer autocorrelation time ({taus}){bound}{capped}",
            a.min_shift_s, null.min_shift_multiple
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn white_noise_decorrelates_in_one_frame() {
        // A fixed alternating-sign sequence: r[1] is about −1.
        let x: Vec<f64> = (0..200)
            .map(|t| if t % 2 == 0 { 1.0 } else { -1.0 })
            .collect();
        let tau = autocorrelation_time(&x, &[true; 200], 10.0).unwrap();
        assert_eq!(tau.s, 0.1);
        assert!(!tau.capped);
    }

    #[test]
    fn a_slow_square_wave_decorrelates_later() {
        // Runs of 20 frames: r[k] = 1 − k/10 for k ≤ 20, first below 1/e at k = 7.
        let x: Vec<f64> = (0..400).map(|t| f64::from((t / 20) % 2 == 0)).collect();
        let tau = autocorrelation_time(&x, &[true; 400], 10.0).unwrap();
        assert!((tau.s - 0.7).abs() < 1e-12, "{}", tau.s);
    }

    #[test]
    fn a_constant_or_short_series_has_none() {
        assert_eq!(autocorrelation_time(&[2.0; 50], &[true; 50], 10.0), None);
        assert_eq!(autocorrelation_time(&[1.0], &[true], 10.0), None);
    }

    #[test]
    fn the_rule_applies_floor_and_cap() {
        let t = |s| Some(Tau { s, capped: false });
        let a = auto_shift(t(0.5), None, 3.0, 5.0, 0.25, 600.0).unwrap();
        assert_eq!((a.min_shift_s, a.bound), (5.0, Bound::Floor));
        let a = auto_shift(t(4.0), t(2.0), 3.0, 5.0, 0.25, 600.0).unwrap();
        assert_eq!((a.min_shift_s, a.bound), (12.0, Bound::None));
        let a = auto_shift(t(4.0), None, 3.0, 5.0, 0.25, 40.0).unwrap();
        assert_eq!((a.min_shift_s, a.bound), (10.0, Bound::Cap));
        assert_eq!(auto_shift(None, None, 3.0, 5.0, 0.25, 600.0), None);
    }
}

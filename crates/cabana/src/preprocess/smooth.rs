//! Smoothing a position series along the neural frames.

use super::detmath;
use crate::params::preprocess::Smoothing;

/// A window of `window_s` seconds at `fs` frames per second as an odd number
/// of frames, at least one (halves round to even before the odd correction).
pub fn odd_frames(window_s: f64, fs: f64) -> usize {
    let w = (window_s * fs).round_ties_even().max(1.0) as usize;
    if w % 2 == 1 {
        w
    } else {
        w + 1
    }
}

/// `values` smoothed over a window of `window_s` seconds at `fs` frames per
/// second. Only finite frames enter a window and a frame that is `NaN` stays
/// `NaN`; windows are cut at the ends of the series. A one-frame window and
/// [`Smoothing::None`] return the series unchanged.
///
/// The Gaussian's standard deviation is a quarter of the window.
pub fn smooth(values: &[f64], fs: f64, method: Smoothing, window_s: f64) -> Vec<f64> {
    let w = odd_frames(window_s, fs);
    if method == Smoothing::None || w == 1 {
        return values.to_vec();
    }
    let half = w / 2;
    let n = values.len();
    let weights: Vec<f64> = match method {
        Smoothing::Gaussian => {
            let sigma = w as f64 / 4.0;
            (0..=half)
                .map(|d| {
                    let z = d as f64 / sigma;
                    detmath::exp(-0.5 * z * z)
                })
                .collect()
        }
        _ => Vec::new(),
    };
    let mut scratch = Vec::with_capacity(w);
    (0..n)
        .map(|i| {
            if !values[i].is_finite() {
                return f64::NAN;
            }
            let lo = i.saturating_sub(half);
            let hi = (i + half).min(n - 1);
            match method {
                Smoothing::Gaussian => {
                    let (mut num, mut den) = (0.0, 0.0);
                    for k in lo..=hi {
                        if values[k].is_finite() {
                            let g = weights[k.abs_diff(i)];
                            num += g * values[k];
                            den += g;
                        }
                    }
                    num / den
                }
                _ => {
                    scratch.clear();
                    scratch.extend(values[lo..=hi].iter().copied().filter(|v| v.is_finite()));
                    scratch.sort_by(f64::total_cmp);
                    let m = scratch.len() / 2;
                    if scratch.len() % 2 == 1 {
                        scratch[m]
                    } else {
                        (scratch[m - 1] + scratch[m]) / 2.0
                    }
                }
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_become_odd_frame_counts() {
        assert_eq!(odd_frames(0.25, 30.0), 9); // 7.5 rounds to 8, then 9
        assert_eq!(odd_frames(0.0, 30.0), 1);
        assert_eq!(odd_frames(0.1, 20.0), 3); // 2 -> 3
        assert_eq!(odd_frames(0.15, 20.0), 3);
    }

    #[test]
    fn median_removes_an_isolated_jump_and_keeps_a_ramp() {
        let mut v: Vec<f64> = (0..40).map(f64::from).collect();
        v[20] = 500.0;
        let out = smooth(&v, 20.0, Smoothing::Median, 0.25);
        // Window of 5 frames: [18, 19, 500, 21, 22] has median 21.
        assert_eq!(out[20], 21.0);
        assert_eq!(out[10], 10.0);
        // Cut windows at the ends are not symmetric, so only the interior is exact.
        assert_eq!(out[3], 3.0);
    }

    #[test]
    fn gaussian_keeps_constants_and_lines_and_matches_a_hand_computation() {
        let c = smooth(&[4.0; 30], 20.0, Smoothing::Gaussian, 0.5);
        assert!(c.iter().all(|&x| (x - 4.0).abs() < 1e-12));
        let line: Vec<f64> = (0..30).map(|i| 2.0 * f64::from(i)).collect();
        let out = smooth(&line, 20.0, Smoothing::Gaussian, 0.5);
        assert!((out[15] - 30.0).abs() < 1e-12);
        // Window 0.5 s at 20 Hz = 11 frames, sigma 2.75: an impulse spreads as the weights.
        let mut imp = vec![0.0; 21];
        imp[10] = 1.0;
        let out = smooth(&imp, 20.0, Smoothing::Gaussian, 0.5);
        let w: Vec<f64> = (-5i32..=5)
            .map(|d| (-0.5 * (f64::from(d) / 2.75).powi(2)).exp())
            .collect();
        let total: f64 = w.iter().sum();
        for d in 0..=5usize {
            assert!((out[10 - d] - w[5 - d] / total).abs() < 1e-12, "d {d}");
        }
    }

    #[test]
    fn missing_frames_stay_missing_and_do_not_enter_windows() {
        let mut v = vec![1.0; 21];
        v[10] = f64::NAN;
        v[11] = 100.0;
        let out = smooth(&v, 20.0, Smoothing::Median, 0.25);
        assert!(out[10].is_nan());
        assert!(out[9].is_finite());
        let g = smooth(&v, 20.0, Smoothing::Gaussian, 0.25);
        assert!(g[10].is_nan() && g[12].is_finite());
    }

    #[test]
    fn none_and_one_frame_windows_change_nothing() {
        let v = [1.0, f64::NAN, 3.0];
        assert!(smooth(&v, 30.0, Smoothing::None, 1.0)[1].is_nan());
        assert_eq!(smooth(&v, 30.0, Smoothing::Median, 0.01)[2], 3.0);
    }
}

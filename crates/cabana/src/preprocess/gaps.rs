//! Bridging short stretches of missing position on the neural clock.

use super::{clock::check_increasing, PreprocessError, GAP_TOLERANCE_S};

/// Fills every run of `NaN` in `values` that has a finite value on both
/// sides and whose span, from the last finite frame to the next one, is at
/// most `max_gap_s` of the frame times `t` (s). The fill is the straight line
/// between those two values, evaluated at the real frame times. A run at
/// either end of the series, or spanning more than `max_gap_s`, is untouched.
/// Returns the series and the number of frames filled.
pub fn interpolate_gaps(
    t: &[f64],
    values: &[f64],
    max_gap_s: f64,
) -> Result<(Vec<f64>, usize), PreprocessError> {
    if t.len() != values.len() {
        return Err(PreprocessError::LengthMismatch("values and their times"));
    }
    check_increasing("frame times", t)?;
    let mut out = values.to_vec();
    let mut filled = 0;
    let n = values.len();
    let mut a = 0;
    while a < n {
        if !values[a].is_nan() {
            a += 1;
            continue;
        }
        let mut b = a;
        while b < n && values[b].is_nan() {
            b += 1;
        }
        if a > 0 && b < n && t[b] - t[a - 1] <= max_gap_s + GAP_TOLERANCE_S {
            let (t0, v0, t1, v1) = (t[a - 1], values[a - 1], t[b], values[b]);
            for k in a..b {
                out[k] = v0 + (v1 - v0) * ((t[k] - t0) / (t1 - t0));
            }
            filled += b - a;
        }
        a = b;
    }
    Ok((out, filled))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 30 Hz frames with irregular timing: every 7th frame is 20 ms late.
    fn irregular(n: usize) -> Vec<f64> {
        (0..n)
            .map(|i| i as f64 / 30.0 + if i % 7 == 3 { 0.02 } else { 0.0 })
            .collect()
    }

    #[test]
    fn a_line_through_a_short_gap_is_restored_exactly() {
        let t = irregular(60);
        let truth: Vec<f64> = t.iter().map(|t| 4.0 * t - 1.0).collect();
        let mut v = truth.clone();
        v[10..14].fill(f64::NAN);
        let (out, filled) = interpolate_gaps(&t, &v, 0.5).unwrap();
        assert_eq!(filled, 4);
        for (a, b) in out.iter().zip(&truth) {
            assert!((a - b).abs() < 1e-12);
        }
    }

    #[test]
    fn the_span_is_measured_in_time_not_frames() {
        // Nine missing frames at 30 Hz: the span between neighbours is 10/30 s.
        let t: Vec<f64> = (0..40).map(|i| f64::from(i) / 30.0).collect();
        let mut v = vec![1.0; 40];
        v[10..19].fill(f64::NAN);
        assert_eq!(interpolate_gaps(&t, &v, 10.0 / 30.0).unwrap().1, 9);
        assert_eq!(interpolate_gaps(&t, &v, 0.33).unwrap().1, 0);
    }

    #[test]
    fn irregular_timing_changes_what_a_frame_count_would_allow() {
        // Six missing frames spanning 0.5 s, then the same frames spread over 0.9 s.
        let mut t: Vec<f64> = (0..30).map(|i| f64::from(i) * 0.1).collect();
        let mut v = vec![0.0; 30];
        v[10..15].fill(f64::NAN);
        assert_eq!(interpolate_gaps(&t, &v, 0.6).unwrap().1, 5);
        for x in t.iter_mut().skip(15) {
            *x += 0.4;
        }
        assert_eq!(interpolate_gaps(&t, &v, 0.6).unwrap().1, 0);
    }

    #[test]
    fn ends_are_never_extrapolated() {
        let t: Vec<f64> = (0..10).map(f64::from).collect();
        let mut v = vec![2.0; 10];
        v[0] = f64::NAN;
        v[9] = f64::NAN;
        let (out, filled) = interpolate_gaps(&t, &v, 100.0).unwrap();
        assert_eq!(filled, 0);
        assert!(out[0].is_nan() && out[9].is_nan());
    }

    #[test]
    fn property_no_fill_crosses_a_gap_beyond_the_max() {
        // Random-looking gap patterns from a simple LCG: every filled frame
        // belongs to a run whose span is within the max, every other NaN
        // frame is still NaN.
        let mut state = 12345u64;
        let mut next = || {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (state >> 33) as u32
        };
        for _ in 0..200 {
            let n = 80;
            let t = {
                let mut x = 0.0;
                (0..n)
                    .map(|_| {
                        x += 0.02 + f64::from(next() % 30) * 0.001;
                        x
                    })
                    .collect::<Vec<_>>()
            };
            let mut v: Vec<f64> = (0..n).map(|i| i as f64).collect();
            for _ in 0..4 {
                let s = (next() % n as u32) as usize;
                let len = (next() % 25) as usize;
                for x in v.iter_mut().skip(s).take(len) {
                    *x = f64::NAN;
                }
            }
            let max_gap = 0.05 + f64::from(next() % 40) * 0.01;
            let (out, _) = interpolate_gaps(&t, &v, max_gap).unwrap();
            let mut a = 0;
            while a < n {
                if !v[a].is_nan() {
                    a += 1;
                    continue;
                }
                let mut b = a;
                while b < n && v[b].is_nan() {
                    b += 1;
                }
                let bridged = a > 0 && b < n && t[b] - t[a - 1] <= max_gap + GAP_TOLERANCE_S;
                for x in &out[a..b] {
                    assert_eq!(x.is_finite(), bridged);
                }
                a = b;
            }
        }
    }

    #[test]
    fn mismatched_input_is_an_error() {
        assert!(interpolate_gaps(&[0.0, 1.0], &[1.0], 1.0).is_err());
        assert!(interpolate_gaps(&[1.0, 0.0], &[1.0, 2.0], 1.0).is_err());
    }
}

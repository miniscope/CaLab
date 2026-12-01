//! Resampling behaviour onto the neural frame clock. A neural frame takes a
//! value only where the behaviour was recorded on both sides of it: nothing
//! is extrapolated past the ends and nothing is interpolated across a stretch
//! longer than the maximum gap.

use super::{clock::check_increasing, PreprocessError, GAP_TOLERANCE_S};

/// The label of a frame with no behaviour label.
pub const NO_LABEL: i32 = -1;

/// Linear resampling of the series `values` sampled at `src_t` (s) to the
/// times `t` (s). Both time series must be strictly increasing and
/// `values.len() == src_t.len()`.
///
/// Output frame `x` is
/// * the sample's value when `x` equals a sample time and that value is finite;
/// * the straight line between the two samples that bracket `x`, when both are
///   finite and are at most `max_gap_s` apart in time;
/// * `NaN` otherwise: outside the recorded span, next to a missing (`NaN`)
///   sample, or across a gap longer than `max_gap_s`.
///
/// Missing samples are not bridged here: [`super::gaps::interpolate_gaps`]
/// owns that, on the neural clock.
pub fn resample_linear(
    src_t: &[f64],
    values: &[f64],
    t: &[f64],
    max_gap_s: f64,
) -> Result<Vec<f64>, PreprocessError> {
    if src_t.len() != values.len() {
        return Err(PreprocessError::LengthMismatch("samples and their times"));
    }
    check_increasing("sample times", src_t)?;
    check_increasing("frame times", t)?;
    Ok(t.iter()
        .map(|&x| {
            let hi = src_t.partition_point(|&s| s < x);
            if hi == src_t.len() {
                return f64::NAN;
            }
            if src_t[hi] == x {
                return values[hi];
            }
            if hi == 0 {
                return f64::NAN;
            }
            let lo = hi - 1;
            let (a, b) = (values[lo], values[hi]);
            if !(a.is_finite() && b.is_finite())
                || src_t[hi] - src_t[lo] > max_gap_s + GAP_TOLERANCE_S
            {
                return f64::NAN;
            }
            a + (b - a) * ((x - src_t[lo]) / (src_t[hi] - src_t[lo]))
        })
        .collect())
}

/// Step resampling of per-sample integer labels: frame `x` takes the label of
/// the last sample at or before `x`, provided that sample is at most
/// `max_gap_s` before `x`; otherwise it is [`NO_LABEL`]. A sample whose label
/// is [`NO_LABEL`] stays unlabelled.
pub fn resample_labels(
    src_t: &[f64],
    labels: &[i32],
    t: &[f64],
    max_gap_s: f64,
) -> Result<Vec<i32>, PreprocessError> {
    if src_t.len() != labels.len() {
        return Err(PreprocessError::LengthMismatch("labels and their times"));
    }
    check_increasing("sample times", src_t)?;
    check_increasing("frame times", t)?;
    Ok(t.iter()
        .map(|&x| {
            let after = src_t.partition_point(|&s| s <= x);
            if after == 0 || x - src_t[after - 1] > max_gap_s + GAP_TOLERANCE_S {
                return NO_LABEL;
            }
            labels[after - 1]
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grid(n: usize, dt: f64, t0: f64) -> Vec<f64> {
        (0..n).map(|i| t0 + i as f64 * dt).collect()
    }

    #[test]
    fn a_line_is_reproduced_at_any_neural_times() {
        // Camera at 20 Hz with irregular dropped frames; v(t) = 3 t + 1.
        let mut src_t = grid(200, 0.05, -0.02);
        src_t.drain(60..62);
        src_t.drain(130..131);
        let v: Vec<f64> = src_t.iter().map(|t| 3.0 * t + 1.0).collect();
        let t = grid(290, 1.0 / 30.0, 0.0);
        let out = resample_linear(&src_t, &v, &t, 1.0).unwrap();
        for (x, o) in t.iter().zip(&out) {
            assert!((o - (3.0 * x + 1.0)).abs() < 1e-12, "{x}");
        }
    }

    #[test]
    fn nothing_is_extrapolated() {
        let src_t = grid(10, 0.1, 1.0);
        let v = vec![5.0; 10];
        let t = [0.5, 1.0, 1.45, 1.9, 1.95, 2.5];
        let out = resample_linear(&src_t, &v, &t, 1.0).unwrap();
        assert!(out[0].is_nan() && out[4].is_nan() && out[5].is_nan());
        assert_eq!(&out[1..4], &[5.0, 5.0, 5.0]);
        assert_eq!(out[3], 5.0);
    }

    #[test]
    fn a_stretch_longer_than_the_max_gap_is_never_crossed() {
        // 20 Hz camera with 1.2 s missing between samples 40 and 41.
        let mut src_t = grid(100, 0.05, 0.0);
        src_t.drain(41..65);
        let v: Vec<f64> = src_t.iter().map(|t| 2.0 * t).collect();
        let t = grid(300, 1.0 / 30.0, 0.0);
        let gap = (src_t[40], src_t[41]);
        for max_gap in [0.5, 1.0, 1.1999] {
            let out = resample_linear(&src_t, &v, &t, max_gap).unwrap();
            for (x, o) in t.iter().zip(&out) {
                if *x > gap.0 && *x < gap.1 {
                    assert!(o.is_nan(), "max gap {max_gap}, t {x}");
                }
            }
        }
        let wide = resample_linear(&src_t, &v, &t, 2.0).unwrap();
        let inside = t.iter().position(|&x| x > gap.0 + 0.1).unwrap();
        assert!((wide[inside] - 2.0 * t[inside]).abs() < 1e-12);
    }

    #[test]
    fn missing_samples_stay_missing_and_neighbours_survive() {
        let src_t = grid(6, 1.0, 0.0);
        let v = [0.0, 1.0, f64::NAN, 3.0, 4.0, 5.0];
        let t = [1.0, 1.5, 2.0, 2.5, 3.0, 3.5];
        let out = resample_linear(&src_t, &v, &t, 5.0).unwrap();
        assert_eq!(out[0], 1.0);
        assert!(out[1].is_nan() && out[2].is_nan() && out[3].is_nan());
        assert_eq!(out[4], 3.0);
        assert_eq!(out[5], 3.5);
    }

    #[test]
    fn resampling_back_and_forth_returns_the_samples() {
        let src_t = grid(120, 0.04, 0.5);
        let v: Vec<f64> = src_t.iter().map(|t| (t * 1.7).sin()).collect();
        let fine = grid(1320, 0.004, 0.5);
        let up = resample_linear(&src_t, &v, &fine, 1.0).unwrap();
        let back = resample_linear(&fine, &up, &src_t, 1.0).unwrap();
        for (a, b) in v.iter().zip(&back) {
            assert!((a - b).abs() < 1e-12);
        }
    }

    proptest::proptest! {
        /// Whatever the irregular camera times and the neural times, a line is
        /// recovered where the output is defined, and every defined frame has
        /// both bracketing samples within the maximum gap.
        #[test]
        fn lines_survive_irregular_clocks(
            steps in proptest::collection::vec(0.01f64..0.4, 5..60),
            offsets in proptest::collection::vec(0.001f64..0.1, 5..80),
            max_gap in 0.05f64..0.5,
        ) {
            let mut src_t = vec![0.0];
            for s in &steps {
                src_t.push(src_t.last().unwrap() + s);
            }
            let mut t = vec![-0.05];
            for o in &offsets {
                t.push(t.last().unwrap() + o);
            }
            let v: Vec<f64> = src_t.iter().map(|x| 2.5 * x - 3.0).collect();
            let out = resample_linear(&src_t, &v, &t, max_gap).unwrap();
            for (x, o) in t.iter().zip(&out) {
                if o.is_finite() {
                    proptest::prop_assert!((o - (2.5 * x - 3.0)).abs() < 1e-9);
                    let hi = src_t.partition_point(|&s| s < *x);
                    proptest::prop_assert!(
                        src_t[hi] == *x || src_t[hi] - src_t[hi - 1] <= max_gap + GAP_TOLERANCE_S
                    );
                } else if *x >= src_t[0] && *x <= *src_t.last().unwrap() {
                    let hi = src_t.partition_point(|&s| s < *x);
                    proptest::prop_assert!(
                        src_t[hi] != *x && src_t[hi] - src_t[hi - 1] > max_gap + GAP_TOLERANCE_S
                    );
                }
            }
        }
    }

    #[test]
    fn labels_step_and_respect_the_gap() {
        let src_t = [0.0, 1.0, 2.0, 5.0];
        let labels = [1, 2, NO_LABEL, 4];
        let t = [-0.5, 0.0, 0.9, 1.0, 2.5, 3.2, 5.4, 9.0];
        let out = resample_labels(&src_t, &labels, &t, 1.0).unwrap();
        assert_eq!(out, [NO_LABEL, 1, 1, 2, NO_LABEL, NO_LABEL, 4, NO_LABEL]);
    }

    #[test]
    fn bad_input_is_an_error() {
        assert!(resample_linear(&[0.0, 1.0], &[1.0], &[0.5], 1.0).is_err());
        assert!(resample_linear(&[1.0, 0.0], &[1.0, 2.0], &[0.5], 1.0).is_err());
        assert!(resample_linear(&[0.0, 1.0], &[1.0, 2.0], &[0.5, 0.5], 1.0).is_err());
        assert!(resample_labels(&[0.0], &[], &[0.5], 1.0).is_err());
    }
}

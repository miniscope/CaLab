//! Speed from position, and the frames that count as moving.

use super::PreprocessError;

/// The speed window of `window_s` seconds at `fs` frames per second as a
/// whole number of frames, between 1 and `n_frames − 1` (0 for fewer than two
/// frames).
pub fn window_frames(window_s: f64, fs: f64, n_frames: usize) -> usize {
    ((window_s * fs).round_ties_even().max(1.0) as usize).min(n_frames.saturating_sub(1))
}

/// Speed in position units per second: the distance between the positions
/// `w` frames apart ([`window_frames`]), divided by the real time between
/// those frames. Frame `i` uses the pair centred on it; near the ends the
/// pair moves inward. A frame is `NaN` when any position in its window is
/// missing, so a speed never spans a stretch that was not bridged. A series
/// of fewer than two frames has no speed.
pub fn speed(
    x: &[f64],
    y: &[f64],
    t: &[f64],
    fs: f64,
    window_s: f64,
) -> Result<Vec<f64>, PreprocessError> {
    let n = x.len();
    if y.len() != n || t.len() != n {
        return Err(PreprocessError::LengthMismatch("x, y and frame times"));
    }
    if n < 2 {
        return Ok(vec![f64::NAN; n]);
    }
    let w = window_frames(window_s, fs, n);
    // missing[i] = how many of the first i frames lack a position.
    let mut missing = vec![0usize; n + 1];
    for i in 0..n {
        missing[i + 1] = missing[i] + usize::from(!(x[i].is_finite() && y[i].is_finite()));
    }
    Ok((0..n)
        .map(|i| {
            let lo = i.saturating_sub(w / 2).min(n - 1 - w);
            let hi = lo + w;
            if missing[hi + 1] != missing[lo] {
                return f64::NAN;
            }
            let (dx, dy) = (x[hi] - x[lo], y[hi] - y[lo]);
            (dx * dx + dy * dy).sqrt() / (t[hi] - t[lo])
        })
        .collect())
}

/// 1 where `speed` is finite, at least `min` and, when given, at most `max`;
/// 0 elsewhere.
pub fn speed_mask(speed: &[f64], min: f64, max: Option<f64>) -> Vec<u8> {
    speed
        .iter()
        .map(|&s| u8::from(s.is_finite() && s >= min && max.is_none_or(|m| s <= m)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constant_velocity_gives_that_speed_everywhere() {
        // 30 Hz with jitter; (3, 4) cm/s is 5 cm/s.
        let t: Vec<f64> = (0..90)
            .map(|i| f64::from(i) / 30.0 + if i % 5 == 2 { 0.004 } else { 0.0 })
            .collect();
        let x: Vec<f64> = t.iter().map(|t| 10.0 + 3.0 * t).collect();
        let y: Vec<f64> = t.iter().map(|t| -2.0 + 4.0 * t).collect();
        for window_s in [0.0, 0.1, 0.25, 1.0, 100.0] {
            let s = speed(&x, &y, &t, 30.0, window_s).unwrap();
            assert!(
                s.iter().all(|v| (v - 5.0).abs() < 1e-9),
                "window {window_s}"
            );
        }
    }

    #[test]
    fn standing_still_is_zero_and_a_step_shows_in_its_window() {
        let t: Vec<f64> = (0..20).map(|i| f64::from(i) * 0.1).collect();
        let mut x = vec![0.0; 20];
        for v in x.iter_mut().skip(10) {
            *v = 1.0;
        }
        let y = vec![0.0; 20];
        let s = speed(&x, &y, &t, 10.0, 0.2).unwrap();
        assert_eq!(s[3], 0.0);
        assert_eq!(s[16], 0.0);
        // Window 2 frames: frames 9 and 10 see the step, 0.2 s apart.
        assert!((s[9] - 5.0).abs() < 1e-12);
        assert!((s[10] - 5.0).abs() < 1e-12);
    }

    #[test]
    fn missing_positions_give_missing_speed_and_short_series_are_safe() {
        let t = [0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6];
        let x = [0.0, 0.1, f64::NAN, 0.3, 0.4, 0.5, 0.6];
        let y = [0.0; 7];
        // A two-frame window: every frame whose window holds frame 2 is missing.
        let s = speed(&x, &y, &t, 10.0, 0.2).unwrap();
        assert!([0, 1, 2, 3].iter().all(|&i| s[i].is_nan()));
        assert!([4, 5, 6].iter().all(|&i| (s[i] - 1.0).abs() < 1e-12));
        assert!(speed(&[1.0], &[1.0], &[0.0], 10.0, 0.2).unwrap()[0].is_nan());
        assert!(speed(&[], &[], &[], 10.0, 0.2).unwrap().is_empty());
        assert!(speed(&[1.0, 2.0], &[1.0], &[0.0, 1.0], 10.0, 0.2).is_err());
    }

    #[test]
    fn the_mask_applies_both_bounds() {
        let s = [f64::NAN, 0.5, 2.0, 3.0, 40.0];
        assert_eq!(speed_mask(&s, 2.0, None), [0, 0, 1, 1, 1]);
        assert_eq!(speed_mask(&s, 2.0, Some(10.0)), [0, 0, 1, 1, 0]);
        assert_eq!(speed_mask(&s, 0.0, None), [0, 1, 1, 1, 1]);
    }
}

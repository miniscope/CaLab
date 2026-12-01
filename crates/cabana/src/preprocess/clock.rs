//! The behaviour camera's clock against the neural clock, and the real frame
//! rate of a series of frame times.

use calab_numerics::quantile::quantile;

use super::PreprocessError;

/// The map from camera time to neural time: `scale × (t − offset_s)`. Both
/// are in seconds; `scale` is neural seconds per camera second.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Clock {
    pub offset_s: f64,
    pub scale: f64,
}

impl Clock {
    /// The neural time of camera time `t`.
    pub fn to_neural(&self, t: f64) -> f64 {
        self.scale * (t - self.offset_s)
    }
}

/// Frames per second of `times` (s): the reciprocal of the median interval,
/// so dropped frames and jitter do not move it. Needs at least two strictly
/// increasing times.
pub fn frame_rate_hz(times: &[f64]) -> Result<f64, PreprocessError> {
    check_increasing("frame times", times)?;
    if times.len() < 2 {
        return Err(PreprocessError::TooShort("frame times"));
    }
    let dts: Vec<f64> = times.windows(2).map(|w| w[1] - w[0]).collect();
    Ok(1.0 / quantile(&dts, 0.5))
}

/// Times must be finite and strictly increasing: every interpolation divides
/// by the interval between samples.
pub fn check_increasing(what: &'static str, times: &[f64]) -> Result<(), PreprocessError> {
    if times.iter().any(|t| !t.is_finite()) || times.windows(2).any(|w| w[1] <= w[0]) {
        return Err(PreprocessError::NotIncreasing(what));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clock_known_answer() {
        let c = Clock {
            offset_s: 0.35,
            scale: 1.0004,
        };
        assert_eq!(c.to_neural(0.35), 0.0);
        assert!((c.to_neural(10.35) - 10.004).abs() < 1e-12);
    }

    #[test]
    fn frame_rate_ignores_dropped_frames() {
        let mut t: Vec<f64> = (0..100).map(|i| f64::from(i) * 0.05).collect();
        t.drain(40..45);
        assert!((frame_rate_hz(&t).unwrap() - 20.0).abs() < 1e-9);
    }

    #[test]
    fn bad_times_are_errors_not_panics() {
        assert!(frame_rate_hz(&[1.0]).is_err());
        assert!(frame_rate_hz(&[0.0, 1.0, 1.0]).is_err());
        assert!(frame_rate_hz(&[0.0, f64::NAN]).is_err());
        assert!(frame_rate_hz(&[]).is_err());
    }
}

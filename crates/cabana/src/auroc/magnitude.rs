//! The corrected auROC magnitude, as the CaBaNA framework's
//! `MetricResult.corrected_magnitude`.

/// `E|X − mean| / SD` of a normal `X`: `sqrt(2 / π)`, rounded as the framework's.
const ABS_DEV_PER_SD: f64 = 0.7978845608028654;

/// `(|auroc − null_mean| − sqrt(2/π) · null_sd) / (1 − tied_pairs)`: a selectivity size
/// that can be compared between groups whose event rates or bout counts differ, which
/// `|auroc − 0.5|` cannot. Tied pairs (mostly zero against zero for sparse events) pull the
/// auROC toward 0.5, and noise pushes `|·|` up when there is less data: the first term
/// removes the null's expected absolute deviation (for a normal null), the division rescales
/// to untied pairs. On a fluorescence trace lower activity also lowers signal-to-noise, which
/// no correction removes. `NaN` where an input is not finite or every pair is tied.
pub fn corrected_magnitude(auroc: f64, null_mean: f64, null_sd: f64, tied_pairs: f64) -> f64 {
    if tied_pairs.is_nan() || tied_pairs >= 1.0 {
        return f64::NAN;
    }
    ((auroc - null_mean).abs() - ABS_DEV_PER_SD * null_sd) / (1.0 - tied_pairs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_answer() {
        assert!((ABS_DEV_PER_SD - (2.0 / std::f64::consts::PI).sqrt()).abs() == 0.0);
        let v = corrected_magnitude(0.8, 0.5, 0.1, 0.5);
        assert!((v - (0.3 - 0.1 * ABS_DEV_PER_SD) / 0.5).abs() < 1e-15);
        assert!(corrected_magnitude(0.8, 0.5, 0.1, 1.0).is_nan());
        assert!(corrected_magnitude(0.8, f64::NAN, 0.1, 0.0).is_nan());
        assert!(corrected_magnitude(0.8, 0.5, 0.1, f64::NAN).is_nan());
    }
}

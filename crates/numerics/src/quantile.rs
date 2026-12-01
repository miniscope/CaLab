//! Quantiles by linear interpolation between order statistics (the
//! "type 7" definition of R and the default of numpy): the quantile `q` of
//! `n` sorted values lies at position `q (n − 1)`.
//!
//! The contract: `NaN` values are ignored, an empty (or all-`NaN`) input and
//! a `NaN` `q` give `NaN`, and `q` outside `[0, 1]` is clamped to it.
//! Infinite values are ordered like any other value: an interpolation that
//! involves one infinity is that infinity, and one between `−inf` and `+inf`
//! is `NaN`. Results are not promised to equal numpy's bit for bit.

/// The quantile `q` of `sorted`, which must be ascending and free of `NaN`.
pub fn quantile_sorted(sorted: &[f64], q: f64) -> f64 {
    let n = sorted.len();
    if n == 0 || q.is_nan() {
        return f64::NAN;
    }
    let pos = q.clamp(0.0, 1.0) * (n - 1) as f64;
    let lo = pos.floor() as usize;
    let hi = (lo + 1).min(n - 1);
    let frac = pos - lo as f64;
    let (a, b) = (sorted[lo], sorted[hi]);
    if frac == 0.0 {
        a
    } else if a.is_finite() && b.is_finite() {
        a + (b - a) * frac
    } else {
        a * (1.0 - frac) + b * frac
    }
}

/// The quantile `q` of `values`, ignoring `NaN` (see the module contract).
pub fn quantile(values: &[f64], q: f64) -> f64 {
    quantiles(values, &[q])[0]
}

/// The quantiles `qs` of `values`, sorting once; one result per entry of `qs`.
pub fn quantiles(values: &[f64], qs: &[f64]) -> Vec<f64> {
    let mut v: Vec<f64> = values.iter().copied().filter(|x| !x.is_nan()).collect();
    v.sort_by(f64::total_cmp);
    qs.iter().map(|&q| quantile_sorted(&v, q)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_answers() {
        let v = [4.0, 1.0, 3.0, 2.0];
        assert_eq!(quantile(&v, 0.0), 1.0);
        assert_eq!(quantile(&v, 1.0), 4.0);
        assert_eq!(quantile(&v, 0.5), 2.5);
        assert_eq!(quantile(&v, 1.0 / 3.0), 2.0);
        assert!((quantile(&v, 0.25) - 1.75).abs() < 1e-15);
        assert_eq!(quantile(&[7.0], 0.9), 7.0);
    }

    #[test]
    fn nan_and_range_contract() {
        assert!(quantile(&[], 0.5).is_nan());
        assert!(quantile(&[f64::NAN, f64::NAN], 0.5).is_nan());
        assert!(quantile(&[1.0, 2.0], f64::NAN).is_nan());
        assert_eq!(quantile(&[1.0, f64::NAN, 3.0], 0.5), 2.0);
        assert_eq!(quantile(&[1.0, 2.0, 3.0], -1.0), 1.0);
        assert_eq!(quantile(&[1.0, 2.0, 3.0], 2.0), 3.0);
        assert_eq!(quantile(&[1.0, f64::INFINITY], 1.0), f64::INFINITY);
        assert_eq!(quantile(&[1.0, f64::INFINITY], 0.5), f64::INFINITY);
        assert_eq!(quantile(&[f64::NEG_INFINITY, 1.0], 0.25), f64::NEG_INFINITY);
        assert_eq!(quantile(&[f64::NEG_INFINITY, 1.0, 2.0], 0.5), 1.0);
        assert!(quantile(&[f64::NEG_INFINITY, f64::INFINITY], 0.5).is_nan());
    }

    #[test]
    fn many_quantiles_match_single_calls() {
        let v: Vec<f64> = (0..101).map(|i| ((i * 37) % 101) as f64).collect();
        let qs = [0.025, 0.5, 0.975];
        let all = quantiles(&v, &qs);
        for (a, &q) in all.iter().zip(&qs) {
            assert_eq!(*a, quantile(&v, q));
        }
        assert_eq!(all[1], 50.0);
    }

    #[test]
    fn monotone_in_q() {
        let v: Vec<f64> = (0..57).map(|i| ((i * 29) % 57) as f64 * 0.37).collect();
        let mut prev = f64::NEG_INFINITY;
        for k in 0..=100 {
            let x = quantile(&v, f64::from(k) / 100.0);
            assert!(x >= prev);
            prev = x;
        }
    }
}

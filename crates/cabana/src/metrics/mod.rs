//! Single-cell statistics of rate maps: spatial information, map
//! correlation (stability) and place fields.

pub mod fields;

/// Skaggs spatial information of a rate map, in bits per unit of activity
/// ("bits per event" when the activity is event counts):
///
/// `I = Σ_i p_i (λ_i / λ̄) log2(λ_i / λ̄)`, `p_i` = the share of the valid
/// occupancy in bin `i`, `λ̄ = Σ_i p_i λ_i`.
///
/// Over the bins with a finite rate. It is the information one unit of
/// activity carries about the position, so it does not change when the
/// activity is scaled (event counts, deconvolved amplitudes or ΔF/F give the
/// same value) and does not grow with the mean rate; bits per second
/// (`I · λ̄`) would. A bin with zero rate adds 0 (the limit of `x log x`).
/// The rates must not be negative; `NaN` when no valid bin has activity
/// (`λ̄ ≤ 0`) or a rate is negative. `log2` is `libm`'s, so the value has the
/// same bits on every target.
pub fn skaggs_information(rate: &[f64], occupancy_s: &[f64]) -> f64 {
    let mut total_occ = 0.0;
    let mut total = 0.0;
    for (&r, &o) in rate.iter().zip(occupancy_s) {
        if r.is_finite() {
            if r < 0.0 {
                return f64::NAN;
            }
            total_occ += o;
            total += o * r;
        }
    }
    if !(total > 0.0 && total_occ > 0.0) {
        return f64::NAN;
    }
    let mean = total / total_occ;
    let mut info = 0.0;
    for (&r, &o) in rate.iter().zip(occupancy_s) {
        if r.is_finite() && r > 0.0 {
            let ratio = r / mean;
            info += (o / total_occ) * ratio * libm::log2(ratio);
        }
    }
    info
}

/// The fewest bins a map correlation is defined on: with two, any pair of
/// distinct maps correlates at ±1.
pub const MIN_SHARED_BINS: usize = 3;

/// Pearson correlation of two maps over the bins finite in both; `NaN` with
/// fewer than [`MIN_SHARED_BINS`] such bins or when either map is constant on them.
pub fn map_correlation(a: &[f64], b: &[f64]) -> f64 {
    let mut n = 0usize;
    let (mut sa, mut sb) = (0.0, 0.0);
    for (&x, &y) in a.iter().zip(b) {
        if x.is_finite() && y.is_finite() {
            n += 1;
            sa += x;
            sb += y;
        }
    }
    if n < MIN_SHARED_BINS {
        return f64::NAN;
    }
    let (ma, mb) = (sa / n as f64, sb / n as f64);
    let (mut sab, mut saa, mut sbb) = (0.0, 0.0, 0.0);
    for (&x, &y) in a.iter().zip(b) {
        if x.is_finite() && y.is_finite() {
            let (dx, dy) = (x - ma, y - mb);
            sab += dx * dy;
            saa += dx * dx;
            sbb += dy * dy;
        }
    }
    if !(saa > 0.0 && sbb > 0.0) {
        return f64::NAN;
    }
    sab / (saa * sbb).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    #[test]
    fn a_uniform_rate_carries_no_information() {
        let occ = [1.0, 2.0, 0.5, 4.0, 3.0];
        let rate = [0.7; 5];
        assert!(skaggs_information(&rate, &occ).abs() < 1e-15);
    }

    #[test]
    fn a_single_bin_field_carries_log2_of_one_over_its_occupancy() {
        // All activity in bin 2, which holds p = 0.5 / 8 of the occupancy.
        let occ = [2.0, 3.0, 0.5, 2.5];
        let rate = [0.0, 0.0, 4.0, 0.0];
        let p: f64 = 0.5 / 8.0;
        assert!((skaggs_information(&rate, &occ) - (1.0 / p).log2()).abs() < 1e-12);
    }

    #[test]
    fn half_the_arena_gives_one_bit() {
        let occ = [1.0, 1.0, 1.0, 1.0];
        let rate = [3.0, 3.0, 0.0, 0.0];
        assert!((skaggs_information(&rate, &occ) - 1.0).abs() < 1e-15);
    }

    #[test]
    fn undefined_cases_are_nan() {
        assert!(skaggs_information(&[0.0, 0.0], &[1.0, 1.0]).is_nan());
        assert!(skaggs_information(&[f64::NAN, 1.0], &[1.0, 0.0]).is_nan());
        assert!(skaggs_information(&[-1.0, 2.0], &[1.0, 1.0]).is_nan());
        // Invalid (NaN) bins are left out.
        assert_eq!(
            skaggs_information(&[f64::NAN, 2.0, 0.0], &[5.0, 1.0, 1.0]),
            1.0
        );
    }

    #[test]
    fn correlation_known_answers() {
        assert!((map_correlation(&[1.0, 2.0, 3.0], &[2.0, 4.0, 6.0]) - 1.0).abs() < 1e-15);
        assert!((map_correlation(&[1.0, 2.0, 3.0], &[3.0, 2.0, 1.0]) + 1.0).abs() < 1e-15);
        assert!(map_correlation(&[1.0, 2.0, f64::NAN], &[1.0, 2.0, 3.0]).is_nan());
        assert!(map_correlation(&[1.0, 1.0, 1.0], &[1.0, 2.0, 3.0]).is_nan());
    }

    proptest! {
        #[test]
        fn information_is_non_negative_and_scale_free(
            bins in proptest::collection::vec((0.0f64..10.0, 0.1f64..5.0), 2..40),
            scale in 0.01f64..100.0,
        ) {
            let rate: Vec<f64> = bins.iter().map(|b| b.0).collect();
            let occ: Vec<f64> = bins.iter().map(|b| b.1).collect();
            let i = skaggs_information(&rate, &occ);
            prop_assume!(i.is_finite());
            prop_assert!(i >= -1e-12);
            // Bounded by the information of a single visited bin.
            let total: f64 = occ.iter().sum();
            let min_p = occ.iter().cloned().fold(f64::INFINITY, f64::min) / total;
            prop_assert!(i <= (1.0 / min_p).log2() + 1e-9);
            let scaled: Vec<f64> = rate.iter().map(|r| r * scale).collect();
            prop_assert!((skaggs_information(&scaled, &occ) - i).abs() < 1e-9 * (1.0 + i));
        }

        #[test]
        fn correlation_is_bounded_and_symmetric(
            v in proptest::collection::vec((-5.0f64..5.0, -5.0f64..5.0), 3..30),
        ) {
            let a: Vec<f64> = v.iter().map(|p| p.0).collect();
            let b: Vec<f64> = v.iter().map(|p| p.1).collect();
            let r = map_correlation(&a, &b);
            prop_assume!(r.is_finite());
            prop_assert!(r.abs() <= 1.0 + 1e-12);
            prop_assert_eq!(r.to_bits(), map_correlation(&b, &a).to_bits());
        }
    }
}

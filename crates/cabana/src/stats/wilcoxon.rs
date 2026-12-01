//! The Wilcoxon signed-rank test of paired differences: is their
//! distribution centred on zero?
//!
//! Zero differences are dropped (Wilcoxon's convention); the others are
//! ranked by magnitude, ties taking their mid-rank. The statistic is the sum
//! of the ranks of the positive differences. Its null distribution is the
//! sign-flip distribution conditional on the observed ranks: each rank is
//! positive or negative with probability ½, independently. With mid-ranks
//! doubled every rank is an integer, so the distribution is computed exactly
//! by dynamic programming, ties included, up to [`EXACT_MAX_N`] differences.
//! Above it the normal approximation with the tie-corrected variance and a
//! continuity correction is used (`erfc` from `libm`, so the same bits on
//! every target).
//!
//! The test assumes independent differences, symmetric about zero under the
//! null. Trial-wise differences of a PETH are independent only when the
//! events are farther apart than the activity's autocorrelation.

use crate::stats::Tail;

/// Largest number of non-zero differences tested with the exact
/// distribution. The dynamic programme costs about `n³` additions, which
/// stays below a few milliseconds here.
pub const EXACT_MAX_N: usize = 200;

/// The outcome of a signed-rank test.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SignedRank {
    /// Non-zero differences.
    pub n: u32,
    /// The sum of the ranks of the positive differences (mid-ranks for ties).
    pub w_plus: f64,
    /// The p-value for `tail`: `Upper` when positive differences are the
    /// alternative, `Lower` for negative, `Two` for either; `NaN` with no
    /// non-zero difference or a non-finite one.
    pub p: f64,
    /// Whether `p` comes from the exact distribution.
    pub exact: bool,
}

/// Doubled mid-ranks of `abs` (positive, finite), in the order of `abs`.
fn doubled_ranks(abs: &[f64]) -> Vec<u64> {
    let mut order: Vec<usize> = (0..abs.len()).collect();
    order.sort_by(|&a, &b| abs[a].total_cmp(&abs[b]));
    let mut ranks = vec![0u64; abs.len()];
    let mut i = 0;
    while i < order.len() {
        let mut j = i + 1;
        while j < order.len() && abs[order[j]] == abs[order[i]] {
            j += 1;
        }
        // Ranks i + 1 ..= j share the mid-rank (i + 1 + j) / 2; doubled: i + 1 + j.
        let r2 = (i + 1 + j) as u64;
        for &k in &order[i..j] {
            ranks[k] = r2;
        }
        i = j;
    }
    ranks
}

/// The signed-rank test of `diffs` on `tail`.
pub fn signed_rank(diffs: &[f64], tail: Tail) -> SignedRank {
    if diffs.iter().any(|d| !d.is_finite()) {
        return SignedRank {
            n: 0,
            w_plus: f64::NAN,
            p: f64::NAN,
            exact: false,
        };
    }
    let nz: Vec<f64> = diffs.iter().copied().filter(|&d| d != 0.0).collect();
    let n = nz.len();
    if n == 0 {
        return SignedRank {
            n: 0,
            w_plus: f64::NAN,
            p: f64::NAN,
            exact: false,
        };
    }
    let abs: Vec<f64> = nz.iter().map(|d| d.abs()).collect();
    let r2 = doubled_ranks(&abs);
    let t2: u64 = nz
        .iter()
        .zip(&r2)
        .filter(|(d, _)| **d > 0.0)
        .map(|(_, r)| *r)
        .sum();
    let w_plus = t2 as f64 / 2.0;
    let (p_upper, p_lower, exact) = if n <= EXACT_MAX_N {
        let (u, l) = exact_tails(&r2, t2);
        (u, l, true)
    } else {
        let (u, l) = normal_tails(&r2, t2, n);
        (u, l, false)
    };
    let p = match tail {
        Tail::Upper => p_upper,
        Tail::Lower => p_lower,
        Tail::Two => (2.0 * p_upper.min(p_lower)).min(1.0),
    };
    SignedRank {
        n: n as u32,
        w_plus,
        p,
        exact,
    }
}

/// `P(T ≥ t)` and `P(T ≤ t)` under random signs, for the doubled statistic
/// `T = Σ r_i B_i`, `B_i` fair coins.
fn exact_tails(r2: &[u64], t: u64) -> (f64, f64) {
    let total: u64 = r2.iter().sum();
    let mut pmf = vec![0.0f64; total as usize + 1];
    pmf[0] = 1.0;
    let mut reach = 0usize;
    for &r in r2 {
        let r = r as usize;
        reach += r;
        for s in (0..=reach).rev() {
            let with = if s >= r { pmf[s - r] } else { 0.0 };
            pmf[s] = 0.5 * (pmf[s] + with);
        }
    }
    let t = t as usize;
    // Sum each tail from its far end, smallest terms first.
    let upper: f64 = pmf[t..].iter().rev().sum();
    let lower: f64 = pmf[..=t].iter().sum();
    (upper.min(1.0), lower.min(1.0))
}

/// The normal approximation of [`exact_tails`] with the tie correction of
/// the variance and a continuity correction of one doubled unit (half a rank).
fn normal_tails(r2: &[u64], t: u64, n: usize) -> (f64, f64) {
    let nf = n as f64;
    let mean = nf * (nf + 1.0) / 2.0; // doubled: 2 · n(n+1)/4
                                      // Var of Σ r_i B_i is Σ r_i² / 4 (doubled ranks), which already holds the
                                      // tie correction.
    let var: f64 = r2.iter().map(|&r| (r * r) as f64).sum::<f64>() / 4.0;
    if var <= 0.0 {
        return (1.0, 1.0);
    }
    let sd = var.sqrt();
    let t = t as f64;
    let z_up = (t - 1.0 - mean) / sd;
    let z_lo = (t + 1.0 - mean) / sd;
    let sf = |z: f64| 0.5 * libm::erfc(z / std::f64::consts::SQRT_2);
    ((sf(z_up)).min(1.0), (sf(-z_lo)).min(1.0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::{stream, StreamKind};

    #[test]
    fn all_positive_hits_the_exact_floor() {
        let d: Vec<f64> = (1..=8).map(f64::from).collect();
        let r = signed_rank(&d, Tail::Upper);
        assert_eq!(r.n, 8);
        assert_eq!(r.w_plus, 36.0);
        assert!(r.exact);
        assert_eq!(r.p, 1.0 / 256.0);
        assert_eq!(signed_rank(&d, Tail::Two).p, 2.0 / 256.0);
        assert_eq!(signed_rank(&d, Tail::Lower).p, 1.0);
    }

    #[test]
    fn known_answer_small_table() {
        // n = 5, ranks 1..5; W+ = 1 + 2 = 3 (ranks of +1, +2).
        // P(W+ <= 3) = #{subsets of 1..5 with sum <= 3} / 32 = {∅,1,2,3,12} = 5/32.
        let d = [1.0, 2.0, -3.0, -4.0, -5.0];
        let r = signed_rank(&d, Tail::Lower);
        assert_eq!(r.w_plus, 3.0);
        assert_eq!(r.p, 5.0 / 32.0);
        assert_eq!(signed_rank(&d, Tail::Two).p, 10.0 / 32.0);
    }

    #[test]
    fn zeros_are_dropped_and_ties_take_mid_ranks() {
        // |d| = 1, 1, 2 -> ranks 1.5, 1.5, 3; the positive ones: 1.5 + 3.
        let d = [0.0, 1.0, -1.0, 2.0, 0.0];
        let r = signed_rank(&d, Tail::Upper);
        assert_eq!(r.n, 3);
        assert_eq!(r.w_plus, 4.5);
        // Doubled ranks 3, 3, 6 (sum 12): T2 = 9. Subsets with sum >= 9:
        // {3,6}, {3,6}, {3,3,6} -> 3/8.
        assert_eq!(r.p, 3.0 / 8.0);
    }

    #[test]
    fn undefined_cases_are_nan() {
        assert!(signed_rank(&[], Tail::Two).p.is_nan());
        assert!(signed_rank(&[0.0, 0.0], Tail::Two).p.is_nan());
        assert!(signed_rank(&[1.0, f64::NAN], Tail::Two).p.is_nan());
    }

    #[test]
    fn the_two_sided_p_is_symmetric_in_sign() {
        let d = [0.3, -1.2, 2.5, 0.7, -0.1, 1.9, 0.4];
        let neg: Vec<f64> = d.iter().map(|x| -x).collect();
        assert_eq!(signed_rank(&d, Tail::Two).p, signed_rank(&neg, Tail::Two).p);
        assert_eq!(
            signed_rank(&d, Tail::Upper).p,
            signed_rank(&neg, Tail::Lower).p
        );
    }

    #[test]
    fn the_normal_tail_is_close_to_the_exact_one_at_the_switch() {
        // Same ranks just below and above the exact limit: the approximation
        // with continuity correction is within 1e-3 of the exact tail.
        let n = EXACT_MAX_N;
        let r2: Vec<u64> = (1..=n as u64).map(|r| 2 * r).collect();
        let total: u64 = r2.iter().sum();
        for frac in [0.3, 0.4, 0.45] {
            let t = (frac * total as f64) as u64;
            let (eu, el) = exact_tails(&r2, t);
            let (nu, nl) = normal_tails(&r2, t, n);
            assert!((eu - nu).abs() < 1e-3, "{frac}: {eu} {nu}");
            assert!((el - nl).abs() < 1e-3, "{frac}: {el} {nl}");
        }
    }

    /// Calibration: symmetric continuous differences give `P(p <= α) <= α`
    /// (the exact test is conservative only by its discreteness).
    #[test]
    fn false_positive_rate_is_at_most_alpha() {
        let st = stream(4, 1, StreamKind::Bootstrap);
        let reps = 4000u32;
        for n in [8usize, 20] {
            let mut hits = 0u32;
            for rep in 0..reps {
                let mut rng = st.surrogate(rep * 7 + n as u32);
                let d: Vec<f64> = (0..n).map(|_| rng.next_f64() - 0.5).collect();
                if signed_rank(&d, Tail::Two).p <= 0.05 {
                    hits += 1;
                }
            }
            let rate = f64::from(hits) / f64::from(reps);
            let sd = (0.05f64 * 0.95 / f64::from(reps)).sqrt();
            assert!(rate < 0.05 + 3.0 * sd, "n {n}: {rate}");
            assert!(rate > 0.05 - 6.0 * sd, "n {n}: {rate}");
        }
    }

    proptest::proptest! {
        #[test]
        fn tails_are_probabilities_and_cover_everything(
            raw in proptest::collection::vec(-20i32..20, 1..40),
        ) {
            let d: Vec<f64> = raw.iter().map(|&v| f64::from(v)).collect();
            let up = signed_rank(&d, Tail::Upper);
            let lo = signed_rank(&d, Tail::Lower);
            if up.n == 0 {
                proptest::prop_assert!(up.p.is_nan());
            } else {
                proptest::prop_assert!(up.p > 0.0 && up.p <= 1.0);
                proptest::prop_assert!(lo.p > 0.0 && lo.p <= 1.0);
                // P(T >= t) + P(T <= t) = 1 + P(T = t) >= 1.
                proptest::prop_assert!(up.p + lo.p >= 1.0 - 1e-12);
            }
        }
    }
}

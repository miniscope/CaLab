//! P-values of a shuffle test from the counts of null values at or beyond
//! the observed one.
//!
//! The estimator is `(count + 1) / (n + 1)` (Phipson and Smyth 2010): the
//! observed value counts as one of the `n + 1` exchangeable draws, so a p-value
//! is never 0 and the test is valid at every `n`. Ties count on both sides
//! (`>=` and `<=`), which keeps the test conservative.
//!
//! Comparisons are exact. They are meaningful because the observed value and
//! the null values come from the same kernel in the same summation order,
//! which is bit-identical on every target; a statistic that can tie with its
//! null by construction must be made to tie exactly, not within a tolerance.

/// Which tail counts as extreme.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tail {
    /// Large values are extreme.
    Upper,
    /// Small values are extreme.
    Lower,
    /// Either end is extreme.
    Two,
}

/// Counts of the finite null values against one observed value.
/// Counts add, so cells or shuffles split across workers merge by [`NullCounts::merge`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct NullCounts {
    /// Null values `>=` the observed value.
    pub ge: u32,
    /// Null values `<=` the observed value.
    pub le: u32,
    /// Finite null values.
    pub n_valid: u32,
}

impl NullCounts {
    /// Counts one null value against `observed`: a non-finite null value is
    /// dropped from every count, and a non-finite `observed` counts nothing
    /// (its p-value is `NaN`).
    pub fn push(&mut self, observed: f64, null: f64) {
        if !observed.is_finite() || !null.is_finite() {
            return;
        }
        self.n_valid += 1;
        if null >= observed {
            self.ge += 1;
        }
        if null <= observed {
            self.le += 1;
        }
    }

    /// The counts of all `nulls` against `observed`.
    pub fn from_null(observed: f64, nulls: &[f64]) -> Self {
        let mut c = Self::default();
        for &x in nulls {
            c.push(observed, x);
        }
        c
    }

    /// The counts of two disjoint sets of shuffles.
    pub fn merge(self, other: Self) -> Self {
        Self {
            ge: self.ge + other.ge,
            le: self.le + other.le,
            n_valid: self.n_valid + other.n_valid,
        }
    }
}

/// The p-value of `counts` for `tail`, in `(0, 1]`; `NaN` when no null value
/// was counted (no finite null, or a non-finite observed value).
///
/// Two-sided: `min(1, 2 (min(ge, le) + 1) / (n + 1))`, so its floor is
/// `2 / (n + 1)`.
pub fn p_value(counts: NullCounts, tail: Tail) -> f64 {
    if counts.n_valid == 0 {
        return f64::NAN;
    }
    let denom = f64::from(counts.n_valid) + 1.0;
    match tail {
        Tail::Upper => (f64::from(counts.ge) + 1.0) / denom,
        Tail::Lower => (f64::from(counts.le) + 1.0) / denom,
        Tail::Two => (2.0 * (f64::from(counts.ge.min(counts.le)) + 1.0) / denom).min(1.0),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::{stream, StreamKind};

    #[test]
    fn known_answers() {
        let nulls = [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0];
        let c = NullCounts::from_null(7.0, &nulls);
        assert_eq!((c.ge, c.le, c.n_valid), (3, 7, 9));
        assert_eq!(p_value(c, Tail::Upper), 4.0 / 10.0);
        assert_eq!(p_value(c, Tail::Lower), 8.0 / 10.0);
        assert_eq!(p_value(c, Tail::Two), 8.0 / 10.0);
    }

    #[test]
    fn floor_is_one_over_n_plus_one() {
        let c = NullCounts::from_null(100.0, &[0.0; 99]);
        assert_eq!(p_value(c, Tail::Upper), 1.0 / 100.0);
        assert_eq!(p_value(c, Tail::Two), 2.0 / 100.0);
    }

    #[test]
    fn two_sided_is_capped_at_one() {
        let c = NullCounts::from_null(0.5, &[0.0, 1.0]);
        assert_eq!(p_value(c, Tail::Two), 1.0);
    }

    #[test]
    fn ties_count_on_both_sides() {
        let c = NullCounts::from_null(2.0, &[2.0, 2.0, 2.0]);
        assert_eq!((c.ge, c.le, c.n_valid), (3, 3, 3));
        assert_eq!(p_value(c, Tail::Upper), 1.0);
        assert_eq!(p_value(c, Tail::Lower), 1.0);
    }

    #[test]
    fn non_finite_values_are_dropped_or_make_nan() {
        let c = NullCounts::from_null(1.0, &[f64::NAN, 2.0, f64::INFINITY, 0.0]);
        assert_eq!((c.ge, c.le, c.n_valid), (1, 1, 2));
        assert_eq!(p_value(c, Tail::Upper), 2.0 / 3.0);
        assert!(p_value(NullCounts::from_null(f64::NAN, &[1.0, 2.0]), Tail::Upper).is_nan());
        assert!(p_value(NullCounts::from_null(1.0, &[f64::NAN]), Tail::Two).is_nan());
        assert!(p_value(NullCounts::default(), Tail::Lower).is_nan());
    }

    #[test]
    fn merging_split_counts_equals_counting_at_once() {
        let nulls: Vec<f64> = (0..100).map(|i| f64::from((i * 37) % 100)).collect();
        let whole = NullCounts::from_null(42.0, &nulls);
        let (a, b) = nulls.split_at(31);
        assert_eq!(
            NullCounts::from_null(42.0, a).merge(NullCounts::from_null(42.0, b)),
            whole
        );
    }

    /// Planted-null simulation: when the observed value and the nulls are
    /// exchangeable draws, `P(p <= alpha) <= alpha`, and with continuous values
    /// it is within the binomial interval of `alpha` (exact at `alpha = k / (n + 1)`).
    #[test]
    fn false_positive_rate_matches_alpha_under_the_null() {
        let n = 99u32; // alpha = 5 / 100 is attainable exactly
        let reps = 20_000u32;
        let st = stream(2026, 1, StreamKind::Bootstrap);
        let mut hits = 0u32;
        for rep in 0..reps {
            let mut rng = st.surrogate(rep);
            let obs = rng.next_f64();
            let nulls: Vec<f64> = (0..n).map(|_| rng.next_f64()).collect();
            let p = p_value(NullCounts::from_null(obs, &nulls), Tail::Upper);
            if p <= 0.05 {
                hits += 1;
            }
        }
        let rate = f64::from(hits) / f64::from(reps);
        let sd = (0.05f64 * 0.95 / f64::from(reps)).sqrt();
        assert!((rate - 0.05).abs() < 4.0 * sd, "rate {rate}");
    }

    /// Power: an observed value above every null value gets the floor p.
    #[test]
    fn a_planted_effect_is_detected() {
        let st = stream(9, 1, StreamKind::Bootstrap);
        let mut rng = st.surrogate(0);
        let nulls: Vec<f64> = (0..199).map(|_| rng.next_f64()).collect();
        let p = p_value(NullCounts::from_null(5.0, &nulls), Tail::Upper);
        assert_eq!(p, 1.0 / 200.0);
    }
}

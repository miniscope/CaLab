//! Corrections of p-values across a family of tests. A `NaN` p-value is not
//! a test: it stays `NaN` and does not count towards the family size.

use std::fmt;

/// `p` of a family `m` tests wide, each multiplied by `m` and capped at 1
/// (Bonferroni); `m` counts the finite p-values.
pub fn bonferroni(p: &[f64]) -> Vec<f64> {
    let m = p.iter().filter(|x| !x.is_nan()).count() as f64;
    p.iter()
        .map(|&x| if x.is_nan() { x } else { (x * m).min(1.0) })
        .collect()
}

/// Benjamini-Hochberg adjusted p-values (q-values): the smallest false
/// discovery rate at which each test is rejected. Valid for independent or
/// positively dependent tests.
pub fn benjamini_hochberg(p: &[f64]) -> Vec<f64> {
    let mut order: Vec<usize> = (0..p.len()).filter(|&i| !p[i].is_nan()).collect();
    order.sort_by(|&a, &b| p[a].total_cmp(&p[b]));
    let m = order.len() as f64;
    let mut out = vec![f64::NAN; p.len()];
    let mut running = 1.0f64;
    for (rank, &i) in order.iter().enumerate().rev() {
        running = running.min(p[i] * m / (rank + 1) as f64);
        out[i] = running;
    }
    out
}

/// The null p-values do not form `n_shuffles` rows of `observed.len()` values.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ShapeError {
    /// Length of the null p-value array.
    pub len: usize,
    /// Tests in the family.
    pub width: usize,
}

impl fmt::Display for ShapeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "null p-values of length {} are not whole rows of {} tests",
            self.len, self.width
        )
    }
}

impl std::error::Error for ShapeError {}

/// Westfall-Young single-step min-p adjusted p-values, which control the
/// family-wise error rate and use the dependence between the tests.
///
/// `null_p` holds, row-major, the p-value of every test within every shuffle
/// (`n_shuffles` rows of `observed.len()` values). Each is the p-value its
/// shuffle's value would get as the observed one, so it is ranked within the
/// `n_shuffles + 1` values of its test, the observed value included; the
/// resolution is then the observed p-value's, `1 / (n_shuffles + 1)`, and the
/// adjusted p-values are exact. A row's statistic is
/// its smallest finite p-value; a row with none is dropped. The adjusted
/// p-value of test `j` is `(1 + #{rows with min <= p_j}) / (1 + n_rows)`,
/// raised to at least `p_j`.
pub fn min_p(observed: &[f64], null_p: &[f64]) -> Result<Vec<f64>, ShapeError> {
    let width = observed.len();
    if width == 0 || !null_p.len().is_multiple_of(width) {
        return Err(ShapeError {
            len: null_p.len(),
            width,
        });
    }
    let mins: Vec<f64> = null_p
        .chunks_exact(width)
        .filter_map(|row| {
            row.iter()
                .copied()
                .filter(|x| !x.is_nan())
                .min_by(f64::total_cmp)
        })
        .collect();
    let denom = mins.len() as f64 + 1.0;
    Ok(observed
        .iter()
        .map(|&p| {
            if p.is_nan() {
                return p;
            }
            let le = mins.iter().filter(|&&x| x <= p).count() as f64;
            ((1.0 + le) / denom).max(p)
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::{stream, StreamKind};
    use crate::stats::pvalue::{p_value, NullCounts, Tail};

    fn close(a: &[f64], b: &[f64]) {
        assert_eq!(a.len(), b.len());
        for (x, y) in a.iter().zip(b) {
            assert!(
                (x.is_nan() && y.is_nan()) || (x - y).abs() < 1e-12,
                "{a:?} vs {b:?}"
            );
        }
    }

    #[test]
    fn bonferroni_known_answer() {
        close(
            &bonferroni(&[0.01, f64::NAN, 0.2, 0.6]),
            &[0.03, f64::NAN, 0.6, 1.0],
        );
        assert!(bonferroni(&[]).is_empty());
    }

    #[test]
    fn bh_known_answers() {
        // Every p m / rank equals 0.05.
        close(
            &benjamini_hochberg(&[0.01, 0.02, 0.03, 0.04, 0.05]),
            &[0.05; 5],
        );
        // Sorted 0.01, 0.03, 0.04, 0.5 with m = 4: p m / rank = 0.04, 0.06,
        // 0.05333, 0.5; the step-up minimum from the top gives the rest.
        let third = 0.04 * 4.0 / 3.0;
        close(
            &benjamini_hochberg(&[0.01, 0.04, 0.03, 0.5]),
            &[0.04, third, third, 0.5],
        );
    }

    #[test]
    fn bh_is_monotone_bounded_and_never_below_the_raw_p() {
        let st = stream(5, 1, StreamKind::Bootstrap);
        let mut rng = st.surrogate(0);
        let p: Vec<f64> = (0..200).map(|_| rng.next_f64().powi(3)).collect();
        let q = benjamini_hochberg(&p);
        let mut by_p: Vec<usize> = (0..p.len()).collect();
        by_p.sort_by(|&a, &b| p[a].total_cmp(&p[b]));
        for w in by_p.windows(2) {
            assert!(q[w[0]] <= q[w[1]] + 1e-15);
        }
        assert!(q.iter().zip(&p).all(|(q, p)| q >= p && *q <= 1.0));
    }

    #[test]
    fn bh_ignores_nan_and_keeps_order() {
        let q = benjamini_hochberg(&[0.04, f64::NAN, 0.01, 0.03]);
        assert!(q[1].is_nan());
        close(&[q[2], q[3], q[0]], &[0.03, 0.04, 0.04]);
    }

    #[test]
    fn min_p_shape_and_nan() {
        assert!(min_p(&[0.1, 0.2], &[0.5, 0.5, 0.5]).is_err());
        assert!(min_p(&[], &[]).is_err());
        let adj = min_p(
            &[f64::NAN, 0.01],
            &[0.5, 0.5, 0.005, f64::NAN, f64::NAN, f64::NAN],
        )
        .unwrap();
        assert!(adj[0].is_nan());
        // Rows: min 0.5, min 0.005, none (dropped); two rows, one <= 0.01.
        assert!((adj[1] - 2.0 / 3.0).abs() < 1e-12);
    }

    /// Planted-null simulation: with independent tests whose null p-values
    /// are uniform, min-p keeps the family-wise error rate near alpha, while
    /// the raw p-values reject somewhere in the family far more often.
    #[test]
    fn min_p_controls_the_family_wise_error_rate() {
        let (m, n_shuffles, reps) = (20usize, 199usize, 600u32);
        let st = stream(77, 1, StreamKind::Bootstrap);
        let (mut raw_any, mut adj_any) = (0u32, 0u32);
        for rep in 0..reps {
            let mut rng = st.surrogate(rep);
            // Each test: an observed statistic and n_shuffles null statistics.
            let obs: Vec<f64> = (0..m).map(|_| rng.next_f64()).collect();
            let nulls: Vec<Vec<f64>> = (0..m)
                .map(|_| (0..n_shuffles).map(|_| rng.next_f64()).collect())
                .collect();
            let p: Vec<f64> = (0..m)
                .map(|j| p_value(NullCounts::from_null(obs[j], &nulls[j]), Tail::Upper))
                .collect();
            // The null p-value of shuffle s: that value ranked among the other
            // shuffles and the observed value.
            let mut null_p = vec![0.0; n_shuffles * m];
            for s in 0..n_shuffles {
                for j in 0..m {
                    let mut others: Vec<f64> = (0..n_shuffles)
                        .filter(|&t| t != s)
                        .map(|t| nulls[j][t])
                        .collect();
                    others.push(obs[j]);
                    null_p[s * m + j] =
                        p_value(NullCounts::from_null(nulls[j][s], &others), Tail::Upper);
                }
            }
            let adj = min_p(&p, &null_p).unwrap();
            assert!(adj.iter().zip(&p).all(|(a, b)| a >= b && *a <= 1.0));
            raw_any += u32::from(p.iter().any(|&x| x <= 0.05));
            adj_any += u32::from(adj.iter().any(|&x| x <= 0.05));
        }
        let fwer = f64::from(adj_any) / f64::from(reps);
        let sd = (0.05f64 * 0.95 / f64::from(reps)).sqrt();
        assert!(fwer < 0.05 + 4.0 * sd, "FWER {fwer}");
        assert!(f64::from(raw_any) / f64::from(reps) > 0.5);
    }
}

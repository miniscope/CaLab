//! Corrections of p-values across a family of tests. A `NaN` p-value is not
//! a test: it stays `NaN` and does not count towards the family size.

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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::{stream, StreamKind};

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
}

//! The max-statistic correction across the behaviours tested within one cell
//! (Westfall–Young single-step min-p), as the CaBaNA framework does
//! (`_max_stat_p` in `cabana/_shuffle.py`). It controls the chance that a cell
//! is called responsive to any behaviour by chance, and is exact under the
//! shift null because every behaviour of a cell sees the same shifts.
//!
//! Each null value becomes a p-value within its own null (same tail rule, ties
//! counted on both sides, non-finite values dropped); a shuffle's family
//! statistic is the smallest of these over the behaviours. The adjusted
//! p-value of a behaviour is `(#{shuffles: family min ≤ its raw p} + 1) /
//! (#{shuffles with a family min} + 1)`, never below its raw p.

use super::pvalue::Tail;

fn tail_p(ge: usize, le: usize, n: usize, tail: Tail) -> f64 {
    let n = n as f64;
    match tail {
        Tail::Upper => ge as f64 / n,
        Tail::Lower => le as f64 / n,
        Tail::Two => (2.0 * ge.min(le) as f64 / n).min(1.0),
    }
}

/// The p-value of each null value within `null`; `NaN` for a non-finite one.
fn within_null_p(null: &[f64], tail: Tail) -> Vec<f64> {
    let mut sorted: Vec<f64> = null.iter().copied().filter(|v| v.is_finite()).collect();
    sorted.sort_by(f64::total_cmp);
    let n = sorted.len();
    null.iter()
        .map(|&v| {
            if !v.is_finite() {
                return f64::NAN;
            }
            let lt = sorted.partition_point(|&x| x < v);
            let le = sorted.partition_point(|&x| x <= v);
            tail_p(n - lt, le, n, tail)
        })
        .collect()
}

/// The adjusted p-values of one cell's behaviours. `nulls[j]` holds the null
/// values of behaviour `j`, one per shuffle in plan order; `raw_p[j]` is its
/// raw p-value (`NaN` where it has no observed value: it gets `NaN`, and its
/// null values still count in the family, as in the framework).
pub fn max_stat_p(nulls: &[&[f64]], raw_p: &[f64], tail: Tail) -> Vec<f64> {
    let n_shuf = nulls.first().map_or(0, |n| n.len());
    let mut family_min = vec![f64::INFINITY; n_shuf];
    for null in nulls {
        for (m, q) in family_min.iter_mut().zip(within_null_p(null, tail)) {
            if q < *m {
                *m = q;
            }
        }
    }
    let n_family = family_min.iter().filter(|m| m.is_finite()).count();
    raw_p
        .iter()
        .map(|&p| {
            if !p.is_finite() {
                return f64::NAN;
            }
            let count = family_min.iter().filter(|&&m| m <= p).count();
            let adj = ((count + 1) as f64 / (n_family + 1) as f64).min(1.0);
            adj.max(p)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_behaviour_is_its_raw_p() {
        // Upper tail, observed 7 against 1..9: raw p = 4/10; the family is the
        // null's own p-values k/9, of which 3 (1/9, 2/9, 3/9) are ≤ 0.4.
        let null: Vec<f64> = (1..=9).map(f64::from).collect();
        let adj = max_stat_p(&[&null], &[0.4], Tail::Upper);
        assert_eq!(adj, vec![0.4]);
    }

    #[test]
    fn more_behaviours_raise_the_p_value() {
        let a: Vec<f64> = (1..=9).map(f64::from).collect();
        let b: Vec<f64> = (1..=9).rev().map(f64::from).collect();
        let adj = max_stat_p(&[&a, &b], &[0.4, f64::NAN], Tail::Upper);
        assert_eq!(adj[0], 0.7);
        assert!(adj[1].is_nan());
        let adj = max_stat_p(&[&a, &b], &[0.4, 0.4], Tail::Upper);
        // Family min of shuffle k: min(k, 10 − k)/9, at most 0.4 for
        // k = 1, 2, 3, 7, 8, 9: (6 + 1)/(9 + 1).
        assert_eq!(adj, vec![0.7, 0.7]);
    }
}

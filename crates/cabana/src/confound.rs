//! The speed confound of a comparison: how far apart the speeds of its two
//! groups are, measured by the two-sample Kolmogorov-Smirnov distance.
//!
//! A cell that follows speed looks state-selective when the states differ in
//! speed. The distance says how much they differ, whatever the control (speed
//! bands) is set to.

use crate::kernels::rank::{NEG, POS};

/// The KS distance `max |F_pos − F_neg|` between the speeds of the [`POS`]
/// and the [`NEG`] samples of `groups`, in `[0, 1]`: 0 when the two groups
/// have the same speed distribution, 1 when their speeds do not overlap.
/// Samples of unknown (non-finite) speed are left out; `NaN` when a group
/// has none left.
pub fn speed_ks(speed: &[f64], groups: &[u8]) -> f64 {
    let pick = |code: u8| -> Vec<f64> {
        let mut v: Vec<f64> = speed
            .iter()
            .zip(groups)
            .filter(|&(s, &g)| g == code && s.is_finite())
            .map(|(&s, _)| s)
            .collect();
        v.sort_by(f64::total_cmp);
        v
    };
    let (p, q) = (pick(POS), pick(NEG));
    if p.is_empty() || q.is_empty() {
        return f64::NAN;
    }
    let (np, nq) = (p.len() as i64, q.len() as i64);
    let (mut i, mut j, mut d) = (0usize, 0usize, 0i64);
    while i < p.len() || j < q.len() {
        let v = match (p.get(i), q.get(j)) {
            (Some(&a), Some(&b)) => a.min(b),
            (Some(&a), None) => a,
            (None, Some(&b)) => b,
            (None, None) => break,
        };
        while i < p.len() && p[i] <= v {
            i += 1;
        }
        while j < q.len() && q[j] <= v {
            j += 1;
        }
        d = d.max((i as i64 * nq - j as i64 * np).abs());
    }
    d as f64 / (np * nq) as f64
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernels::rank::OUT;

    #[test]
    fn separated_speeds_are_one_and_interleaved_are_small() {
        let cov: Vec<f64> = (0..8).map(f64::from).collect();
        let sep = [POS, POS, POS, POS, NEG, NEG, NEG, NEG];
        assert_eq!(speed_ks(&cov, &sep), 1.0);
        let mixed = [POS, NEG, POS, NEG, POS, NEG, POS, NEG];
        assert_eq!(speed_ks(&cov, &mixed), 0.25);
    }

    #[test]
    fn ties_count_together_and_unknown_speeds_are_left_out() {
        let g = [POS, POS, NEG, NEG, NEG, OUT];
        assert_eq!(speed_ks(&[1.0, 1.0, 1.0, 1.0, 1.0, 9.0], &g), 0.0);
        let s = [1.0, f64::NAN, 2.0, 2.0, f64::INFINITY, 0.0];
        assert_eq!(speed_ks(&s, &g), 1.0);
        assert!(speed_ks(&[1.0; 6], &[OUT; 6]).is_nan());
        assert!(speed_ks(&[f64::NAN; 6], &g).is_nan());
    }

    #[test]
    fn it_matches_a_brute_force_distance() {
        let speed: Vec<f64> = (0..60)
            .map(|t| ((t * 7) % 11) as f64 + (t / 30) as f64)
            .collect();
        let groups: Vec<u8> = (0..60)
            .map(|t| if t % 3 == 0 { POS } else { NEG })
            .collect();
        let at = |code: u8, v: f64| {
            let s: Vec<f64> = (0..60)
                .filter(|&t| groups[t] == code)
                .map(|t| speed[t])
                .collect();
            s.iter().filter(|&&x| x <= v).count() as f64 / s.len() as f64
        };
        let brute = speed
            .iter()
            .map(|&v| (at(POS, v) - at(NEG, v)).abs())
            .fold(0.0, f64::max);
        assert!((speed_ks(&speed, &groups) - brute).abs() < 1e-12);
    }
}

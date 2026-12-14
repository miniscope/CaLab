//! The speed-matched shift plan: circular shifts kept only when the speed seen
//! by the shifted neural data, within every behavior, is distributed as the
//! observed speed there (the CaBaNA framework's `covariate_matched_shift`).
//!
//! A plain shift can make a cell that follows speed look selective for a
//! behavior the animal performs at another speed. Under a matched shift the
//! behavior's frames see the same speeds as in the data, so speed alone cannot
//! beat the null.
//!
//! Candidates are the circular plan's shifts in its order ([`circular_shift_at`]),
//! examined until `n_shuffles` pass or `n_shuffles · max_tries` have been
//! examined. A shift passes when the balance of every matched group is at most
//! the tolerance. Differences from the framework:
//!
//! * when fewer than `n_shuffles` but at least `min_distinct` shifts pass, the
//!   accepted shifts are reused in order, each equally often (the framework
//!   draws the repeats at random);
//! * when fewer than `min_distinct` pass, the group that passes fewest
//!   candidates is left out of the matching and the search runs again (the
//!   framework stops with an error). The caller reports the behaviors left out
//!   as not tested.

use super::circular::{circular_shift_at, circular_shift_plan, CircularSpec, PlanError};
use super::plan_hash;
use crate::rng::Stream;

/// How the speed of a shifted group is compared with the observed one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Balance {
    /// Two-sample Kolmogorov-Smirnov distance, in `[0, 1]`.
    Ks,
    /// |difference of means| over the pooled standard deviation
    /// `√((var_observed + var_shifted) / 2)` (population variances).
    Mean,
}

/// What a speed-matched plan is made for, beyond the circular spec.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MatchSpec {
    /// The balance statistic.
    pub balance: Balance,
    /// The largest balance a shift may have in any matched group.
    pub tolerance: f64,
    /// Candidates examined per requested shift before the search gives up.
    pub max_tries: u32,
    /// The fewest distinct shifts a plan may keep (at least 1, at most
    /// `n_shuffles`); fewer and a group is left out.
    pub min_distinct: u32,
}

/// A speed-matched plan and how hard it was to make.
#[derive(Clone, Debug, PartialEq)]
pub struct MatchedPlan {
    /// One shift per surrogate, frames.
    pub shifts: Vec<u32>,
    /// Groups left out of the matching because no plan could match them;
    /// indices into the `groups` given.
    pub unmatched: Vec<usize>,
    /// Accepted shifts over candidates examined, in the final search.
    pub acceptance_rate: f64,
    /// Candidates examined in the final search.
    pub n_candidates: u32,
    /// Distinct shifts accepted; below `shifts.len()` they are reused.
    pub n_distinct: u32,
    /// The worst-group balance: its largest and mean value over the accepted
    /// shifts (`NaN` with no matched group).
    pub balance_max: f64,
    /// See `balance_max`.
    pub balance_mean: f64,
}

impl MatchedPlan {
    /// The hash a run record keeps for this plan.
    pub fn hash(&self) -> u64 {
        plan_hash(&self.shifts)
    }
}

/// The balance of `group` (frame indices) under `shift`: the observed speed
/// over the group against the speed `speed[(t − shift) mod n]` the shifted
/// neural data sees there. `observed_sorted` is the observed speed, sorted
/// (used by [`Balance::Ks`]).
pub fn balance(
    speed: &[f64],
    group: &[usize],
    observed_sorted: &[f64],
    shift: u32,
    kind: Balance,
) -> f64 {
    let n = speed.len();
    let k = shift as usize % n;
    let mut shifted: Vec<f64> = group.iter().map(|&t| speed[(t + n - k) % n]).collect();
    match kind {
        Balance::Ks => {
            shifted.sort_by(f64::total_cmp);
            ks_distance(observed_sorted, &shifted)
        }
        Balance::Mean => {
            let (mo, vo) = mean_var(observed_sorted);
            let (ms, vs) = mean_var(&shifted);
            let sd = ((vo + vs) / 2.0).sqrt();
            let diff = (ms - mo).abs();
            if sd > 0.0 {
                diff / sd
            } else if diff == 0.0 {
                0.0
            } else {
                f64::INFINITY
            }
        }
    }
}

/// Mean and population variance.
fn mean_var(x: &[f64]) -> (f64, f64) {
    let n = x.len() as f64;
    let m = x.iter().sum::<f64>() / n;
    (m, x.iter().map(|v| (v - m) * (v - m)).sum::<f64>() / n)
}

/// The two-sample Kolmogorov-Smirnov distance of two sorted samples.
fn ks_distance(a: &[f64], b: &[f64]) -> f64 {
    let (mut i, mut j, mut d) = (0, 0, 0.0f64);
    let (na, nb) = (a.len() as f64, b.len() as f64);
    while i < a.len() && j < b.len() {
        let v = a[i].min(b[j]);
        while i < a.len() && a[i] <= v {
            i += 1;
        }
        while j < b.len() && b[j] <= v {
            j += 1;
        }
        d = d.max((i as f64 / na - j as f64 / nb).abs());
    }
    d
}

/// The speed-matched plan of `stream` for `circular` and `spec`. `speed` has
/// one finite value per frame (fill unknown frames first, the framework uses
/// the median); `groups` holds the frames of each group to match (behaviors
/// with enough frames).
pub fn matched_shift_plan(
    stream: &Stream,
    circular: &CircularSpec,
    speed: &[f64],
    groups: &[Vec<usize>],
    spec: &MatchSpec,
) -> Result<MatchedPlan, PlanError> {
    let n_admissible = circular_shift_plan(
        stream,
        &CircularSpec {
            n_shuffles: 0,
            ..*circular
        },
    )?
    .n_admissible;
    let n = circular.n_shuffles;
    let budget = n_admissible.min(n.saturating_mul(spec.max_tries));
    let sorted: Vec<Vec<f64>> = groups
        .iter()
        .map(|g| {
            let mut v: Vec<f64> = g.iter().map(|&t| speed[t]).collect();
            v.sort_by(f64::total_cmp);
            v
        })
        .collect();
    // Balance per candidate and group, filled as candidates are examined.
    let mut rows: Vec<(u32, Vec<f64>)> = Vec::new();
    let mut active: Vec<usize> = (0..groups.len()).collect();
    let mut unmatched = Vec::new();
    loop {
        let mut accepted: Vec<(u32, f64)> = Vec::new();
        let mut examined = 0u32;
        while (accepted.len() as u32) < n && examined < budget {
            let i = examined as usize;
            if i == rows.len() {
                let k = circular_shift_at(stream, circular, examined)?;
                let b = (0..groups.len())
                    .map(|g| balance(speed, &groups[g], &sorted[g], k, spec.balance))
                    .collect();
                rows.push((k, b));
            }
            let (k, b) = &rows[i];
            let worst = active.iter().map(|&g| b[g]).fold(f64::NAN, f64::max);
            if active.is_empty() || worst <= spec.tolerance {
                accepted.push((*k, worst));
            }
            examined += 1;
        }
        let enough = n.min(spec.min_distinct).max(1);
        let done = accepted.len() as u32 >= enough;
        if done || active.is_empty() {
            let n_distinct = accepted.len() as u32;
            let shifts = (0..n)
                .map(|i| accepted[i as usize % accepted.len()].0)
                .collect();
            let worst: Vec<f64> = accepted.iter().map(|a| a.1).collect();
            let (balance_max, balance_mean) = if active.is_empty() {
                (f64::NAN, f64::NAN)
            } else {
                (
                    worst.iter().copied().fold(f64::NEG_INFINITY, f64::max),
                    worst.iter().sum::<f64>() / worst.len() as f64,
                )
            };
            unmatched.sort_unstable();
            return Ok(MatchedPlan {
                shifts,
                unmatched,
                acceptance_rate: n_distinct as f64 / examined.max(1) as f64,
                n_candidates: examined,
                n_distinct,
                balance_max,
                balance_mean,
            });
        }
        // Leave out the group that passes fewest of the candidates examined.
        let passes = |g: usize| {
            rows[..examined as usize]
                .iter()
                .filter(|(_, b)| b[g] <= spec.tolerance)
                .count()
        };
        let worst_group = *active.iter().min_by_key(|&&g| passes(g)).expect("active");
        active.retain(|&g| g != worst_group);
        unmatched.push(worst_group);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::{stream, StreamKind};

    fn circ(n_frames: u32, min_shift: u32, n_shuffles: u32) -> CircularSpec {
        CircularSpec {
            n_frames,
            min_shift,
            n_shuffles,
        }
    }

    fn spec(balance: Balance, tolerance: f64) -> MatchSpec {
        MatchSpec {
            balance,
            tolerance,
            max_tries: 100,
            min_distinct: 1,
        }
    }

    #[test]
    fn ks_and_mean_balance_of_known_samples() {
        assert_eq!(ks_distance(&[1.0, 2.0, 3.0], &[1.0, 2.0, 3.0]), 0.0);
        assert_eq!(ks_distance(&[1.0, 2.0], &[3.0, 4.0]), 1.0);
        assert!((ks_distance(&[1.0, 2.0, 3.0, 4.0], &[3.0, 4.0, 5.0, 6.0]) - 0.5).abs() < 1e-15);
        // Speed 0..8 on 8 frames; group {0, 1}: observed {0, 1}; shift 4 sees {4, 5}.
        let speed: Vec<f64> = (0..8).map(f64::from).collect();
        let b = balance(&speed, &[0, 1], &[0.0, 1.0], 4, Balance::Mean);
        assert!((b - 4.0 / 0.5).abs() < 1e-12, "{b}");
    }

    #[test]
    fn flat_speed_accepts_every_shift_like_the_circular_plan() {
        let st = stream(3, 1, StreamKind::ShiftPlan);
        let c = circ(500, 50, 200);
        let groups = vec![(0..100).collect::<Vec<_>>()];
        let p =
            matched_shift_plan(&st, &c, &[5.0; 500], &groups, &spec(Balance::Mean, 0.1)).unwrap();
        assert_eq!(p.shifts, circular_shift_plan(&st, &c).unwrap().shifts);
        assert_eq!((p.acceptance_rate, p.balance_max), (1.0, 0.0));
        assert!(p.unmatched.is_empty());
    }

    #[test]
    fn a_behavior_defined_by_speed_is_left_out() {
        // Behavior 0 is the one fast stretch; behavior 1 a speed-neutral set.
        let n = 600u32;
        let speed: Vec<f64> = (0..n)
            .map(|t| {
                if (100..200).contains(&t) {
                    20.0
                } else {
                    2.0 + f64::from(t % 7)
                }
            })
            .collect();
        let fast: Vec<usize> = (100..200).collect();
        let other: Vec<usize> = (0..n as usize).step_by(3).collect();
        let st = stream(1, 1, StreamKind::ShiftPlan);
        let p = matched_shift_plan(
            &st,
            &circ(n, 20, 100),
            &speed,
            &[fast, other],
            &spec(Balance::Mean, 0.2),
        )
        .unwrap();
        assert_eq!(p.unmatched, vec![0]);
        assert!(p.balance_max <= 0.2 && p.shifts.len() == 100);
    }

    #[test]
    fn too_few_admissible_shifts_are_reused_evenly() {
        // Speed with period 100 and a group of the slow part of each period:
        // only shifts that are multiples of 100 match.
        let speed: Vec<f64> = (0..1000).map(|t| f64::from(t % 100)).collect();
        let groups = vec![(0..1000).filter(|t| t % 100 < 30).collect::<Vec<_>>()];
        let st = stream(2, 1, StreamKind::ShiftPlan);
        let p = matched_shift_plan(
            &st,
            &circ(1000, 50, 30),
            &speed,
            &groups,
            &spec(Balance::Ks, 0.02),
        )
        .unwrap();
        assert!(p.unmatched.is_empty());
        assert_eq!(p.n_distinct, 9);
        assert!(p.shifts.iter().all(|k| k % 100 == 0), "{:?}", p.shifts);
        // Reused in order: the first nine shifts repeat, each equally often.
        let first = &p.shifts[..9];
        assert!(p.shifts.chunks(9).all(|c| c == &first[..c.len()]));
    }

    #[test]
    fn too_few_distinct_shifts_leave_out_the_group_that_limits_them() {
        // As above, a group only multiples of 100 match (9 admissible), plus a
        // speed-neutral group every shift matches. Asking for 20 distinct
        // shifts leaves out the first group instead of the whole plan.
        let speed: Vec<f64> = (0..1000).map(|t| f64::from(t % 100)).collect();
        let slow: Vec<usize> = (0..1000).filter(|t| t % 100 < 30).collect();
        let all: Vec<usize> = (0..1000).collect();
        let st = stream(2, 1, StreamKind::ShiftPlan);
        let p = matched_shift_plan(
            &st,
            &circ(1000, 50, 30),
            &speed,
            &[slow, all],
            &MatchSpec {
                min_distinct: 20,
                ..spec(Balance::Ks, 0.02)
            },
        )
        .unwrap();
        assert_eq!(p.unmatched, vec![0]);
        assert_eq!(p.n_distinct, 30);
    }
}

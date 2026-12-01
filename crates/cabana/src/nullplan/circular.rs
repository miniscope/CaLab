//! The circular-shift plan: one shift per surrogate, shared by every cell and
//! state of the analysis.
//!
//! Shift `i` is `lo + P(i mod R)`, where `[lo, hi]` is the admissible range
//! (`lo` = the minimum shift, at least 1, `hi` = `n_frames − lo`), `R = hi − lo + 1` its
//! size and `P` a keyed permutation of `0..R`
//! ([`calab_numerics::rng::Stream::permute_index`]). So:
//!
//! * shifts are distinct while `n_shuffles ≤ R`, and when there are more
//!   shuffles than admissible shifts every shift is used equally often (to
//!   within one) rather than drawn with replacement;
//! * shift `i` does not depend on `n_shuffles`: a plan of `n` shuffles is a
//!   prefix of a plan of `m > n`, and a worker can compute any slice of the
//!   plan alone;
//! * the plan is a pure function of `(seed, analysis, n_frames, min_shift)`.

use std::fmt;

use super::plan_hash;
use crate::rng::Stream;

/// What a circular-shift plan is made for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CircularSpec {
    /// Frames in the session; a shift rolls the activity over all of them.
    pub n_frames: u32,
    /// Smallest shift, frames: a shift `k` is admissible when
    /// `min_shift ≤ k ≤ n_frames − min_shift`, so the shifted series is at
    /// least this many frames away from the observed alignment on both sides.
    /// A value below 1 is taken as 1: shift 0 is the observed alignment.
    pub min_shift: u32,
    /// Surrogates in the plan.
    pub n_shuffles: u32,
}

/// A plan the spec cannot satisfy.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlanError {
    /// No shift is admissible: `2 · min_shift > n_frames`.
    EmptyRange {
        /// Frames in the session.
        n_frames: u32,
        /// Requested smallest shift.
        min_shift: u32,
    },
}

impl fmt::Display for PlanError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyRange {
                n_frames,
                min_shift,
            } => write!(
                f,
                "no circular shift is admissible: the minimum shift of {min_shift} frames \
                 leaves nothing in a session of {n_frames} frames"
            ),
        }
    }
}

impl std::error::Error for PlanError {}

/// A circular-shift plan.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CircularPlan {
    /// One shift per surrogate, frames, in `[max(min_shift, 1), n_frames − max(min_shift, 1)]`.
    pub shifts: Vec<u32>,
    /// The number of admissible shifts, `R`; `shifts` repeats once it exceeds this.
    pub n_admissible: u32,
}

impl CircularPlan {
    /// The hash a run record keeps for this plan.
    pub fn hash(&self) -> u64 {
        plan_hash(&self.shifts)
    }
}

/// The admissible range `(lo, size)` of `spec`.
fn range(spec: &CircularSpec) -> Result<(u32, u32), PlanError> {
    let empty = PlanError::EmptyRange {
        n_frames: spec.n_frames,
        min_shift: spec.min_shift,
    };
    let lo = spec.min_shift.max(1);
    let hi = spec.n_frames.checked_sub(lo).ok_or(empty)?;
    if lo > hi {
        return Err(empty);
    }
    // `hi − lo + 1` overflows only for a session of about 2^32 frames.
    Ok((lo, (hi - lo).saturating_add(1)))
}

/// Shift `i` of the plan of `stream` for `spec`, without building the plan.
pub fn circular_shift_at(stream: &Stream, spec: &CircularSpec, i: u32) -> Result<u32, PlanError> {
    let (lo, size) = range(spec)?;
    Ok(lo + stream.permute_index(i % size, size))
}

/// The circular-shift plan of `stream` for `spec`.
pub fn circular_shift_plan(
    stream: &Stream,
    spec: &CircularSpec,
) -> Result<CircularPlan, PlanError> {
    let (lo, size) = range(spec)?;
    let shifts = (0..spec.n_shuffles)
        .map(|i| lo + stream.permute_index(i % size, size))
        .collect();
    Ok(CircularPlan {
        shifts,
        n_admissible: size,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::{stream, StreamKind};

    fn spec(n_frames: u32, min_shift: u32, n_shuffles: u32) -> CircularSpec {
        CircularSpec {
            n_frames,
            min_shift,
            n_shuffles,
        }
    }

    fn s(seed: u64) -> Stream {
        stream(seed, 1, StreamKind::ShiftPlan)
    }

    #[test]
    fn shifts_are_in_range_and_distinct() {
        let sp = spec(1000, 100, 801);
        let plan = circular_shift_plan(&s(7), &sp).unwrap();
        assert_eq!(plan.n_admissible, 801);
        assert_eq!(plan.shifts.len(), 801);
        let mut sorted = plan.shifts.clone();
        sorted.sort_unstable();
        assert_eq!(
            sorted,
            (100..=900).collect::<Vec<u32>>(),
            "a full permutation"
        );
    }

    #[test]
    fn plan_is_a_prefix_stable_function_of_the_index() {
        let short = circular_shift_plan(&s(3), &spec(5000, 200, 50)).unwrap();
        let long = circular_shift_plan(&s(3), &spec(5000, 200, 500)).unwrap();
        assert_eq!(short.shifts[..], long.shifts[..50]);
        for i in [0u32, 7, 49, 499] {
            assert_eq!(
                circular_shift_at(&s(3), &spec(5000, 200, 500), i).unwrap(),
                long.shifts[i as usize]
            );
        }
    }

    #[test]
    fn too_many_shuffles_use_every_shift_equally() {
        // Admissible shifts: 3..=7, five of them; 13 shuffles use 3 of them
        // 3 times and 2 of them 2 times.
        let plan = circular_shift_plan(&s(1), &spec(10, 3, 13)).unwrap();
        assert_eq!(plan.n_admissible, 5);
        let mut counts = [0u32; 5];
        for &k in &plan.shifts {
            assert!((3..=7).contains(&k));
            counts[(k - 3) as usize] += 1;
        }
        assert!(counts.iter().all(|&c| c == 2 || c == 3), "{counts:?}");
        assert_eq!(counts.iter().sum::<u32>(), 13);
    }

    #[test]
    fn a_zero_minimum_still_excludes_the_observed_alignment() {
        let plan = circular_shift_plan(&s(1), &spec(10, 0, 8)).unwrap();
        assert_eq!(plan.n_admissible, 9);
        assert!(plan.shifts.iter().all(|&k| (1..=9).contains(&k)));
    }

    #[test]
    fn a_single_admissible_shift() {
        let plan = circular_shift_plan(&s(1), &spec(10, 5, 4)).unwrap();
        assert_eq!(plan.shifts, vec![5, 5, 5, 5]);
    }

    #[test]
    fn empty_range_is_an_error() {
        assert!(matches!(
            circular_shift_plan(&s(1), &spec(10, 6, 4)),
            Err(PlanError::EmptyRange { .. })
        ));
        assert!(circular_shift_plan(&s(1), &spec(10, 11, 4)).is_err());
        assert!(circular_shift_plan(&s(1), &spec(10, 6, 4))
            .unwrap_err()
            .to_string()
            .contains("no circular shift"));
    }

    #[test]
    fn seed_and_analysis_change_the_plan_and_it_is_replayable() {
        let sp = spec(2000, 100, 100);
        let a = circular_shift_plan(&s(1), &sp).unwrap();
        assert_eq!(a, circular_shift_plan(&s(1), &sp).unwrap());
        assert_ne!(a, circular_shift_plan(&s(2), &sp).unwrap());
        let other = circular_shift_plan(&stream(1, 2, StreamKind::ShiftPlan), &sp).unwrap();
        assert_ne!(a, other);
        assert_eq!(a.hash(), plan_hash(&a.shifts));
    }

    /// Every admissible shift is equally likely at a given position (over seeds).
    #[test]
    fn shift_at_a_position_is_uniform_over_seeds() {
        let sp = spec(30, 5, 1); // shifts 5..=25: 21 values
        let mut counts = [0u32; 21];
        let seeds = 21_000u64;
        for seed in 0..seeds {
            let k = circular_shift_at(&s(seed), &sp, 0).unwrap();
            counts[(k - 5) as usize] += 1;
        }
        let expect = seeds as f64 / 21.0;
        let sd = (expect * (1.0 - 1.0 / 21.0)).sqrt();
        for c in counts {
            assert!((f64::from(c) - expect).abs() < 5.0 * sd, "{counts:?}");
        }
    }

    /// The shifts of one plan are spread evenly over the admissible range.
    #[test]
    fn one_plan_covers_the_range_evenly() {
        let plan = circular_shift_plan(&s(11), &spec(20_000, 1_000, 3_000)).unwrap();
        let (lo, size) = (1_000u32, plan.n_admissible);
        let mut bins = [0u32; 10];
        for &k in &plan.shifts {
            bins[((k - lo) as u64 * 10 / u64::from(size)) as usize] += 1;
        }
        // 3000 distinct shifts of 18001: each tenth holds 300 +- 5 sd of a
        // hypergeometric count.
        let expect: f64 = 300.0;
        let sd = (expect * 0.9 * (1.0 - 3000.0 / 18001.0)).sqrt();
        for b in bins {
            assert!((f64::from(b) - expect).abs() < 5.0 * sd, "{bins:?}");
        }
    }

    proptest::proptest! {
        #[test]
        fn plans_stay_in_range(
            seed in 0u64..u64::MAX,
            n_frames in 2u32..5000,
            frac in 0u32..50,
            n in 0u32..300,
        ) {
            let min_shift = (n_frames * frac / 100).max(1);
            let sp = spec(n_frames, min_shift, n);
            let plan = circular_shift_plan(&s(seed), &sp).unwrap();
            proptest::prop_assert_eq!(plan.shifts.len(), n as usize);
            for &k in &plan.shifts {
                proptest::prop_assert!(k >= min_shift && k <= n_frames - min_shift);
            }
        }
    }
}

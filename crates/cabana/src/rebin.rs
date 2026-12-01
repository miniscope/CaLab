//! Time bins: consecutive frames summed into one sample, so an analysis can
//! compare behaviour and activity on a coarser clock than the frame rate.
//!
//! A bin is `k` consecutive frames starting at frame 0; the frames after the
//! last whole bin are dropped. Every bin stays in the series, in order, so a
//! circular shift of the binned series is a shift of whole bins: a bin that
//! cannot be used (mixed or unscored) is marked unscored, never removed.

use std::fmt;

use crate::states::States;

/// What a bin whose frames are partly in a state becomes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MixedBins {
    /// A bin partly in any state is unscored: only bins wholly in or wholly
    /// out of every state are compared.
    DropMixed,
    /// A bin is in a state when at least half of its frames are.
    Majority,
}

/// A bin length the session cannot hold.
#[derive(Clone, Debug, PartialEq)]
pub struct RebinError(pub String);

impl fmt::Display for RebinError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for RebinError {}

/// Frames per bin of `bin_s` seconds at `fs_hz`: `round(bin_s · fs_hz)`, at
/// least 1, and leaving at least two bins in `n_frames`.
pub fn frames_per_bin(bin_s: f64, fs_hz: f64, n_frames: usize) -> Result<usize, RebinError> {
    if !(bin_s.is_finite() && bin_s >= 0.0 && fs_hz.is_finite() && fs_hz > 0.0) {
        return Err(RebinError(format!(
            "a time bin of {bin_s} s at {fs_hz} Hz is not a length"
        )));
    }
    let k = (bin_s * fs_hz).round().max(1.0) as usize;
    if n_frames / k < 2 {
        return Err(RebinError(format!(
            "a time bin of {bin_s} s ({k} frames) leaves fewer than two bins in {n_frames} frames"
        )));
    }
    Ok(k)
}

/// Sums of `k` consecutive samples of each of the `rows` rows of `x` (each
/// `x.len() / rows` long), in frame order; a non-finite sample makes its
/// bin's sum non-finite.
pub fn sum_bins(x: &[f64], rows: usize, k: usize) -> Vec<f64> {
    let n = x.len().checked_div(rows).unwrap_or(0);
    let nb = n / k;
    let mut out = Vec::with_capacity(rows * nb);
    for row in x.chunks_exact(n.max(1)).take(rows) {
        for b in 0..nb {
            out.push(row[b * k..(b + 1) * k].iter().fold(0.0, |s, &v| s + v));
        }
    }
    out
}

/// Means of `k` consecutive samples of `x`; `NaN` for a bin with a
/// non-finite sample.
pub fn mean_bins(x: &[f64], k: usize) -> Vec<f64> {
    sum_bins(x, 1, k)
        .into_iter()
        .map(|s| {
            if s.is_finite() {
                s / k as f64
            } else {
                f64::NAN
            }
        })
        .collect()
}

/// The states of bins of `k` frames. A bin is scored when all its frames are
/// and, under [`MixedBins::DropMixed`], when no state holds in only part of
/// it. Returns the binned states and the number of scored bins left
/// unscored because they were mixed.
pub fn bin_states(states: &States, k: usize, mixed: MixedBins) -> (States, usize) {
    let n = states.n_frames;
    let nb = n / k;
    let ns = states.n_states;
    let mut member = vec![0u8; ns * nb];
    let mut scored = vec![0u8; nb];
    let mut n_mixed = 0;
    for b in 0..nb {
        let frames = b * k..(b + 1) * k;
        if states.scored[frames.clone()].contains(&0) {
            continue;
        }
        let mut is_mixed = false;
        for s in 0..ns {
            let m = frames.clone().filter(|&t| states.holds(s, t)).count();
            is_mixed |= m > 0 && m < k;
            let inside = match mixed {
                MixedBins::DropMixed => m == k,
                MixedBins::Majority => 2 * m >= k,
            };
            member[s * nb + b] = u8::from(inside);
        }
        if is_mixed && mixed == MixedBins::DropMixed {
            n_mixed += 1;
            continue;
        }
        scored[b] = 1;
    }
    let binned = States {
        n_frames: nb,
        n_states: ns,
        member,
        scored,
    };
    (binned, n_mixed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bin_lengths() {
        assert_eq!(frames_per_bin(0.5, 30.0, 100).unwrap(), 15);
        assert_eq!(frames_per_bin(0.0, 30.0, 100).unwrap(), 1);
        assert_eq!(frames_per_bin(0.01, 30.0, 100).unwrap(), 1);
        assert!(frames_per_bin(2.0, 30.0, 100).is_err());
        assert!(frames_per_bin(-1.0, 30.0, 100).is_err());
        assert!(frames_per_bin(1.0, 0.0, 100).is_err());
    }

    #[test]
    fn sums_and_means_drop_the_partial_bin() {
        let x = [
            1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0,
        ];
        assert_eq!(sum_bins(&x, 2, 3), vec![6.0, 15.0, 60.0, 150.0]);
        assert_eq!(mean_bins(&x[..7], 2), vec![1.5, 3.5, 5.5]);
        assert!(mean_bins(&[1.0, f64::NAN, 2.0, 2.0], 2)[0].is_nan());
    }

    fn two_states() -> States {
        // Frames 0..9; state 0 on frames 0..5, state 1 on 4..9; frame 8 unscored.
        let mut member = vec![0u8; 18];
        member[..5].fill(1);
        member[9 + 4..].fill(1);
        let mut scored = vec![1u8; 9];
        scored[8] = 0;
        States::new(2, member, scored).unwrap()
    }

    #[test]
    fn drop_mixed_keeps_mixed_bins_in_place_as_unscored() {
        // Bins of 3: [0,1,2] all state 0; [3,4,5] mixed; [6,7,8] has an
        // unscored frame.
        let (b, mixed) = bin_states(&two_states(), 3, MixedBins::DropMixed);
        assert_eq!(b.n_frames, 3);
        assert_eq!(b.scored, vec![1, 0, 0]);
        assert_eq!(mixed, 1);
        assert_eq!(&b.member[..3], &[1, 0, 0]);
    }

    #[test]
    fn majority_takes_the_state_of_at_least_half() {
        // Bin [3,4,5]: state 0 on 3, 4 (2 of 3); state 1 on 4, 5 (2 of 3).
        let (b, mixed) = bin_states(&two_states(), 3, MixedBins::Majority);
        assert_eq!(b.scored, vec![1, 1, 0]);
        assert_eq!(mixed, 0);
        assert_eq!(&b.member[..3], &[1, 1, 0]);
        // Bin [6,7,8] is unscored, so it is in no state.
        assert_eq!(&b.member[3..], &[0, 1, 0]);
        // Bins of 2, exactly half: frames [4,5] are in state 0 once.
        let (b, _) = bin_states(&two_states(), 2, MixedBins::Majority);
        assert_eq!(b.member[2], 1);
    }
}

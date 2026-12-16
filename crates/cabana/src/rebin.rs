//! Time bins: consecutive frames summed into one sample, so an analysis can
//! compare behaviour and activity on a coarser clock than the frame rate.
//!
//! A bin is `k` consecutive frames starting at frame 0; the frames after the
//! last whole bin are dropped. Every bin stays in the series, in order, so a
//! circular shift of the binned series is a shift of whole bins: an unscored
//! bin is marked unscored, never removed, and a bin partly in a behavior is
//! flagged for that behavior, whose comparisons then leave it out.

use std::fmt;

use crate::states::States;

/// What a bin whose frames are partly in a state becomes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MixedBins {
    /// A bin partly in a state is left out of that state's comparisons
    /// only: it is in a state when all its frames are, and still counts for
    /// the other states (the CaBaNA framework's `rebin_time(mixed="state")`).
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

/// The states of bins of `k` frames, and per state and bin (state-major,
/// 1 = flagged) the scored bins only partly in the state. A bin is scored when
/// all its frames are. Under [`MixedBins::DropMixed`] a bin is in a state when
/// all its frames are, and a bin partly in it is flagged; under
/// [`MixedBins::Majority`] when at least half are, and nothing is flagged.
pub fn bin_states(states: &States, k: usize, mixed: MixedBins) -> (States, Vec<u8>) {
    let n = states.n_frames;
    let nb = n / k;
    let ns = states.n_states;
    let mut member = vec![0u8; ns * nb];
    let mut scored = vec![0u8; nb];
    let mut flagged = vec![0u8; ns * nb];
    for b in 0..nb {
        let frames = b * k..(b + 1) * k;
        if states.scored[frames.clone()].contains(&0) {
            continue;
        }
        scored[b] = 1;
        for s in 0..ns {
            let m = frames.clone().filter(|&t| states.holds(s, t)).count();
            let inside = match mixed {
                MixedBins::DropMixed => {
                    flagged[s * nb + b] = u8::from(m > 0 && m < k);
                    m == k
                }
                MixedBins::Majority => 2 * m >= k,
            };
            member[s * nb + b] = u8::from(inside);
        }
    }
    let binned = States {
        n_frames: nb,
        n_states: ns,
        member,
        scored,
    };
    (binned, flagged)
}

/// Per state and frame (state-major, 1 = flagged) the frames within `g`
/// frames of the state's own onsets and offsets, on both sides: frame `t` is
/// flagged when `[t - g, t + g]`, cut at the ends of the recording, holds a
/// frame in the state and one not in it (the CaBaNA framework's
/// `state_masks` guard). Other states' edges flag nothing. All zeros when `g`
/// is 0.
pub fn near_edges(states: &States, g: usize) -> Vec<u8> {
    let n = states.n_frames;
    let mut out = vec![0u8; states.n_states * n];
    if g == 0 {
        return out;
    }
    let mut prefix = vec![0usize; n + 1];
    for (s, row) in out.chunks_exact_mut(n.max(1)).enumerate() {
        for t in 0..n {
            prefix[t + 1] = prefix[t] + usize::from(states.holds(s, t));
        }
        for (t, f) in row.iter_mut().enumerate() {
            let (lo, hi) = (t.saturating_sub(g), (t + g + 1).min(n));
            let on = prefix[hi] - prefix[lo];
            *f = u8::from(on > 0 && on < hi - lo);
        }
    }
    out
}

/// Flags of bins of `k` frames, from the `rows` rows of per-frame `flags`
/// (each `flags.len() / rows` long): a bin is flagged when any of its frames is.
pub fn any_bins(flags: &[u8], rows: usize, k: usize) -> Vec<u8> {
    let n = flags.len().checked_div(rows).unwrap_or(0);
    let nb = n / k;
    let mut out = Vec::with_capacity(rows * nb);
    for row in flags.chunks_exact(n.max(1)).take(rows) {
        out.extend((0..nb).map(|b| u8::from(row[b * k..(b + 1) * k].contains(&1))));
    }
    out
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
    fn drop_mixed_flags_a_bin_only_for_the_state_it_is_partly_in() {
        // Bins of 3: [0,1,2] all state 0; [3,4,5] partly in both states;
        // [6,7,8] has an unscored frame.
        let (b, flagged) = bin_states(&two_states(), 3, MixedBins::DropMixed);
        assert_eq!(b.n_frames, 3);
        assert_eq!(b.scored, vec![1, 1, 0]);
        assert_eq!(&b.member[..3], &[1, 0, 0]);
        assert_eq!(&b.member[3..], &[0, 0, 0]);
        assert_eq!(flagged, vec![0, 1, 0, 0, 1, 0]);
        // Bins of 5: [0..5] wholly state 0 and partly state 1.
        let (b, flagged) = bin_states(&two_states(), 5, MixedBins::DropMixed);
        assert_eq!(b.member, vec![1, 0]);
        assert_eq!(flagged, vec![0, 1]);
    }

    #[test]
    fn near_edges_flags_both_sides_of_a_state_own_edges() {
        // The framework's test: 40 frames, A on 10..20, B on 25..30, g = 2.
        let mut member = vec![0u8; 80];
        member[10..20].fill(1);
        member[40 + 25..40 + 30].fill(1);
        let st = States::new(2, member, vec![1; 40]).unwrap();
        let f = near_edges(&st, 2);
        let on = |r: &[u8]| -> Vec<usize> { (0..40).filter(|&t| r[t] == 1).collect() };
        assert_eq!(on(&f[..40]), vec![8, 9, 10, 11, 18, 19, 20, 21]);
        assert_eq!(on(&f[40..]), vec![23, 24, 25, 26, 28, 29, 30, 31]);
        assert!(near_edges(&st, 0).iter().all(|&v| v == 0));
        // A state on at the start of the recording has no edge there.
        let st = States::new(1, [vec![1u8; 5], vec![0; 5]].concat(), vec![1; 10]).unwrap();
        assert_eq!(near_edges(&st, 1), vec![0, 0, 0, 0, 1, 1, 0, 0, 0, 0]);
        assert_eq!(any_bins(&near_edges(&st, 1), 1, 3), vec![0, 1, 0]);
    }

    #[test]
    fn majority_takes_the_state_of_at_least_half() {
        // Bin [3,4,5]: state 0 on 3, 4 (2 of 3); state 1 on 4, 5 (2 of 3).
        let (b, flagged) = bin_states(&two_states(), 3, MixedBins::Majority);
        assert_eq!(b.scored, vec![1, 1, 0]);
        assert!(flagged.iter().all(|&v| v == 0));
        assert_eq!(&b.member[..3], &[1, 1, 0]);
        // Bin [6,7,8] is unscored, so it is in no state.
        assert_eq!(&b.member[3..], &[0, 1, 0]);
        // Bins of 2, exactly half: frames [4,5] are in state 0 once.
        let (b, _) = bin_states(&two_states(), 2, MixedBins::Majority);
        assert_eq!(b.member[2], 1);
    }
}

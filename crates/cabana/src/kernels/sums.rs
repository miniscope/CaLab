//! Binned sums of one cell's activity rolled against the behaviour: the
//! kernel every shift-null statistic of a spatial analysis is built on.
//!
//! A shift `k` pairs behaviour frame `t` with activity frame `(t − k) mod n`.
//! Sums run in ascending behaviour frame, so the observed value (`k = 0`) and
//! every null value come from the same operations in the same order: the
//! same bits on every target, and equal to the sums of an explicitly rolled
//! copy of the activity.

/// The non-zero samples of one cell, in frame order. Skipping zeros changes
/// no sum (adding `0.0` to a sum of finite values starting at `+0.0` leaves its
/// bits unchanged), so sparse activity costs only its non-zero samples.
#[derive(Clone, Debug, PartialEq)]
pub struct SparseTrace {
    /// Frames of the non-zero samples, ascending.
    pub frames: Vec<u32>,
    /// The samples at `frames`.
    pub values: Vec<f64>,
    /// Frames in the session.
    pub n_frames: u32,
}

impl SparseTrace {
    /// The non-zero samples of `x` (a `NaN` is kept as non-zero).
    pub fn from_dense(x: &[f64]) -> Self {
        let mut frames = Vec::new();
        let mut values = Vec::new();
        for (t, &v) in x.iter().enumerate() {
            if v != 0.0 {
                frames.push(t as u32);
                values.push(v);
            }
        }
        Self {
            frames,
            values,
            n_frames: x.len() as u32,
        }
    }
}

/// Adds `x[(t − shift) mod n]` to `out[labels[t]]` for every behaviour frame
/// `t` with a label `>= 0`, in ascending `t`. `out` is zeroed first and must
/// hold every label; `labels` has one entry per frame and `shift < n`.
pub fn shifted_binned_sums(trace: &SparseTrace, labels: &[i32], shift: u32, out: &mut [f64]) {
    out.fill(0.0);
    let n = trace.n_frames;
    debug_assert_eq!(labels.len(), n as usize);
    debug_assert!(shift < n.max(1));
    // Activity frames `n − shift .. n` come first in behaviour time
    // (`t = a + shift − n`), then `0 .. n − shift` (`t = a + shift`).
    let split = trace.frames.partition_point(|&a| a < n - shift);
    let wrapped = trace.frames[split..].iter().zip(&trace.values[split..]);
    for (&a, &v) in wrapped {
        let l = labels[(a + shift - n) as usize];
        if l >= 0 {
            out[l as usize] += v;
        }
    }
    let direct = trace.frames[..split].iter().zip(&trace.values[..split]);
    for (&a, &v) in direct {
        let l = labels[(a + shift) as usize];
        if l >= 0 {
            out[l as usize] += v;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    /// The definition: roll the dense activity, then sum in frame order.
    fn rolled_sums(x: &[f64], labels: &[i32], shift: usize, n_out: usize) -> Vec<f64> {
        let n = x.len();
        let mut out = vec![0.0; n_out];
        for t in 0..n {
            if labels[t] >= 0 {
                out[labels[t] as usize] += x[(t + n - shift) % n];
            }
        }
        out
    }

    #[test]
    fn known_answer() {
        let x = [1.0, 0.0, 2.0, 0.0, 4.0];
        let labels = [0, 1, -1, 1, 0];
        let tr = SparseTrace::from_dense(&x);
        let mut out = [0.0; 2];
        shifted_binned_sums(&tr, &labels, 0, &mut out);
        assert_eq!(out, [5.0, 0.0]);
        // Shift 1: frame t sees x[t − 1]: [4, 1, 0, 2, 0].
        shifted_binned_sums(&tr, &labels, 1, &mut out);
        assert_eq!(out, [4.0, 3.0]);
    }

    proptest! {
        #[test]
        fn equals_the_rolled_copy_bit_for_bit(
            raw in proptest::collection::vec((-3i32..4, -1.0e3f64..1.0e3, 0u8..3), 1..200),
            shift_frac in 0.0f64..1.0,
        ) {
            let n = raw.len();
            let labels: Vec<i32> = raw.iter().map(|r| r.0).collect();
            // About a third of the samples are exactly zero.
            let x: Vec<f64> = raw.iter().map(|r| if r.2 == 0 { 0.0 } else { r.1 }).collect();
            let shift = ((shift_frac * n as f64) as usize).min(n - 1);
            let tr = SparseTrace::from_dense(&x);
            let mut got = vec![0.0; 4];
            shifted_binned_sums(&tr, &labels, shift as u32, &mut got);
            let want = rolled_sums(&x, &labels, shift, 4);
            for (g, w) in got.iter().zip(&want) {
                prop_assert_eq!(g.to_bits(), w.to_bits());
            }
        }
    }
}

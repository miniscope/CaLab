//! Partitions of the session's frames: cross-validation folds and the two
//! halves of a stability split. Both are defined on behaviour frames, so a
//! shift of the activity never moves them.

/// The fold of frame `t` when `n_frames` frames are cut into `k` contiguous
/// folds of equal length (to within one frame): `floor(t k / n_frames)`.
pub fn contiguous_fold(t: usize, n_frames: usize, k: usize) -> usize {
    ((t as u128 * k as u128) / n_frames.max(1) as u128) as usize
}

/// The half (0 or 1) of frame `t` when consecutive blocks of `block_frames`
/// frames alternate between the halves, starting with half 0.
pub fn interleaved_half(t: usize, block_frames: usize) -> usize {
    (t / block_frames.max(1)) % 2
}

/// The half (0 or 1) of frame `t`: the first `ceil(n_frames / 2)` frames are
/// half 0.
pub fn first_second_half(t: usize, n_frames: usize) -> usize {
    usize::from(t >= n_frames.div_ceil(2))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folds_are_contiguous_and_balanced() {
        let f: Vec<usize> = (0..10).map(|t| contiguous_fold(t, 10, 3)).collect();
        assert_eq!(f, vec![0, 0, 0, 0, 1, 1, 1, 2, 2, 2]);
    }

    #[test]
    fn halves() {
        let h: Vec<usize> = (0..7).map(|t| interleaved_half(t, 2)).collect();
        assert_eq!(h, vec![0, 0, 1, 1, 0, 0, 1]);
        let h: Vec<usize> = (0..5).map(|t| first_second_half(t, 5)).collect();
        assert_eq!(h, vec![0, 0, 0, 1, 1]);
    }
}

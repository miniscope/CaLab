//! The random streams of an analysis: which purpose a draw serves.
//!
//! A [`Stream`] is `(seed, analysis, kind)` over the counter-based generator
//! in [`calab_numerics::rng`]; surrogate and draw indices address a value
//! within it. The kinds' numbers are persisted in run records through the
//! plans they produce: never renumber or reuse one.

pub use calab_numerics::rng::{philox4x32_10, Rng, Stream};

/// Version of the stream layout (counter and key assignment, the kinds'
/// numbers, the constructions in [`crate::nullplan`]). Recorded with the seed;
/// a change to any of them bumps it.
pub const RNG_VERSION: u32 = 1;

/// The purpose of a stream within an analysis.
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StreamKind {
    /// Circular shifts of a shift null.
    ShiftPlan = 0,
    /// Block permutations of a label shuffle.
    LabelPermutation = 1,
    /// Onsets of a bout shuffle.
    BoutPlacement = 2,
    /// Bootstrap resamples.
    Bootstrap = 3,
    /// Subsamples that balance classes within a fold.
    FoldSubsample = 4,
    /// Initial centres of k-means.
    KmeansInit = 5,
    /// Draws of the planted-tuning simulator (`crate::simulate`).
    Simulation = 6,
}

/// The stream of `kind` for the analysis `analysis` under `seed`.
pub fn stream(seed: u64, analysis: u32, kind: StreamKind) -> Stream {
    Stream::new(seed, analysis, kind as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kind_numbers_are_pinned() {
        assert_eq!(StreamKind::ShiftPlan as u32, 0);
        assert_eq!(StreamKind::LabelPermutation as u32, 1);
        assert_eq!(StreamKind::BoutPlacement as u32, 2);
        assert_eq!(StreamKind::Bootstrap as u32, 3);
        assert_eq!(StreamKind::FoldSubsample as u32, 4);
        assert_eq!(StreamKind::KmeansInit as u32, 5);
        assert_eq!(StreamKind::Simulation as u32, 6);
    }

    #[test]
    fn kinds_give_different_draws() {
        let a = stream(1, 2, StreamKind::ShiftPlan).u64(0, 0);
        let b = stream(1, 2, StreamKind::LabelPermutation).u64(0, 0);
        assert_ne!(a, b);
    }
}

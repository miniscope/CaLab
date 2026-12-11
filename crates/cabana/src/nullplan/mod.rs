//! Null plans: the integer arrays that define a shuffle test's surrogates.
//! A plan is data, never a surrogate series, so a run record can store or
//! hash it and another implementation can replay it.

pub mod bouts;
pub mod circular;
pub mod matched;
pub mod timescale;

pub use bouts::{BoutPlan, BoutRun};
pub use circular::{circular_shift_plan, CircularPlan, CircularSpec, PlanError};
pub use matched::{matched_shift_plan, Balance, MatchSpec, MatchedPlan};

/// FNV-1a (64 bit) over the little-endian bytes of `plan`: the hash a run
/// record keeps for a plan, equal on every target.
pub fn plan_hash(plan: &[u32]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for v in plan {
        for b in v.to_le_bytes() {
            h ^= u64::from(b);
            h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
    h
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plan_hash_known_answers() {
        // FNV-1a 64 of the empty input is its offset basis.
        assert_eq!(plan_hash(&[]), 0xcbf2_9ce4_8422_2325);
        // FNV-1a 64 of the bytes 00 00 00 00, computed independently.
        assert_eq!(plan_hash(&[0]), 0x4d25_767f_9dce_13f5);
        assert_ne!(plan_hash(&[1, 2]), plan_hash(&[2, 1]));
    }
}

//! Cleaning annotated bouts before analyses use them
//! ([`crate::params::preprocess::Bouts`]): per label, bouts closer than the
//! merge gap become one, then bouts shorter than the minimum are removed, in
//! CaBaNA's order. Both steps are off at 0.

use serde::Serialize;

use super::PreprocessError;
use crate::params::preprocess::Bouts;
use crate::qc::behavior::{drop_short_bouts, merge_bouts, Epoch};

/// Bouts after cleaning, and how many each step changed.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CleanedBouts {
    /// Ordered by start when merging ran, else in the order given.
    pub epochs: Vec<Epoch>,
    /// Bouts absorbed into an earlier one.
    pub merged: usize,
    /// Bouts removed as too short.
    pub removed: usize,
}

/// `epochs` cleaned as `p` asks. A step at 0 is skipped, so the default
/// leaves even overlapping or reversed bouts as they are.
pub fn clean_bouts(epochs: &[Epoch], p: &Bouts) -> Result<CleanedBouts, PreprocessError> {
    for (name, v) in [("merge_gap_s", p.merge_gap_s), ("min_bout_s", p.min_bout_s)] {
        if !(v.is_finite() && v >= 0.0) {
            return Err(PreprocessError::BadParam(format!(
                "bouts.{name} must be 0 or more, got {v}"
            )));
        }
    }
    let (epochs, merged) = if p.merge_gap_s > 0.0 {
        let m = merge_bouts(epochs, p.merge_gap_s);
        (m.epochs, m.merged)
    } else {
        (epochs.to_vec(), 0)
    };
    let (epochs, removed) = if p.min_bout_s > 0.0 {
        let k = drop_short_bouts(&epochs, p.min_bout_s);
        (k.epochs, k.removed)
    } else {
        (epochs, 0)
    };
    Ok(CleanedBouts {
        epochs,
        merged,
        removed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(label: &str, start_s: f64, stop_s: f64) -> Epoch {
        Epoch {
            label: label.into(),
            start_s,
            stop_s,
        }
    }

    #[test]
    fn off_by_default_keeps_every_bout() {
        let given = vec![e("a", 5.0, 6.0), e("a", 5.5, 5.6), e("b", 9.0, 8.0)];
        let c = clean_bouts(&given, &Bouts::default()).unwrap();
        assert_eq!((c.epochs, c.merged, c.removed), (given, 0, 0));
    }

    #[test]
    fn merges_per_label_then_removes_short_bouts() {
        let given = vec![
            e("a", 0.0, 1.0),
            e("b", 1.1, 1.2),
            e("a", 1.3, 2.0),
            e("b", 5.0, 6.0),
        ];
        let p = Bouts {
            merge_gap_s: 0.5,
            min_bout_s: 0.25,
        };
        let c = clean_bouts(&given, &p).unwrap();
        assert_eq!(c.epochs, vec![e("a", 0.0, 2.0), e("b", 5.0, 6.0)]);
        assert_eq!((c.merged, c.removed), (1, 1));
    }

    #[test]
    fn refuses_a_negative_setting() {
        let p = Bouts {
            merge_gap_s: -1.0,
            min_bout_s: 0.0,
        };
        assert!(clean_bouts(&[], &p).is_err());
    }
}

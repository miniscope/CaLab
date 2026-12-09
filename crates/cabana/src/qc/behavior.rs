//! Checks of annotated behavior: epochs with a label, a start and a stop.
//!
//! Ported from CaBaNA's GUI (`lib/behavior.ts`: `pairIssues`, `pairCheck`,
//! `mergeBouts`, `dropShortBouts`), with its limits. The input
//! is already parsed: text parsing stays in `@calab/io`. Reports hold counts,
//! indices and flags, not the GUI's sentences. `tests/fixtures/qc_behavior.json`
//! holds CaBaNA's outputs; `tests/qc_behavior.rs` checks this module against them.

use std::cmp::Ordering;

use serde::{Deserialize, Serialize};

use super::Verdict;

/// One annotated epoch, times in seconds on the session clock. A blank time in
/// the file is read as 0 before it gets here, as CaBaNA does.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Epoch {
    pub label: String,
    pub start_s: f64,
    pub stop_s: f64,
}

/// What is wrong with a row's start and stop.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PairKind {
    NoStart,
    NoStop,
    /// The stop is before the start.
    Reversed,
    /// The stop is at the start.
    Zero,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PairIssue {
    /// Row of the annotation file's data, numbered from 0.
    pub row: usize,
    pub label: String,
    pub kind: PairKind,
}

/// Rows whose start and stop do not make a pair.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PairCheck {
    pub n_rows: usize,
    pub issues: Vec<PairIssue>,
    pub n_no_start: usize,
    pub n_no_stop: usize,
    pub n_reversed: usize,
    pub n_zero: usize,
    /// Warn when any row has an issue.
    pub verdict: Verdict,
}

/// Rows `(label, start, stop)` where the stop is not after the start or one of
/// the two is missing. `None` (or a non-finite value) is a blank cell: the
/// epochs of the same file read it as 0, which is why it is detected here.
pub fn pair_check(rows: &[(String, Option<f64>, Option<f64>)]) -> PairCheck {
    let finite = |v: Option<f64>| v.filter(|x| x.is_finite());
    let issues: Vec<PairIssue> = rows
        .iter()
        .enumerate()
        .filter_map(|(row, (label, start, stop))| {
            let kind = match (finite(*start), finite(*stop)) {
                (Some(_), None) => PairKind::NoStop,
                (None, Some(_)) => PairKind::NoStart,
                (Some(a), Some(b)) if b < a => PairKind::Reversed,
                (Some(a), Some(b)) if b == a => PairKind::Zero,
                _ => return None,
            };
            Some(PairIssue {
                row,
                label: label.clone(),
                kind,
            })
        })
        .collect();
    let count = |kind| issues.iter().filter(|i| i.kind == kind).count();
    PairCheck {
        n_rows: rows.len(),
        n_no_start: count(PairKind::NoStart),
        n_no_stop: count(PairKind::NoStop),
        n_reversed: count(PairKind::Reversed),
        n_zero: count(PairKind::Zero),
        verdict: if issues.is_empty() {
            Verdict::Pass
        } else {
            Verdict::Warn
        },
        issues,
    }
}

/// `Math.max` as JavaScript has it: NaN if either is NaN.
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

/// Ascending by `key`, NaN last (CaBaNA's comparator is undefined for NaN, and
/// an inconsistent one can panic a Rust sort). `-0.0` and `0.0` tie.
fn by_time(a: f64, b: f64) -> Ordering {
    a.partial_cmp(&b)
        .unwrap_or_else(|| a.is_nan().cmp(&b.is_nan()))
}

/// The labels in order of first appearance, each with its epochs' indices.
fn by_label(epochs: &[Epoch]) -> Vec<(&str, Vec<usize>)> {
    let mut groups: Vec<(&str, Vec<usize>)> = Vec::new();
    for (i, e) in epochs.iter().enumerate() {
        match groups.iter_mut().find(|(l, _)| *l == e.label) {
            Some((_, idx)) => idx.push(i),
            None => groups.push((&e.label, vec![i])),
        }
    }
    groups
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct MergedBouts {
    /// Ordered by start; ties keep the order of the labels' first appearance.
    pub epochs: Vec<Epoch>,
    /// How many bouts were absorbed into an earlier one.
    pub merged: usize,
}

/// `merge_gap_s`: bouts of the same label that overlap or are less than
/// `gap_s` apart become one bout.
pub fn merge_bouts(epochs: &[Epoch], gap_s: f64) -> MergedBouts {
    let mut out: Vec<Epoch> = Vec::new();
    let mut merged = 0;
    for (label, mut own) in by_label(epochs) {
        own.sort_by(|&a, &b| by_time(epochs[a].start_s, epochs[b].start_s));
        let mut current: Option<Epoch> = None;
        for &i in &own {
            let e = &epochs[i];
            match current.as_mut() {
                Some(cur) if e.start_s - cur.stop_s < gap_s => {
                    cur.stop_s = js_max(cur.stop_s, e.stop_s);
                    merged += 1;
                }
                _ => {
                    out.extend(current.take());
                    current = Some(Epoch {
                        label: label.to_string(),
                        start_s: e.start_s,
                        stop_s: e.stop_s,
                    });
                }
            }
        }
        out.extend(current);
    }
    out.sort_by(|a, b| by_time(a.start_s, b.start_s));
    MergedBouts {
        epochs: out,
        merged,
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct KeptBouts {
    /// In the order given.
    pub epochs: Vec<Epoch>,
    pub removed: usize,
}

/// `min_duration_s`: drops bouts shorter than `min_s`.
pub fn drop_short_bouts(epochs: &[Epoch], min_s: f64) -> KeptBouts {
    let kept: Vec<Epoch> = epochs
        .iter()
        .filter(|e| e.stop_s - e.start_s >= min_s)
        .cloned()
        .collect();
    KeptBouts {
        removed: epochs.len() - kept.len(),
        epochs: kept,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn epoch(label: &str, start_s: f64, stop_s: f64) -> Epoch {
        Epoch {
            label: label.into(),
            start_s,
            stop_s,
        }
    }

    #[test]
    fn pairs_are_found_by_kind() {
        let row = |l: &str, a, b| (l.to_string(), a, b);
        let c = pair_check(&[
            row("a", Some(1.0), Some(2.0)),
            row("a", None, None),
            row("b", Some(2.0), Some(1.0)),
            row("b", Some(3.0), Some(3.0)),
            row("c", None, Some(4.0)),
            row("c", Some(5.0), Some(f64::NAN)),
        ]);
        let kinds: Vec<_> = c.issues.iter().map(|i| (i.row, i.kind)).collect();
        assert_eq!(
            kinds,
            [
                (2, PairKind::Reversed),
                (3, PairKind::Zero),
                (4, PairKind::NoStart),
                (5, PairKind::NoStop)
            ]
        );
        assert_eq!((c.n_rows, c.verdict), (6, Verdict::Warn));
    }

    #[test]
    fn merging_joins_close_bouts_and_orders_by_start() {
        let e = [
            epoch("a", 10.0, 12.0),
            epoch("b", 0.0, 1.0),
            epoch("a", 12.3, 13.0),
            epoch("a", 20.0, 21.0),
        ];
        let m = merge_bouts(&e, 0.5);
        assert_eq!(m.merged, 1);
        assert_eq!(
            m.epochs,
            [
                epoch("b", 0.0, 1.0),
                epoch("a", 10.0, 13.0),
                epoch("a", 20.0, 21.0)
            ]
        );
        let k = drop_short_bouts(&e, 1.5);
        assert_eq!((k.removed, k.epochs.len()), (3, 1));
    }

    #[test]
    fn nan_times_do_not_panic() {
        let e = [
            epoch("a", f64::NAN, 1.0),
            epoch("a", 0.0, f64::NAN),
            epoch("a", 1.0, 2.0),
        ];
        let _ = merge_bouts(&e, 0.5);
    }
}

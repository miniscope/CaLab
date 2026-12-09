//! Checks of annotated behavior: epochs with a label, a start and a stop.
//!
//! Ported from CaBaNA's GUI (`lib/behavior.ts`: `pairIssues`, `pairCheck`,
//! `mergeBouts`, `dropShortBouts`, `annotationQc`), with its limits. The input
//! is already parsed: text parsing stays in `@calab/io`. Reports hold counts,
//! indices and flags, not the GUI's sentences. `tests/fixtures/qc_behavior.json`
//! holds CaBaNA's outputs; `tests/qc_behavior.rs` checks this module against them.

use std::cmp::Ordering;

use serde::{Deserialize, Serialize};

use super::Verdict;
use crate::preprocess::PreprocessError;

/// An annotation file may have this percent of epochs with an error.
pub const MAX_ERROR_PCT: f64 = 5.0;
/// Bouts shorter than this many seconds are flagged.
pub const MIN_BOUT_S: f64 = 0.25;
/// Bouts of one label closer than this many seconds are flagged as one bout split in two.
pub const MERGE_GAP_S: f64 = 0.5;
/// An epoch may start this far before 0 or stop this far after the session
/// (s) without being outside it.
pub const RANGE_SLACK_S: f64 = 0.1;
/// A label with fewer epochs than this is flagged.
pub const MIN_EPOCHS_PER_LABEL: usize = 5;

/// The limits of [`annotation_qc`]; the default is CaBaNA's.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AnnotationLimits {
    /// Fail when more than this percent of epochs have an error.
    pub max_error_pct: f64,
    pub min_bout_s: f64,
    pub merge_gap_s: f64,
}

impl Default for AnnotationLimits {
    fn default() -> Self {
        Self {
            max_error_pct: MAX_ERROR_PCT,
            min_bout_s: MIN_BOUT_S,
            merge_gap_s: MERGE_GAP_S,
        }
    }
}

impl AnnotationLimits {
    /// Limits from JSON, a field left out keeping its default (`{}` for all).
    pub fn from_json(json: &str) -> Result<Self, PreprocessError> {
        serde_json::from_str(json).map_err(|e| PreprocessError::BadParam(format!("limits: {e}")))
    }
}

/// One annotated epoch, times in seconds on the session clock. A blank time in
/// the file is read as 0 before it gets here, as CaBaNA does.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Epoch {
    pub label: String,
    pub start_s: f64,
    pub stop_s: f64,
}

/// Epochs from the columns of a table; errors when their lengths differ.
pub fn epochs_from_columns(
    labels: &[String],
    starts_s: &[f64],
    stops_s: &[f64],
) -> Result<Vec<Epoch>, PreprocessError> {
    if starts_s.len() != labels.len() || stops_s.len() != labels.len() {
        return Err(PreprocessError::LengthMismatch("labels, starts and stops"));
    }
    Ok(labels
        .iter()
        .zip(starts_s.iter().zip(stops_s))
        .map(|(label, (&start_s, &stop_s))| Epoch {
            label: label.clone(),
            start_s,
            stop_s,
        })
        .collect())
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

/// A row of an annotation file as written: label, start, stop (`None` for a blank).
pub type PairRow = (String, Option<f64>, Option<f64>);

/// Rows `(label, start, stop)` where the stop is not after the start or one of
/// the two is missing. `None` (or a non-finite value) is a blank cell: the
/// epochs of the same file read it as 0, which is why it is detected here.
pub fn pair_check(rows: &[PairRow]) -> PairCheck {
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

/// The rows of [`pair_check`] from table columns where a blank time is NaN.
pub fn pair_rows(
    labels: &[String],
    starts_s: &[f64],
    stops_s: &[f64],
) -> Result<Vec<PairRow>, PreprocessError> {
    let blank_is_none = |v: f64| (!v.is_nan()).then_some(v);
    Ok(epochs_from_columns(labels, starts_s, stops_s)?
        .into_iter()
        .map(|e| (e.label, blank_is_none(e.start_s), blank_is_none(e.stop_s)))
        .collect())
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

/// An error in an epoch as written. Errors count toward `max_error_pct`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EpochFlag {
    /// The stop is not after the start (or a time is missing).
    StopNotAfterStart,
    /// Starts more than [`RANGE_SLACK_S`] before 0 or stops more than that after the session.
    OutsideSession,
}

/// What the checks found for one epoch, in the order the epochs were given.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct EpochQc {
    pub flags: Vec<EpochFlag>,
    /// Advice, not an error: shorter than `min_bout_s` (only when the stop is after the start).
    pub short: bool,
    /// The next bout of the same label starts closer than `merge_gap_s`: the
    /// time (s) from the furthest stop so far to that start, negative when
    /// they overlap.
    pub gap_to_next_s: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct CountCheck {
    pub count: usize,
    pub verdict: Verdict,
}

impl CountCheck {
    /// Warn on any.
    fn warn_on_any(count: usize) -> Self {
        Self {
            count,
            verdict: if count == 0 {
                Verdict::Pass
            } else {
                Verdict::Warn
            },
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct AnnotationQc {
    pub limits: AnnotationLimits,
    pub n_epochs: usize,
    pub duration_s: f64,
    pub epochs: Vec<EpochQc>,
    /// Epochs with any flag; fails above `limits.max_error_pct`.
    pub total: CountCheck,
    pub flagged_pct: f64,
    /// Epochs flagged `StopNotAfterStart` (warn on any).
    pub times: CountCheck,
    /// Epochs flagged `OutsideSession` (warn on any).
    pub range: CountCheck,
    /// Pairs of bouts of one label closer than `merge_gap_s` (warn on any).
    pub close: CountCheck,
    /// Bouts under `min_bout_s` (warn on any).
    pub short: CountCheck,
    /// Labels with fewer than [`MIN_EPOCHS_PER_LABEL`] epochs, in order of
    /// first appearance (warn on any).
    pub few_labels: Vec<String>,
    pub few_verdict: Verdict,
}

/// Flags problem epochs and counts them. `duration_s` is the session length.
pub fn annotation_qc(epochs: &[Epoch], duration_s: f64, limits: &AnnotationLimits) -> AnnotationQc {
    let mut qc: Vec<EpochQc> = epochs
        .iter()
        .map(|e| {
            let mut q = EpochQc::default();
            // not "stop <= start": a missing (NaN) time is flagged too
            if e.stop_s.partial_cmp(&e.start_s) != Some(Ordering::Greater) {
                q.flags.push(EpochFlag::StopNotAfterStart);
            } else if e.stop_s - e.start_s < limits.min_bout_s {
                q.short = true;
            }
            if e.start_s < -RANGE_SLACK_S || e.stop_s > duration_s + RANGE_SLACK_S {
                q.flags.push(EpochFlag::OutsideSession);
            }
            q
        })
        .collect();

    let groups = by_label(epochs);
    let mut close = 0;
    for (_, own) in &groups {
        let mut own = own.clone();
        own.sort_by(|&a, &b| by_time(epochs[a].start_s, epochs[b].start_s));
        let mut reach = f64::NEG_INFINITY;
        for (k, &i) in own.iter().enumerate() {
            let gap = epochs[i].start_s - reach;
            if k > 0 && gap < limits.merge_gap_s {
                qc[own[k - 1]].gap_to_next_s = Some(gap);
                close += 1;
            }
            reach = js_max(reach, epochs[i].stop_s);
        }
    }

    let n = epochs.len();
    let flagged = |f: EpochFlag| qc.iter().filter(|q| q.flags.contains(&f)).count();
    let bad = qc.iter().filter(|q| !q.flags.is_empty()).count();
    let flagged_pct = 100.0 * bad as f64 / n.max(1) as f64;
    let few_labels: Vec<String> = groups
        .iter()
        .filter(|(_, own)| own.len() < MIN_EPOCHS_PER_LABEL)
        .map(|(l, _)| l.to_string())
        .collect();
    AnnotationQc {
        limits: *limits,
        n_epochs: n,
        duration_s,
        total: CountCheck {
            count: bad,
            verdict: if flagged_pct > limits.max_error_pct {
                Verdict::Fail
            } else {
                Verdict::Pass
            },
        },
        flagged_pct,
        times: CountCheck::warn_on_any(flagged(EpochFlag::StopNotAfterStart)),
        range: CountCheck::warn_on_any(flagged(EpochFlag::OutsideSession)),
        close: CountCheck::warn_on_any(close),
        short: CountCheck::warn_on_any(qc.iter().filter(|q| q.short).count()),
        few_verdict: if few_labels.is_empty() {
            Verdict::Pass
        } else {
            Verdict::Warn
        },
        few_labels,
        epochs: qc,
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
    fn flags_count_toward_the_error_limit() {
        let mut e: Vec<Epoch> = (0..20)
            .map(|k| epoch("a", 3.0 * k as f64, 3.0 * k as f64 + 1.0))
            .collect();
        let q = annotation_qc(&e, 100.0, &AnnotationLimits::default());
        assert_eq!(
            (q.total.verdict, q.few_verdict),
            (Verdict::Pass, Verdict::Pass)
        );
        // 1 of 20 is 5%: at the limit, not over it
        e[3].stop_s = 0.0;
        let q = annotation_qc(&e, 100.0, &AnnotationLimits::default());
        assert_eq!((q.total.count, q.total.verdict), (1, Verdict::Pass));
        e[4].start_s = 200.0;
        e[4].stop_s = 201.0;
        let q = annotation_qc(&e, 100.0, &AnnotationLimits::default());
        assert_eq!((q.total.count, q.total.verdict), (2, Verdict::Fail));
        assert_eq!(q.epochs[4].flags, [EpochFlag::OutsideSession]);
    }

    #[test]
    fn close_bouts_report_the_gap_and_overlaps_are_negative() {
        let e = [
            epoch("a", 0.0, 2.0),
            epoch("a", 2.2, 3.0),
            epoch("a", 2.5, 4.0),
        ];
        let q = annotation_qc(&e, 10.0, &AnnotationLimits::default());
        assert_eq!(q.close.count, 2);
        assert!((q.epochs[0].gap_to_next_s.unwrap() - 0.2).abs() < 1e-12);
        // measured from the furthest stop so far (3.0), so 2.5 starts 0.5 before it
        assert!((q.epochs[1].gap_to_next_s.unwrap() + 0.5).abs() < 1e-12);
        assert_eq!(q.epochs[2].gap_to_next_s, None);
        assert_eq!(q.few_labels, ["a"]);
    }

    #[test]
    fn nan_times_do_not_panic() {
        let e = [
            epoch("a", f64::NAN, 1.0),
            epoch("a", 0.0, f64::NAN),
            epoch("a", 1.0, 2.0),
        ];
        let _ = merge_bouts(&e, 0.5);
        let q = annotation_qc(&e, 10.0, &AnnotationLimits::default());
        assert_eq!(q.times.count, 2);
    }
}

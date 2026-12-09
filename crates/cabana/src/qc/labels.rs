//! Checks across loaded label files: time markers outside the recording, and
//! the label registry (the same label in two files, frame-label pairs whose
//! columns disagree).
//!
//! Ported from CaBaNA's GUI (`lib/markers.ts` `outsideRecording`,
//! `lib/labels.ts` `buildRegistry`). The registry returns what blocks a label
//! as data; the GUI writes the sentence.

use serde::{Deserialize, Serialize};

use super::frame_labels::Agreement;
use crate::preprocess::PreprocessError;

/// The indices of the time markers (s) before `start_s` or after `stop_s`
/// (the neural time span). There is no slack, unlike epochs. CaBaNA keeps
/// such markers and draws them nowhere; it gives no verdict.
pub fn markers_outside(times_s: &[f64], start_s: f64, stop_s: f64) -> Vec<usize> {
    (0..times_s.len())
        .filter(|&i| times_s[i] < start_s || times_s[i] > stop_s)
        .collect()
}

/// Where a label came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LabelSource {
    Epochs,
    FrameBinary,
    FrameCategorical,
    Markers,
}

impl LabelSource {
    fn is_frame(self) -> bool {
        matches!(self, Self::FrameBinary | Self::FrameCategorical)
    }
}

/// The labels one file contributes.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct LabelInput {
    pub source: LabelSource,
    pub file: String,
    pub slot: String,
    pub labels: Vec<LabelCount>,
}

/// A label and its bouts, labeled frames or markers.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct LabelCount {
    pub name: String,
    pub count: usize,
}

/// Another file that has the same label.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DuplicateIn {
    pub file: String,
    pub source: LabelSource,
}

/// A binary column and a category that disagree on a label.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Disagreement {
    pub conflicts: usize,
    pub first_frames: Vec<i64>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LabelEntry {
    /// Trimmed; case-sensitive.
    pub name: String,
    pub source: LabelSource,
    pub file: String,
    pub slot: String,
    pub count: usize,
    pub duplicate_in: Vec<DuplicateIn>,
    pub disagreements: Vec<Disagreement>,
    /// A duplicate or a disagreement blocks the label in analyses.
    pub blocked: bool,
}

/// One entry per label of every input. A name in two different sources or
/// files is a duplicate in both entries; the exception is a frame-label binary
/// column with a categorical value (different sources, both from frame-label
/// files), which [`super::frame_labels::agreement`] checks instead. An
/// agreement with conflicts blocks the frame-label entries of its label.
/// Names are trimmed with Rust's `trim`; JavaScript's also strips a BOM.
pub fn label_registry(inputs: &[LabelInput], agreements: &[Agreement]) -> Vec<LabelEntry> {
    let mut entries: Vec<LabelEntry> = inputs
        .iter()
        .flat_map(|i| {
            i.labels.iter().map(|l| LabelEntry {
                name: l.name.trim().to_string(),
                source: i.source,
                file: i.file.clone(),
                slot: i.slot.clone(),
                count: l.count,
                duplicate_in: Vec::new(),
                disagreements: Vec::new(),
                blocked: false,
            })
        })
        .collect();
    for a in 0..entries.len() {
        let mut found: Vec<DuplicateIn> = Vec::new();
        for (b, other) in entries.iter().enumerate() {
            let me = &entries[a];
            let same_file_source = me.source == other.source && me.file == other.file;
            let frame_pair =
                me.source != other.source && me.source.is_frame() && other.source.is_frame();
            if a == b || me.name != other.name || same_file_source || frame_pair {
                continue;
            }
            let d = DuplicateIn {
                file: other.file.clone(),
                source: other.source,
            };
            if !found.contains(&d) {
                found.push(d);
            }
        }
        entries[a].blocked = !found.is_empty();
        entries[a].duplicate_in = found;
    }
    for g in agreements.iter().filter(|g| g.blocked()) {
        for e in entries
            .iter_mut()
            .filter(|e| e.name == g.label && e.source.is_frame())
        {
            let d = Disagreement {
                conflicts: g.conflicts,
                first_frames: g.first_frames.clone(),
            };
            if !e.disagreements.contains(&d) {
                e.disagreements.push(d);
            }
            e.blocked = true;
        }
    }
    entries
}

/// [`label_registry`] from JSON: `inputs` is a list of `{source, file, slot,
/// labels: [{name, count}]}` and `agreements` the output of
/// [`super::frame_labels::agreement`].
pub fn label_registry_from_json(
    inputs_json: &str,
    agreements_json: &str,
) -> Result<Vec<LabelEntry>, PreprocessError> {
    let bad = |what: &str, e: serde_json::Error| PreprocessError::BadParam(format!("{what}: {e}"));
    let inputs: Vec<LabelInput> =
        serde_json::from_str(inputs_json).map_err(|e| bad("label inputs", e))?;
    let agreements: Vec<Agreement> =
        serde_json::from_str(agreements_json).map_err(|e| bad("agreements", e))?;
    Ok(label_registry(&inputs, &agreements))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(source: LabelSource, file: &str, names: &[&str]) -> LabelInput {
        LabelInput {
            source,
            file: file.into(),
            slot: "slot".into(),
            labels: names
                .iter()
                .map(|n| LabelCount {
                    name: n.to_string(),
                    count: 1,
                })
                .collect(),
        }
    }

    #[test]
    fn markers_on_the_edge_are_inside() {
        assert_eq!(
            markers_outside(&[-0.5, 0.0, 5.0, 10.0, 10.2], 0.0, 10.0),
            [0, 4]
        );
    }

    #[test]
    fn a_label_in_two_files_is_blocked_in_both_and_trimmed() {
        let r = label_registry(
            &[
                input(LabelSource::Epochs, "zones.csv", &["center"]),
                input(LabelSource::Epochs, "behavior.csv", &["center ", "rear"]),
                input(LabelSource::Markers, "markers.csv", &["tone"]),
            ],
            &[],
        );
        let blocked: Vec<bool> = r.iter().map(|e| e.blocked).collect();
        assert_eq!(blocked, [true, true, false, false]);
        assert_eq!(r[0].duplicate_in[0].file, "behavior.csv");
    }

    #[test]
    fn a_frame_pair_is_checked_by_agreement_not_as_a_duplicate() {
        let inputs = [
            input(LabelSource::FrameBinary, "f.csv", &["groom"]),
            input(LabelSource::FrameCategorical, "f.csv", &["groom"]),
        ];
        assert!(label_registry(&inputs, &[]).iter().all(|e| !e.blocked));
        let conflict = Agreement {
            label: "groom".into(),
            conflicts: 2,
            first_frames: vec![3, 7],
            one_source_only: 0,
        };
        let r = label_registry(&inputs, &[conflict]);
        assert!(r.iter().all(|e| e.blocked && e.disagreements.len() == 1));
    }
}

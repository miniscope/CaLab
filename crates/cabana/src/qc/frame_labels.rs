//! Checks of frame-label files (one value per camera frame): how the rows
//! join to the camera frames, and where a binary column and a categorical
//! column say different things.
//!
//! Ported from CaBaNA's GUI (`lib/frame-labels.ts`: `joinByFrame`, `agreement`).
//! CaBaNA gives these no pass/warn/fail: a label with conflicts is blocked
//! ([`Agreement::blocked`]), unscored frames are only reported. The input is
//! already parsed (frame numbers, 0/1/blank columns, text/blank columns).

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::preprocess::PreprocessError;

/// How a frame-label file's rows meet the camera's frames (matched by frame number).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct JoinCounts {
    /// Camera frames with no row in the file: they are unscored.
    pub unscored: usize,
    /// Rows whose frame number is not a camera frame.
    pub not_in_camera: usize,
}

/// Counts the unscored camera frames and the rows outside the camera.
pub fn join_counts(label_frames: &[i64], camera_frames: &[i64]) -> JoinCounts {
    let rows: HashSet<i64> = label_frames.iter().copied().collect();
    let camera: HashSet<i64> = camera_frames.iter().copied().collect();
    JoinCounts {
        unscored: camera_frames.iter().filter(|f| !rows.contains(f)).count(),
        // counted per row, so a repeated frame number counts each time
        not_in_camera: label_frames.iter().filter(|f| !camera.contains(f)).count(),
    }
}

/// Up to this many conflicting frame numbers are kept.
pub const MAX_FIRST_FRAMES: usize = 5;

/// A binary column against the categorical column(s) that have its name as a value.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Agreement {
    pub label: String,
    /// Frames where both sides are defined and `binary == 1` differs from `category == label`.
    pub conflicts: usize,
    /// The first conflicting frame numbers, at most [`MAX_FIRST_FRAMES`].
    pub first_frames: Vec<i64>,
    /// Frames defined by only one of the two sources: not conflicts.
    pub one_source_only: usize,
}

impl Agreement {
    /// A label with conflicts cannot be used in an analysis.
    pub fn blocked(&self) -> bool {
        self.conflicts > 0
    }
}

/// For each binary column whose name is a value of some categorical column,
/// checks that the binary is 1 exactly when the category equals the name.
/// A frame is defined on the category side when any of those columns has a
/// value there. Every column has one entry per frame; errors otherwise.
/// Results follow the order of `binary`.
pub fn agreement(
    frames: &[i64],
    binary: &[(String, Vec<Option<bool>>)],
    categorical: &[Vec<Option<String>>],
) -> Result<Vec<Agreement>, PreprocessError> {
    const WHAT: &str = "frame numbers and label columns";
    let n = frames.len();
    if binary.iter().any(|(_, v)| v.len() != n) || categorical.iter().any(|c| c.len() != n) {
        return Err(PreprocessError::LengthMismatch(WHAT));
    }
    let mut out = Vec::new();
    for (label, bin) in binary {
        let owners: Vec<&Vec<Option<String>>> = categorical
            .iter()
            .filter(|c| c.iter().flatten().any(|v| v == label))
            .collect();
        if owners.is_empty() {
            continue;
        }
        let mut result = Agreement {
            label: label.clone(),
            conflicts: 0,
            first_frames: Vec::new(),
            one_source_only: 0,
        };
        for (i, &frame) in frames.iter().enumerate() {
            let defined: Vec<&String> = owners.iter().filter_map(|c| c[i].as_ref()).collect();
            let Some(b) = bin[i] else {
                if !defined.is_empty() {
                    result.one_source_only += 1;
                }
                continue;
            };
            if defined.is_empty() {
                result.one_source_only += 1;
            } else if defined.iter().any(|v| b != (*v == label)) {
                result.conflicts += 1;
                if result.first_frames.len() < MAX_FIRST_FRAMES {
                    result.first_frames.push(frame);
                }
            }
        }
        out.push(result);
    }
    Ok(out)
}

/// [`agreement`] from JSON: `binary` is `[["name", [1, 0, null, ...]], ...]`
/// and `categorical` is `[["a", null, ...], ...]` (one array per column).
pub fn agreement_from_json(
    frames: &[i64],
    binary_json: &str,
    categorical_json: &str,
) -> Result<Vec<Agreement>, PreprocessError> {
    let bad = |what: &str, e: serde_json::Error| PreprocessError::BadParam(format!("{what}: {e}"));
    let binary: Vec<(String, Vec<Option<u8>>)> =
        serde_json::from_str(binary_json).map_err(|e| bad("binary columns", e))?;
    let categorical: Vec<Vec<Option<String>>> =
        serde_json::from_str(categorical_json).map_err(|e| bad("categorical columns", e))?;
    let binary = binary
        .into_iter()
        .map(|(name, values)| {
            let values = values
                .into_iter()
                .map(|v| match v {
                    None => Ok(None),
                    Some(0) => Ok(Some(false)),
                    Some(1) => Ok(Some(true)),
                    Some(_) => Err(PreprocessError::BadParam(format!(
                        "binary column {name}: values must be 0, 1 or null"
                    ))),
                })
                .collect::<Result<Vec<_>, _>>()?;
            Ok((name, values))
        })
        .collect::<Result<Vec<_>, PreprocessError>>()?;
    agreement(frames, &binary, &categorical)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(v: &[&str]) -> Vec<Option<String>> {
        v.iter()
            .map(|s| (!s.is_empty()).then(|| s.to_string()))
            .collect()
    }

    #[test]
    fn join_counts_unscored_frames_and_extra_rows() {
        let j = join_counts(&[2, 3, 4, 50, 50], &[0, 1, 2, 3, 4]);
        assert_eq!((j.unscored, j.not_in_camera), (2, 2));
    }

    #[test]
    fn agreement_separates_conflicts_from_missing_sides() {
        let frames: Vec<i64> = (0..6).collect();
        let groom = vec![
            Some(true),
            Some(true),
            Some(false),
            None,
            Some(false),
            Some(true),
        ];
        let cat = text(&["groom", "other", "other", "groom", "", ""]);
        let a = agreement(&frames, &[("groom".into(), groom)], &[cat]).unwrap();
        // frame 1 conflicts; frames 3, 4 and 5 have one side only
        assert_eq!(
            a,
            [Agreement {
                label: "groom".into(),
                conflicts: 1,
                first_frames: vec![1],
                one_source_only: 3
            }]
        );
        assert!(a[0].blocked());
    }

    #[test]
    fn a_binary_column_nobody_names_is_left_out_and_lengths_must_match() {
        let frames = [0, 1];
        let b = vec![("rear".to_string(), vec![Some(true), None])];
        assert!(agreement(&frames, &b, &[text(&["x", "y"])])
            .unwrap()
            .is_empty());
        assert!(agreement(&frames, &b, &[text(&["x"])]).is_err());
    }
}

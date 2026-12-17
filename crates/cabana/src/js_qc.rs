//! The WASM surface of the quality checks of the recordings' timing and of
//! annotated behavior: each call returns its report as JSON. The logic is in
//! [`crate::qc::timing`], [`crate::qc::behavior`], [`crate::qc::frame_labels`]
//! and [`crate::qc::labels`]; nothing is computed here.

use serde::Serialize;
use wasm_bindgen::prelude::*;

use crate::js_util::js_err;
use crate::params::CabanaParams;
use crate::preprocess::bouts::clean_bouts;
use crate::qc::behavior::{
    annotation_qc, drop_short_bouts, epochs_from_columns, merge_bouts, pair_check, pair_rows,
    AnnotationLimits,
};
use crate::qc::frame_labels::{agreement_from_json, join_counts};
use crate::qc::labels::{label_registry_from_json, markers_outside};
use crate::qc::timing::{camera_coverage, clock_progress, frame_counts, timing_report};

fn to_json(func: &str, v: &impl Serialize) -> Result<String, JsError> {
    serde_json::to_string(v).map_err(|e| js_err(func, e))
}

/// Frame numbers as the core's whole numbers.
fn frame_numbers(frames: &[i32]) -> Vec<i64> {
    frames.iter().map(|&f| i64::from(f)).collect()
}

/// Dropped frames and jitter of frame times `t` (s), as JSON.
#[wasm_bindgen(js_name = timingReport)]
pub fn timing_report_js(t: &[f64]) -> Result<String, JsError> {
    const F: &str = "timingReport";
    let r = timing_report(t).map_err(|e| js_err(F, e))?;
    to_json(F, &r)
}

/// Each neural file's frame count against the timestamp rows, as JSON.
#[wasm_bindgen(js_name = frameCounts)]
pub fn frame_counts_js(n_timestamps: u32, counts: &[u32]) -> Result<String, JsError> {
    let counts: Vec<usize> = counts.iter().map(|&c| c as usize).collect();
    to_json("frameCounts", &frame_counts(n_timestamps as usize, &counts))
}

/// How much of the neural recording the camera covers, both times on the
/// neural clock, as JSON.
#[wasm_bindgen(js_name = cameraCoverage)]
pub fn camera_coverage_js(neural_t: &[f64], camera_t: &[f64]) -> Result<String, JsError> {
    const F: &str = "cameraCoverage";
    let c = camera_coverage(neural_t, camera_t).map_err(|e| js_err(F, e))?;
    to_json(F, &c)
}

/// Both clocks on one time axis, as JSON (`null` for the other clock's frames).
#[wasm_bindgen(js_name = clockProgress)]
pub fn clock_progress_js(a: &[f64], b: &[f64]) -> Result<String, JsError> {
    to_json("clockProgress", &clock_progress(a, b))
}

/// Rows whose start and stop do not make a pair, as JSON. A blank time is NaN.
#[wasm_bindgen(js_name = pairCheck)]
pub fn pair_check_js(
    labels: Vec<String>,
    starts_s: &[f64],
    stops_s: &[f64],
) -> Result<String, JsError> {
    const F: &str = "pairCheck";
    let rows = pair_rows(&labels, starts_s, stops_s).map_err(|e| js_err(F, e))?;
    to_json(F, &pair_check(&rows))
}

/// Flags and counts of annotated epochs (a blank time read as 0) in a session
/// of `duration_s`, as JSON. `limits_json` holds any of `max_error_pct`,
/// `min_bout_s` and `merge_gap_s` (`{}` for CaBaNA's defaults).
#[wasm_bindgen(js_name = annotationQc)]
pub fn annotation_qc_js(
    labels: Vec<String>,
    starts_s: &[f64],
    stops_s: &[f64],
    duration_s: f64,
    limits_json: &str,
) -> Result<String, JsError> {
    const F: &str = "annotationQc";
    let epochs = epochs_from_columns(&labels, starts_s, stops_s).map_err(|e| js_err(F, e))?;
    let limits = AnnotationLimits::from_json(limits_json).map_err(|e| js_err(F, e))?;
    to_json(F, &annotation_qc(&epochs, duration_s, &limits))
}

/// Bouts of one label closer than `gap_s` merged, as JSON.
#[wasm_bindgen(js_name = mergeBouts)]
pub fn merge_bouts_js(
    labels: Vec<String>,
    starts_s: &[f64],
    stops_s: &[f64],
    gap_s: f64,
) -> Result<String, JsError> {
    const F: &str = "mergeBouts";
    let epochs = epochs_from_columns(&labels, starts_s, stops_s).map_err(|e| js_err(F, e))?;
    to_json(F, &merge_bouts(&epochs, gap_s))
}

/// Bouts shorter than `min_s` dropped, as JSON.
#[wasm_bindgen(js_name = dropShortBouts)]
pub fn drop_short_bouts_js(
    labels: Vec<String>,
    starts_s: &[f64],
    stops_s: &[f64],
    min_s: f64,
) -> Result<String, JsError> {
    const F: &str = "dropShortBouts";
    let epochs = epochs_from_columns(&labels, starts_s, stops_s).map_err(|e| js_err(F, e))?;
    to_json(F, &drop_short_bouts(&epochs, min_s))
}

/// Camera frames with no row in a frame-label file, and rows that are no
/// camera frame, as JSON.
#[wasm_bindgen(js_name = joinCounts)]
pub fn join_counts_js(label_frames: &[i32], camera_frames: &[i32]) -> Result<String, JsError> {
    let c = join_counts(&frame_numbers(label_frames), &frame_numbers(camera_frames));
    to_json("joinCounts", &c)
}

/// Where binary and categorical frame-label columns disagree, as JSON.
/// `binary_json` is `[["name", [1, 0, null, ...]], ...]`, `categorical_json`
/// `[["a", null, ...], ...]`; one entry per frame in every column.
#[wasm_bindgen(js_name = frameAgreement)]
pub fn frame_agreement_js(
    frames: &[i32],
    binary_json: &str,
    categorical_json: &str,
) -> Result<String, JsError> {
    const F: &str = "frameAgreement";
    let a = agreement_from_json(&frame_numbers(frames), binary_json, categorical_json)
        .map_err(|e| js_err(F, e))?;
    to_json(F, &a)
}

/// The indices of time markers (s) outside `[start_s, stop_s]`, as JSON.
#[wasm_bindgen(js_name = markersOutside)]
pub fn markers_outside_js(times_s: &[f64], start_s: f64, stop_s: f64) -> Result<String, JsError> {
    to_json("markersOutside", &markers_outside(times_s, start_s, stop_s))
}

/// The label registry of every loaded file and what blocks a label, as JSON;
/// see [`label_registry_from_json`] for the two JSON inputs.
#[wasm_bindgen(js_name = labelRegistry)]
pub fn label_registry_js(inputs_json: &str, agreements_json: &str) -> Result<String, JsError> {
    const F: &str = "labelRegistry";
    let r = label_registry_from_json(inputs_json, agreements_json).map_err(|e| js_err(F, e))?;
    to_json(F, &r)
}

/// Bouts cleaned as `preprocess.bouts` of `paramsJson` asks (merge, then
/// remove short ones), as JSON (`epochs`, `merged`, `removed`).
#[wasm_bindgen(js_name = cleanBouts)]
pub fn clean_bouts_js(
    labels: Vec<String>,
    starts_s: &[f64],
    stops_s: &[f64],
    params_json: &str,
) -> Result<String, JsError> {
    const F: &str = "cleanBouts";
    let p: CabanaParams = serde_json::from_str(params_json).map_err(|e| js_err(F, e))?;
    let epochs = epochs_from_columns(&labels, starts_s, stops_s).map_err(|e| js_err(F, e))?;
    let c = clean_bouts(&epochs, &p.preprocess.bouts).map_err(|e| js_err(F, e))?;
    to_json(F, &c)
}

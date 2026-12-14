//! The WASM surface of the timing checks: each call returns its report as
//! JSON. The logic is [`crate::qc::timing`]; nothing is computed here.

use serde::Serialize;
use wasm_bindgen::prelude::*;

use crate::js_util::js_err;
use crate::qc::timing::{camera_coverage, clock_progress, frame_counts, timing_report};

fn to_json(func: &str, v: &impl Serialize) -> Result<String, JsError> {
    serde_json::to_string(v).map_err(|e| js_err(func, e))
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

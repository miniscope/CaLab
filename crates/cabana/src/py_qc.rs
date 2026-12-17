//! The Python surface of the position, timing and behavior checks: the calls of
//! `js_qc.rs` over numpy arrays, each returning its report as JSON. Nothing is
//! computed here: the logic is [`crate::qc`] (position), [`crate::qc::timing`], [`crate::qc::behavior`],
//! [`crate::qc::frame_labels`] and [`crate::qc::labels`].
//! [`crate::py_api::register`] adds these to `calab._native._cabana`.

use numpy::PyReadonlyArray1;
use pyo3::prelude::*;
use serde::Serialize;

use crate::params::CabanaParams;
use crate::preprocess::bouts::clean_bouts;
use crate::preprocess::PositionUnits;
use crate::py_api::{json_err, slice, value_err};
use crate::qc::behavior::{
    annotation_qc, drop_short_bouts, epochs_from_columns, merge_bouts, pair_check, pair_rows,
    AnnotationLimits,
};
use crate::qc::frame_labels::{agreement_from_json, join_counts};
use crate::qc::labels::{label_registry_from_json, markers_outside};
use crate::qc::position_qc;
use crate::qc::timing::{camera_coverage, clock_progress, frame_counts, timing_report};

fn to_json(func: &str, v: &impl Serialize) -> PyResult<String> {
    serde_json::to_string(v).map_err(|e| json_err(func, e))
}

/// The position checks of one series on the camera's clock, as JSON (`report`,
/// `events`, `flags`). `params_json` is a (partial) params object: `preprocess`
/// supplies the scale and the longest bridged gap, `qc` the thresholds. A lost
/// sample is `NaN` in `x` or `y`.
#[pyfunction]
#[pyo3(name = "position_qc")]
fn position_qc_py(
    camera_t: PyReadonlyArray1<'_, f64>,
    x: PyReadonlyArray1<'_, f64>,
    y: PyReadonlyArray1<'_, f64>,
    units: &str,
    params_json: &str,
) -> PyResult<String> {
    const F: &str = "position_qc";
    let p: CabanaParams = serde_json::from_str(params_json).map_err(|e| json_err(F, e))?;
    p.check_behavior().map_err(|e| value_err(F, e))?;
    let units = match units {
        "px" => PositionUnits::Px,
        "cm" => PositionUnits::Cm,
        u => return Err(value_err(F, format!("unknown position units {u:?}"))),
    };
    let r = position_qc(
        slice(F, "camera_t", &camera_t)?,
        slice(F, "x", &x)?,
        slice(F, "y", &y)?,
        units,
        &p.preprocess,
        &p.qc,
    )
    .map_err(|e| value_err(F, e))?;
    to_json(
        F,
        &serde_json::json!({ "report": r.report, "events": r.events, "flags": r.flags }),
    )
}

#[pyfunction]
#[pyo3(name = "timing_report")]
fn timing_report_py(t: PyReadonlyArray1<'_, f64>) -> PyResult<String> {
    const F: &str = "timing_report";
    let r = timing_report(slice(F, "t", &t)?).map_err(|e| value_err(F, e))?;
    to_json(F, &r)
}

#[pyfunction]
#[pyo3(name = "frame_counts")]
fn frame_counts_py(n_timestamps: usize, counts: Vec<usize>) -> PyResult<String> {
    to_json("frame_counts", &frame_counts(n_timestamps, &counts))
}

#[pyfunction]
#[pyo3(name = "camera_coverage")]
fn camera_coverage_py(
    neural_t: PyReadonlyArray1<'_, f64>,
    camera_t: PyReadonlyArray1<'_, f64>,
) -> PyResult<String> {
    const F: &str = "camera_coverage";
    let c = camera_coverage(
        slice(F, "neural_t", &neural_t)?,
        slice(F, "camera_t", &camera_t)?,
    )
    .map_err(|e| value_err(F, e))?;
    to_json(F, &c)
}

#[pyfunction]
#[pyo3(name = "clock_progress")]
fn clock_progress_py(
    a: PyReadonlyArray1<'_, f64>,
    b: PyReadonlyArray1<'_, f64>,
) -> PyResult<String> {
    const F: &str = "clock_progress";
    to_json(F, &clock_progress(slice(F, "a", &a)?, slice(F, "b", &b)?))
}

#[pyfunction]
#[pyo3(name = "pair_check")]
fn pair_check_py(
    labels: Vec<String>,
    starts_s: PyReadonlyArray1<'_, f64>,
    stops_s: PyReadonlyArray1<'_, f64>,
) -> PyResult<String> {
    const F: &str = "pair_check";
    let rows = pair_rows(
        &labels,
        slice(F, "starts_s", &starts_s)?,
        slice(F, "stops_s", &stops_s)?,
    )
    .map_err(|e| value_err(F, e))?;
    to_json(F, &pair_check(&rows))
}

#[pyfunction]
#[pyo3(name = "annotation_qc")]
fn annotation_qc_py(
    labels: Vec<String>,
    starts_s: PyReadonlyArray1<'_, f64>,
    stops_s: PyReadonlyArray1<'_, f64>,
    duration_s: f64,
    limits_json: &str,
) -> PyResult<String> {
    const F: &str = "annotation_qc";
    let epochs = epochs_from_columns(
        &labels,
        slice(F, "starts_s", &starts_s)?,
        slice(F, "stops_s", &stops_s)?,
    )
    .map_err(|e| value_err(F, e))?;
    let limits = AnnotationLimits::from_json(limits_json).map_err(|e| value_err(F, e))?;
    to_json(F, &annotation_qc(&epochs, duration_s, &limits))
}

#[pyfunction]
#[pyo3(name = "clean_bouts")]
fn clean_bouts_py(
    labels: Vec<String>,
    starts_s: PyReadonlyArray1<'_, f64>,
    stops_s: PyReadonlyArray1<'_, f64>,
    params_json: &str,
) -> PyResult<String> {
    const F: &str = "clean_bouts";
    let p: CabanaParams = serde_json::from_str(params_json).map_err(|e| json_err(F, e))?;
    let epochs = epochs_from_columns(
        &labels,
        slice(F, "starts_s", &starts_s)?,
        slice(F, "stops_s", &stops_s)?,
    )
    .map_err(|e| value_err(F, e))?;
    let c = clean_bouts(&epochs, &p.preprocess.bouts).map_err(|e| value_err(F, e))?;
    to_json(F, &c)
}

#[pyfunction]
#[pyo3(name = "merge_bouts")]
fn merge_bouts_py(
    labels: Vec<String>,
    starts_s: PyReadonlyArray1<'_, f64>,
    stops_s: PyReadonlyArray1<'_, f64>,
    gap_s: f64,
) -> PyResult<String> {
    const F: &str = "merge_bouts";
    let epochs = epochs_from_columns(
        &labels,
        slice(F, "starts_s", &starts_s)?,
        slice(F, "stops_s", &stops_s)?,
    )
    .map_err(|e| value_err(F, e))?;
    to_json(F, &merge_bouts(&epochs, gap_s))
}

#[pyfunction]
#[pyo3(name = "drop_short_bouts")]
fn drop_short_bouts_py(
    labels: Vec<String>,
    starts_s: PyReadonlyArray1<'_, f64>,
    stops_s: PyReadonlyArray1<'_, f64>,
    min_s: f64,
) -> PyResult<String> {
    const F: &str = "drop_short_bouts";
    let epochs = epochs_from_columns(
        &labels,
        slice(F, "starts_s", &starts_s)?,
        slice(F, "stops_s", &stops_s)?,
    )
    .map_err(|e| value_err(F, e))?;
    to_json(F, &drop_short_bouts(&epochs, min_s))
}

#[pyfunction]
#[pyo3(name = "join_counts")]
fn join_counts_py(label_frames: Vec<i64>, camera_frames: Vec<i64>) -> PyResult<String> {
    to_json("join_counts", &join_counts(&label_frames, &camera_frames))
}

#[pyfunction]
#[pyo3(name = "frame_agreement")]
fn frame_agreement_py(
    frames: Vec<i64>,
    binary_json: &str,
    categorical_json: &str,
) -> PyResult<String> {
    const F: &str = "frame_agreement";
    let a =
        agreement_from_json(&frames, binary_json, categorical_json).map_err(|e| value_err(F, e))?;
    to_json(F, &a)
}

#[pyfunction]
#[pyo3(name = "markers_outside")]
fn markers_outside_py(
    times_s: PyReadonlyArray1<'_, f64>,
    start_s: f64,
    stop_s: f64,
) -> PyResult<String> {
    const F: &str = "markers_outside";
    to_json(
        F,
        &markers_outside(slice(F, "times_s", &times_s)?, start_s, stop_s),
    )
}

#[pyfunction]
#[pyo3(name = "label_registry")]
fn label_registry_py(inputs_json: &str, agreements_json: &str) -> PyResult<String> {
    const F: &str = "label_registry";
    let r = label_registry_from_json(inputs_json, agreements_json).map_err(|e| value_err(F, e))?;
    to_json(F, &r)
}

pub(crate) fn register(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_function(wrap_pyfunction!(position_qc_py, m)?)?;
    m.add_function(wrap_pyfunction!(timing_report_py, m)?)?;
    m.add_function(wrap_pyfunction!(frame_counts_py, m)?)?;
    m.add_function(wrap_pyfunction!(camera_coverage_py, m)?)?;
    m.add_function(wrap_pyfunction!(clock_progress_py, m)?)?;
    m.add_function(wrap_pyfunction!(pair_check_py, m)?)?;
    m.add_function(wrap_pyfunction!(annotation_qc_py, m)?)?;
    m.add_function(wrap_pyfunction!(merge_bouts_py, m)?)?;
    m.add_function(wrap_pyfunction!(drop_short_bouts_py, m)?)?;
    m.add_function(wrap_pyfunction!(join_counts_py, m)?)?;
    m.add_function(wrap_pyfunction!(frame_agreement_py, m)?)?;
    m.add_function(wrap_pyfunction!(markers_outside_py, m)?)?;
    m.add_function(wrap_pyfunction!(label_registry_py, m)?)?;
    m.add_function(wrap_pyfunction!(clean_bouts_py, m)?)?;
    Ok(())
}

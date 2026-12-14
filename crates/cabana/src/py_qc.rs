//! The Python surface of the timing checks: the calls of `js_qc.rs` over
//! numpy arrays, each returning its report as JSON. Nothing is computed here:
//! the logic is [`crate::qc::timing`]. [`crate::py_api::register`] adds these
//! to `calab._native._cabana`.

use numpy::PyReadonlyArray1;
use pyo3::prelude::*;
use serde::Serialize;

use crate::py_api::{json_err, slice, value_err};
use crate::qc::timing::{camera_coverage, clock_progress, frame_counts, timing_report};

fn to_json(func: &str, v: &impl Serialize) -> PyResult<String> {
    serde_json::to_string(v).map_err(|e| json_err(func, e))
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

pub(crate) fn register(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_function(wrap_pyfunction!(timing_report_py, m)?)?;
    m.add_function(wrap_pyfunction!(frame_counts_py, m)?)?;
    m.add_function(wrap_pyfunction!(camera_coverage_py, m)?)?;
    m.add_function(wrap_pyfunction!(clock_progress_py, m)?)?;
    Ok(())
}

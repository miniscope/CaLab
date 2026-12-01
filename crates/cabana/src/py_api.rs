//! Python bindings stub: the module only reports the crate version, until one
//! wheel holds both the solver and this crate.

use pyo3::prelude::*;

#[pyfunction]
fn cabana_version() -> &'static str {
    crate::CABANA_VERSION
}

/// The function name must match the leaf of the future module name ("calab._cabana").
#[pymodule]
fn _cabana(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_function(wrap_pyfunction!(cabana_version, m)?)?;
    Ok(())
}

//! `calab._native`: the compiled half of the `calab` Python package, one
//! module for both Rust crates (one wheel, one version). Each submodule is
//! filled by its crate:
//!
//! * `calab._native._solver`: the deconvolution solver (`calab-solver`).
//! * `calab._native._cabana`: the CaBaNA analysis core (`calab-cabana`).
//!
//! Python reaches both through `calab/_ext.py`. Nothing is computed here.

use pyo3::prelude::*;
use pyo3::types::PyDict;

/// Creates submodule `name`, fills it with `fill` and registers it in
/// `sys.modules` as `calab._native.<name>`, so `import calab._native._solver`
/// works as well as attribute access.
fn add_submodule(
    parent: &Bound<'_, PyModule>,
    name: &str,
    fill: fn(&Bound<'_, PyModule>) -> PyResult<()>,
) -> PyResult<()> {
    let sub = PyModule::new(parent.py(), name)?;
    fill(&sub)?;
    parent.add_submodule(&sub)?;
    let modules = parent.py().import("sys")?.getattr("modules")?;
    modules
        .cast::<PyDict>()?
        .set_item(format!("calab._native.{name}"), &sub)?;
    Ok(())
}

#[pymodule]
fn _native(m: &Bound<'_, PyModule>) -> PyResult<()> {
    add_submodule(m, "_solver", calab_solver::py_api::register)?;
    add_submodule(m, "_cabana", calab_cabana::py_api::register)?;
    Ok(())
}

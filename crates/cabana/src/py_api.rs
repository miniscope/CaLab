//! The Python surface (`pybindings`): the same calls as the WASM surface
//! (`js.rs`, `js_preprocess.rs`), over numpy arrays. Nothing is computed here:
//! the analysis is [`crate::place`] and [`crate::preprocess`] (the PETH calls
//! are in `py_peth.rs`), so a Python run
//! and a browser run of the same input, parameters and seed give the same bits.
//! `calab-pyext` creates the module `calab._native._cabana` and calls
//! [`register`]. Seeds and hashes cross as Python integers.

use numpy::{PyArray1, PyReadonlyArray1};
use pyo3::exceptions::PyValueError;
use pyo3::prelude::*;

use crate::kernels::grid::Arena;
use crate::nullplan::{circular_shift_plan, plan_hash, CircularSpec};
use crate::params::preprocess::Preprocess;
use crate::params::CabanaParams;
use crate::place::{analyze, PlaceInput, PlaceResult, PLACE_ANALYSIS_ID};
use crate::preprocess::{preprocess_behavior, BehaviorInput, PositionUnits, Preprocessed};
use crate::rng::{stream, StreamKind, RNG_VERSION};
use crate::shuffle::Control;
use crate::simulate::{simulate, ActivityKind, CellGroup, Regime, SimSession, SimSpec};
use crate::stats::{p_value, NullCounts, Tail};

const CONTIGUOUS: &str = "array must be C-contiguous; call numpy.ascontiguousarray() first";

pub(crate) fn value_err(func: &str, e: impl std::fmt::Display) -> PyErr {
    PyValueError::new_err(format!("{func}: {e}"))
}

pub(crate) fn slice<'a, T: numpy::Element>(
    func: &str,
    name: &str,
    a: &'a PyReadonlyArray1<'_, T>,
) -> PyResult<&'a [T]> {
    a.as_slice()
        .map_err(|_| value_err(func, format!("{name}: {CONTIGUOUS}")))
}

pub(crate) fn json_err(func: &str, e: serde_json::Error) -> PyErr {
    value_err(func, e)
}

/// The crate version, so Python can report the core's.
#[pyfunction]
fn cabana_version() -> &'static str {
    crate::CABANA_VERSION
}

/// The version of the random stream layout.
#[pyfunction]
fn rng_version() -> u32 {
    RNG_VERSION
}

/// Draw `draw` of surrogate `surrogate` in the shift-plan stream of
/// `(seed, analysis)`, 64 bits.
#[pyfunction]
fn shift_stream_draw(seed: u64, analysis: u32, surrogate: u32, draw: u32) -> u64 {
    stream(seed, analysis, StreamKind::ShiftPlan).u64(surrogate, draw)
}

/// Position `i` of the keyed permutation of `0..domain` in the shift-plan
/// stream of `(seed, analysis)`.
#[pyfunction]
fn shift_stream_permute_index(seed: u64, analysis: u32, i: u32, domain: u32) -> u32 {
    stream(seed, analysis, StreamKind::ShiftPlan).permute_index(i, domain)
}

/// The circular-shift plan of `(seed, analysis)`: one shift per shuffle.
#[pyfunction]
#[pyo3(name = "circular_shift_plan")]
fn circular_shift_plan_py<'py>(
    py: Python<'py>,
    seed: u64,
    analysis: u32,
    n_frames: u32,
    min_shift: u32,
    n_shuffles: u32,
) -> PyResult<Bound<'py, PyArray1<u32>>> {
    let spec = CircularSpec {
        n_frames,
        min_shift,
        n_shuffles,
    };
    circular_shift_plan(&stream(seed, analysis, StreamKind::ShiftPlan), &spec)
        .map(|p| PyArray1::from_vec(py, p.shifts))
        .map_err(|e| value_err("circular_shift_plan", e))
}

/// The hash a run record keeps for a plan.
#[pyfunction]
#[pyo3(name = "plan_hash")]
fn plan_hash_py(plan: PyReadonlyArray1<'_, u32>) -> PyResult<u64> {
    Ok(plan_hash(slice("plan_hash", "plan", &plan)?))
}

/// The p-value of null counts: `tail` is 0 (upper), 1 (lower) or 2 (two-sided).
#[pyfunction]
#[pyo3(name = "p_value")]
fn p_value_py(ge: u32, le: u32, n_valid: u32, tail: u32) -> PyResult<f64> {
    let tail = match tail {
        0 => Tail::Upper,
        1 => Tail::Lower,
        2 => Tail::Two,
        t => return Err(value_err("p_value", format!("unknown tail {t}"))),
    };
    Ok(p_value(NullCounts { ge, le, n_valid }, tail))
}

/// The run parameters with the defaults filled in, as JSON. `json` is a
/// partial `CabanaParams` object (`{}` for the defaults).
#[pyfunction]
fn resolve_params(json: &str) -> PyResult<String> {
    const F: &str = "resolve_params";
    let p: CabanaParams = serde_json::from_str(json).map_err(|e| json_err(F, e))?;
    p.preprocess.check().map_err(|e| value_err(F, e))?;
    serde_json::to_string(&p).map_err(|e| json_err(F, e))
}

/// A simulated session ([`crate::simulate`]).
#[pyclass(frozen)]
struct SimulatedSession(SimSession);

#[pymethods]
impl SimulatedSession {
    /// Activity, cells × frames, cell-major, flat.
    #[getter]
    fn activity<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.activity)
    }
    /// Cells.
    #[getter]
    fn n_cells(&self) -> usize {
        self.0.n_cells
    }
    /// Frame rate, Hz.
    #[getter]
    fn fs_hz(&self) -> f64 {
        self.0.fs_hz
    }
    /// Position per frame, cm.
    #[getter]
    fn x_cm<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.x_cm)
    }
    /// Position per frame, cm.
    #[getter]
    fn y_cm<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.y_cm)
    }
    /// Speed per frame, cm/s.
    #[getter]
    fn speed_cm_s<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.speed_cm_s)
    }
    /// 1 where the animal moves (the default speed mask), else 0.
    #[getter]
    fn moving<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<u8>> {
        PyArray1::from_slice(py, &self.0.moving)
    }
    /// The arena, `[x_min, x_max, y_min, y_max]` cm.
    #[getter]
    fn arena(&self) -> [f64; 4] {
        let a = self.0.arena;
        [a.x_min_cm, a.x_max_cm, a.y_min_cm, a.y_max_cm]
    }
}

/// Simulates a session with the simulator's defaults and these settings:
/// cell groups `group_sizes[i]` cells of gain `group_gains[i]`; `regime` 0 =
/// Markov bursts, 1 = Poisson; `activity` 0 = events, 1 = calcium (0.6 s
/// decay, noise 0.2).
#[pyfunction]
#[allow(clippy::too_many_arguments)]
fn simulate_place_session(
    py: Python<'_>,
    seed: u64,
    fs_hz: f64,
    duration_s: f64,
    group_sizes: PyReadonlyArray1<'_, u32>,
    group_gains: PyReadonlyArray1<'_, f64>,
    regime: u32,
    activity: u32,
) -> PyResult<SimulatedSession> {
    const F: &str = "simulate_place_session";
    let sizes = slice(F, "group_sizes", &group_sizes)?;
    let gains = slice(F, "group_gains", &group_gains)?;
    if sizes.len() != gains.len() {
        return Err(value_err(F, "one gain per group"));
    }
    let regime = match regime {
        0 => SimSpec::default().regime,
        1 => Regime::Poisson,
        r => return Err(value_err(F, format!("unknown regime {r}"))),
    };
    let activity = match activity {
        0 => ActivityKind::Events,
        1 => ActivityKind::Calcium {
            decay_s: 0.6,
            noise_sd: 0.2,
        },
        a => return Err(value_err(F, format!("unknown activity {a}"))),
    };
    if !(fs_hz > 0.0 && duration_s > 0.0) {
        return Err(value_err(F, "the frame rate and duration must be positive"));
    }
    let spec = SimSpec {
        seed,
        fs_hz,
        duration_s,
        groups: sizes
            .iter()
            .zip(gains)
            .map(|(&n, &gain)| CellGroup {
                n: n as usize,
                gain,
            })
            .collect(),
        regime,
        activity,
        ..SimSpec::default()
    };
    Ok(SimulatedSession(py.detach(|| simulate(&spec))))
}

/// Behaviour on the neural frame clock ([`Preprocessed`]).
#[pyclass(frozen)]
struct PreprocessedBehavior(Preprocessed);

#[pymethods]
impl PreprocessedBehavior {
    /// Smoothed position (cm); `NaN` where untracked.
    #[getter]
    fn x_cm<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.x_cm)
    }
    /// Smoothed position (cm); `NaN` where untracked.
    #[getter]
    fn y_cm<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.y_cm)
    }
    /// Speed (cm/s); `NaN` where its window lacks a position.
    #[getter]
    fn speed_cm_s<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.speed_cm_s)
    }
    /// The grid bin of each frame, -1 outside the arena.
    #[getter]
    fn bin<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<i32>> {
        PyArray1::from_slice(py, &self.0.bin)
    }
    /// 1 where the position is tracked and inside the arena.
    #[getter]
    fn tracked<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<u8>> {
        PyArray1::from_slice(py, &self.0.tracked)
    }
    /// 1 where the speed is within the speed bounds.
    #[getter]
    fn moving<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<u8>> {
        PyArray1::from_slice(py, &self.0.moving)
    }
    /// Frame rate, counts, bin counts and extent, as JSON.
    fn info_json(&self) -> PyResult<String> {
        serde_json::to_string(&self.0.info).map_err(|e| json_err("info_json", e))
    }
}

/// Aligns one position series to the neural frames and derives speed, bins
/// and masks. `units` is `"px"` or `"cm"`; `params_json` is a (partial)
/// `preprocess` params block. A lost sample is `NaN` in `x` or `y`.
#[pyfunction]
#[allow(clippy::too_many_arguments)]
#[pyo3(name = "preprocess_behavior", signature = (neural_t, camera_t, x, y, units, params_json, frames=None))]
fn preprocess_behavior_py(
    py: Python<'_>,
    neural_t: PyReadonlyArray1<'_, f64>,
    camera_t: PyReadonlyArray1<'_, f64>,
    x: PyReadonlyArray1<'_, f64>,
    y: PyReadonlyArray1<'_, f64>,
    units: &str,
    params_json: &str,
    frames: Option<PyReadonlyArray1<'_, i32>>,
) -> PyResult<PreprocessedBehavior> {
    const F: &str = "preprocess_behavior";
    let params: Preprocess = serde_json::from_str(params_json).map_err(|e| json_err(F, e))?;
    params.check().map_err(|e| value_err(F, e))?;
    let units = match units {
        "px" => PositionUnits::Px,
        "cm" => PositionUnits::Cm,
        u => return Err(value_err(F, format!("unknown position units {u:?}"))),
    };
    let frames: Option<Vec<i64>> = frames
        .map(|f| {
            f.as_slice()
                .map(|s| s.iter().map(|&v| i64::from(v)).collect())
        })
        .transpose()
        .map_err(|e| value_err(F, format!("frames: {e}")))?;
    let input = BehaviorInput {
        neural_t: slice(F, "neural_t", &neural_t)?,
        camera_t: slice(F, "camera_t", &camera_t)?,
        x: slice(F, "x", &x)?,
        y: slice(F, "y", &y)?,
        units,
        frames: frames.as_deref(),
    };
    py.detach(|| preprocess_behavior(&input, &params))
        .map(PreprocessedBehavior)
        .map_err(|e| value_err(F, e))
}

/// The place-cell results of a session ([`PlaceResult`]).
#[pyclass(frozen)]
struct PlaceCells(PlaceResult);

#[pymethods]
impl PlaceCells {
    /// Bin size, cm.
    #[getter]
    fn bin_cm(&self) -> f64 {
        self.0.bin_cm
    }
    /// Bins along x; a map is `grid_ny` rows of `grid_nx`.
    #[getter]
    fn grid_nx(&self) -> usize {
        self.0.grid_nx
    }
    /// Bins along y.
    #[getter]
    fn grid_ny(&self) -> usize {
        self.0.grid_ny
    }
    /// Cells with a non-finite sample.
    #[getter]
    fn cells_nonfinite(&self) -> u32 {
        self.0.cells_nonfinite
    }
    /// Seconds in each bin.
    #[getter]
    fn occupancy_s<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.occupancy_s)
    }
    /// Observed rate maps of the full session, cells x bins flat; `NaN` at invalid bins.
    #[getter]
    fn rate_maps<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.rate_maps)
    }
    /// Observed rate maps of the first stability half, cells x bins flat.
    #[getter]
    fn rate_maps_a<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.rate_maps_a)
    }
    /// Observed rate maps of the second stability half, cells x bins flat.
    #[getter]
    fn rate_maps_b<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.rate_maps_b)
    }
    /// Place fields, flat: per field `[cell, area_cm2, peak_rate, centre_x_cm, centre_y_cm]`.
    #[getter]
    fn fields<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        let mut out = Vec::new();
        for (c, fields) in self.0.fields.iter().enumerate() {
            for f in fields {
                out.extend([
                    c as f64,
                    f.area_cm2,
                    f.peak_rate,
                    f.center_x_cm,
                    f.center_y_cm,
                ]);
            }
        }
        PyArray1::from_vec(py, out)
    }
    /// Smoothing width used, cm.
    #[getter]
    fn sigma_cm(&self) -> f64 {
        self.0.sigma_cm
    }
    /// How the smoothing width was set.
    #[getter]
    fn smooth_note(&self) -> String {
        self.0.smooth_note.clone()
    }
    /// Smallest shift of the null plan, s, as the rule chose it.
    #[getter]
    fn min_shift_s(&self) -> f64 {
        self.0.min_shift_s
    }
    /// How the smallest shift was set.
    #[getter]
    fn min_shift_note(&self) -> String {
        self.0.min_shift_note.clone()
    }
    /// Smallest shift of the null plan, frames.
    #[getter]
    fn min_shift_frames(&self) -> u32 {
        self.0.min_shift_frames
    }
    /// Shuffles run.
    #[getter]
    fn n_shuffles(&self) -> u32 {
        self.0.n_shuffles
    }
    /// Hash of the null plan.
    #[getter]
    fn plan_hash(&self) -> u64 {
        self.0.plan_hash
    }
    /// Spatial information per cell, bits per unit of activity.
    #[getter]
    fn information<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.information)
    }
    /// Its p-values.
    #[getter]
    fn information_p<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.information_p)
    }
    /// Its corrected p-values.
    #[getter]
    fn information_p_adj<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.information_p_adj)
    }
    /// Map stability per cell.
    #[getter]
    fn stability<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.stability)
    }
    /// Its p-values.
    #[getter]
    fn stability_p<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.stability_p)
    }
    /// Its corrected p-values.
    #[getter]
    fn stability_p_adj<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.stability_p_adj)
    }
    /// Field ratio per cell: mean rate in the fields over mean rate outside.
    #[getter]
    fn field_ratio<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.field_ratio)
    }
    /// Its p-values.
    #[getter]
    fn field_p<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.field_p)
    }
    /// Its corrected p-values.
    #[getter]
    fn field_p_adj<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.field_p_adj)
    }
    /// Information minus the mean of its null, per cell.
    #[getter]
    fn information_bias_corrected<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.information_bias_corrected)
    }
    /// Stability minus the mean of its null, per cell.
    #[getter]
    fn stability_bias_corrected<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.stability_bias_corrected)
    }
    /// Field ratio minus the mean of its null, per cell.
    #[getter]
    fn field_bias_corrected<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.field_bias_corrected)
    }
    /// Frames that count: moving and in a bin of the grid.
    #[getter]
    fn n_frames_used(&self) -> u32 {
        self.0.n_frames_used
    }
    /// Per cell, the counted frames with activity above 0.
    #[getter]
    fn n_events_used<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<u32>> {
        PyArray1::from_slice(py, &self.0.n_events_used)
    }
    /// 1 for a place cell, 0 otherwise.
    #[getter]
    fn is_place<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<u8>> {
        let v: Vec<u8> = self.0.is_place.iter().map(|&b| u8::from(b)).collect();
        PyArray1::from_vec(py, v)
    }
    /// Place fields per cell.
    #[getter]
    fn n_fields<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<u32>> {
        let v: Vec<u32> = self.0.fields.iter().map(|f| f.len() as u32).collect();
        PyArray1::from_vec(py, v)
    }
}

/// The analysis id the place-cell null plan is keyed with ([`PLACE_ANALYSIS_ID`]).
#[pyfunction]
fn place_analysis_id() -> u32 {
    PLACE_ANALYSIS_ID
}

/// Runs the place-cell analysis ([`crate::place::analyze`]). `activity` is
/// `n_cells` rows of one sample per frame, flat; `moving` is 1 per frame the
/// animal moves (the preprocessing speed mask); `arena` is
/// `[x_min, x_max, y_min, y_max]` cm; `params_json` a partial `CabanaParams`
/// object (missing fields take their defaults); `analysis` the stable id
/// keying the null plan. The GIL is released while it runs.
#[pyfunction]
#[allow(clippy::too_many_arguments)]
fn place_cells(
    py: Python<'_>,
    activity: PyReadonlyArray1<'_, f64>,
    n_cells: usize,
    fs_hz: f64,
    x_cm: PyReadonlyArray1<'_, f64>,
    y_cm: PyReadonlyArray1<'_, f64>,
    moving: PyReadonlyArray1<'_, u8>,
    arena: [f64; 4],
    params_json: &str,
    analysis: u32,
) -> PyResult<PlaceCells> {
    const F: &str = "place_cells";
    let params: CabanaParams = serde_json::from_str(params_json).map_err(|e| json_err(F, e))?;
    let [x_min_cm, x_max_cm, y_min_cm, y_max_cm] = arena;
    let input = PlaceInput {
        activity: slice(F, "activity", &activity)?,
        n_cells,
        fs_hz,
        x_cm: slice(F, "x_cm", &x_cm)?,
        y_cm: slice(F, "y_cm", &y_cm)?,
        moving: slice(F, "moving", &moving)?,
        arena: Arena {
            x_min_cm,
            x_max_cm,
            y_min_cm,
            y_max_cm,
        },
    };
    py.detach(|| analyze(&input, &params, analysis, &mut |_| Control::Continue))
        .map(PlaceCells)
        .map_err(|e| value_err(F, e))
}

/// Fills the module `calab._native._cabana`.
pub fn register(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_class::<SimulatedSession>()?;
    m.add_class::<PreprocessedBehavior>()?;
    m.add_class::<PlaceCells>()?;
    m.add_function(wrap_pyfunction!(cabana_version, m)?)?;
    m.add_function(wrap_pyfunction!(rng_version, m)?)?;
    m.add_function(wrap_pyfunction!(shift_stream_draw, m)?)?;
    m.add_function(wrap_pyfunction!(shift_stream_permute_index, m)?)?;
    m.add_function(wrap_pyfunction!(circular_shift_plan_py, m)?)?;
    m.add_function(wrap_pyfunction!(plan_hash_py, m)?)?;
    m.add_function(wrap_pyfunction!(p_value_py, m)?)?;
    m.add_function(wrap_pyfunction!(resolve_params, m)?)?;
    m.add_function(wrap_pyfunction!(simulate_place_session, m)?)?;
    m.add_function(wrap_pyfunction!(preprocess_behavior_py, m)?)?;
    m.add_function(wrap_pyfunction!(place_cells, m)?)?;
    m.add_function(wrap_pyfunction!(place_analysis_id, m)?)?;
    crate::py_auroc::register(m)?;
    crate::py_peth::register(m)?;
    crate::py_qc::register(m)?;
    m.add("__version__", crate::CABANA_VERSION)?;
    Ok(())
}

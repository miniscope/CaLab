//! The Python surface of the auROC analysis: the same calls as the WASM
//! surface (`js_auroc.rs`), over numpy arrays. Nothing is computed here: the
//! logic is [`crate::states`] and [`crate::auroc`], so a Python run and a
//! browser run of the same input, parameters and seed give the same bits.
//! [`crate::py_api::register`] adds it to `calab._native._cabana`.

use numpy::{PyArray1, PyReadonlyArray1};
use pyo3::exceptions::PyValueError;
use pyo3::prelude::*;

use crate::auroc::{
    analyze, comparisons_of, AurocInput, AurocResult, ComparisonResult, AUROC_ANALYSIS_ID,
};
use crate::params::CabanaParams;
use crate::preprocess::Clock;
use crate::shuffle::Control;
use crate::sim_states::{simulate_states, StateCellGroup, StateSession, StateSimSpec};
use crate::simulate::{ActivityKind, Regime};
use crate::states::{Bout, States, TimeBase};

const CONTIGUOUS: &str = "array must be C-contiguous; call numpy.ascontiguousarray() first";

fn value_err(func: &str, e: impl std::fmt::Display) -> PyErr {
    PyValueError::new_err(format!("{func}: {e}"))
}

fn slice<'a, T: numpy::Element>(
    func: &str,
    name: &str,
    a: &'a PyReadonlyArray1<'_, T>,
) -> PyResult<&'a [T]> {
    a.as_slice()
        .map_err(|_| value_err(func, format!("{name}: {CONTIGUOUS}")))
}

fn parse_params(func: &str, json: &str) -> PyResult<CabanaParams> {
    let p: CabanaParams = serde_json::from_str(json).map_err(|e| value_err(func, e))?;
    p.auroc.check().map_err(|e| value_err(func, e))?;
    Ok(p)
}

/// The clock of a series (`camera` or neural) and the session's clock map.
fn time_base(camera: bool, p: &CabanaParams) -> (TimeBase, Clock) {
    let clock = Clock {
        offset_s: p.preprocess.clock.offset_s,
        scale: p.preprocess.clock.scale,
    };
    let base = if camera {
        TimeBase::Camera
    } else {
        TimeBase::Neural
    };
    (base, clock)
}

/// Behaviour states per neural frame ([`States`]).
#[pyclass(frozen)]
struct BehaviorStates(States);

#[pymethods]
impl BehaviorStates {
    /// States.
    #[getter]
    fn n_states(&self) -> usize {
        self.0.n_states
    }
    /// `member[s · n_frames + t]` is 1 when state `s` holds at frame `t`.
    #[getter]
    fn member<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<u8>> {
        PyArray1::from_slice(py, &self.0.member)
    }
    /// 1 where the frame is scored.
    #[getter]
    fn scored<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<u8>> {
        PyArray1::from_slice(py, &self.0.scored)
    }
}

/// States from bouts `[start, stop)` (seconds) of state `bout_state[i]`, on
/// the camera clock when `camera` (converted with `preprocess.clock` of
/// `params_json`) or else the neural clock.
#[pyfunction]
#[allow(clippy::too_many_arguments)]
fn states_from_bouts(
    frame_t: PyReadonlyArray1<'_, f64>,
    n_states: usize,
    bout_state: PyReadonlyArray1<'_, u32>,
    bout_start_s: PyReadonlyArray1<'_, f64>,
    bout_stop_s: PyReadonlyArray1<'_, f64>,
    camera: bool,
    params_json: &str,
) -> PyResult<BehaviorStates> {
    const F: &str = "states_from_bouts";
    let p = parse_params(F, params_json)?;
    let (state, start, stop) = (
        slice(F, "bout_state", &bout_state)?,
        slice(F, "bout_start_s", &bout_start_s)?,
        slice(F, "bout_stop_s", &bout_stop_s)?,
    );
    if state.len() != start.len() || state.len() != stop.len() {
        return Err(value_err(F, "one behavior, start and stop per bout"));
    }
    let bouts: Vec<Bout> = (0..state.len())
        .map(|i| Bout {
            state: state[i] as usize,
            start_s: start[i],
            stop_s: stop[i],
        })
        .collect();
    let (base, clock) = time_base(camera, &p);
    States::from_bouts(
        slice(F, "frame_t", &frame_t)?,
        n_states,
        &bouts,
        base,
        clock,
    )
    .map(BehaviorStates)
    .map_err(|e| value_err(F, e))
}

/// States from one label per sample (`-1` = unlabelled), the samples at
/// `sample_t` on the camera clock when `camera`, else the neural clock. A
/// label holds for at most `auroc.label_max_gap_s`.
#[pyfunction]
fn states_from_labels(
    frame_t: PyReadonlyArray1<'_, f64>,
    n_states: usize,
    sample_t: PyReadonlyArray1<'_, f64>,
    labels: PyReadonlyArray1<'_, i32>,
    camera: bool,
    params_json: &str,
) -> PyResult<BehaviorStates> {
    const F: &str = "states_from_labels";
    let p = parse_params(F, params_json)?;
    let (base, clock) = time_base(camera, &p);
    States::from_labels(
        slice(F, "frame_t", &frame_t)?,
        n_states,
        slice(F, "sample_t", &sample_t)?,
        slice(F, "labels", &labels)?,
        base,
        clock,
        p.auroc.label_max_gap_s,
    )
    .map(BehaviorStates)
    .map_err(|e| value_err(F, e))
}

/// The auROC results of a session ([`AurocResult`]); comparison `j` in the
/// order `auroc.each_vs_rest` then `auroc.pairs` ask for them.
#[pyclass(frozen)]
struct AurocCells(AurocResult);

impl AurocCells {
    fn at(&self, j: usize) -> PyResult<&ComparisonResult> {
        self.0
            .comparisons
            .get(j)
            .ok_or_else(|| value_err("AurocCells", format!("no comparison {j}")))
    }
}

#[pymethods]
impl AurocCells {
    /// Frames per sample: 1, or the frames of a time bin.
    #[getter]
    fn frames_per_bin(&self) -> u32 {
        self.0.frames_per_bin
    }
    /// Samples analysed.
    #[getter]
    fn n_samples(&self) -> u32 {
        self.0.n_samples
    }
    /// Scored bins left out because a state held in only part of them.
    #[getter]
    fn n_mixed_dropped(&self) -> u32 {
        self.0.n_mixed_dropped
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
    /// How the speed-matched null was made, as JSON; `null` under the
    /// circular shift.
    #[getter]
    fn speed_match_json(&self) -> String {
        self.0.speed_match_json()
    }
    /// How the bout shuffle moved the bouts, as JSON; `null` under the shift
    /// nulls.
    #[getter]
    fn bout_shuffle_json(&self) -> String {
        self.0.bout_shuffle_json()
    }
    /// Smallest shift of the null plans, samples.
    #[getter]
    fn min_shift_samples(&self) -> u32 {
        self.0.min_shift_samples
    }
    /// Comparisons.
    #[getter]
    fn n_comparisons(&self) -> usize {
        self.0.comparisons.len()
    }
    /// The name of comparison `j`.
    fn name(&self, j: usize) -> PyResult<String> {
        Ok(self.at(j)?.name.clone())
    }
    /// auROC per cell of comparison `j`.
    fn auroc<'py>(&self, py: Python<'py>, j: usize) -> PyResult<Bound<'py, PyArray1<f64>>> {
        Ok(PyArray1::from_slice(py, &self.at(j)?.auroc))
    }
    /// p-value per cell of comparison `j`.
    fn p<'py>(&self, py: Python<'py>, j: usize) -> PyResult<Bound<'py, PyArray1<f64>>> {
        Ok(PyArray1::from_slice(py, &self.at(j)?.p))
    }
    /// Corrected p-value per cell of comparison `j`.
    fn p_adj<'py>(&self, py: Python<'py>, j: usize) -> PyResult<Bound<'py, PyArray1<f64>>> {
        Ok(PyArray1::from_slice(py, &self.at(j)?.p_adj))
    }
    /// Per cell of comparison `j`: the share of compared pairs with equal
    /// values (information only).
    fn tied_pairs<'py>(&self, py: Python<'py>, j: usize) -> PyResult<Bound<'py, PyArray1<f64>>> {
        Ok(PyArray1::from_slice(py, &self.at(j)?.tied_pairs))
    }
    /// Per cell of comparison `j`: the mean of the finite null auROCs.
    fn null_mean<'py>(&self, py: Python<'py>, j: usize) -> PyResult<Bound<'py, PyArray1<f64>>> {
        Ok(PyArray1::from_slice(py, &self.at(j)?.null_mean))
    }
    /// Per cell of comparison `j`: the sample standard deviation of the null auROCs.
    fn null_sd<'py>(&self, py: Python<'py>, j: usize) -> PyResult<Bound<'py, PyArray1<f64>>> {
        Ok(PyArray1::from_slice(py, &self.at(j)?.null_sd))
    }
    /// Per cell of comparison `j`: the corrected auROC magnitude.
    fn corrected_magnitude<'py>(
        &self,
        py: Python<'py>,
        j: usize,
    ) -> PyResult<Bound<'py, PyArray1<f64>>> {
        Ok(PyArray1::from_slice(py, &self.at(j)?.corrected_magnitude))
    }
    /// Per cell of comparison `j`: 1 higher in the state, −1 lower, 0 neither.
    fn selective<'py>(&self, py: Python<'py>, j: usize) -> PyResult<Bound<'py, PyArray1<i8>>> {
        Ok(PyArray1::from_slice(py, &self.at(j)?.selective))
    }
    /// Hash of comparison `j`'s null plan.
    fn plan_hash(&self, j: usize) -> PyResult<u64> {
        Ok(self.at(j)?.plan_hash)
    }
    /// Group sizes, pairs, shuffles, whether defined and the speed match of
    /// comparison `j`, as JSON.
    fn info_json(&self, j: usize) -> PyResult<String> {
        Ok(self.at(j)?.info_json())
    }
}

/// Runs the auROC analysis ([`crate::auroc::analyze`]) for the comparisons
/// `params_json`'s `auroc` block asks for. The states are `n_states` rows of
/// `member` and the `scored` mask (one entry per frame, as
/// [`BehaviorStates`] holds them); `speed` (cm/s per frame) is needed by the
/// speed bands (and gives every comparison its speed confound). The GIL is released while it runs.
#[pyfunction]
#[pyo3(signature = (activity, n_cells, fs_hz, n_states, member, scored, state_names, speed, params_json, analysis))]
#[allow(clippy::too_many_arguments)]
fn auroc_cells(
    py: Python<'_>,
    activity: PyReadonlyArray1<'_, f64>,
    n_cells: usize,
    fs_hz: f64,
    n_states: usize,
    member: PyReadonlyArray1<'_, u8>,
    scored: PyReadonlyArray1<'_, u8>,
    state_names: Vec<String>,
    speed: Option<PyReadonlyArray1<'_, f64>>,
    params_json: &str,
    analysis: u32,
) -> PyResult<AurocCells> {
    const F: &str = "auroc_cells";
    let params = parse_params(F, params_json)?;
    let comparisons = comparisons_of(&params, &state_names).map_err(|e| value_err(F, e))?;
    let states = States::new(
        n_states,
        slice(F, "member", &member)?.to_vec(),
        slice(F, "scored", &scored)?.to_vec(),
    )
    .map_err(|e| value_err(F, e))?;
    let speed = match &speed {
        Some(s) => Some(slice(F, "speed", s)?),
        None => None,
    };
    let input = AurocInput {
        activity: slice(F, "activity", &activity)?,
        n_cells,
        fs_hz,
        states: &states,
        state_names: &state_names,
        speed,
    };
    py.detach(|| {
        analyze(&input, &comparisons, &params, analysis, &mut |_| {
            Control::Continue
        })
    })
    .map(AurocCells)
    .map_err(|e| value_err(F, e))
}

/// A simulated session of states, speed and cells ([`crate::sim_states`]).
#[pyclass(frozen)]
struct SimulatedStateSession(StateSession);

#[pymethods]
impl SimulatedStateSession {
    /// Activity, cells × frames, cell-major.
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
    /// Speed per frame, cm/s.
    #[getter]
    fn speed_cm_s<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.speed_cm_s)
    }
    /// The states as the analysis reads them.
    #[getter]
    fn states(&self) -> BehaviorStates {
        BehaviorStates(self.0.states.clone())
    }
}

/// Simulates a session with the simulator's defaults and these settings (as
/// the WASM `simulateStateSession`): mean speed per state; cell groups tuned
/// to state 1 (`group_sizes`, `state_gains`, `speed_gains`); `regime` 0 =
/// Markov bursts, 1 = Poisson; `activity` 0 = events, 1 = calcium.
#[pyfunction]
#[allow(clippy::too_many_arguments)]
fn simulate_state_session(
    seed: u64,
    fs_hz: f64,
    duration_s: f64,
    speed_means: Vec<f64>,
    group_sizes: Vec<usize>,
    state_gains: Vec<f64>,
    speed_gains: Vec<f64>,
    regime: u32,
    activity: u32,
) -> PyResult<SimulatedStateSession> {
    const F: &str = "simulate_state_session";
    if group_sizes.len() != state_gains.len() || group_sizes.len() != speed_gains.len() {
        return Err(value_err(F, "one behavior gain and speed gain per group"));
    }
    if speed_means.len() < 2 {
        return Err(value_err(F, "at least two behaviors"));
    }
    if !(fs_hz > 0.0 && duration_s > 0.0) {
        return Err(value_err(F, "the frame rate and duration must be positive"));
    }
    let regime = match regime {
        0 => StateSimSpec::default().regime,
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
    Ok(SimulatedStateSession(simulate_states(&StateSimSpec {
        seed,
        fs_hz,
        duration_s,
        speed_mean_cm_s: speed_means,
        groups: (0..group_sizes.len())
            .map(|i| StateCellGroup {
                n: group_sizes[i],
                state: 1,
                state_gain: state_gains[i],
                speed_gain: speed_gains[i],
            })
            .collect(),
        regime,
        activity,
        ..StateSimSpec::default()
    })))
}

/// The analysis id the auROC null plans are keyed with ([`AUROC_ANALYSIS_ID`]).
#[pyfunction]
fn auroc_analysis_id() -> u32 {
    AUROC_ANALYSIS_ID
}

/// Adds the auROC calls to `calab._native._cabana`.
pub(crate) fn register(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_class::<BehaviorStates>()?;
    m.add_class::<AurocCells>()?;
    m.add_class::<SimulatedStateSession>()?;
    m.add_function(wrap_pyfunction!(states_from_bouts, m)?)?;
    m.add_function(wrap_pyfunction!(states_from_labels, m)?)?;
    m.add_function(wrap_pyfunction!(auroc_cells, m)?)?;
    m.add_function(wrap_pyfunction!(simulate_state_session, m)?)?;
    m.add_function(wrap_pyfunction!(auroc_analysis_id, m)?)?;
    Ok(())
}

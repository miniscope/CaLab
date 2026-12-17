//! The Python surface of the PETH analysis: the calls of `js_peth.rs` over
//! numpy arrays. Nothing is computed here: the analysis is [`crate::peth`].
//! [`crate::py_api::register`] adds these to `calab._native._cabana`.

use numpy::{PyArray1, PyReadonlyArray1};
use pyo3::prelude::*;

use crate::params::CabanaParams;
use crate::peth::{
    analyze, epoch_events, label_events, Edge, PethInput, PethResult, PETH_ANALYSIS_ID,
};
use crate::preprocess::Clock;
use crate::py_api::{json_err, slice, value_err};
use crate::shuffle::Control;
use crate::simulate::{ActivityKind, Regime};
use crate::simulate_events::{
    simulate_events, EventSimSession, EventSimSpec, EventTiming, ResponseGroup,
};

fn edge_of(func: &str, edge: u32) -> PyResult<Edge> {
    match edge {
        0 => Ok(Edge::Onset),
        1 => Ok(Edge::Offset),
        e => Err(value_err(
            func,
            format!("unknown edge {e} (0 onset, 1 offset)"),
        )),
    }
}

/// The analysis id that keys the PETH null plan.
#[pyfunction]
fn peth_analysis_id() -> u32 {
    PETH_ANALYSIS_ID
}

/// Onsets (`edge` 0) or offsets (1) of epochs `[start, stop)` s, the number
/// of epochs shorter than `min_epoch_s`, and the number that start less than
/// `min_gap_s` after the previous one ended.
#[pyfunction]
fn peth_epoch_events<'py>(
    py: Python<'py>,
    starts_s: PyReadonlyArray1<'_, f64>,
    stops_s: PyReadonlyArray1<'_, f64>,
    edge: u32,
    min_epoch_s: f64,
    min_gap_s: f64,
) -> PyResult<(Bound<'py, PyArray1<f64>>, u32, u32)> {
    const F: &str = "peth_epoch_events";
    let f = epoch_events(
        slice(F, "starts_s", &starts_s)?,
        slice(F, "stops_s", &stops_s)?,
        edge_of(F, edge)?,
        min_epoch_s,
        min_gap_s,
    )
    .map_err(|e| value_err(F, e))?;
    Ok((PyArray1::from_vec(py, f.times_s), f.n_short, f.n_close))
}

/// Onsets (`edge` 0) or offsets (1) of the runs of a per-frame label on the
/// neural frames, the number of runs shorter than `min_epoch_s`, and the
/// number that start less than `min_gap_s` after the previous one ended.
#[pyfunction]
fn peth_label_events<'py>(
    py: Python<'py>,
    on: PyReadonlyArray1<'_, u8>,
    neural_t: PyReadonlyArray1<'_, f64>,
    edge: u32,
    min_epoch_s: f64,
    min_gap_s: f64,
) -> PyResult<(Bound<'py, PyArray1<f64>>, u32, u32)> {
    const F: &str = "peth_label_events";
    let f = label_events(
        slice(F, "on", &on)?,
        slice(F, "neural_t", &neural_t)?,
        edge_of(F, edge)?,
        min_epoch_s,
        min_gap_s,
    )
    .map_err(|e| value_err(F, e))?;
    Ok((PyArray1::from_vec(py, f.times_s), f.n_short, f.n_close))
}

/// Camera-clock times (s) on the neural clock, through the `preprocess.clock`
/// block of `params_json` (a partial `CabanaParams` object); the Python twin
/// of `cameraToNeural` in `js_preprocess.rs`.
#[pyfunction]
fn camera_to_neural<'py>(
    py: Python<'py>,
    times_s: PyReadonlyArray1<'_, f64>,
    params_json: &str,
) -> PyResult<Bound<'py, PyArray1<f64>>> {
    const F: &str = "camera_to_neural";
    let p: CabanaParams = serde_json::from_str(params_json).map_err(|e| json_err(F, e))?;
    p.check_behavior().map_err(|e| value_err(F, e))?;
    let clock = Clock {
        offset_s: p.preprocess.clock.offset_s,
        scale: p.preprocess.clock.scale,
    };
    let t: Vec<f64> = slice(F, "times_s", &times_s)?
        .iter()
        .map(|&t| clock.to_neural(t))
        .collect();
    Ok(PyArray1::from_vec(py, t))
}

/// A simulated session with events ([`crate::simulate_events`]).
#[pyclass(frozen)]
struct SimulatedEventSession(EventSimSession);

#[pymethods]
impl SimulatedEventSession {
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
    /// Neural frame times, s.
    #[getter]
    fn neural_t<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.neural_t)
    }
    /// Event times, s.
    #[getter]
    fn events_s<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
        PyArray1::from_slice(py, &self.0.events_s)
    }
}

/// Simulates a session with the event simulator's defaults and these
/// settings (see `simulateEventSession` in the WASM surface).
#[pyfunction]
#[allow(clippy::too_many_arguments)]
fn simulate_event_session(
    py: Python<'_>,
    seed: u64,
    fs_hz: f64,
    duration_s: f64,
    mean_iti_s: f64,
    min_iti_s: f64,
    group_sizes: PyReadonlyArray1<'_, u32>,
    group_gains: PyReadonlyArray1<'_, f64>,
    latency_s: f64,
    response_s: f64,
    regime: u32,
    activity: u32,
) -> PyResult<SimulatedEventSession> {
    const F: &str = "simulate_event_session";
    let sizes = slice(F, "group_sizes", &group_sizes)?;
    let gains = slice(F, "group_gains", &group_gains)?;
    if sizes.len() != gains.len() {
        return Err(value_err(F, "one gain per group"));
    }
    if !(fs_hz > 0.0 && duration_s > 0.0 && mean_iti_s > min_iti_s && min_iti_s >= 0.0) {
        return Err(value_err(
            F,
            "the frame rate and duration must be positive and the mean interval above the shortest",
        ));
    }
    let regime = match regime {
        0 => EventSimSpec::default().regime,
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
    let spec = EventSimSpec {
        seed,
        fs_hz,
        duration_s,
        timing: EventTiming::Random {
            mean_iti_s,
            min_iti_s,
        },
        groups: sizes
            .iter()
            .zip(gains)
            .map(|(&n, &gain)| ResponseGroup {
                n: n as usize,
                gain,
                latency_s,
                duration_s: response_s,
            })
            .collect(),
        regime,
        activity,
        ..EventSimSpec::default()
    };
    Ok(SimulatedEventSession(py.detach(|| simulate_events(&spec))))
}

/// The PETH results of one event set ([`PethResult`]); curve arrays are
/// cells × bins and `trial_diffs` cells × events, flat and cell-major.
#[pyclass(frozen)]
struct PethCells(PethResult);

macro_rules! f64_getters {
    ($($name:ident),* $(,)?) => {
        #[pymethods]
        impl PethCells {
            $(
                #[doc = concat!("`", stringify!($name), "` of the result (see `PethResult`).")]
                #[getter]
                fn $name<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<f64>> {
                    PyArray1::from_slice(py, &self.0.$name)
                }
            )*
            /// Frame rate the windows were converted with, Hz.
            #[getter]
            fn fs_hz(&self) -> f64 {
                self.0.fs_hz
            }
            /// Curve bins.
            #[getter]
            fn n_bins(&self) -> usize {
                self.0.geometry.n_bins()
            }
            /// Event times given.
            #[getter]
            fn n_events_given(&self) -> u32 {
                self.0.n_events_given
            }
            /// Dropped: outside the recording.
            #[getter]
            fn n_outside(&self) -> u32 {
                self.0.n_outside
            }
            /// Dropped: the event window does not fit inside the session.
            #[getter]
            fn n_edge(&self) -> u32 {
                self.0.n_edge
            }
            /// Dropped: overlapping the previous kept event's window.
            #[getter]
            fn n_overlap(&self) -> u32 {
                self.0.n_overlap
            }
            /// Frames of the events analysed.
            #[getter]
            fn event_frames<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<u32>> {
                PyArray1::from_slice(py, &self.0.event_frames)
            }
            /// Whether enough events were kept to analyse.
            #[getter]
            fn enough_events(&self) -> bool {
                self.0.enough_events
            }
            /// Period of the analysed events, s, when strictly periodic;
            /// `NaN` otherwise (see `PethResult`).
            #[getter]
            fn period_s(&self) -> f64 {
                self.0.period_s
            }
            /// Seconds between the baseline's end and the response's start
            /// when the baseline ends first, else 0 (see `PethResult`).
            #[getter]
            fn baseline_gap_s(&self) -> f64 {
                self.0.baseline_gap_s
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
            /// Hash of the null plan (0 when none ran).
            #[getter]
            fn plan_hash(&self) -> u64 {
                self.0.plan_hash
            }
            /// 1 for a responsive cell, 0 otherwise.
            #[getter]
            fn responsive<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<u8>> {
                let v: Vec<u8> = self.0.responsive.iter().map(|&b| u8::from(b)).collect();
                PyArray1::from_vec(py, v)
            }
            /// Sign of the excursion that set the latency (1, −1, 0 none).
            #[getter]
            fn latency_sign<'py>(&self, py: Python<'py>) -> Bound<'py, PyArray1<i8>> {
                PyArray1::from_slice(py, &self.0.latency_sign)
            }
        }
    };
}

f64_getters!(
    bin_times_s,
    response,
    response_t,
    response_p,
    response_p_adj,
    response_null_mean,
    response_null_sd,
    modulation_index,
    trial_diffs,
    curve,
    curve_sem,
    null_mean,
    band_lo,
    band_hi,
    sim_threshold,
    latency_s,
);

/// Runs the PETH analysis of one event set ([`crate::peth::analyze`]).
/// `activity` is `n_cells` rows of one sample per neural frame, flat;
/// `events_s` are neural-clock times; `params_json` a partial `CabanaParams`
/// object; `analysis` the stable id keying the null plan. The GIL is released
/// while it runs.
#[pyfunction]
fn peth(
    py: Python<'_>,
    activity: PyReadonlyArray1<'_, f64>,
    n_cells: usize,
    neural_t: PyReadonlyArray1<'_, f64>,
    events_s: PyReadonlyArray1<'_, f64>,
    params_json: &str,
    analysis: u32,
) -> PyResult<PethCells> {
    const F: &str = "peth";
    let params: CabanaParams = serde_json::from_str(params_json).map_err(|e| json_err(F, e))?;
    let input = PethInput {
        activity: slice(F, "activity", &activity)?,
        n_cells,
        neural_t: slice(F, "neural_t", &neural_t)?,
        events_s: slice(F, "events_s", &events_s)?,
    };
    py.detach(|| analyze(&input, &params, analysis, &mut |_| Control::Continue))
        .map(PethCells)
        .map_err(|e| value_err(F, e))
}

/// Adds the PETH calls to `m` (`calab._native._cabana`).
pub(crate) fn register(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_class::<SimulatedEventSession>()?;
    m.add_class::<PethCells>()?;
    m.add_function(wrap_pyfunction!(peth_analysis_id, m)?)?;
    m.add_function(wrap_pyfunction!(peth_epoch_events, m)?)?;
    m.add_function(wrap_pyfunction!(peth_label_events, m)?)?;
    m.add_function(wrap_pyfunction!(camera_to_neural, m)?)?;
    m.add_function(wrap_pyfunction!(simulate_event_session, m)?)?;
    m.add_function(wrap_pyfunction!(peth, m)?)?;
    Ok(())
}

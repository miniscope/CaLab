//! The WASM surface of the PETH analysis: event times from epochs or
//! per-frame labels, the event simulator and the analysis of one event set.
//! Camera-clock times go through `cameraToNeural` (`js_preprocess.rs`) first.
//! The logic is [`crate::peth`]; nothing is computed here.

use wasm_bindgen::prelude::*;

use crate::js_util::{js_err, progress_hook};
use crate::params::CabanaParams;
use crate::peth::{
    analyze, epoch_events, label_events, plan_events, Edge, EventPlan, FoundEvents, PethInput,
    PethResult, PETH_ANALYSIS_ID,
};
use crate::simulate::{ActivityKind, Regime};
use crate::simulate_events::{
    simulate_events, EventSimSession, EventSimSpec, EventTiming, ResponseGroup,
};

fn edge_of(func: &str, edge: u32) -> Result<Edge, JsError> {
    match edge {
        0 => Ok(Edge::Onset),
        1 => Ok(Edge::Offset),
        e => Err(js_err(
            func,
            format!("unknown edge {e} (0 onset, 1 offset)"),
        )),
    }
}

/// The analysis id the app keys its PETH runs with ([`PETH_ANALYSIS_ID`]).
#[wasm_bindgen(js_name = pethAnalysisId)]
pub fn peth_analysis_id() -> u32 {
    PETH_ANALYSIS_ID
}

/// Event times and the epochs or runs that gave none ([`FoundEvents`]).
#[wasm_bindgen]
pub struct EventTimes(FoundEvents);

#[wasm_bindgen]
impl EventTimes {
    /// Event times, s.
    #[wasm_bindgen(getter)]
    pub fn times(&self) -> Vec<f64> {
        self.0.times_s.clone()
    }
    /// Epochs or runs shorter than the shortest epoch.
    #[wasm_bindgen(getter, js_name = nShort)]
    pub fn n_short(&self) -> u32 {
        self.0.n_short
    }
    /// Epochs or runs that start too soon after the previous one ended.
    #[wasm_bindgen(getter, js_name = nClose)]
    pub fn n_close(&self) -> u32 {
        self.0.n_close
    }
}

/// Onsets (`edge` 0) or offsets (1) of epochs `[start, stop)` s
/// ([`crate::peth::epoch_events`]).
#[wasm_bindgen(js_name = pethEpochEvents)]
pub fn peth_epoch_events(
    starts_s: &[f64],
    stops_s: &[f64],
    edge: u32,
    min_epoch_s: f64,
    min_gap_s: f64,
) -> Result<EventTimes, JsError> {
    let f = "pethEpochEvents";
    epoch_events(starts_s, stops_s, edge_of(f, edge)?, min_epoch_s, min_gap_s)
        .map(EventTimes)
        .map_err(|e| js_err(f, e))
}

/// Onsets (`edge` 0) or offsets (1) of the runs of a per-frame label on the
/// neural frames ([`crate::peth::label_events`]).
#[wasm_bindgen(js_name = pethLabelEvents)]
pub fn peth_label_events(
    on: &[u8],
    neural_t: &[f64],
    edge: u32,
    min_epoch_s: f64,
    min_gap_s: f64,
) -> Result<EventTimes, JsError> {
    let f = "pethLabelEvents";
    label_events(on, neural_t, edge_of(f, edge)?, min_epoch_s, min_gap_s)
        .map(EventTimes)
        .map_err(|e| js_err(f, e))
}

/// The events a PETH run would analyse ([`crate::peth::plan_events`]).
#[wasm_bindgen]
pub struct PethEventPlan(EventPlan);

#[wasm_bindgen]
impl PethEventPlan {
    /// Frames of the events inside the recording, ascending.
    #[wasm_bindgen(getter)]
    pub fn aligned(&self) -> Vec<u32> {
        self.0.aligned.clone()
    }
    /// Frames of the events kept, ascending.
    #[wasm_bindgen(getter)]
    pub fn kept(&self) -> Vec<u32> {
        self.0.kept.clone()
    }
    /// Dropped: outside the recording.
    #[wasm_bindgen(getter, js_name = nOutside)]
    pub fn n_outside(&self) -> u32 {
        self.0.n_outside
    }
    /// Dropped: the window does not fit inside the session.
    #[wasm_bindgen(getter, js_name = nEdge)]
    pub fn n_edge(&self) -> u32 {
        self.0.n_edge
    }
    /// Dropped: the window overlaps the last kept one.
    #[wasm_bindgen(getter, js_name = nOverlap)]
    pub fn n_overlap(&self) -> u32 {
        self.0.n_overlap
    }
    /// Enough events kept to test.
    #[wasm_bindgen(getter, js_name = enoughEvents)]
    pub fn enough_events(&self) -> bool {
        self.0.enough_events
    }
}

/// The events of `eventsS` (s, neural clock) a PETH run on frames `neuralT`
/// with `paramsJson` (a partial `CabanaParams`) would keep.
#[wasm_bindgen(js_name = pethEventPlan)]
pub fn peth_event_plan(
    events_s: &[f64],
    neural_t: &[f64],
    params_json: &str,
) -> Result<PethEventPlan, JsError> {
    let f = "pethEventPlan";
    let params: CabanaParams = serde_json::from_str(params_json).map_err(|e| js_err(f, e))?;
    plan_events(events_s, neural_t, &params.peth)
        .map(PethEventPlan)
        .map_err(|e| js_err(f, e))
}

/// A simulated session with events ([`crate::simulate_events`]).
#[wasm_bindgen]
pub struct SimulatedEventSession(EventSimSession);

#[wasm_bindgen]
impl SimulatedEventSession {
    /// Activity, cells × frames, cell-major.
    #[wasm_bindgen(getter)]
    pub fn activity(&self) -> Vec<f64> {
        self.0.activity.clone()
    }
    /// Cells.
    #[wasm_bindgen(getter, js_name = nCells)]
    pub fn n_cells(&self) -> u32 {
        self.0.n_cells as u32
    }
    /// Neural frame times, s.
    #[wasm_bindgen(getter, js_name = neuralT)]
    pub fn neural_t(&self) -> Vec<f64> {
        self.0.neural_t.clone()
    }
    /// Event times, s.
    #[wasm_bindgen(getter, js_name = eventsS)]
    pub fn events_s(&self) -> Vec<f64> {
        self.0.events_s.clone()
    }
}

/// Simulates a session with the event simulator's defaults and these
/// settings: random events of mean interval `meanItiS` and shortest interval
/// `minItiS`; cell groups `groupSizes[i]` cells of gain `groupGains[i]`, each
/// responding `latencyS` after an event for `responseS`; `regime` 0 = Markov
/// bursts, 1 = Poisson; `activity` 0 = events, 1 = calcium (0.6 s decay,
/// noise 0.2).
#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = simulateEventSession)]
pub fn simulate_event_session(
    seed: u64,
    fs_hz: f64,
    duration_s: f64,
    mean_iti_s: f64,
    min_iti_s: f64,
    group_sizes: &[u32],
    group_gains: &[f64],
    latency_s: f64,
    response_s: f64,
    regime: u32,
    activity: u32,
) -> Result<SimulatedEventSession, JsError> {
    let f = "simulateEventSession";
    if group_sizes.len() != group_gains.len() {
        return Err(js_err(f, "one gain per group"));
    }
    if !(fs_hz > 0.0 && duration_s > 0.0 && mean_iti_s > min_iti_s && min_iti_s >= 0.0) {
        return Err(js_err(
            f,
            "the frame rate and duration must be positive and the mean interval above the shortest",
        ));
    }
    let regime = match regime {
        0 => EventSimSpec::default().regime,
        1 => Regime::Poisson,
        r => return Err(js_err(f, format!("unknown regime {r}"))),
    };
    let activity = match activity {
        0 => ActivityKind::Events,
        1 => ActivityKind::Calcium {
            decay_s: 0.6,
            noise_sd: 0.2,
        },
        a => return Err(js_err(f, format!("unknown activity {a}"))),
    };
    Ok(SimulatedEventSession(simulate_events(&EventSimSpec {
        seed,
        fs_hz,
        duration_s,
        timing: EventTiming::Random {
            mean_iti_s,
            min_iti_s,
        },
        groups: group_sizes
            .iter()
            .zip(group_gains)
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
    })))
}

/// The PETH results of one event set ([`PethResult`]). Curve arrays are
/// cells × bins, cell-major.
#[wasm_bindgen]
pub struct PethCells(PethResult);

#[wasm_bindgen]
impl PethCells {
    /// Frame rate the windows were converted with, Hz.
    #[wasm_bindgen(getter, js_name = fsHz)]
    pub fn fs_hz(&self) -> f64 {
        self.0.fs_hz
    }
    /// Curve bins.
    #[wasm_bindgen(getter, js_name = nBins)]
    pub fn n_bins(&self) -> u32 {
        self.0.geometry.n_bins() as u32
    }
    /// Start time of each curve bin relative to the event, s.
    #[wasm_bindgen(getter, js_name = binTimesS)]
    pub fn bin_times_s(&self) -> Vec<f64> {
        self.0.bin_times_s.clone()
    }
    /// Event times given.
    #[wasm_bindgen(getter, js_name = nEventsGiven)]
    pub fn n_events_given(&self) -> u32 {
        self.0.n_events_given
    }
    /// Dropped: outside the recording.
    #[wasm_bindgen(getter, js_name = nOutside)]
    pub fn n_outside(&self) -> u32 {
        self.0.n_outside
    }
    /// Dropped: the event window does not fit inside the session.
    #[wasm_bindgen(getter, js_name = nEdge)]
    pub fn n_edge(&self) -> u32 {
        self.0.n_edge
    }
    /// Dropped: overlapping the previous kept event's window.
    #[wasm_bindgen(getter, js_name = nOverlap)]
    pub fn n_overlap(&self) -> u32 {
        self.0.n_overlap
    }
    /// Frames of the events analysed.
    #[wasm_bindgen(getter, js_name = eventFrames)]
    pub fn event_frames(&self) -> Vec<u32> {
        self.0.event_frames.clone()
    }
    /// Whether enough events were kept to analyse.
    #[wasm_bindgen(getter, js_name = enoughEvents)]
    pub fn enough_events(&self) -> bool {
        self.0.enough_events
    }
    /// Period of the analysed events, s, when they are strictly periodic;
    /// `NaN` otherwise ([`PethResult::period_s`]).
    #[wasm_bindgen(getter, js_name = periodS)]
    pub fn period_s(&self) -> f64 {
        self.0.period_s
    }
    /// Seconds between the baseline's end and the response's start when the
    /// baseline ends first, else 0 ([`PethResult::baseline_gap_s`]).
    #[wasm_bindgen(getter, js_name = baselineGapS)]
    pub fn baseline_gap_s(&self) -> f64 {
        self.0.baseline_gap_s
    }
    /// Smallest shift of the null plan, s, as the rule chose it.
    #[wasm_bindgen(getter, js_name = minShiftS)]
    pub fn min_shift_s(&self) -> f64 {
        self.0.min_shift_s
    }
    /// How the smallest shift was set.
    #[wasm_bindgen(getter, js_name = minShiftNote)]
    pub fn min_shift_note(&self) -> String {
        self.0.min_shift_note.clone()
    }
    /// Smallest shift of the null plan, frames.
    #[wasm_bindgen(getter, js_name = minShiftFrames)]
    pub fn min_shift_frames(&self) -> u32 {
        self.0.min_shift_frames
    }
    /// Hash of the null plan (0 when none ran).
    #[wasm_bindgen(getter, js_name = planHash)]
    pub fn plan_hash(&self) -> u64 {
        self.0.plan_hash
    }
    /// Response per cell, activity units.
    #[wasm_bindgen(getter)]
    pub fn response(&self) -> Vec<f64> {
        self.0.response.clone()
    }
    /// The tested (studentised) response per cell.
    #[wasm_bindgen(getter, js_name = responseT)]
    pub fn response_t(&self) -> Vec<f64> {
        self.0.response_t.clone()
    }
    /// Its p-values.
    #[wasm_bindgen(getter, js_name = responseP)]
    pub fn response_p(&self) -> Vec<f64> {
        self.0.response_p.clone()
    }
    /// Its corrected p-values.
    #[wasm_bindgen(getter, js_name = responsePAdj)]
    pub fn response_p_adj(&self) -> Vec<f64> {
        self.0.response_p_adj.clone()
    }
    /// 1 for a responsive cell, 0 otherwise.
    #[wasm_bindgen(getter)]
    pub fn responsive(&self) -> Vec<u8> {
        self.0.responsive.iter().map(|&b| u8::from(b)).collect()
    }
    /// Mean of the response's null values per cell.
    #[wasm_bindgen(getter, js_name = responseNullMean)]
    pub fn response_null_mean(&self) -> Vec<f64> {
        self.0.response_null_mean.clone()
    }
    /// Standard deviation of the response's null values per cell.
    #[wasm_bindgen(getter, js_name = responseNullSd)]
    pub fn response_null_sd(&self) -> Vec<f64> {
        self.0.response_null_sd.clone()
    }
    /// Modulation index per cell, `(R − B) / (R + B)` of the event-averaged window means.
    #[wasm_bindgen(getter, js_name = modulationIndex)]
    pub fn modulation_index(&self) -> Vec<f64> {
        self.0.modulation_index.clone()
    }
    /// Per-event differences, cells × events.
    #[wasm_bindgen(getter, js_name = trialDiffs)]
    pub fn trial_diffs(&self) -> Vec<f64> {
        self.0.trial_diffs.clone()
    }
    /// The curve.
    #[wasm_bindgen(getter)]
    pub fn curve(&self) -> Vec<f64> {
        self.0.curve.clone()
    }
    /// Standard error of the curve over events.
    #[wasm_bindgen(getter, js_name = curveSem)]
    pub fn curve_sem(&self) -> Vec<f64> {
        self.0.curve_sem.clone()
    }
    /// Mean of the null curve.
    #[wasm_bindgen(getter, js_name = nullMean)]
    pub fn null_mean(&self) -> Vec<f64> {
        self.0.null_mean.clone()
    }
    /// Pointwise null band, lower edge.
    #[wasm_bindgen(getter, js_name = bandLo)]
    pub fn band_lo(&self) -> Vec<f64> {
        self.0.band_lo.clone()
    }
    /// Pointwise null band, upper edge.
    #[wasm_bindgen(getter, js_name = bandHi)]
    pub fn band_hi(&self) -> Vec<f64> {
        self.0.band_hi.clone()
    }
    /// The simultaneous threshold per cell, in standard errors.
    #[wasm_bindgen(getter, js_name = simThreshold)]
    pub fn sim_threshold(&self) -> Vec<f64> {
        self.0.sim_threshold.clone()
    }
    /// Latency per cell, s (`NaN`: none).
    #[wasm_bindgen(getter, js_name = latencyS)]
    pub fn latency_s(&self) -> Vec<f64> {
        self.0.latency_s.clone()
    }
    /// Sign of the excursion that set the latency.
    #[wasm_bindgen(getter, js_name = latencySign)]
    pub fn latency_sign(&self) -> Vec<i8> {
        self.0.latency_sign.clone()
    }
}

/// Runs the PETH analysis of one event set ([`crate::peth::analyze`]).
/// `activity` is `nCells` rows of one sample per neural frame; `eventsS` are
/// neural-clock times; `paramsJson` a partial `CabanaParams` object; `analysis`
/// the stable id keying the null plan. `onProgress(done, total)` is called
/// between batches of shuffles (surrogates over all cells); when it returns
/// `false` the run stops with an error.
#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = peth)]
pub fn peth_js(
    activity: &[f64],
    n_cells: u32,
    neural_t: &[f64],
    events_s: &[f64],
    params_json: &str,
    analysis: u32,
    on_progress: Option<js_sys::Function>,
) -> Result<PethCells, JsError> {
    let f = "peth";
    let params: CabanaParams = serde_json::from_str(params_json).map_err(|e| js_err(f, e))?;
    let input = PethInput {
        activity,
        n_cells: n_cells as usize,
        neural_t,
        events_s,
    };
    analyze(&input, &params, analysis, &mut progress_hook(on_progress))
        .map(PethCells)
        .map_err(|e| js_err(f, e))
}

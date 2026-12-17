//! The WASM surface of the auROC analysis: behaviour states from bouts or
//! labels (clock conversion included), the analysis, and the planted-state
//! simulator for the parity harness (`tests/wasm-auroc-parity.mjs`). The
//! logic is [`crate::states`] and [`crate::auroc`]; nothing is computed here.

use wasm_bindgen::prelude::*;

use crate::auroc::{analyze, comparisons_of, AurocInput, AurocResult, AUROC_ANALYSIS_ID};
use crate::js_util::{js_err, progress_hook};
use crate::params::CabanaParams;
use crate::preprocess::Clock;
use crate::sim_states::{simulate_states, StateCellGroup, StateSession, StateSimSpec};
use crate::simulate::{ActivityKind, Regime};
use crate::states::{Bout, States, TimeBase};

fn parse_params(func: &str, json: &str) -> Result<CabanaParams, JsError> {
    let p: CabanaParams = serde_json::from_str(json).map_err(|e| js_err(func, e))?;
    p.auroc.check().map_err(|e| js_err(func, e))?;
    Ok(p)
}

/// The analysis id the app keys its auROC runs with ([`AUROC_ANALYSIS_ID`]).
#[wasm_bindgen(js_name = aurocAnalysisId)]
pub fn auroc_analysis_id() -> u32 {
    AUROC_ANALYSIS_ID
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
#[wasm_bindgen(js_name = BehaviorStates)]
pub struct BehaviorStates(States);

#[wasm_bindgen(js_class = BehaviorStates)]
impl BehaviorStates {
    /// States.
    #[wasm_bindgen(getter, js_name = nStates)]
    pub fn n_states(&self) -> u32 {
        self.0.n_states as u32
    }
    /// Frames.
    #[wasm_bindgen(getter, js_name = nFrames)]
    pub fn n_frames(&self) -> u32 {
        self.0.n_frames as u32
    }
    /// `member[s · nFrames + t]` is 1 when state `s` holds at frame `t`.
    pub fn member(&self) -> Vec<u8> {
        self.0.member.clone()
    }
    /// 1 where the frame is scored.
    pub fn scored(&self) -> Vec<u8> {
        self.0.scored.clone()
    }
}

/// States from bouts `[start, stop)` (seconds) of state `boutState[i]`, on the
/// camera clock when `camera` (converted with `preprocess.clock` of
/// `paramsJson`) or else the neural clock.
#[wasm_bindgen(js_name = statesFromBouts)]
pub fn states_from_bouts(
    frame_t: &[f64],
    n_states: u32,
    bout_state: &[u32],
    bout_start_s: &[f64],
    bout_stop_s: &[f64],
    camera: bool,
    params_json: &str,
) -> Result<BehaviorStates, JsError> {
    const F: &str = "statesFromBouts";
    let p = parse_params(F, params_json)?;
    if bout_state.len() != bout_start_s.len() || bout_state.len() != bout_stop_s.len() {
        return Err(js_err(F, "one behavior, start and stop per bout"));
    }
    let bouts: Vec<Bout> = (0..bout_state.len())
        .map(|i| Bout {
            state: bout_state[i] as usize,
            start_s: bout_start_s[i],
            stop_s: bout_stop_s[i],
        })
        .collect();
    let (base, clock) = time_base(camera, &p);
    States::from_bouts(frame_t, n_states as usize, &bouts, base, clock)
        .map(BehaviorStates)
        .map_err(|e| js_err(F, e))
}

/// States from one label per sample (`-1` = unlabelled), the samples at
/// `sampleT` on the camera clock when `camera`, else the neural clock. A
/// label holds for at most `auroc.label_max_gap_s`.
#[wasm_bindgen(js_name = statesFromLabels)]
pub fn states_from_labels(
    frame_t: &[f64],
    n_states: u32,
    sample_t: &[f64],
    labels: &[i32],
    camera: bool,
    params_json: &str,
) -> Result<BehaviorStates, JsError> {
    const F: &str = "statesFromLabels";
    let p = parse_params(F, params_json)?;
    let (base, clock) = time_base(camera, &p);
    States::from_labels(
        frame_t,
        n_states as usize,
        sample_t,
        labels,
        base,
        clock,
        p.auroc.label_max_gap_s,
    )
    .map(BehaviorStates)
    .map_err(|e| js_err(F, e))
}

/// The auROC results of a session ([`AurocResult`]); comparison `j` in the
/// order `auroc.each_vs_rest` then `auroc.pairs` ask for them.
#[wasm_bindgen(js_name = AurocCells)]
pub struct AurocCells(AurocResult);

#[wasm_bindgen(js_class = AurocCells)]
impl AurocCells {
    /// Frames per sample: 1, or the frames of a time bin.
    #[wasm_bindgen(getter, js_name = framesPerBin)]
    pub fn frames_per_bin(&self) -> u32 {
        self.0.frames_per_bin
    }
    /// Samples analysed.
    #[wasm_bindgen(getter, js_name = nSamples)]
    pub fn n_samples(&self) -> u32 {
        self.0.n_samples
    }
    /// Scored bins left out because a state held in only part of them.
    #[wasm_bindgen(getter, js_name = nMixedDropped)]
    pub fn n_mixed_dropped(&self) -> u32 {
        self.0.n_mixed_dropped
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
    /// How the speed-matched null was made, as JSON; `null` under the
    /// circular shift.
    #[wasm_bindgen(getter, js_name = speedMatchJson)]
    pub fn speed_match_json(&self) -> String {
        self.0.speed_match_json()
    }
    /// How the bout shuffle moved the bouts, as JSON; `null` under the shift
    /// nulls.
    #[wasm_bindgen(getter, js_name = boutShuffleJson)]
    pub fn bout_shuffle_json(&self) -> String {
        self.0.bout_shuffle_json()
    }
    /// Smallest shift of the null plans, samples.
    #[wasm_bindgen(getter, js_name = minShiftSamples)]
    pub fn min_shift_samples(&self) -> u32 {
        self.0.min_shift_samples
    }
    /// Comparisons.
    #[wasm_bindgen(getter, js_name = nComparisons)]
    pub fn n_comparisons(&self) -> u32 {
        self.0.comparisons.len() as u32
    }
    /// The name of comparison `j` (`"<state> vs rest"`, `"<a> vs <b>"`).
    pub fn name(&self, j: u32) -> Result<String, JsError> {
        Ok(self.at(j)?.name.clone())
    }
    /// auROC per cell of comparison `j`.
    pub fn auroc(&self, j: u32) -> Result<Vec<f64>, JsError> {
        Ok(self.at(j)?.auroc.clone())
    }
    /// p-value per cell of comparison `j`.
    pub fn p(&self, j: u32) -> Result<Vec<f64>, JsError> {
        Ok(self.at(j)?.p.clone())
    }
    /// Corrected p-value per cell of comparison `j`.
    #[wasm_bindgen(js_name = pAdj)]
    pub fn p_adj(&self, j: u32) -> Result<Vec<f64>, JsError> {
        Ok(self.at(j)?.p_adj.clone())
    }
    /// Per cell of comparison `j`: the share of compared pairs with equal
    /// values (information only).
    #[wasm_bindgen(js_name = tiedPairs)]
    pub fn tied_pairs(&self, j: u32) -> Result<Vec<f64>, JsError> {
        Ok(self.at(j)?.tied_pairs.clone())
    }
    /// Per cell of comparison `j`: the mean of the finite null auROCs.
    #[wasm_bindgen(js_name = nullMean)]
    pub fn null_mean(&self, j: u32) -> Result<Vec<f64>, JsError> {
        Ok(self.at(j)?.null_mean.clone())
    }
    /// Per cell of comparison `j`: the sample standard deviation of the null auROCs.
    #[wasm_bindgen(js_name = nullSd)]
    pub fn null_sd(&self, j: u32) -> Result<Vec<f64>, JsError> {
        Ok(self.at(j)?.null_sd.clone())
    }
    /// Per cell of comparison `j`: the corrected auROC magnitude.
    #[wasm_bindgen(js_name = correctedMagnitude)]
    pub fn corrected_magnitude(&self, j: u32) -> Result<Vec<f64>, JsError> {
        Ok(self.at(j)?.corrected_magnitude.clone())
    }
    /// Per cell of comparison `j`: 1 higher in the state, −1 lower, 0 neither.
    pub fn selective(&self, j: u32) -> Result<Vec<i8>, JsError> {
        Ok(self.at(j)?.selective.clone())
    }
    /// Hash of comparison `j`'s null plan.
    #[wasm_bindgen(js_name = planHash)]
    pub fn plan_hash(&self, j: u32) -> Result<u64, JsError> {
        Ok(self.at(j)?.plan_hash)
    }
    /// Group sizes, pairs, shuffles, whether defined and the speed match of
    /// comparison `j`, as JSON.
    #[wasm_bindgen(js_name = infoJson)]
    pub fn info_json(&self, j: u32) -> Result<String, JsError> {
        Ok(self.at(j)?.info_json())
    }
}

impl AurocCells {
    fn at(&self, j: u32) -> Result<&crate::auroc::ComparisonResult, JsError> {
        self.0
            .comparisons
            .get(j as usize)
            .ok_or_else(|| js_err("AurocCells", format!("no comparison {j}")))
    }
}

/// Runs the auROC analysis ([`crate::auroc::analyze`]) for the comparisons
/// `paramsJson`'s `auroc` block asks for. `stateNames` has one name per state;
/// `speed` (cm/s per frame) is needed by the speed bands (and gives every comparison
/// its speed confound); `analysis` is the stable id keying the null plans.
/// `onProgress(done, total)` is called between batches of shuffles: every
/// comparison and cell is evaluated on each surrogate of the one shared plan,
/// so `total` is the number of shuffles; when it returns `false` the run
/// stops with an error.
#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = aurocCells)]
pub fn auroc_cells(
    activity: &[f64],
    n_cells: u32,
    fs_hz: f64,
    states: &BehaviorStates,
    state_names: Vec<String>,
    speed: Option<Vec<f64>>,
    params_json: &str,
    analysis: u32,
    on_progress: Option<js_sys::Function>,
) -> Result<AurocCells, JsError> {
    const F: &str = "aurocCells";
    let params = parse_params(F, params_json)?;
    let comparisons = comparisons_of(&params, &state_names).map_err(|e| js_err(F, e))?;
    let input = AurocInput {
        activity,
        n_cells: n_cells as usize,
        fs_hz,
        states: &states.0,
        state_names: &state_names,
        speed: speed.as_deref(),
    };
    analyze(
        &input,
        &comparisons,
        &params,
        analysis,
        &mut progress_hook(on_progress),
    )
    .map(AurocCells)
    .map_err(|e| js_err(F, e))
}

/// A simulated session of states, speed and cells ([`crate::sim_states`]).
#[wasm_bindgen(js_name = SimulatedStateSession)]
pub struct SimulatedStateSession(StateSession);

#[wasm_bindgen(js_class = SimulatedStateSession)]
impl SimulatedStateSession {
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
    /// Frame rate, Hz.
    #[wasm_bindgen(getter, js_name = fsHz)]
    pub fn fs_hz(&self) -> f64 {
        self.0.fs_hz
    }
    /// Speed per frame, cm/s.
    #[wasm_bindgen(getter, js_name = speedCmS)]
    pub fn speed_cm_s(&self) -> Vec<f64> {
        self.0.speed_cm_s.clone()
    }
    /// The state of each frame.
    #[wasm_bindgen(getter)]
    pub fn state(&self) -> Vec<u32> {
        self.0.state.iter().map(|&s| s as u32).collect()
    }
    /// The states as the analysis reads them.
    #[wasm_bindgen(getter)]
    pub fn states(&self) -> BehaviorStates {
        BehaviorStates(self.0.states.clone())
    }
}

/// Simulates a session with the simulator's defaults and these settings:
/// mean speed per state `speedMeans` (cm/s; its length is the number of
/// states); cell groups of `groupSizes[i]` cells tuned to state 1 with state
/// gain `stateGains[i]` and speed gain `speedGains[i]`; `regime` 0 = Markov
/// bursts, 1 = Poisson; `activity` 0 = events, 1 = calcium (0.6 s decay,
/// noise 0.2).
#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = simulateStateSession)]
pub fn simulate_state_session(
    seed: u64,
    fs_hz: f64,
    duration_s: f64,
    speed_means: &[f64],
    group_sizes: &[u32],
    state_gains: &[f64],
    speed_gains: &[f64],
    regime: u32,
    activity: u32,
) -> Result<SimulatedStateSession, JsError> {
    const F: &str = "simulateStateSession";
    if group_sizes.len() != state_gains.len() || group_sizes.len() != speed_gains.len() {
        return Err(js_err(F, "one behavior gain and speed gain per group"));
    }
    if speed_means.len() < 2 {
        return Err(js_err(F, "at least two behaviors"));
    }
    if !(fs_hz > 0.0 && duration_s > 0.0) {
        return Err(js_err(F, "the frame rate and duration must be positive"));
    }
    let regime = match regime {
        0 => StateSimSpec::default().regime,
        1 => Regime::Poisson,
        r => return Err(js_err(F, format!("unknown regime {r}"))),
    };
    let activity = match activity {
        0 => ActivityKind::Events,
        1 => ActivityKind::Calcium {
            decay_s: 0.6,
            noise_sd: 0.2,
        },
        a => return Err(js_err(F, format!("unknown activity {a}"))),
    };
    Ok(SimulatedStateSession(simulate_states(&StateSimSpec {
        seed,
        fs_hz,
        duration_s,
        speed_mean_cm_s: speed_means.to_vec(),
        groups: (0..group_sizes.len())
            .map(|i| StateCellGroup {
                n: group_sizes[i] as usize,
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

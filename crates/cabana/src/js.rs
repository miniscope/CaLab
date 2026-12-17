//! The WASM surface. It exposes the streams, null plans, p-values, the
//! simulator and the place-cell analysis to the native-vs-WASM parity harness
//! (`tests/wasm-parity.mjs`) and, through the app's adapter, to the browser.
//! Seeds and hashes cross as `BigInt`.

use wasm_bindgen::prelude::*;

use crate::js_util::{js_err, progress_hook};
use crate::kernels::grid::Arena;
use crate::nullplan::{circular_shift_plan, plan_hash, CircularSpec};
use crate::params::CabanaParams;
use crate::place::{analyze, PlaceInput, PlaceResult, PLACE_ANALYSIS_ID};
use crate::rng::{stream, StreamKind, RNG_VERSION};
use crate::simulate::{simulate, ActivityKind, CellGroup, Regime, SimSession, SimSpec};
use crate::stats::{p_value, NullCounts, Tail};

/// The crate version, so the app can report the core's.
#[wasm_bindgen(js_name = cabanaVersion)]
pub fn cabana_version() -> String {
    crate::CABANA_VERSION.to_string()
}

/// The analysis id the app keys its place-cell run with ([`PLACE_ANALYSIS_ID`]).
#[wasm_bindgen(js_name = placeAnalysisId)]
pub fn place_analysis_id() -> u32 {
    PLACE_ANALYSIS_ID
}

/// The version of the random stream layout ([`RNG_VERSION`]).
#[wasm_bindgen(js_name = rngVersion)]
pub fn rng_version() -> u32 {
    RNG_VERSION
}

/// Draw `draw` of surrogate `surrogate` in the shift-plan stream of
/// `(seed, analysis)`, 64 bits.
#[wasm_bindgen(js_name = shiftStreamDraw)]
pub fn shift_stream_draw(seed: u64, analysis: u32, surrogate: u32, draw: u32) -> u64 {
    stream(seed, analysis, StreamKind::ShiftPlan).u64(surrogate, draw)
}

/// Position `i` of the keyed permutation of `0..domain` in the shift-plan
/// stream of `(seed, analysis)`.
#[wasm_bindgen(js_name = shiftStreamPermuteIndex)]
pub fn shift_stream_permute_index(seed: u64, analysis: u32, i: u32, domain: u32) -> u32 {
    stream(seed, analysis, StreamKind::ShiftPlan).permute_index(i, domain)
}

/// The circular-shift plan of `(seed, analysis)`: one shift per shuffle.
#[wasm_bindgen(js_name = circularShiftPlan)]
pub fn circular_shift_plan_js(
    seed: u64,
    analysis: u32,
    n_frames: u32,
    min_shift: u32,
    n_shuffles: u32,
) -> Result<Vec<u32>, JsError> {
    let spec = CircularSpec {
        n_frames,
        min_shift,
        n_shuffles,
    };
    circular_shift_plan(&stream(seed, analysis, StreamKind::ShiftPlan), &spec)
        .map(|p| p.shifts)
        .map_err(|e| js_err("circularShiftPlan", e))
}

/// The hash a run record keeps for a plan.
#[wasm_bindgen(js_name = planHash)]
pub fn plan_hash_js(plan: &[u32]) -> u64 {
    plan_hash(plan)
}

/// The p-value of null counts: `tail` is 0 (upper), 1 (lower) or 2 (two-sided).
#[wasm_bindgen(js_name = pValue)]
pub fn p_value_js(ge: u32, le: u32, n_valid: u32, tail: u32) -> Result<f64, JsError> {
    let tail = match tail {
        0 => Tail::Upper,
        1 => Tail::Lower,
        2 => Tail::Two,
        t => return Err(js_err("pValue", format!("unknown tail {t}"))),
    };
    Ok(p_value(NullCounts { ge, le, n_valid }, tail))
}

/// A simulated session ([`crate::simulate`]).
#[wasm_bindgen]
pub struct SimulatedSession(SimSession);

#[wasm_bindgen]
impl SimulatedSession {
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
    /// Position per frame, cm.
    #[wasm_bindgen(getter, js_name = xCm)]
    pub fn x_cm(&self) -> Vec<f64> {
        self.0.x_cm.clone()
    }
    /// Position per frame, cm.
    #[wasm_bindgen(getter, js_name = yCm)]
    pub fn y_cm(&self) -> Vec<f64> {
        self.0.y_cm.clone()
    }
    /// Speed per frame, cm/s.
    #[wasm_bindgen(getter, js_name = speedCmS)]
    pub fn speed_cm_s(&self) -> Vec<f64> {
        self.0.speed_cm_s.clone()
    }
    /// The speed mask of the session at the default minimum speed: 1 where moving.
    #[wasm_bindgen(getter)]
    pub fn moving(&self) -> Vec<u8> {
        self.0.moving.clone()
    }
    /// The arena, `[x_min, x_max, y_min, y_max]` cm.
    #[wasm_bindgen(getter)]
    pub fn arena(&self) -> Vec<f64> {
        let a = self.0.arena;
        vec![a.x_min_cm, a.x_max_cm, a.y_min_cm, a.y_max_cm]
    }
}

/// Simulates a session with the simulator's defaults and these settings:
/// cell groups `groupSizes[i]` cells of gain `groupGains[i]`; `regime` 0 =
/// Markov bursts, 1 = Poisson; `activity` 0 = events, 1 = calcium (0.6 s
/// decay, noise 0.2).
#[wasm_bindgen(js_name = simulatePlaceSession)]
pub fn simulate_place_session(
    seed: u64,
    fs_hz: f64,
    duration_s: f64,
    group_sizes: &[u32],
    group_gains: &[f64],
    regime: u32,
    activity: u32,
) -> Result<SimulatedSession, JsError> {
    let f = "simulatePlaceSession";
    if group_sizes.len() != group_gains.len() {
        return Err(js_err(f, "one gain per group"));
    }
    let regime = match regime {
        0 => SimSpec::default().regime,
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
    if !(fs_hz > 0.0 && duration_s > 0.0) {
        return Err(js_err(f, "the frame rate and duration must be positive"));
    }
    Ok(SimulatedSession(simulate(&SimSpec {
        seed,
        fs_hz,
        duration_s,
        groups: group_sizes
            .iter()
            .zip(group_gains)
            .map(|(&n, &gain)| CellGroup {
                n: n as usize,
                gain,
            })
            .collect(),
        regime,
        activity,
        ..SimSpec::default()
    })))
}

/// The place-cell results of a session ([`PlaceResult`]).
#[wasm_bindgen]
pub struct PlaceCells(PlaceResult);

#[wasm_bindgen]
impl PlaceCells {
    /// Smoothing width used, cm.
    #[wasm_bindgen(getter, js_name = sigmaCm)]
    pub fn sigma_cm(&self) -> f64 {
        self.0.sigma_cm
    }
    /// How the smoothing width was set.
    #[wasm_bindgen(getter, js_name = smoothNote)]
    pub fn smooth_note(&self) -> String {
        self.0.smooth_note.clone()
    }
    /// Shuffles run.
    #[wasm_bindgen(getter, js_name = nShuffles)]
    pub fn n_shuffles(&self) -> u32 {
        self.0.n_shuffles
    }
    /// Bin size, cm.
    #[wasm_bindgen(getter, js_name = binCm)]
    pub fn bin_cm(&self) -> f64 {
        self.0.bin_cm
    }
    /// Bins along x.
    #[wasm_bindgen(getter, js_name = gridNx)]
    pub fn grid_nx(&self) -> u32 {
        self.0.grid_nx as u32
    }
    /// Bins along y.
    #[wasm_bindgen(getter, js_name = gridNy)]
    pub fn grid_ny(&self) -> u32 {
        self.0.grid_ny as u32
    }
    /// Cells with a non-finite sample.
    #[wasm_bindgen(getter, js_name = cellsNonfinite)]
    pub fn cells_nonfinite(&self) -> u32 {
        self.0.cells_nonfinite
    }
    /// Seconds in each bin.
    #[wasm_bindgen(getter, js_name = occupancyS)]
    pub fn occupancy_s(&self) -> Vec<f64> {
        self.0.occupancy_s.clone()
    }
    /// Observed rate maps of the full session, cells × bins, `NaN` at invalid bins.
    #[wasm_bindgen(getter, js_name = rateMaps)]
    pub fn rate_maps(&self) -> Vec<f64> {
        self.0.rate_maps.clone()
    }
    /// Observed rate maps of the first stability half, cells × bins.
    #[wasm_bindgen(getter, js_name = rateMapsA)]
    pub fn rate_maps_a(&self) -> Vec<f64> {
        self.0.rate_maps_a.clone()
    }
    /// Observed rate maps of the second stability half, cells × bins.
    #[wasm_bindgen(getter, js_name = rateMapsB)]
    pub fn rate_maps_b(&self) -> Vec<f64> {
        self.0.rate_maps_b.clone()
    }
    /// Place fields, flattened: per field `[cell, area_cm2, peak_rate, centre_x_cm, centre_y_cm]`.
    #[wasm_bindgen(getter)]
    pub fn fields(&self) -> Vec<f64> {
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
        out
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
    /// Hash of the null plan.
    #[wasm_bindgen(getter, js_name = planHash)]
    pub fn plan_hash(&self) -> u64 {
        self.0.plan_hash
    }
    /// Spatial information per cell, bits per unit of activity.
    #[wasm_bindgen(getter)]
    pub fn information(&self) -> Vec<f64> {
        self.0.information.clone()
    }
    /// Its p-values.
    #[wasm_bindgen(getter, js_name = informationP)]
    pub fn information_p(&self) -> Vec<f64> {
        self.0.information_p.clone()
    }
    /// Its corrected p-values.
    #[wasm_bindgen(getter, js_name = informationPAdj)]
    pub fn information_p_adj(&self) -> Vec<f64> {
        self.0.information_p_adj.clone()
    }
    /// Map stability per cell.
    #[wasm_bindgen(getter)]
    pub fn stability(&self) -> Vec<f64> {
        self.0.stability.clone()
    }
    /// Its p-values.
    #[wasm_bindgen(getter, js_name = stabilityP)]
    pub fn stability_p(&self) -> Vec<f64> {
        self.0.stability_p.clone()
    }
    /// Its corrected p-values.
    #[wasm_bindgen(getter, js_name = stabilityPAdj)]
    pub fn stability_p_adj(&self) -> Vec<f64> {
        self.0.stability_p_adj.clone()
    }
    /// Field ratio per cell: mean rate in the fields over mean rate outside.
    #[wasm_bindgen(getter, js_name = fieldRatio)]
    pub fn field_ratio(&self) -> Vec<f64> {
        self.0.field_ratio.clone()
    }
    /// Its p-values.
    #[wasm_bindgen(getter, js_name = fieldP)]
    pub fn field_p(&self) -> Vec<f64> {
        self.0.field_p.clone()
    }
    /// Its corrected p-values.
    #[wasm_bindgen(getter, js_name = fieldPAdj)]
    pub fn field_p_adj(&self) -> Vec<f64> {
        self.0.field_p_adj.clone()
    }
    /// Information minus the mean of its null, per cell.
    #[wasm_bindgen(getter, js_name = informationBiasCorrected)]
    pub fn information_bias_corrected(&self) -> Vec<f64> {
        self.0.information_bias_corrected.clone()
    }
    /// Stability minus the mean of its null, per cell.
    #[wasm_bindgen(getter, js_name = stabilityBiasCorrected)]
    pub fn stability_bias_corrected(&self) -> Vec<f64> {
        self.0.stability_bias_corrected.clone()
    }
    /// Field ratio minus the mean of its null, per cell.
    #[wasm_bindgen(getter, js_name = fieldBiasCorrected)]
    pub fn field_bias_corrected(&self) -> Vec<f64> {
        self.0.field_bias_corrected.clone()
    }
    /// Frames that count: moving and in a bin of the grid.
    #[wasm_bindgen(getter, js_name = nFramesUsed)]
    pub fn n_frames_used(&self) -> u32 {
        self.0.n_frames_used
    }
    /// Per cell, the counted frames with activity above 0.
    #[wasm_bindgen(getter, js_name = nEventsUsed)]
    pub fn n_events_used(&self) -> Vec<u32> {
        self.0.n_events_used.clone()
    }
    /// 1 for a place cell, 0 otherwise.
    #[wasm_bindgen(getter, js_name = isPlace)]
    pub fn is_place(&self) -> Vec<u8> {
        self.0.is_place.iter().map(|&b| u8::from(b)).collect()
    }
    /// Place fields per cell.
    #[wasm_bindgen(getter, js_name = nFields)]
    pub fn n_fields(&self) -> Vec<u32> {
        self.0.fields.iter().map(|f| f.len() as u32).collect()
    }
}

/// Runs the place-cell analysis ([`crate::place::analyze`]). `moving` is 1 per
/// frame the animal moves (the preprocessing speed mask); `arena` is
/// `[x_min, x_max, y_min, y_max]` cm; `paramsJson` a partial
/// `CabanaParams` object (missing fields take their defaults); `analysis` the
/// stable id keying the null plan (the app passes [`place_analysis_id`]).
/// `onProgress(done, total)` is called between batches of shuffles; when it
/// returns `false` the run stops with an error.
#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = placeCells)]
pub fn place_cells(
    activity: &[f64],
    n_cells: u32,
    fs_hz: f64,
    x_cm: &[f64],
    y_cm: &[f64],
    moving: &[u8],
    arena: &[f64],
    params_json: &str,
    analysis: u32,
    on_progress: Option<js_sys::Function>,
) -> Result<PlaceCells, JsError> {
    let f = "placeCells";
    let params: CabanaParams = serde_json::from_str(params_json).map_err(|e| js_err(f, e))?;
    let &[x_min_cm, x_max_cm, y_min_cm, y_max_cm] = arena else {
        return Err(js_err(f, "the arena is [x_min, x_max, y_min, y_max]"));
    };
    let input = PlaceInput {
        activity,
        n_cells: n_cells as usize,
        fs_hz,
        x_cm,
        y_cm,
        moving,
        arena: Arena {
            x_min_cm,
            x_max_cm,
            y_min_cm,
            y_max_cm,
        },
    };
    let mut on_batch = progress_hook(on_progress);
    analyze(&input, &params, analysis, &mut on_batch)
        .map(PlaceCells)
        .map_err(|e| js_err(f, e))
}

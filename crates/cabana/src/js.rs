//! The WASM surface. It exposes the streams, null plans and p-values to the
//! native-vs-WASM parity harness (`tests/wasm-parity.mjs`) and, through the
//! app's adapter, to the browser. Seeds cross as `BigInt`.

use wasm_bindgen::prelude::*;

use crate::js_util::js_err;
use crate::nullplan::{circular_shift_plan, plan_hash, CircularSpec};
use crate::rng::{stream, StreamKind, RNG_VERSION};
use crate::stats::{p_value, NullCounts, Tail};

/// The crate version, so the app can report the core's.
#[wasm_bindgen(js_name = cabanaVersion)]
pub fn cabana_version() -> String {
    crate::CABANA_VERSION.to_string()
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

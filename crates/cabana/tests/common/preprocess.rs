//! The reference of the preprocessing native-vs-WASM parity cases: fills
//! the outputs of every case of `tests/fixtures/preprocess.json` from its
//! inputs with the native code. `examples/preprocess_fixture.rs` writes the
//! result, `tests/preprocess_parity.rs` checks the checked-in file against
//! it, and `tests/wasm-preprocess-parity.mjs` checks the WASM build against
//! the same file.
//!
//! A `null` input is `NaN`; every float output is the hex of its IEEE bits
//! (16 digits), the info block is the JSON text both builds produce.

use calab_cabana::params::preprocess::Preprocess;
use calab_cabana::preprocess::{preprocess_behavior, BehaviorInput, PositionUnits};
use serde_json::{json, Value};

fn series(v: &Value) -> Vec<f64> {
    v.as_array()
        .expect("an array")
        .iter()
        .map(|x| x.as_f64().unwrap_or(f64::NAN))
        .collect()
}

fn bits(v: &[f64]) -> Vec<String> {
    v.iter().map(|x| format!("{:016x}", x.to_bits())).collect()
}

/// `fixture` with every case's `out` recomputed from its inputs.
pub fn recompute(fixture: &Value) -> Value {
    let mut out = fixture.clone();
    for case in out["cases"].as_array_mut().expect("cases") {
        let params: Preprocess =
            serde_json::from_value(case["params"].clone()).expect("preprocess params");
        let (neural_t, camera_t) = (series(&case["neural_t"]), series(&case["camera_t"]));
        let (x, y) = (series(&case["x"]), series(&case["y"]));
        let units = match case["units"].as_str().expect("units") {
            "px" => PositionUnits::Px,
            _ => PositionUnits::Cm,
        };
        let r = preprocess_behavior(
            &BehaviorInput {
                neural_t: &neural_t,
                camera_t: &camera_t,
                x: &x,
                y: &y,
                units,
                frames: None,
            },
            &params,
        )
        .expect("the case preprocesses");
        case["out"] = json!({
            "x_cm": bits(&r.x_cm),
            "y_cm": bits(&r.y_cm),
            "speed_cm_s": bits(&r.speed_cm_s),
            "bin": r.bin,
            "tracked": r.tracked,
            "moving": r.moving,
            "info": serde_json::to_string(&r.info).expect("info serialises"),
        });
    }
    out
}

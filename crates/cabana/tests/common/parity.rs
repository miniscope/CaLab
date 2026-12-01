//! The reference of the native-vs-WASM parity harness: fills the outputs of
//! every case of `tests/fixtures/parity.json` from its inputs, with the
//! crate's native code. `examples/parity_fixture.rs` writes the result,
//! `tests/parity.rs` checks the checked-in file against it, and
//! `tests/wasm-parity.mjs` checks the WASM build against the same file, so
//! native and WASM agree through it.
//!
//! u64 values are decimal strings (JSON numbers lose bits above 2^53) and
//! p-values are the hex of their IEEE bits.

use calab_cabana::nullplan::{circular_shift_plan, plan_hash, CircularSpec};
use calab_cabana::rng::{stream, StreamKind, RNG_VERSION};
use calab_cabana::stats::{p_value, NullCounts, Tail};
use serde_json::{json, Value};

fn u(v: &Value, key: &str) -> u64 {
    match &v[key] {
        Value::String(s) => s.parse().expect("a decimal u64"),
        other => other.as_u64().expect("an unsigned integer"),
    }
}

/// `fixture` with every case's outputs recomputed from its inputs.
pub fn recompute(fixture: &Value) -> Value {
    let mut out = fixture.clone();
    out["rng_version"] = json!(RNG_VERSION);
    for case in out["draws"].as_array_mut().expect("draws") {
        let st = stream(
            u(case, "seed"),
            u(case, "analysis") as u32,
            StreamKind::ShiftPlan,
        );
        let v = st.u64(u(case, "surrogate") as u32, u(case, "draw") as u32);
        case["value"] = json!(v.to_string());
    }
    for case in out["permute"].as_array_mut().expect("permute") {
        let st = stream(
            u(case, "seed"),
            u(case, "analysis") as u32,
            StreamKind::ShiftPlan,
        );
        let domain = u(case, "domain") as u32;
        let indices: Vec<u32> = case["positions"]
            .as_array()
            .expect("positions")
            .iter()
            .map(|i| st.permute_index(i.as_u64().expect("a position") as u32, domain))
            .collect();
        case["indices"] = json!(indices);
    }
    for case in out["plans"].as_array_mut().expect("plans") {
        let st = stream(
            u(case, "seed"),
            u(case, "analysis") as u32,
            StreamKind::ShiftPlan,
        );
        let spec = CircularSpec {
            n_frames: u(case, "n_frames") as u32,
            min_shift: u(case, "min_shift") as u32,
            n_shuffles: u(case, "n_shuffles") as u32,
        };
        let plan = circular_shift_plan(&st, &spec).expect("an admissible plan");
        case["hash"] = json!(plan_hash(&plan.shifts).to_string());
        case["shifts"] = json!(plan.shifts);
    }
    for case in out["pvalues"].as_array_mut().expect("pvalues") {
        let tail = match u(case, "tail") {
            0 => Tail::Upper,
            1 => Tail::Lower,
            _ => Tail::Two,
        };
        let counts = NullCounts {
            ge: u(case, "ge") as u32,
            le: u(case, "le") as u32,
            n_valid: u(case, "n_valid") as u32,
        };
        case["bits"] = json!(format!("{:016x}", p_value(counts, tail).to_bits()));
    }
    out
}

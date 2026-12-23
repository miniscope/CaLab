//! The reference of the native-vs-WASM parity harness: fills the outputs of
//! every case of `tests/fixtures/parity.json` from its inputs, with the
//! crate's native code. `examples/parity_fixture.rs` writes the result,
//! `tests/parity.rs` checks the checked-in file against it, and
//! `tests/wasm-parity.mjs` checks the WASM build against the same file, so
//! native and WASM agree through it.
//!
//! u64 values are decimal strings (JSON numbers lose bits above 2^53) and
//! floats are the hex of their IEEE bits.

use calab_cabana::nullplan::{circular_shift_plan, plan_hash, CircularSpec};
use calab_cabana::params::CabanaParams;
use calab_cabana::place::{analyze, PlaceInput};
use calab_cabana::rng::{stream, StreamKind, RNG_VERSION};
use calab_cabana::shuffle::Control;
use calab_cabana::simulate::{simulate, ActivityKind, CellGroup, Regime, SimSpec};
use calab_cabana::stats::{p_value, NullCounts, Tail};
use serde_json::{json, Value};

fn u(v: &Value, key: &str) -> u64 {
    match &v[key] {
        Value::String(s) => s.parse().expect("a decimal u64"),
        other => other.as_u64().expect("an unsigned integer"),
    }
}

/// FNV-1a (64 bit) over the little-endian bytes of the IEEE bits of `v`.
pub fn f64_hash(v: &[f64]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for x in v {
        for b in x.to_bits().to_le_bytes() {
            h ^= u64::from(b);
            h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
    h
}

fn bits(v: &[f64]) -> Value {
    json!(v
        .iter()
        .map(|x| format!("{:016x}", x.to_bits()))
        .collect::<Vec<_>>())
}

/// The outputs of one place-cell case: the simulation (as hashes of its
/// arrays) and every per-cell value of the analysis.
fn place_case(case: &mut Value) {
    let sizes: Vec<usize> = serde_json::from_value(case["group_sizes"].clone()).expect("sizes");
    let gains: Vec<f64> = serde_json::from_value(case["group_gains"].clone()).expect("gains");
    let spec = SimSpec {
        seed: u(case, "seed"),
        fs_hz: case["fs_hz"].as_f64().expect("fs_hz"),
        duration_s: case["duration_s"].as_f64().expect("duration_s"),
        groups: sizes
            .iter()
            .zip(&gains)
            .map(|(&n, &gain)| CellGroup { n, gain })
            .collect(),
        regime: if u(case, "regime") == 0 {
            SimSpec::default().regime
        } else {
            Regime::Poisson
        },
        activity: if u(case, "activity") == 0 {
            ActivityKind::Events
        } else {
            ActivityKind::Calcium {
                decay_s: 0.6,
                noise_sd: 0.2,
            }
        },
        ..SimSpec::default()
    };
    let s = simulate(&spec);
    let params: CabanaParams =
        serde_json::from_str(case["params"].as_str().expect("params")).expect("params JSON");
    let input = PlaceInput {
        activity: &s.activity,
        n_cells: s.n_cells,
        fs_hz: s.fs_hz,
        x_cm: &s.x_cm,
        y_cm: &s.y_cm,
        moving: &s.moving,
        arena: s.arena,
    };
    let r = analyze(&input, &params, u(case, "analysis") as u32, &mut |_| {
        Control::Continue
    })
    .expect("the case runs");
    case["sim_hash"] = json!([
        f64_hash(&s.activity).to_string(),
        f64_hash(&s.x_cm).to_string(),
        f64_hash(&s.y_cm).to_string(),
        f64_hash(&s.speed_cm_s).to_string(),
    ]);
    case["sigma_cm"] = bits(&[r.sigma_cm]);
    case["plan_hash"] = json!(r.plan_hash.to_string());
    case["min_shift_frames"] = json!(r.min_shift_frames);
    case["information"] = bits(&r.information);
    case["information_p"] = bits(&r.information_p);
    case["information_p_adj"] = bits(&r.information_p_adj);
    case["stability"] = bits(&r.stability);
    case["stability_p"] = bits(&r.stability_p);
    case["stability_p_adj"] = bits(&r.stability_p_adj);
    case["information_bias_corrected"] = bits(&r.information_bias_corrected);
    case["stability_bias_corrected"] = bits(&r.stability_bias_corrected);
    case["n_frames_used"] = json!(r.n_frames_used);
    case["n_events_used"] = json!(r.n_events_used);
    case["is_place"] = json!(r.is_place.iter().map(|&b| u8::from(b)).collect::<Vec<_>>());
    case["n_fields"] = json!(r.fields.iter().map(Vec::len).collect::<Vec<_>>());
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
    for case in out["place"].as_array_mut().expect("place") {
        place_case(case);
    }
    out
}

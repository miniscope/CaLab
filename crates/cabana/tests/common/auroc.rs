//! The reference of the auROC parity cases: fills the outputs of every case
//! of `tests/fixtures/auroc.json` from its inputs with the crate's native
//! code. `examples/auroc_fixture.rs` writes the result, `tests/auroc_parity.rs`
//! checks the checked-in file against it, and `tests/wasm-auroc-parity.mjs`
//! (WASM) and `python/tests/test_cabana_auroc.py` (Python) check their builds
//! against the same file, so the three agree through it.
//!
//! u64 values are decimal strings (JSON numbers lose bits above 2^53) and
//! floats are the hex of their IEEE bits.

use calab_cabana::auroc::{analyze, comparisons_of, AurocInput};
use calab_cabana::params::CabanaParams;
use calab_cabana::preprocess::Clock;
use calab_cabana::shuffle::Control;
use calab_cabana::sim_states::{simulate_states, StateCellGroup, StateSimSpec};
use calab_cabana::simulate::{ActivityKind, Regime};
use calab_cabana::states::{Bout, States, TimeBase};
use serde_json::{json, Value};

fn bits(v: &[f64]) -> Value {
    json!(v
        .iter()
        .map(|x| format!("{:016x}", x.to_bits()))
        .collect::<Vec<_>>())
}

/// FNV-1a (64 bit) over the little-endian bytes of the IEEE bits of `v`.
fn f64_hash(v: &[f64]) -> u64 {
    bytes_hash(v.iter().flat_map(|x| x.to_bits().to_le_bytes()))
}

/// FNV-1a (64 bit) over `bytes`.
fn bytes_hash(bytes: impl IntoIterator<Item = u8>) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

fn f64s(v: &Value) -> Vec<f64> {
    serde_json::from_value(v.clone()).expect("numbers")
}

/// The states a case asks for: the simulation's, or built from its bouts or
/// labels with the case's params (clock and label gap).
fn states_of(case: &Value, sim: &States, fs: f64, params: &CabanaParams) -> States {
    let st = &case["states"];
    let frame_t: Vec<f64> = (0..sim.n_frames).map(|i| i as f64 / fs).collect();
    let clock = Clock {
        offset_s: params.preprocess.clock.offset_s,
        scale: params.preprocess.clock.scale,
    };
    let base = if st["camera"].as_bool().unwrap_or(false) {
        TimeBase::Camera
    } else {
        TimeBase::Neural
    };
    let n_states = st["n_states"].as_u64().unwrap_or(0) as usize;
    match st["kind"].as_str().expect("states.kind") {
        "sim" => sim.clone(),
        "bouts" => {
            let state: Vec<usize> = serde_json::from_value(st["state"].clone()).expect("state");
            let (start, stop) = (f64s(&st["start_s"]), f64s(&st["stop_s"]));
            let bouts: Vec<Bout> = (0..state.len())
                .map(|i| Bout {
                    state: state[i],
                    start_s: start[i],
                    stop_s: stop[i],
                })
                .collect();
            States::from_bouts(&frame_t, n_states, &bouts, base, clock).expect("bouts")
        }
        "labels" => {
            let labels: Vec<i32> = serde_json::from_value(st["labels"].clone()).expect("labels");
            States::from_labels(
                &frame_t,
                n_states,
                &f64s(&st["sample_t"]),
                &labels,
                base,
                clock,
                params.auroc.label_max_gap_s,
            )
            .expect("labels")
        }
        k => panic!("unknown states kind {k}"),
    }
}

/// The outputs of one case.
fn auroc_case(case: &mut Value) {
    let groups: Vec<[f64; 3]> = serde_json::from_value(case["groups"].clone()).expect("groups");
    let spec = StateSimSpec {
        seed: case["seed"].as_u64().expect("seed"),
        fs_hz: case["fs_hz"].as_f64().expect("fs_hz"),
        duration_s: case["duration_s"].as_f64().expect("duration_s"),
        speed_mean_cm_s: f64s(&case["speed_means"]),
        groups: groups
            .iter()
            .map(|g| StateCellGroup {
                n: g[0] as usize,
                state: 1,
                state_gain: g[1],
                speed_gain: g[2],
            })
            .collect(),
        regime: if case["regime"] == 0 {
            StateSimSpec::default().regime
        } else {
            Regime::Poisson
        },
        activity: if case["activity"] == 0 {
            ActivityKind::Events
        } else {
            ActivityKind::Calcium {
                decay_s: 0.6,
                noise_sd: 0.2,
            }
        },
        ..StateSimSpec::default()
    };
    let s = simulate_states(&spec);
    let params: CabanaParams = serde_json::from_value(case["params"].clone()).expect("params JSON");
    let states = states_of(case, &s.states, s.fs_hz, &params);
    let names: Vec<String> = serde_json::from_value(case["state_names"].clone()).expect("names");
    let comparisons = comparisons_of(&params, &names).expect("comparisons");
    let input = AurocInput {
        activity: &s.activity,
        n_cells: s.n_cells,
        fs_hz: s.fs_hz,
        states: &states,
        state_names: &names,
        speed: Some(&s.speed_cm_s),
    };
    let r = analyze(
        &input,
        &comparisons,
        &params,
        case["analysis"].as_u64().expect("analysis") as u32,
        &mut |_| Control::Continue,
    )
    .expect("the case runs");
    let out = json!({
        "sim_hash": [
            f64_hash(&s.activity).to_string(),
            f64_hash(&s.speed_cm_s).to_string(),
        ],
        "states_hash": [
            bytes_hash(states.member.iter().copied()).to_string(),
            bytes_hash(states.scored.iter().copied()).to_string(),
        ],
        "frames_per_bin": r.frames_per_bin,
        "n_samples": r.n_samples,
        "n_mixed_dropped": r.n_mixed_dropped,
        "min_shift_samples": r.min_shift_samples,
        "comparisons": r.comparisons.iter().map(|c| json!({
            "name": c.name,
            "auroc": bits(&c.auroc),
            "p": bits(&c.p),
            "p_adj": bits(&c.p_adj),
            "selective": c.selective,
            "plan_hash": c.plan_hash.to_string(),
            "tied_pairs": bits(&c.tied_pairs),
            "null_mean": bits(&c.null_mean),
            "null_sd": bits(&c.null_sd),
            "corrected_magnitude": bits(&c.corrected_magnitude),
            "info": c.info_json(),
        })).collect::<Vec<_>>(),
    });
    case["out"] = out;
}

/// `fixture` with every case's outputs recomputed from its inputs.
pub fn recompute(fixture: &Value) -> Value {
    let mut out = fixture.clone();
    for case in out["cases"].as_array_mut().expect("cases") {
        auroc_case(case);
    }
    out
}

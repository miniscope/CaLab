//! The reference of the PETH parity cases (native, WASM and Python): fills
//! the outputs of every case of `tests/fixtures/peth.json` from its inputs
//! with the native code. `examples/peth_fixture.rs` writes the result,
//! `tests/peth_parity.rs` checks the checked-in file against it, and
//! `tests/wasm-peth-parity.mjs` and `python/tests/test_cabana_peth.py` check
//! the WASM build and the Python extension against the same file.
//!
//! A case simulates a session ([`simulate_events`], random events), derives
//! its events (`markers`: the simulated times on the camera clock;
//! `epochs`: epochs that start at the simulated times; `labels`: per-frame
//! runs that start at them; `periodic`: `n_events` times `first_s + i · period_s`
//! on the neural clock), and runs the analysis. Every float output is
//! the hex of its IEEE bits (16 digits); hashes are decimal strings.

use calab_cabana::params::CabanaParams;
use calab_cabana::peth::{analyze, epoch_events, label_events, Edge, FoundEvents, PethInput};
use calab_cabana::preprocess::Clock;
use calab_cabana::shuffle::Control;
use calab_cabana::simulate::{ActivityKind, Regime};
use calab_cabana::simulate_events::{simulate_events, EventSimSpec, EventTiming, ResponseGroup};
use serde_json::{json, Value};

fn bits(v: &[f64]) -> Vec<String> {
    v.iter().map(|x| format!("{:016x}", x.to_bits())).collect()
}

fn f(case: &Value, key: &str) -> f64 {
    case[key].as_f64().unwrap_or_else(|| panic!("{key}"))
}

fn u(case: &Value, key: &str) -> u64 {
    case[key].as_u64().unwrap_or_else(|| panic!("{key}"))
}

/// `fixture` with every case's `out` recomputed from its inputs.
pub fn recompute(fixture: &Value) -> Value {
    let mut out = fixture.clone();
    for case in out["cases"].as_array_mut().expect("cases") {
        let sizes: Vec<u64> = case["group_sizes"]
            .as_array()
            .expect("group_sizes")
            .iter()
            .map(|v| v.as_u64().expect("a size"))
            .collect();
        let gains: Vec<f64> = case["group_gains"]
            .as_array()
            .expect("group_gains")
            .iter()
            .map(|v| v.as_f64().expect("a gain"))
            .collect();
        let sim = simulate_events(&EventSimSpec {
            seed: case["seed"].as_str().expect("seed").parse().expect("a u64"),
            fs_hz: f(case, "fs_hz"),
            duration_s: f(case, "duration_s"),
            timing: EventTiming::Random {
                mean_iti_s: f(case, "mean_iti_s"),
                min_iti_s: f(case, "min_iti_s"),
            },
            groups: sizes
                .iter()
                .zip(&gains)
                .map(|(&n, &gain)| ResponseGroup {
                    n: n as usize,
                    gain,
                    latency_s: f(case, "latency_s"),
                    duration_s: f(case, "response_s"),
                })
                .collect(),
            regime: match u(case, "regime") {
                0 => EventSimSpec::default().regime,
                _ => Regime::Poisson,
            },
            activity: match u(case, "activity") {
                0 => ActivityKind::Events,
                _ => ActivityKind::Calcium {
                    decay_s: 0.6,
                    noise_sd: 0.2,
                },
            },
            ..EventSimSpec::default()
        });
        let params: CabanaParams = serde_json::from_value(case["params"].clone()).expect("params");
        let ev = case["events"].clone();
        let edge = match ev["edge"].as_u64() {
            Some(1) => Edge::Offset,
            _ => Edge::Onset,
        };
        let min_epoch_s = ev["min_epoch_s"].as_f64().unwrap_or(0.0);
        // Like the shortest epoch, the gap rule applies only where a case sets it.
        let min_gap_s = ev["min_gap_s"].as_f64().unwrap_or(0.0);
        let counted = |found: FoundEvents| (found.times_s, found.n_short);
        let mut label_runs: Vec<[usize; 2]> = Vec::new();
        let (events_s, n_short) = match ev["kind"].as_str().expect("events.kind") {
            "markers" => {
                let c = params.preprocess.clock.clone();
                let clock = Clock {
                    offset_s: c.offset_s,
                    scale: c.scale,
                };
                (
                    sim.events_s.iter().map(|&t| clock.to_neural(t)).collect(),
                    0,
                )
            }
            "epochs" => {
                // Alternate long and short epochs, so the shortest-epoch rule bites.
                let (long, short) = (f(&ev, "long_s"), f(&ev, "short_s"));
                let stops: Vec<f64> = sim
                    .events_s
                    .iter()
                    .enumerate()
                    .map(|(i, &t)| t + if i % 2 == 0 { long } else { short })
                    .collect();
                counted(
                    epoch_events(&sim.events_s, &stops, edge, min_epoch_s, min_gap_s)
                        .expect("epochs"),
                )
            }
            "periodic" => (
                (0..u(&ev, "n_events"))
                    .map(|i| f(&ev, "first_s") + i as f64 * f(&ev, "period_s"))
                    .collect(),
                0,
            ),
            _ => {
                let n = sim.neural_t.len();
                let run = f(&ev, "run_frames") as usize;
                let mut on = vec![0u8; n];
                for &t in &sim.events_s {
                    let a = (t * sim.fs_hz).round() as usize;
                    let b = (a + run).min(n);
                    on[a.min(n)..b].fill(1);
                    label_runs.push([a.min(n), b - a.min(n)]);
                }
                counted(
                    label_events(&on, &sim.neural_t, edge, min_epoch_s, min_gap_s).expect("labels"),
                )
            }
        };
        let r = analyze(
            &PethInput {
                activity: &sim.activity,
                n_cells: sim.n_cells,
                neural_t: &sim.neural_t,
                events_s: &events_s,
            },
            &params,
            u(case, "analysis") as u32,
            &mut |_| Control::Continue,
        )
        .expect("the case analyses");
        case["out"] = json!({
            "label_runs": label_runs,
            "events_s": bits(&events_s),
            "n_short": n_short,
            "n_outside": r.n_outside,
            "n_edge": r.n_edge,
            "n_overlap": r.n_overlap,
            "event_frames": r.event_frames,
            "enough_events": r.enough_events,
            "period_s": bits(&[r.period_s]),
            "baseline_gap_s": bits(&[r.baseline_gap_s]),
            "plan_hash": r.plan_hash.to_string(),
            "bin_times_s": bits(&r.bin_times_s),
            "response": bits(&r.response),
            "response_t": bits(&r.response_t),
            "response_p": bits(&r.response_p),
            "response_p_adj": bits(&r.response_p_adj),
            "responsive": r.responsive.iter().map(|&b| u8::from(b)).collect::<Vec<_>>(),
            "response_null_mean": bits(&r.response_null_mean),
            "response_null_sd": bits(&r.response_null_sd),
            "modulation_index": bits(&r.modulation_index),
            "trial_diffs": bits(&r.trial_diffs),
            "curve": bits(&r.curve),
            "curve_sem": bits(&r.curve_sem),
            "null_mean": bits(&r.null_mean),
            "band_lo": bits(&r.band_lo),
            "band_hi": bits(&r.band_hi),
            "sim_threshold": bits(&r.sim_threshold),
            "latency_s": bits(&r.latency_s),
            "latency_sign": r.latency_sign,
        });
    }
    out
}

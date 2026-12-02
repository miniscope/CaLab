//! Native half of the PETH parity cases: the checked-in fixture must equal
//! what the native code computes from its inputs. The WASM half is
//! `tests/wasm-peth-parity.mjs`; the Python half is
//! `python/tests/test_cabana_peth.py`.

mod common {
    pub mod peth;
}

use common::peth::recompute;
use serde_json::Value;

fn fixture() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/peth.json");
    serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture is checked in"))
        .expect("the fixture is JSON")
}

#[test]
fn native_code_reproduces_the_checked_in_fixture() {
    let f = fixture();
    assert!(
        recompute(&f) == f,
        "the fixture differs from the native output: if the PETH analysis changed on \
         purpose, run `cargo run --example peth_fixture`"
    );
}

#[test]
fn the_cases_exercise_every_event_source_and_rule() {
    let f = fixture();
    let cases = f["cases"].as_array().expect("cases");
    let kinds: Vec<&str> = cases
        .iter()
        .map(|c| c["events"]["kind"].as_str().unwrap())
        .collect();
    for k in ["markers", "epochs", "labels", "periodic"] {
        assert!(kinds.contains(&k), "{k}");
    }
    let sum = |key: &str| -> u64 { cases.iter().map(|c| c["out"][key].as_u64().unwrap()).sum() };
    assert!(sum("n_short") > 0 && sum("n_edge") > 0 && sum("n_overlap") > 0);
    let any = |key: &str, hit: &dyn Fn(&Value) -> bool| {
        cases
            .iter()
            .any(|c| c["out"][key].as_array().unwrap().iter().any(hit))
    };
    for c in cases {
        assert_eq!(c["out"]["enough_events"], true, "{}", c["name"]);
    }
    // The periodic warning fires on the periodic cases only; the gap is read.
    let nan_period = |c: &Value| {
        let hex = c["out"]["period_s"][0].as_str().unwrap();
        f64::from_bits(u64::from_str_radix(hex, 16).unwrap()).is_nan()
    };
    for c in cases {
        let periodic = c["events"]["kind"] == "periodic";
        assert_eq!(nan_period(c), !periodic, "{}", c["name"]);
    }
    assert!(cases
        .iter()
        .any(|c| c["out"]["baseline_gap_s"][0] != "0000000000000000"));
    // Called cells, and latencies of both signs.
    assert!(any("responsive", &|v| v == 1));
    assert!(any("latency_sign", &|v| v == 1));
    assert!(any("latency_sign", &|v| v == -1));
}

//! Native half of the auROC parity cases: the checked-in fixture must equal
//! what the native code computes from its inputs. The WASM half is
//! `tests/wasm-auroc-parity.mjs`; the Python half reads the same file.

mod common {
    pub mod auroc;
}

use common::auroc::recompute;
use serde_json::Value;

fn fixture() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/auroc.json");
    serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture is checked in"))
        .expect("the fixture is JSON")
}

#[test]
fn native_code_reproduces_the_checked_in_fixture() {
    let f = fixture();
    assert!(
        recompute(&f) == f,
        "the fixture differs from the native output: if the auROC changed on \
         purpose, run `cargo run --example auroc_fixture`"
    );
}

#[test]
fn the_cases_cover_every_path() {
    let f = fixture();
    let cases = f["cases"].as_array().expect("cases");
    let has = |pred: &dyn Fn(&Value) -> bool| cases.iter().any(pred);
    for kind in ["sim", "bouts", "labels"] {
        assert!(has(&|c| c["states"]["kind"] == kind), "{kind}");
    }
    assert!(has(&|c| c["params"]["auroc"]["time_bin_s"]
        .as_f64()
        .unwrap_or(0.0)
        > 0.0));
    assert!(has(&|c| c["params"]["auroc"]["speed_strata"] == true));
    assert!(has(&|c| c["params"]["auroc"]["guard_s"]
        .as_f64()
        .unwrap_or(0.0)
        > 0.0));
    assert!(has(&|c| c["states"]["camera"] == true));
    // Some cell is called selective, and some comparison is flagged as speed-confounded.
    assert!(has(&|c| c["out"]["comparisons"]
        .as_array()
        .unwrap()
        .iter()
        .any(|k| k["selective"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v != 0))));
    let flagged = |k: &Value| {
        k["info"]
            .as_str()
            .unwrap()
            .contains("\"speed_confound_warn\":true")
    };
    assert!(has(&|c| c["out"]["comparisons"]
        .as_array()
        .unwrap()
        .iter()
        .any(flagged)));
}

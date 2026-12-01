//! Native half of the preprocessing native-vs-WASM parity cases: the
//! checked-in fixture must equal what the native code computes from its
//! inputs. The WASM half is `tests/wasm-preprocess-parity.mjs`.

mod common {
    pub mod preprocess;
}

use common::preprocess::recompute;
use serde_json::Value;

fn fixture() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/preprocess.json"
    );
    serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture is checked in"))
        .expect("the fixture is JSON")
}

#[test]
fn native_code_reproduces_the_checked_in_fixture() {
    let f = fixture();
    assert!(
        recompute(&f) == f,
        "the fixture differs from the native output: if preprocessing changed on \
         purpose, run `cargo run --example preprocess_fixture`"
    );
}

#[test]
fn the_cases_exercise_every_stage() {
    let f = fixture();
    let cases = f["cases"].as_array().expect("cases");
    assert!(cases.len() >= 3);
    for case in cases {
        let out = &case["out"];
        let nan = |key: &str| {
            out[key]
                .as_array()
                .expect(key)
                .iter()
                .filter(|h| {
                    f64::from_bits(u64::from_str_radix(h.as_str().unwrap(), 16).unwrap()).is_nan()
                })
                .count()
        };
        // Lost tracking that stays lost, and speed that exists somewhere.
        assert!(nan("x_cm") > 0, "{}", case["name"]);
        assert!(nan("speed_cm_s") < out["speed_cm_s"].as_array().unwrap().len());
        assert!(out["moving"].as_array().unwrap().iter().any(|m| m == 1));
        assert!(out["bin"].as_array().unwrap().iter().any(|b| b == -1));
    }
}

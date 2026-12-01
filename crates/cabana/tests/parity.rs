//! Native half of the native-vs-WASM parity harness: the checked-in fixture
//! must equal what the native code computes from its inputs. The WASM half is
//! `tests/wasm-parity.mjs`.

mod common {
    pub mod parity;
}

use common::parity::recompute;
use serde_json::Value;

fn fixture() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/parity.json");
    serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture is checked in"))
        .expect("the fixture is JSON")
}

#[test]
fn native_code_reproduces_the_checked_in_fixture() {
    let f = fixture();
    assert!(
        recompute(&f) == f,
        "the fixture differs from the native output: if a stream layout or plan \
         construction changed on purpose, bump RNG_VERSION and run \
         `cargo run --example parity_fixture`"
    );
}

#[test]
fn the_fixture_covers_every_section() {
    let f = fixture();
    for key in ["draws", "permute", "plans", "pvalues", "place"] {
        assert!(!f[key].as_array().expect(key).is_empty(), "{key}");
    }
}

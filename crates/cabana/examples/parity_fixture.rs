//! Rewrites the outputs of `tests/fixtures/parity.json` from its inputs with
//! the native code: the reference of the native-vs-WASM parity harness.
//!
//! Run in this crate's folder: `cargo run --example parity_fixture`. Change
//! the file only when a stream layout or plan construction changes on
//! purpose, together with `RNG_VERSION`.

#[path = "../tests/common/parity.rs"]
mod parity;

use std::path::Path;

fn main() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/parity.json");
    let text = std::fs::read_to_string(&path).expect("read the fixture");
    let fixture: serde_json::Value = serde_json::from_str(&text).expect("the fixture is JSON");
    let mut out = serde_json::to_string(&parity::recompute(&fixture)).expect("serialise");
    out.push('\n');
    std::fs::write(&path, out).expect("write the fixture");
    println!("wrote {}", path.display());
}

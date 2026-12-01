//! Rewrites the outputs of `tests/fixtures/preprocess.json` from its inputs
//! with the native code: the reference of the preprocessing native-vs-WASM
//! parity cases.
//!
//! Run in this crate's folder: `cargo run --example preprocess_fixture`.
//! Change the file only when preprocessing changes on purpose.

#[path = "../tests/common/preprocess.rs"]
mod preprocess;

use std::path::Path;

fn main() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/preprocess.json");
    let text = std::fs::read_to_string(&path).expect("read the fixture");
    let fixture: serde_json::Value = serde_json::from_str(&text).expect("the fixture is JSON");
    let mut out = serde_json::to_string(&preprocess::recompute(&fixture)).expect("serialise");
    out.push('\n');
    std::fs::write(&path, out).expect("write the fixture");
    println!("wrote {}", path.display());
}

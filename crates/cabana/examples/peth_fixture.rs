//! Rewrites the outputs of `tests/fixtures/peth.json` from its inputs with
//! the native code: the reference of the PETH parity cases (native, WASM and
//! Python).
//!
//! Run in this crate's folder: `cargo run --example peth_fixture`. Change the
//! file only when the PETH analysis, the event simulator or the plan changes
//! on purpose.

#[path = "../tests/common/peth.rs"]
mod peth;

use std::path::Path;

fn main() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/peth.json");
    let text = std::fs::read_to_string(&path).expect("read the fixture");
    let fixture: serde_json::Value = serde_json::from_str(&text).expect("the fixture is JSON");
    let mut out = serde_json::to_string(&peth::recompute(&fixture)).expect("serialise");
    out.push('\n');
    std::fs::write(&path, out).expect("write the fixture");
    println!("wrote {}", path.display());
}

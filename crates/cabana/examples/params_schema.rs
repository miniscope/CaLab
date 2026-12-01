//! Writes the params schema (`schema/cabana-params.schema.json`).
//!
//! Run from the repo root as `npm run gen:params`. The cargo tests fail when
//! the checked-in file differs from what this writes.

use std::path::Path;

use calab_cabana::params::meta;

fn main() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(meta::SCHEMA_PATH);
    std::fs::create_dir_all(path.parent().expect("a file path has a parent"))
        .expect("create the output folder");
    std::fs::write(&path, meta::params_schema_text()).expect("write the schema");
    println!("wrote {}", path.display());
}

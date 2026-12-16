//! Reads a fixture folder back into one JSON document: each `<key>.json` holds
//! that key's value, and each subfolder is a key whose value is split further
//! (see the folder's README). Keeps every fixture file under 500 lines.

use std::path::Path;

use serde_json::{Map, Value};

pub fn load(dir: &Path) -> Value {
    let mut map = Map::new();
    for entry in std::fs::read_dir(dir).expect("the fixture folder is checked in") {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_str().unwrap().to_owned();
        if path.is_dir() {
            map.insert(name, load(&path));
        } else if let Some(key) = name.strip_suffix(".json") {
            let text = std::fs::read_to_string(&path).unwrap();
            let value = serde_json::from_str(&text).expect("fixture files are JSON");
            map.insert(key.to_owned(), value);
        }
    }
    Value::Object(map)
}

/// The fixture folder `name` under `tests/fixtures`.
pub fn fixture(name: &str) -> Value {
    load(
        &Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name),
    )
}

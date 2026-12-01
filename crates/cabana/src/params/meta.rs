//! The schema of [`CabanaParams`] and its per-field metadata vocabulary
//! (the same `x-` keywords as cala's `params::meta`).

use schemars::{schema_for, Schema};
use serde_json::{json, Value};

use super::{CabanaParams, PARAMS_VERSION};

/// Values of `x-unit`.
pub const UNITS: &[&str] = &[
    "s", "frames", "count", "ratio", "r", "none", "cm", "cm2", "cm/s", "cm/px", "px", "deg",
];

/// Values of `x-level`: `main` (the setup page), `advanced` (its Advanced
/// section), `internal` (config files and debug only).
pub const LEVELS: &[&str] = &["main", "advanced", "internal"];

/// Keywords every field carries.
pub const REQUIRED: &[&str] = &["title", "description", "default", "x-unit", "x-level"];

/// The checked-in schema's path, relative to the crate root.
pub const SCHEMA_PATH: &str = "schema/cabana-params.schema.json";

/// The JSON Schema of [`CabanaParams`]. The checked-in schema file is this
/// value, pretty-printed.
pub fn params_schema() -> Value {
    let schema: Schema = schema_for!(CabanaParams);
    let mut root = schema.to_value();
    root["x-params-version"] = json!(PARAMS_VERSION);
    unwrap_descriptions(&mut root);
    root
}

/// Joins the lines of every `description` (a doc comment's hard wraps) into
/// one paragraph, so the help text reflows in the UI.
fn unwrap_descriptions(v: &mut Value) {
    match v {
        Value::Object(m) => {
            if let Some(Value::String(d)) = m.get_mut("description") {
                *d = d.replace('\n', " ");
            }
            m.values_mut().for_each(unwrap_descriptions);
        }
        Value::Array(a) => a.iter_mut().for_each(unwrap_descriptions),
        _ => {}
    }
}

/// The checked-in form of [`params_schema`]: pretty-printed, two-space
/// indent, trailing newline.
pub fn params_schema_text() -> String {
    let mut s = serde_json::to_string_pretty(&params_schema()).expect("a Value serialises");
    s.push('\n');
    s
}

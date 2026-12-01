//! Drift tests of the params: Rust defaults, the checked-in schema and the
//! schema's field vocabulary.

use serde_json::Value;

use super::meta::{params_schema, LEVELS, REQUIRED, SCHEMA_PATH, UNITS};
use super::{CabanaParams, MAX_SEED, PARAMS_VERSION};

/// Every leaf field of every block, as (block name, field name, field schema).
fn leaves(schema: &Value) -> Vec<(String, String, Value)> {
    let defs = schema["$defs"].as_object().cloned().unwrap_or_default();
    let mut out = Vec::new();
    for (block, def) in &defs {
        for (name, field) in def["properties"].as_object().into_iter().flatten() {
            out.push((block.clone(), name.clone(), field.clone()));
        }
    }
    out
}

#[test]
fn checked_in_schema_is_current() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(SCHEMA_PATH);
    let text = std::fs::read_to_string(path).expect("the schema is checked in");
    let parsed: Value = serde_json::from_str(&text).expect("the schema is JSON");
    assert!(
        parsed == params_schema(),
        "the schema is stale: run `npm run gen:params`"
    );
}

#[test]
fn every_field_states_its_keywords() {
    let schema = params_schema();
    let fields = leaves(&schema);
    assert!(!fields.is_empty());
    for (block, name, f) in fields {
        for key in REQUIRED {
            assert!(f.get(*key).is_some(), "{block}.{name} lacks {key}");
        }
        assert!(
            UNITS.contains(&f["x-unit"].as_str().unwrap()),
            "{block}.{name}"
        );
        assert!(
            LEVELS.contains(&f["x-level"].as_str().unwrap()),
            "{block}.{name}"
        );
    }
}

#[test]
fn schema_defaults_are_the_rust_defaults() {
    let schema = params_schema();
    let defaults = serde_json::to_value(CabanaParams::default()).unwrap();
    for (block, name, f) in leaves(&schema) {
        let key = match block.as_str() {
            "Null" => "null",
            "Inference" => "inference",
            other => panic!("unexpected block {other}"),
        };
        assert_eq!(f["default"], defaults[key][&name], "{block}.{name}");
    }
    assert_eq!(schema["x-params-version"], PARAMS_VERSION);
}

#[test]
fn a_partial_object_takes_the_defaults() {
    let p: CabanaParams = serde_json::from_str(r#"{"null": {"seed": 5}}"#).unwrap();
    assert_eq!(p.null.seed, 5);
    assert_eq!(p.null.n_shuffles, CabanaParams::default().null.n_shuffles);
    assert_eq!(p.inference, CabanaParams::default().inference);
}

#[test]
fn the_seed_range_is_what_json_holds() {
    let schema = params_schema();
    let seed = &schema["$defs"]["Null"]["properties"]["seed"];
    assert_eq!(seed["maximum"].as_u64(), Some(MAX_SEED));
}

//! Drift tests of the params: Rust defaults, the checked-in schema and the
//! schema's field vocabulary.

use serde_json::Value;

use super::meta::{params_schema, LEVELS, REQUIRED, SCHEMA_PATH, UNITS};
use super::{CabanaParams, MAX_SEED, PARAMS_VERSION};

/// True when `field` refers to a block of fields (an enum refers to a def too).
fn is_block(schema: &Value, field: &Value) -> bool {
    field["$ref"].as_str().is_some_and(|r| {
        schema["$defs"][r.trim_start_matches("#/$defs/")]["properties"].is_object()
    })
}

/// Every leaf field of every block, as (block name, field name, field schema).
fn leaves(schema: &Value) -> Vec<(String, String, Value)> {
    let defs = schema["$defs"].as_object().cloned().unwrap_or_default();
    let mut out = Vec::new();
    for (block, def) in &defs {
        for (name, field) in def["properties"].as_object().into_iter().flatten() {
            if !is_block(schema, field) {
                out.push((block.clone(), name.clone(), field.clone()));
            }
        }
    }
    out
}

/// The JSON pointer of each block (`$defs` name) inside a params object.
fn block_paths(schema: &Value) -> Vec<(String, String)> {
    fn walk(schema: &Value, node: &Value, path: &str, out: &mut Vec<(String, String)>) {
        for (name, field) in node["properties"].as_object().into_iter().flatten() {
            if let (true, Some(r)) = (is_block(schema, field), field["$ref"].as_str()) {
                let def = r.trim_start_matches("#/$defs/");
                let p = format!("{path}/{name}");
                out.push((def.to_string(), p.clone()));
                walk(schema, &schema["$defs"][def], &p, out);
            }
        }
    }
    let mut out = Vec::new();
    walk(schema, schema, "", &mut out);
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
    let paths = block_paths(&schema);
    for (block, name, f) in leaves(&schema) {
        let (_, path) = paths
            .iter()
            .find(|(def, _)| *def == block)
            .unwrap_or_else(|| panic!("block {block} is not reachable from the root"));
        assert_eq!(
            f["default"],
            defaults.pointer(path).unwrap()[&name],
            "{block}.{name}"
        );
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

/// Saved params from before the position checks followed CaBaNA still name the
/// removed limits; they are ignored, not refused, so no version bump is needed.
#[test]
fn saved_params_with_removed_position_limits_still_load() {
    let old =
        r#"{"qc": {"max_speed_cm_s": 100.0, "jump_speed_cm_s": 300.0, "event_merge_s": 0.5}}"#;
    let p: CabanaParams = serde_json::from_str(old).unwrap();
    assert_eq!(p.qc.max_speed_cm_s, 100.0);
    assert_eq!(p.qc.max_jump_fraction, 0.0002);
    assert!(p.check_behavior().is_ok());
}

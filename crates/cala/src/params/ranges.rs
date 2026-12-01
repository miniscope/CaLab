//! Range checks of [`CalaParams`] against the `minimum` / `maximum`,
//! `exclusiveMinimum` / `exclusiveMaximum` and the numeric `enum` choices of
//! its own schema ([`params_schema`]): the bounds
//! the app's form and config loader enforce (`checkLayer` in
//! `packages/core/src/params-schema.ts`), enforced in the engine too, so a
//! `qc_eval --params` file or flag cannot run what the app would refuse.
//! Types and the values of Rust enums are serde's to check; a non-finite
//! number (serialised as `null`) is refused where the field is not
//! nullable.

use std::sync::OnceLock;

use serde_json::{Map, Value};

use super::meta::params_schema;
use super::resolve::ResolveError;
use super::CalaParams;

/// [`params_schema`], built once.
fn schema() -> &'static Value {
    static SCHEMA: OnceLock<Value> = OnceLock::new();
    SCHEMA.get_or_init(params_schema)
}

/// The first field of `p` outside its schema range, as an error naming its
/// JSON pointer.
pub fn check_ranges(p: &CalaParams) -> Result<(), ResolveError> {
    let v = serde_json::to_value(p).expect("params serialise");
    let root = schema();
    let empty = Map::new();
    let defs = root
        .get("$defs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    walk(root, &v, "", defs)
}

/// The `minimum` and `maximum` of the field at `pointer` (a leaf of the
/// schema, e.g. `/scales/cell_diameter_px`), when it has them.
pub fn field_range(pointer: &str) -> (Option<f64>, Option<f64>) {
    let root = schema();
    let empty = Map::new();
    let defs = root
        .get("$defs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let mut node = root;
    for key in pointer.split('/').skip(1) {
        match deref(node, defs)
            .get("properties")
            .and_then(|props| props.get(key))
        {
            Some(n) => node = n,
            None => return (None, None),
        }
    }
    let node = deref(node, defs);
    (
        node.get("minimum").and_then(Value::as_f64),
        node.get("maximum").and_then(Value::as_f64),
    )
}

/// `node` with a `$ref` to `#/$defs/<name>` followed.
fn deref<'a>(node: &'a Value, defs: &'a Map<String, Value>) -> &'a Value {
    node.get("$ref")
        .and_then(Value::as_str)
        .and_then(|r| r.strip_prefix("#/$defs/"))
        .and_then(|name| defs.get(name))
        .unwrap_or(node)
}

/// Whether `node` admits `null`: a `type` that lists it, or an `anyOf` /
/// `oneOf` with a null branch.
fn nullable(node: &Value) -> bool {
    let is_null = |t: &Value| t.as_str() == Some("null");
    match node.get("type") {
        Some(Value::Array(ts)) if ts.iter().any(is_null) => return true,
        Some(t) if is_null(t) => return true,
        _ => {}
    }
    ["anyOf", "oneOf"].iter().any(|k| {
        node.get(*k)
            .and_then(Value::as_array)
            .is_some_and(|alts| alts.iter().any(|a| a.get("type").is_some_and(is_null)))
    })
}

fn walk(node: &Value, v: &Value, ptr: &str, defs: &Map<String, Value>) -> Result<(), ResolveError> {
    let node = deref(node, defs);
    let err = |message: String| ResolveError {
        pointer: ptr.to_string(),
        message,
    };
    if v.is_null() {
        return if nullable(node) {
            Ok(())
        } else {
            Err(err("must be a finite number".into()))
        };
    }
    // An optional block or bounded value: its non-null branches.
    for k in ["anyOf", "oneOf"] {
        if let Some(alts) = node.get(k).and_then(Value::as_array) {
            for alt in alts {
                if alt.get("type").and_then(Value::as_str) != Some("null") {
                    walk(alt, v, ptr, defs)?;
                }
            }
        }
    }
    match v {
        Value::Object(m) => {
            if let Some(props) = node.get("properties").and_then(Value::as_object) {
                for (k, x) in m {
                    if let Some(p) = props.get(k) {
                        walk(p, x, &format!("{ptr}/{k}"), defs)?;
                    }
                }
            }
        }
        Value::Array(a) => {
            if let Some(items) = node.get("items") {
                for (i, x) in a.iter().enumerate() {
                    walk(items, x, &format!("{ptr}/{i}"), defs)?;
                }
            }
        }
        Value::Number(n) => {
            let x = n.as_f64().unwrap_or(f64::NAN);
            if let Some(choices) = node.get("enum").and_then(Value::as_array) {
                let allowed: Vec<f64> = choices.iter().filter_map(Value::as_f64).collect();
                if !allowed.contains(&x) {
                    let list: Vec<String> = allowed.iter().map(f64::to_string).collect();
                    return Err(err(format!("must be one of {}", list.join(", "))));
                }
            }
            if let Some(min) = node.get("minimum").and_then(Value::as_f64) {
                if x < min {
                    return Err(err(format!("must be at least {min}")));
                }
            }
            if let Some(max) = node.get("maximum").and_then(Value::as_f64) {
                if x > max {
                    return Err(err(format!("must be at most {max}")));
                }
            }
            if let Some(min) = node.get("exclusiveMinimum").and_then(Value::as_f64) {
                if x <= min {
                    return Err(err(format!("must be greater than {min}")));
                }
            }
            if let Some(max) = node.get("exclusiveMaximum").and_then(Value::as_f64) {
                if x >= max {
                    return Err(err(format!("must be less than {max}")));
                }
            }
        }
        _ => {}
    }
    Ok(())
}

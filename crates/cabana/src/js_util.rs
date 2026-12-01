//! Helpers shared by the wasm-bindgen surface (`jsbindings`).

use wasm_bindgen::JsError;

/// A JS `Error` with the message `"{func}: {e}"`.
pub(crate) fn js_err(func: &str, e: impl std::fmt::Display) -> JsError {
    JsError::new(&format!("{func}: {e}"))
}

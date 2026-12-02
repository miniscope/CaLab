//! Helpers shared by the wasm-bindgen surface (`jsbindings`).

use wasm_bindgen::{JsError, JsValue};

use crate::shuffle::{Control, Progress};

/// A JS `Error` with the message `"{func}: {e}"`.
pub(crate) fn js_err(func: &str, e: impl std::fmt::Display) -> JsError {
    JsError::new(&format!("{func}: {e}"))
}

/// The progress hook of a run: calls `on_progress(done, total)` between
/// batches of shuffles and cancels the run when it returns `false`. With no
/// callback the run is never cancelled. It never changes a result.
pub(crate) fn progress_hook(
    on_progress: Option<js_sys::Function>,
) -> impl FnMut(Progress) -> Control {
    move |p: Progress| {
        let Some(cb) = &on_progress else {
            return Control::Continue;
        };
        let keep_going = cb
            .call2(&JsValue::NULL, &p.done.into(), &p.total.into())
            .map_or(true, |v| v.as_bool() != Some(false));
        if keep_going {
            Control::Continue
        } else {
            Control::Cancel
        }
    }
}

//! The WASM surface of behaviour preprocessing: one call from typed arrays
//! and a params JSON to position, speed, bins and masks. The logic is
//! [`crate::preprocess`]; nothing is computed here.

use wasm_bindgen::prelude::*;

use crate::js_util::js_err;
use crate::params::preprocess::Preprocess;
use crate::params::CabanaParams;
use crate::preprocess::Clock;
use crate::preprocess::{preprocess_behavior, BehaviorInput, PositionUnits, Preprocessed};
use crate::qc::{position_qc, QcResult};

fn parse_params(func: &str, json: &str) -> Result<Preprocess, JsError> {
    let p: Preprocess = serde_json::from_str(json).map_err(|e| js_err(func, e))?;
    p.check().map_err(|e| js_err(func, e))?;
    Ok(p)
}

/// The `preprocess` params block with the defaults filled in, as JSON.
/// `json` is a partial block (`{}` for the defaults); a value out of range is
/// an error naming its path.
#[wasm_bindgen(js_name = resolvePreprocessParams)]
pub fn resolve_preprocess_params(json: &str) -> Result<String, JsError> {
    let p = parse_params("resolvePreprocessParams", json)?;
    serde_json::to_string(&p).map_err(|e| js_err("resolvePreprocessParams", e))
}

/// The result of [`preprocess_behavior_js`]: one entry per neural frame in
/// each array.
#[wasm_bindgen(js_name = PreprocessedBehavior)]
pub struct PreprocessedBehavior {
    inner: Preprocessed,
}

#[wasm_bindgen(js_class = PreprocessedBehavior)]
impl PreprocessedBehavior {
    /// Smoothed position (cm); `NaN` where untracked.
    #[wasm_bindgen(js_name = xCm)]
    pub fn x_cm(&self) -> Vec<f64> {
        self.inner.x_cm.clone()
    }

    #[wasm_bindgen(js_name = yCm)]
    pub fn y_cm(&self) -> Vec<f64> {
        self.inner.y_cm.clone()
    }

    /// Speed (cm/s); `NaN` where its window lacks a position.
    #[wasm_bindgen(js_name = speedCmS)]
    pub fn speed_cm_s(&self) -> Vec<f64> {
        self.inner.speed_cm_s.clone()
    }

    /// The grid bin of each frame (`iy × binsX + ix`), -1 outside the arena.
    pub fn bin(&self) -> Vec<i32> {
        self.inner.bin.clone()
    }

    /// 1 where the position is tracked and inside the arena.
    pub fn tracked(&self) -> Vec<u8> {
        self.inner.tracked.clone()
    }

    /// 1 where the speed is within the speed bounds.
    pub fn moving(&self) -> Vec<u8> {
        self.inner.moving.clone()
    }

    /// Frame rate, counts, bin counts and extent, as JSON.
    #[wasm_bindgen(js_name = infoJson)]
    pub fn info_json(&self) -> Result<String, JsError> {
        serde_json::to_string(&self.inner.info).map_err(|e| js_err("infoJson", e))
    }
}

/// Aligns one position series to the neural frames and derives speed, bins
/// and masks. `units` is `"px"` or `"cm"`; `params_json` is a (partial)
/// `preprocess` params block. A lost sample is `NaN` in `x` or `y`. `frames`
/// are the camera frame numbers of the samples, for
/// `tracking.exclude_frames` (omit when the file had none).
#[wasm_bindgen(js_name = preprocessBehavior)]
pub fn preprocess_behavior_js(
    neural_t: &[f64],
    camera_t: &[f64],
    x: &[f64],
    y: &[f64],
    units: &str,
    params_json: &str,
    frames: Option<Vec<i32>>,
) -> Result<PreprocessedBehavior, JsError> {
    const F: &str = "preprocessBehavior";
    let params = parse_params(F, params_json)?;
    let units = match units {
        "px" => PositionUnits::Px,
        "cm" => PositionUnits::Cm,
        u => return Err(js_err(F, format!("unknown position units {u:?}"))),
    };
    let frames: Option<Vec<i64>> = frames.map(|f| f.into_iter().map(i64::from).collect());
    let input = BehaviorInput {
        neural_t,
        camera_t,
        x,
        y,
        units,
        frames: frames.as_deref(),
    };
    preprocess_behavior(&input, &params)
        .map(|inner| PreprocessedBehavior { inner })
        .map_err(|e| js_err(F, e))
}

fn parse_behavior_params(func: &str, json: &str) -> Result<CabanaParams, JsError> {
    let p: CabanaParams = serde_json::from_str(json).map_err(|e| js_err(func, e))?;
    p.check_behavior().map_err(|e| js_err(func, e))?;
    Ok(p)
}

/// The neural time (s) of each camera time in `camera_t`, through the clock
/// of the `preprocess.clock` params (a partial params JSON). Epochs and
/// markers scored on the camera's clock are placed on the neural clock with
/// this.
#[wasm_bindgen(js_name = cameraToNeural)]
pub fn camera_to_neural(camera_t: &[f64], params_json: &str) -> Result<Vec<f64>, JsError> {
    let p = parse_behavior_params("cameraToNeural", params_json)?;
    let clock = Clock {
        offset_s: p.preprocess.clock.offset_s,
        scale: p.preprocess.clock.scale,
    };
    Ok(camera_t.iter().map(|&t| clock.to_neural(t)).collect())
}

/// The result of [`position_qc_js`].
#[wasm_bindgen(js_name = PositionQc)]
pub struct PositionQcResult {
    inner: QcResult,
}

#[wasm_bindgen(js_class = PositionQc)]
impl PositionQcResult {
    /// One flag byte per position sample: the `FLAG_` bits of `crate::qc`
    /// (1 lost and bridged, 2 gap, 4 jump, 8 speed outlier, 16 after dropped
    /// camera frames).
    pub fn flags(&self) -> Vec<u8> {
        self.inner.flags.clone()
    }

    /// The counts and the events, as JSON (`report` and `events`).
    #[wasm_bindgen(js_name = reportJson)]
    pub fn report_json(&self) -> Result<String, JsError> {
        serde_json::to_string(&serde_json::json!({
            "report": self.inner.report,
            "events": self.inner.events,
        }))
        .map_err(|e| js_err("reportJson", e))
    }
}

/// The position quality checks of one series on the camera's clock. `params_json`
/// is a (partial) params object: `preprocess` supplies the scale and the longest
/// bridged gap, `qc` the thresholds. A lost sample is `NaN` in `x` or `y`.
#[wasm_bindgen(js_name = positionQc)]
pub fn position_qc_js(
    camera_t: &[f64],
    x: &[f64],
    y: &[f64],
    units: &str,
    params_json: &str,
) -> Result<PositionQcResult, JsError> {
    const F: &str = "positionQc";
    let p = parse_behavior_params(F, params_json)?;
    let units = match units {
        "px" => PositionUnits::Px,
        "cm" => PositionUnits::Cm,
        u => return Err(js_err(F, format!("unknown position units {u:?}"))),
    };
    position_qc(camera_t, x, y, units, &p.preprocess, &p.qc)
        .map(|inner| PositionQcResult { inner })
        .map_err(|e| js_err(F, e))
}

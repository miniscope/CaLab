//! Migrations of stored params between [`PARAMS_VERSION`]s.
//!
//! A params block is stored with its `params_version`. An older block is
//! brought up to date in memory by the steps of [`MIGRATIONS`], applied in
//! order; each step is a pure JSON → JSON function from version `n` to
//! `n + 1`. A renamed or moved field is a step here, not a serde alias, so
//! the structs only ever describe the current layout. A newer block is
//! refused: this build cannot know what its fields mean.

use serde_json::Value;

use super::PARAMS_VERSION;

/// One migration step: params of version `from` to version `from + 1`.
#[derive(Clone, Copy)]
pub struct Migration {
    /// The version the step reads.
    pub from: u32,
    /// The step. It returns an error message for a block it cannot read.
    pub step: fn(Value) -> Result<Value, String>,
}

/// The migration steps of this build, by ascending `from`.
pub const MIGRATIONS: &[Migration] = &[
    Migration {
        from: 1,
        step: v1_to_v2,
    },
    Migration {
        from: 2,
        step: v2_to_v3,
    },
    Migration {
        from: 3,
        step: v3_to_v4,
    },
    Migration {
        from: 4,
        step: v4_to_v5,
    },
    Migration {
        from: 5,
        step: v5_to_v6,
    },
];

/// µm per frame pixel of the microscope version 5 assumed without optics
/// (Miniscope V4 at full frame: 4.8 µm ÷ 3).
const V5_ASSUMED_UM_PER_PX: f64 = 4.8 / 3.0;

/// The version 5 motion searches that version 6 gives in µm: (block path,
/// px key, µm key).
const V5_PX_FIELDS: &[(&[&str], &str, &str)] = &[
    (&["motion"], "max_shift_px", "max_shift_um"),
    (
        &["motion", "nonrigid"],
        "max_patch_shift_px",
        "max_patch_shift_um",
    ),
];

/// Version 6 gives the motion searches at the sample: `motion.max_shift_px`
/// becomes `motion.max_shift_um` and `motion.nonrigid.max_patch_shift_px`
/// becomes `max_patch_shift_um`, each the px × the layer's µm per pixel
/// (snapped to 1e-6 µm). The layer's µm per pixel is its
/// `optics.sensor_pixel_um` × `optics.binning` (1 when it sets none) ÷
/// `optics.magnification` when it sets both of those, else the Miniscope
/// V4's 1.6 that version 5 assumed. A layer cannot know the frame width or
/// the optics of the layers under it, so a binning that followed the frame
/// width, or optics set in another layer, are not seen: a px value then
/// converts at binning 1 or at the V4's scale.
pub fn v5_to_v6(mut v: Value) -> Result<Value, String> {
    let um_per_px = layer_um_per_px(&v)?;
    'fields: for &(path, old, new) in V5_PX_FIELDS {
        let mut block = &mut v;
        let mut parent = "params".to_string();
        for key in path {
            let obj = block
                .as_object_mut()
                .ok_or(format!("{parent} must be an object"))?;
            let Some(b) = obj.get_mut(*key) else {
                continue 'fields;
            };
            block = b;
            parent = if parent == "params" {
                (*key).to_string()
            } else {
                format!("{parent}.{key}")
            };
        }
        let obj = block
            .as_object_mut()
            .ok_or(format!("{parent} must be an object"))?;
        if let Some(px) = obj.remove(old) {
            let um = match px.as_f64() {
                Some(x) => Value::from((x * um_per_px * 1e6).round() / 1e6),
                None if px.is_null() => continue,
                None => return Err(format!("{parent}.{old} must be a number")),
            };
            obj.insert(new.into(), um);
        }
    }
    Ok(v)
}

/// µm per frame pixel of a version 5 layer for [`v5_to_v6`].
fn layer_um_per_px(v: &Value) -> Result<f64, String> {
    let Some(optics) = v.get("optics") else {
        return Ok(V5_ASSUMED_UM_PER_PX);
    };
    let optics = optics.as_object().ok_or("optics must be an object")?;
    let num = |key: &str| -> Result<Option<f64>, String> {
        match optics.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(x) => x
                .as_f64()
                .map(Some)
                .ok_or(format!("optics.{key} must be a number")),
        }
    };
    Ok(match (num("sensor_pixel_um")?, num("magnification")?) {
        (Some(pixel), Some(mag)) => pixel * num("binning")?.unwrap_or(1.0) / mag,
        _ => V5_ASSUMED_UM_PER_PX,
    })
}

/// The version 4 durations that version 5 counts in frames: (block path,
/// seconds key, frames key).
const V4_FRAME_FIELDS: &[(&[&str], &str, &str)] = &[
    (&["preprocess"], "warmup_s", "warmup_frames"),
    (&["preprocess", "background"], "boxcar_s", "boxcar_frames"),
    (&["motion"], "template_refresh_s", "template_refresh_frames"),
    (&["motion"], "warmup_s", "warmup_frames"),
    (&["factors"], "window_s", "window_frames"),
];

/// Version 5 counts sample counts, compute blocks and per-frame sensor
/// effects in frames: the calibration (`preprocess.warmup_frames`), the
/// background boxcar (`preprocess.background.boxcar_frames`), the motion
/// template's refresh and warm-up (`motion.template_refresh_frames`,
/// `warmup_frames`) and the factor window (`factors.window_frames`). Every
/// other duration stays in seconds and converts at the recording's frame
/// rate. Version 4 converted all of them at a fixed 20 fps whatever the
/// recording's rate, so `max(1, round(s × 20))` frames (0 stays 0) is what
/// a version 4 run used for these.
pub fn v4_to_v5(mut v: Value) -> Result<Value, String> {
    'fields: for &(path, old, new) in V4_FRAME_FIELDS {
        let mut block = &mut v;
        let mut parent = "params".to_string();
        for key in path {
            let obj = block
                .as_object_mut()
                .ok_or(format!("{parent} must be an object"))?;
            let Some(b) = obj.get_mut(*key) else {
                continue 'fields;
            };
            block = b;
            parent = if parent == "params" {
                (*key).to_string()
            } else {
                format!("{parent}.{key}")
            };
        }
        let obj = block
            .as_object_mut()
            .ok_or(format!("{parent} must be an object"))?;
        if let Some(s) = obj.remove(old) {
            let frames = match s.as_f64() {
                Some(x) => Value::from(super::resolve::frames(x, 20.0)),
                None if s.is_null() => continue,
                None => return Err(format!("{parent}.{old} must be a number")),
            };
            obj.insert(new.into(), frames);
        }
    }
    Ok(v)
}

/// Version 4 made the flattener σ and the background ring lengths in µm of
/// their own instead of multiples of the footprint diameter:
/// `scales.flatten_sigma_per_d` becomes `scales.flatten_sigma_um` and
/// `discover.ring.{inner,outer}_per_d` become `{inner,outer}_um`, each the
/// multiple × the layer's footprint diameter in µm (its
/// `scales.cell_body_diameter_um` × `scales.footprint_spread`, the defaults
/// where it sets neither). A layer that sets `scales.cell_diameter_px`
/// converts at that µm diameter too: a pixel diameter is not a length.
pub fn v3_to_v4(mut v: Value) -> Result<Value, String> {
    let obj = v.as_object_mut().ok_or("params must be an object")?;
    let scales = match obj.get("scales") {
        None => None,
        Some(s) => Some(s.as_object().ok_or("scales must be an object")?.clone()),
    };
    let num = |key: &str, default: f64| -> Result<f64, String> {
        match scales.as_ref().and_then(|s| s.get(key)) {
            None | Some(Value::Null) => Ok(default),
            Some(x) => x.as_f64().ok_or(format!("scales.{key} must be a number")),
        }
    };
    let d_um = num("cell_body_diameter_um", super::DEFAULT_CELL_BODY_UM)?
        * num("footprint_spread", super::DEFAULT_FOOTPRINT_SPREAD)?;
    let to_um = |x: Value, key: &str| -> Result<Value, String> {
        let k = x.as_f64().ok_or(format!("{key} must be a number"))?;
        Ok(Value::from(k * d_um))
    };
    if let Some(s) = obj.get_mut("scales").and_then(Value::as_object_mut) {
        if let Some(k) = s.remove("flatten_sigma_per_d") {
            s.insert(
                "flatten_sigma_um".into(),
                to_um(k, "scales.flatten_sigma_per_d")?,
            );
        }
    }
    if let Some(dis) = obj.get_mut("discover") {
        let dis = dis.as_object_mut().ok_or("discover must be an object")?;
        if let Some(ring) = dis.get_mut("ring") {
            let ring = ring
                .as_object_mut()
                .ok_or("discover.ring must be an object")?;
            for side in ["inner", "outer"] {
                if let Some(k) = ring.remove(&format!("{side}_per_d")) {
                    let key = format!("discover.ring.{side}_per_d");
                    ring.insert(format!("{side}_um"), to_um(k, &key)?);
                }
            }
        }
    }
    Ok(v)
}

/// Version 3 made `seed.from` an object (`{run, stream, file}`): a version
/// 2 string named the past run, so it becomes `{"run": <it>}`.
pub fn v2_to_v3(mut v: Value) -> Result<Value, String> {
    let obj = v.as_object_mut().ok_or("params must be an object")?;
    let Some(seed) = obj.get_mut("seed") else {
        return Ok(v);
    };
    let seed = seed.as_object_mut().ok_or("seed must be an object")?;
    if let Some(Value::String(run)) = seed.get("from").cloned() {
        seed.insert("from".into(), serde_json::json!({ "run": run }));
    }
    Ok(v)
}

/// Version 2 split the physical cell diameter into the cell body and the
/// footprint spread. A version 1 `scales.expected_cell_diameter_um` was the
/// footprint's diameter in µm: it becomes `scales.cell_body_diameter_um`
/// with `scales.footprint_spread` 1, so it gives the same pixels. (Version
/// 1 also defaulted `scales.cell_diameter_px` to 10, which the app cleared
/// whenever a µm diameter was asked for; a layer that does not set it keeps
/// meaning "derive it".)
pub fn v1_to_v2(mut v: Value) -> Result<Value, String> {
    let obj = v.as_object_mut().ok_or("params must be an object")?;
    let Some(scales) = obj.get_mut("scales") else {
        return Ok(v);
    };
    let scales = scales.as_object_mut().ok_or("scales must be an object")?;
    if let Some(um) = scales.remove("expected_cell_diameter_um") {
        if !um.is_null() {
            scales.insert("cell_body_diameter_um".into(), um);
            scales.insert("footprint_spread".into(), Value::from(1.0));
        }
    }
    Ok(v)
}

/// Why stored params could not be migrated.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MigrateError {
    /// The params come from a newer build.
    Newer { found: u32, current: u32 },
    /// No step reads this version.
    Missing { from: u32 },
    /// A step refused the params.
    Step { from: u32, message: String },
}

impl std::fmt::Display for MigrateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            MigrateError::Newer { found, current } => write!(
                f,
                "params version {found} is newer than this build's {current}; not read"
            ),
            MigrateError::Missing { from } => {
                write!(f, "no migration from params version {from}")
            }
            MigrateError::Step { from, message } => {
                write!(f, "migration from params version {from} failed: {message}")
            }
        }
    }
}

impl std::error::Error for MigrateError {}

/// `params`, stored at version `from`, at [`PARAMS_VERSION`].
pub fn migrate(params: Value, from: u32) -> Result<Value, MigrateError> {
    migrate_with(params, from, PARAMS_VERSION, MIGRATIONS)
}

/// `params`, stored at version `from`, at version `to`, through `steps`.
/// Same version: unchanged. Each version from `from` to `to - 1` needs one
/// step.
pub fn migrate_with(
    mut params: Value,
    from: u32,
    to: u32,
    steps: &[Migration],
) -> Result<Value, MigrateError> {
    if from > to {
        return Err(MigrateError::Newer {
            found: from,
            current: to,
        });
    }
    for v in from..to {
        let m = steps
            .iter()
            .find(|m| m.from == v)
            .ok_or(MigrateError::Missing { from: v })?;
        params = (m.step)(params).map_err(|message| MigrateError::Step { from: v, message })?;
    }
    Ok(params)
}

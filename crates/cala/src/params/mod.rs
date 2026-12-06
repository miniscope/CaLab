//! The run parameters of cala ([`CalaParams`]): every value a user, a config
//! file or `qc_eval` may set, with its unit, range, level and description.
//!
//! The structs are the one definition. The JSON Schema
//! (`crates/cala/schema/cala-params.schema.json`) and the TS types
//! (`apps/cala/src/params/cala-params.d.ts`) are generated from them by
//! `npm run gen:params`; the drift tests in `tests.rs` fail when either
//! checked-in file is stale.
//!
//! Conventions:
//!
//! * Durations are seconds (`_s`); [`resolve`] turns them into frames.
//!   Counts of frames are sample sizes or schedules (`_frames`), never
//!   durations.
//! * Cell-scale pixel sizes are multiples of the cell diameter (`_d`,
//!   `_per_d`); tissue lengths that do not follow the cell are µm (`_um`),
//!   resolved through the optics; absolute pixel sizes end in `_px`.
//! * `null` means "derived" or "off", as the field's description says.
//!   The one number that means off is `settle.background.cap: 0`, a
//!   labelled choice of its enum.
//! * Every block is `#[serde(default)]`: a partial params object (any subset
//!   of keys, at any depth) deserialises to the defaults plus what it sets.
//!   Unknown keys are ignored by serde; the app lists them to the user.
//!
//! The defaults are the app's shipped configuration. [`resolve::resolve`]
//! turns params into [`resolve::EngineView`], the engine-unit view pinned by
//! the golden files in `tests/golden/`, and [`engine::Engine`] builds the
//! engine's config structs from it. The wasm bindings take a resolved
//! handle (`js::ResolvedParams`); `qc_eval`'s flags are turned into params
//! with the help of [`loose`].

pub mod engine;
#[cfg(feature = "jsbindings")]
pub mod js;
pub mod layer;
pub mod loose;
pub mod meta;
pub mod ranges;
pub mod resolve;

#[cfg(test)]
mod tests;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// The version of the [`CalaParams`] layout. A params file of any other
/// `params_version` is refused: params are never migrated.
pub const PARAMS_VERSION: u32 = 6;

/// The default footprint spread: a footprint appears about 1.6 × as wide
/// as the cell body (scattering and the optics' blur). A plain physical
/// default; on a Miniscope V4 (1.6 µm per pixel) the default 10 µm body
/// gives a 10 px footprint.
pub const DEFAULT_FOOTPRINT_SPREAD: f64 = 1.6;

/// The default cell body diameter, µm.
pub const DEFAULT_CELL_BODY_UM: f64 = 10.0;

/// The default flattener σ, µm: twice the default footprint diameter
/// (10 µm × 1.6), so it removes about 1.5 % of an isolated cell's peak
/// (`preprocess::flatten`, "Choosing σ").
pub const DEFAULT_FLATTEN_SIGMA_UM: f64 = 32.0;

/// The default background ring (inner, outer radius), µm: 1.2 and 2.0
/// default footprint diameters.
pub const DEFAULT_RING_UM: [f64; 2] = [19.2, 32.0];

/// The default footprint smoothing σ, µm: a tenth of the default footprint
/// diameter, about the optics' blur.
pub const DEFAULT_SMOOTH_SIGMA_UM: f64 = 1.6;

/// The point-spread σ of the assumed microscope (Miniscope V4), µm: the
/// blur of `scales.psf_sigma_um` when no preset gives one. 1.5 px at the
/// V4's 1.6 µm per pixel; a test checks the V4 preset gives the same.
/// See tools/cala-eval/results/2026-11-30-psf-per-microscope.md.
pub const DEFAULT_PSF_SIGMA_UM: f64 = 2.4;

/// The default largest rigid motion shift, µm: brain motion is a tissue
/// distance. 15 px on a Miniscope V4 (1.6 µm per pixel).
pub const DEFAULT_MAX_SHIFT_UM: f64 = 24.0;

/// The default largest shift of a non-rigid patch beyond the rigid shift,
/// µm: 3 px on a Miniscope V4.
pub const DEFAULT_MAX_PATCH_SHIFT_UM: f64 = 4.8;

/// The widest a frame may be off a whole fraction of the sensor width and
/// still be taken as binned by that fraction ([`resolve::derived_binning`]):
/// 3 %, so a 304 or 300 px frame of a 608 px sensor is binning 2 and a
/// 400 px crop of it is not.
pub const BINNING_RATIO_TOLERANCE: f64 = 0.03;

/// The microscope presets, `(id, config file)`: one file each in
/// `crates/cala/presets/` (README there). The app reads the same files.
pub const PRESETS: &[(&str, &str)] = &[
    (
        "miniscope-v3",
        include_str!("../../presets/miniscope-v3.json"),
    ),
    (
        "miniscope-v4",
        include_str!("../../presets/miniscope-v4.json"),
    ),
    (
        "miniscope-zero",
        include_str!("../../presets/miniscope-zero.json"),
    ),
];

/// The microscope assumed when the params do not give the optics (no sensor
/// pixel size or no magnification) and nothing identified it: Miniscope V4.
/// [`resolve::cell_diameter`] then sizes the footprint at its µm per pixel
/// at full frame (binning 1) and tags the diameter
/// [`resolve::DiameterSource::Assumed`]. The schema carries the id
/// (`x-assumed-preset` on `optics`), so the app assumes the same one.
pub const ASSUMED_PRESET: &str = "miniscope-v4";

/// The config file of preset `id` (None: no preset has it).
pub fn preset_file(id: &str) -> Option<&'static str> {
    PRESETS.iter().find(|(p, _)| *p == id).map(|(_, f)| *f)
}

/// The `params.optics` of preset `id` (None: no preset has it).
pub fn preset_optics(id: &str) -> Option<Optics> {
    let v: serde_json::Value = serde_json::from_str(preset_file(id)?).expect("presets are JSON");
    Some(
        serde_json::from_value(v.pointer("/params/optics").cloned().unwrap_or_default())
            .expect("a preset's optics are optics"),
    )
}

/// The `params.scales.psf_sigma_um` of preset `id` (None: no preset has
/// it, or it gives none).
pub fn preset_psf_sigma_um(id: &str) -> Option<f64> {
    let v: serde_json::Value = serde_json::from_str(preset_file(id)?).expect("presets are JSON");
    v.pointer("/params/scales/psf_sigma_um")?.as_f64()
}

/// µm per frame pixel of the assumed microscope ([`ASSUMED_PRESET`]) at
/// full frame: its sensor pixel ÷ its magnification, binning 1 whatever the
/// frame width (a cropped or unknown frame is not taken as binned).
pub fn assumed_um_per_px() -> f64 {
    assumed_um_per_px_binned(1)
}

/// [`assumed_um_per_px`] for pixels of `k` × `k` sensor pixels: sensor pixel
/// × `k` ÷ magnification. The optics are read once.
pub fn assumed_um_per_px_binned(k: u32) -> f64 {
    static OPTICS: std::sync::OnceLock<(f64, f64)> = std::sync::OnceLock::new();
    let (pixel, mag) = *OPTICS.get_or_init(|| {
        let o = preset_optics(ASSUMED_PRESET).expect("the assumed preset exists");
        let pixel = o
            .sensor_pixel_um
            .expect("the assumed preset's sensor pixel");
        let mag = o.magnification.expect("the assumed preset's magnification");
        (pixel, mag)
    });
    pixel * f64::from(k) / mag
}

/// All run parameters of cala.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
#[schemars(title = "cala parameters")]
pub struct CalaParams {
    /// The microscope's optics: they turn sizes at the sample into pixels.
    #[schemars(title = "Optics")]
    pub optics: Optics,
    /// Spatial scales: the footprint diameter, which sets the detection
    /// scales, and the background and smoothing lengths, which do not follow it.
    #[schemars(title = "Scales")]
    pub scales: Scales,
    /// The recording's frame rate.
    #[schemars(title = "Time")]
    pub time: Time,
    /// Which part of the frame is processed.
    #[schemars(title = "Input")]
    pub input: Input,
    /// Footprints a run starts from.
    #[schemars(title = "Seed footprints")]
    pub seed: Seed,
    /// Which stages run.
    #[schemars(title = "Stages")]
    pub stages: Stages,
    /// Calibration, flicker, line and background corrections of each frame.
    #[schemars(title = "Preprocessing")]
    pub preprocess: Preprocess,
    /// Motion correction.
    #[schemars(title = "Motion correction")]
    pub motion: Motion,
    /// The sensor flat field estimated from the recording's own motion.
    #[schemars(title = "Flat field")]
    pub flat_field: FlatField,
    /// Cell discovery (the slow loop).
    #[schemars(title = "Discover")]
    pub discover: Discover,
    /// Re-reading past frames for the slow loop during Discover.
    #[schemars(title = "Look-back")]
    pub lookback: Lookback,
    /// Background settle and Final settle.
    #[schemars(title = "Settle")]
    pub settle: Settle,
    /// The per-frame trace solve.
    #[schemars(title = "Traces")]
    pub trace: Trace,
    /// Online quality control of the cells.
    #[schemars(title = "Quality control")]
    pub qc: Qc,
    /// Windowed low-rank factors of the preprocessed frames.
    #[schemars(title = "Factors")]
    pub factors: Factors,
    /// What is written to the export.
    #[schemars(title = "Export")]
    pub export: Export,
    /// How much compute the run uses, and whether its results may depend on
    /// it.
    #[schemars(title = "Compute")]
    pub compute: Compute,
}

// ---- optics ----

/// The microscope's optics. The size of one frame pixel at the sample is
/// `sensor_pixel_um × binning ÷ magnification`. Without the sensor pixel
/// size and the magnification, the microscope named by `x-assumed-preset`
/// (Miniscope V4) is assumed, at binning 1.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
#[schemars(extend("x-assumed-preset" = ASSUMED_PRESET))]
pub struct Optics {
    /// Side of one sensor pixel. `null`: not known.
    #[schemars(
        title = "Sensor pixel size",
        range(min = 0.1, max = 100.0),
        extend("x-unit" = "um", "x-level" = "main")
    )]
    pub sensor_pixel_um: Option<f64>,
    /// Magnification from the sample to the sensor. `null`: not known.
    #[schemars(
        title = "Magnification",
        range(min = 0.01, max = 1000.0),
        extend("x-unit" = "ratio", "x-level" = "main")
    )]
    pub magnification: Option<f64>,
    /// Sensor pixels per frame pixel along each side. `null`: the sensor
    /// width over the frame width when the sensor width is known and that
    /// ratio is within 3 % of a whole number of at least 2 (a binned frame),
    /// else 1 (a full or cropped frame: a crop can be any width).
    #[schemars(
        title = "Sensor binning",
        range(min = 1, max = 16),
        extend(
            "x-unit" = "count",
            "x-level" = "main",
            "x-derived" = "optics.sensor_width_px ÷ the frame width, when within 3 % of a whole number ≥ 2; else 1"
        )
    )]
    pub binning: Option<u32>,
    /// Width of the full sensor. `null`: not known.
    #[schemars(
        title = "Sensor width",
        range(min = 1, max = 65535),
        extend("x-unit" = "px", "x-level" = "main")
    )]
    pub sensor_width_px: Option<u32>,
}

// ---- scales ----

/// Spatial scales. The detection scales of the engine (detection blur,
/// seed disk, same-spot radius, zone guard) follow the footprint diameter:
/// the cell body diameter × the footprint spread, in pixels. The lengths
/// that set a footprint's zero level and shape (the flattener σ, the
/// background ring, the footprint smoothing, the point-spread σ) are
/// lengths at the sample of their own, resolved through the same optics.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Scales {
    /// The diameter of the cells' bodies at the sample: what you would
    /// measure under a microscope. With the optics known, the footprint
    /// diameter in pixels is this × `footprint_spread` ÷ µm per pixel.
    #[schemars(
        title = "Cell body diameter",
        range(min = 1.0, max = 200.0),
        extend("x-unit" = "um", "x-level" = "main")
    )]
    pub cell_body_diameter_um: f64,
    /// How much larger a cell's footprint appears than its body, mostly
    /// from scattering: deeper or blurrier imaging spreads more. The engine
    /// works on the footprint. When unsure, err large: a footprint set too small costs far more
    /// cells than one set too large.
    #[schemars(
        title = "Footprint spread",
        range(min = 1.0, max = 6.0),
        extend("x-unit" = "ratio", "x-level" = "main")
    )]
    pub footprint_spread: f64,
    /// The footprint diameter in pixels of the recording as saved (divided
    /// by `input.spatial_binning`), set directly. When set it overrides the
    /// diameter from the cell body, the spread and the optics. Detection and every cell-scale radius follow the resolved
    /// diameter. `null`: the cell body diameter × the spread
    /// ÷ µm per pixel, of the optics when they are known, else of the
    /// assumed microscope (Miniscope V4, `x-assumed-preset`).
    #[schemars(
        title = "Footprint diameter in pixels",
        range(min = 4.0, max = 64.0),
        extend(
            "x-unit" = "px",
            "x-level" = "advanced",
            "x-refined-by" = "data",
            "x-derived" = "scales.cell_body_diameter_um × scales.footprint_spread ÷ optics µm per pixel"
        )
    )]
    pub cell_diameter_px: Option<f64>,
    /// The point-spread σ at the sample: the blur of the imaging (optics,
    /// scattering and defocus in the tissue) as a Gaussian σ. Light is
    /// smoothed at this scale before a footprint's support is traced, and
    /// the smallest support is a multiple of it. A microscope preset sets
    /// its own. `null`: the assumed microscope's 2.4 µm (Miniscope V4)
    /// through the optics.
    #[schemars(
        title = "Point-spread σ",
        range(min = 0.5, max = 20.0),
        extend(
            "x-unit" = "um",
            "x-level" = "advanced",
            "x-derived" = "the Miniscope V4's 2.4 µm when no preset gives one"
        )
    )]
    pub psf_sigma_um: Option<f64>,
    /// The point-spread σ in pixels of the recording as saved (divided by
    /// `input.spatial_binning`), set directly; overrides `psf_sigma_um` and
    /// the optics. A params file of layout version 6 or
    /// older that sets it keeps its value, so it reproduces its runs.
    /// `null`: `psf_sigma_um` through the optics.
    #[schemars(
        title = "Point-spread σ in pixels",
        range(min = 0.6, max = 8.0),
        extend(
            "x-unit" = "px",
            "x-level" = "internal",
            "x-derived" = "scales.psf_sigma_um ÷ optics µm per pixel"
        )
    )]
    pub psf_sigma_px: Option<f64>,
    /// σ of the flattening low-pass at the sample: the length beyond which
    /// light counts as background. It does not follow the cell diameter.
    #[schemars(
        title = "Flatten σ",
        range(min = 1.0, max = 500.0),
        extend("x-unit" = "um", "x-level" = "advanced")
    )]
    pub flatten_sigma_um: f64,
    /// σ of the flattening low-pass in pixels of the recording as saved
    /// (divided by `input.spatial_binning`); overrides the length above.
    /// `null`: `flatten_sigma_um` through the optics.
    #[schemars(
        title = "Flatten σ in pixels",
        range(min = 1.0, max = 256.0),
        extend(
            "x-unit" = "px",
            "x-level" = "internal",
            "x-derived" = "scales.flatten_sigma_um ÷ optics µm per pixel"
        )
    )]
    pub flatten_sigma_px: Option<f64>,
    /// σ of the blur a footprint estimated from few frames gets before it is
    /// published, at the sample: the scale of the optics, so the blur removes
    /// pixel noise and keeps the footprint's shape. It does not follow the
    /// cell diameter.
    #[schemars(
        title = "Footprint smoothing σ",
        range(min = 0.1, max = 20.0),
        extend("x-unit" = "um", "x-level" = "internal")
    )]
    pub smooth_sigma_um: f64,
}

impl Default for Scales {
    fn default() -> Scales {
        Scales {
            cell_body_diameter_um: DEFAULT_CELL_BODY_UM,
            footprint_spread: DEFAULT_FOOTPRINT_SPREAD,
            cell_diameter_px: None,
            psf_sigma_um: None,
            psf_sigma_px: None,
            flatten_sigma_um: DEFAULT_FLATTEN_SIGMA_UM,
            flatten_sigma_px: None,
            smooth_sigma_um: DEFAULT_SMOOTH_SIGMA_UM,
        }
    }
}

// ---- time ----

/// The recording's frame rate. Every duration of the params is converted
/// to frames at it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Time {
    /// The frame rate to use instead of the one read from the file; for a
    /// file that has none or a wrong one. `null`: the file's frame rate.
    // The floor keeps the QC's history of `MIN_HISTORY_S` seconds at or above
    // its 16-frame minimum (`QcConfig::validate`).
    #[schemars(
        title = "Frame rate override",
        range(min = 4.0, max = 1000.0),
        extend("x-unit" = "Hz", "x-level" = "advanced", "x-scope" = "stream")
    )]
    pub fps_override: Option<f64>,
}

// ---- input ----

/// Which part of the frame is processed, and at what resolution.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Input {
    /// The rectangle of the motion-corrected frame that is processed.
    /// `null`: the full frame.
    #[schemars(
        title = "Crop",
        extend("x-unit" = "px", "x-level" = "main", "x-widget" = "crop-rect")
    )]
    pub crop: Option<CropRect>,
    /// Average each 2 × 2 block of the recording's pixels into one as the
    /// frames are read, before every stage: a quarter of the pixels, so
    /// faster and lighter, with a small loss on small or dim cells.
    /// Lengths at the sample stay the same and halve in pixels; the slow-loop
    /// tile and margin and every pixel-valued field count pixels of the
    /// recording as saved, so they halve too. Footprints, traces and exports
    /// are on the binned grid. A run is refused when the binned footprint is
    /// under 4 px or the point-spread σ under 0.6 px; it was measured down to
    /// 5 px footprints. Binning at acquisition is `optics.binning`.
    #[schemars(
        title = "Spatial binning",
        extend(
            "x-unit" = "count",
            "x-level" = "main",
            "enum" = [1, 2],
            "x-enum-labels" = ["Off", "2 × 2"]
        )
    )]
    pub spatial_binning: u32,
}

impl Default for Input {
    fn default() -> Self {
        Input {
            crop: None,
            spatial_binning: 1,
        }
    }
}

/// A rectangle of the frame, in pixels from the top-left corner.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct CropRect {
    /// Left edge, px.
    pub x: u32,
    /// Top edge, px.
    pub y: u32,
    /// Width, px.
    #[schemars(range(min = 1))]
    pub width: u32,
    /// Height, px.
    #[schemars(range(min = 1))]
    pub height: u32,
}

// ---- seed ----

/// Footprints a run starts from.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Seed {
    /// The past result whose footprints the run starts from. `null`: start
    /// from an empty library.
    #[schemars(
        title = "Start from footprints of",
        extend("x-unit" = "none", "x-level" = "main", "x-widget" = "seed-picker")
    )]
    pub from: Option<SeedFrom>,
    /// Which of that result's cells are taken.
    #[schemars(
        title = "Cells taken",
        extend("x-unit" = "none", "x-level" = "main")
    )]
    pub select: SeedSelect,
    /// The cell ids taken when `select` is `ids`.
    #[schemars(
        title = "Cell ids",
        extend("x-unit" = "none", "x-level" = "main")
    )]
    pub ids: Vec<u32>,
    /// Apply: trace those cells unchanged through the recording (no
    /// Discover edits, the source's cell ids). Off: a seeded run, which
    /// refines them and finds new cells.
    #[schemars(
        title = "Apply (cells unchanged)",
        extend("x-unit" = "none", "x-level" = "main")
    )]
    pub apply: bool,
}

/// Where seed footprints come from: a run of the project and its stream, or
/// an export file outside it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct SeedFrom {
    /// The past run's id (`calab-run.json` `run.id`).
    pub run: Option<String>,
    /// The stream ref of that run's result.
    pub stream: Option<String>,
    /// An export file's name, when the footprints come from a file picked
    /// outside the project.
    pub file: Option<String>,
}

/// Which cells of a seed run are taken.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SeedSelect {
    /// Every cell.
    #[default]
    #[schemars(title = "All")]
    All,
    /// The cells that pass QC.
    #[schemars(title = "Cells that pass QC")]
    QcPass,
    /// The cells listed in `ids`.
    #[schemars(title = "Listed ids")]
    Ids,
}

// ---- stages ----

/// Which stages run.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Stages {
    /// Look for new cells during Discover. Off: only the seed footprints are
    /// refined and traced.
    #[schemars(
        title = "Find new cells",
        extend("x-unit" = "none", "x-level" = "main")
    )]
    pub find_new_cells: bool,
    /// Run Extract after Discover: final traces of every frame with the
    /// footprints frozen.
    #[schemars(
        title = "Extract after Discover",
        extend("x-unit" = "none", "x-level" = "main", "x-when" = "recording")
    )]
    pub extract: bool,
}

impl Default for Stages {
    fn default() -> Stages {
        Stages {
            find_new_cells: true,
            extract: true,
        }
    }
}

// ---- preprocess ----

/// Calibration, flicker, line and background corrections of each frame.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Preprocess {
    /// Frames at the start of the recording used for the calibration (field
    /// of view, hot pixels, first noise map). A sample count: it sets how
    /// reliable those estimates are, so it does not follow the frame rate.
    #[schemars(
        title = "Calibration frames",
        range(min = 10, max = 12000),
        extend("x-unit" = "frames", "x-level" = "advanced")
    )]
    pub warmup_frames: u32,
    /// Which flicker components are removed from each frame.
    #[schemars(title = "Flicker", extend("x-unit" = "none", "x-level" = "advanced"))]
    pub flicker: Flicker,
    /// Which line artifacts are removed from each frame.
    #[schemars(
        title = "Line artifacts",
        extend("x-unit" = "none", "x-level" = "advanced")
    )]
    pub lines: Lines,
    /// The lens field of view.
    #[schemars(title = "Field of view")]
    pub fov: Fov,
    /// A pixel is hot or cold when it differs from its neighbourhood by this
    /// many noise σ.
    #[schemars(
        title = "Hot-pixel threshold",
        range(min = 1.0, max = 50.0),
        extend("x-unit" = "sigma", "x-level" = "internal")
    )]
    pub hot_pixel_k_sigma: f64,
    /// The background floor subtracted from each pixel.
    #[schemars(title = "Background floor")]
    pub background: Background,
}

impl Default for Preprocess {
    fn default() -> Preprocess {
        Preprocess {
            warmup_frames: 200,
            flicker: Flicker::Both,
            lines: Lines::Both,
            fov: Fov::default(),
            hot_pixel_k_sigma: 5.0,
            background: Background::default(),
        }
    }
}

/// Which flicker components are removed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Flicker {
    /// None.
    #[schemars(title = "Off")]
    Off,
    /// The per-frame offset.
    #[schemars(title = "Additive")]
    Additive,
    /// The per-frame gain.
    #[schemars(title = "Multiplicative")]
    Multiplicative,
    /// Offset and gain.
    #[schemars(title = "Both")]
    Both,
}

/// Which line artifacts are removed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Lines {
    /// None.
    #[schemars(title = "Off")]
    Off,
    /// Per-frame row noise.
    #[schemars(title = "Rows")]
    Rows,
    /// The static column pattern.
    #[schemars(title = "Columns")]
    Columns,
    /// Rows and columns.
    #[schemars(title = "Both")]
    Both,
}

/// The lens field of view.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Fov {
    /// A pixel is inside the field of view when its mean brightness is at
    /// least this share of the bright end of the frame.
    #[schemars(
        title = "Field-of-view threshold",
        extend(
            "exclusiveMinimum" = 0.0,
            "exclusiveMaximum" = 1.0,
            "x-unit" = "ratio",
            "x-level" = "advanced"
        )
    )]
    pub rel_threshold: f64,
    /// Fit a disk to the field of view instead of keeping its traced shape.
    #[schemars(
        title = "Fit a disk",
        extend("x-unit" = "none", "x-level" = "advanced")
    )]
    pub fit_disk: bool,
    /// Pixels of the recording as saved removed from the field of view's
    /// edge (divided by `input.spatial_binning`, rounded up).
    #[schemars(
        title = "Edge margin",
        range(min = 0, max = 256),
        extend("x-unit" = "px", "x-level" = "advanced")
    )]
    pub margin_px: u32,
}

impl Default for Fov {
    fn default() -> Fov {
        Fov {
            rel_threshold: 0.15,
            fit_disk: false,
            margin_px: 0,
        }
    }
}

/// The background floor subtracted from each pixel.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Background {
    /// Frames in the running-mean boxcar the floor is tracked on. It averages
    /// out per-frame sensor noise before the running minimum, so it is a
    /// frame count and does not follow the frame rate.
    #[schemars(
        title = "Background boxcar",
        range(min = 1, max = 256),
        extend("x-unit" = "frames", "x-level" = "internal")
    )]
    pub boxcar_frames: u32,
    /// Time constant of the floor's upward relaxation.
    #[schemars(
        title = "Background relaxation",
        range(min = 1.0, max = 3600.0),
        extend("x-unit" = "s", "x-level" = "internal")
    )]
    pub relax_s: f64,
}

impl Default for Background {
    fn default() -> Background {
        Background {
            boxcar_frames: 5,
            relax_s: 120.0,
        }
    }
}

// ---- motion ----

/// Motion correction.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Motion {
    /// The largest rigid shift searched, at the sample: brain motion is a
    /// tissue distance. It must come to at least 1 frame pixel.
    #[schemars(
        title = "Largest shift",
        range(min = 1.0, max = 200.0),
        extend("x-unit" = "um", "x-level" = "advanced")
    )]
    pub max_shift_um: f64,
    /// A frame's shift is taken from its correlation peak only when noise
    /// alone would produce a peak that high with at most this probability
    /// per frame. Otherwise the frame has nothing to register against and
    /// keeps the previous frame's shift. 1 accepts every peak.
    #[schemars(
        title = "Chance-peak probability",
        range(min = 1e-12, max = 1.0),
        extend("x-unit" = "none", "x-level" = "advanced")
    )]
    pub false_peak_chance: f64,
    /// Time constant of the registration template's running average (the
    /// tissue's memory, so it follows the frame rate). 0 keeps the warm-up
    /// template.
    #[schemars(
        title = "Template time constant",
        range(min = 0.0, max = 3600.0),
        extend("x-unit" = "s", "x-level" = "advanced")
    )]
    pub template_tau_s: f64,
    /// Frames between updates of the registration template: a compute
    /// cadence, not a duration.
    #[schemars(
        title = "Template refresh",
        range(min = 1, max = 12000),
        extend("x-unit" = "frames", "x-level" = "internal")
    )]
    pub template_refresh_frames: u32,
    /// Frames averaged into the first registration template: a sample count.
    #[schemars(
        title = "Template warm-up",
        range(min = 10, max = 12000),
        extend("x-unit" = "frames", "x-level" = "internal")
    )]
    pub warmup_frames: u32,
    /// Piecewise-rigid registration on a grid of patches.
    #[schemars(title = "Non-rigid")]
    pub nonrigid: NonRigid,
    /// At a session boundary of a Joint run, re-register the new session
    /// and carry the preprocessing state into it.
    #[schemars(
        title = "Align sessions",
        extend("x-unit" = "none", "x-level" = "advanced", "x-when" = "joint")
    )]
    pub session_fix: bool,
}

impl Default for Motion {
    fn default() -> Motion {
        Motion {
            max_shift_um: DEFAULT_MAX_SHIFT_UM,
            false_peak_chance: 1e-6,
            template_tau_s: 20.0,
            template_refresh_frames: 20,
            warmup_frames: 200,
            nonrigid: NonRigid::default(),
            session_fix: true,
        }
    }
}

/// Piecewise-rigid registration on a grid of patches.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct NonRigid {
    /// Refine the rigid shift per patch.
    #[schemars(
        title = "Non-rigid registration",
        extend("x-unit" = "none", "x-level" = "advanced")
    )]
    pub enabled: bool,
    /// Patches per side of the grid.
    #[schemars(
        title = "Patch grid",
        range(min = 2, max = 16),
        extend("x-unit" = "count", "x-level" = "advanced")
    )]
    pub grid: u32,
    /// The largest shift of a patch beyond the rigid shift, at the sample.
    /// With non-rigid registration on, it must come to at least half a
    /// frame pixel.
    #[schemars(
        title = "Largest patch shift",
        range(min = 0.0, max = 50.0),
        extend("x-unit" = "um", "x-level" = "advanced")
    )]
    pub max_patch_shift_um: f64,
}

impl Default for NonRigid {
    fn default() -> NonRigid {
        NonRigid {
            enabled: false,
            grid: 4,
            max_patch_shift_um: DEFAULT_MAX_PATCH_SHIFT_UM,
        }
    }
}

// ---- flat field ----

/// The sensor flat field estimated from the recording's own motion.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct FlatField {
    /// Estimate the sensor's per-pixel gain and divide it out.
    #[schemars(
        title = "Flat field",
        extend("x-unit" = "none", "x-level" = "advanced")
    )]
    pub enabled: bool,
    /// Half-life of the gain estimate's forgetting.
    #[schemars(
        title = "Gain half-life",
        range(min = 1.0, max = 86400.0),
        extend("x-unit" = "s", "x-level" = "internal")
    )]
    pub gain_half_life_s: f64,
    /// Half-life of the offset estimate's forgetting.
    #[schemars(
        title = "Offset half-life",
        range(min = 1.0, max = 86400.0),
        extend("x-unit" = "s", "x-level" = "internal")
    )]
    pub offset_half_life_s: f64,
    /// Recording time before the first gain map.
    #[schemars(
        title = "First map after",
        range(min = 1.0, max = 3600.0),
        extend("x-unit" = "s", "x-level" = "internal")
    )]
    pub first_map_s: f64,
    /// Recording time between later gain maps.
    #[schemars(
        title = "Refit every",
        range(min = 1.0, max = 3600.0),
        extend("x-unit" = "s", "x-level" = "internal")
    )]
    pub refine_every_s: f64,
}

impl Default for FlatField {
    fn default() -> FlatField {
        FlatField {
            enabled: true,
            gain_half_life_s: 7200.0,
            offset_half_life_s: 120.0,
            first_map_s: 150.0,
            refine_every_s: 60.0,
        }
    }
}

// ---- discover ----

/// Cell discovery (the slow loop).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Discover {
    /// A new cell must improve the held-out fit over a noise column by this
    /// many standard deviations of that null.
    #[schemars(
        title = "Add threshold",
        range(min = 0.0, max = 50.0),
        extend("x-unit" = "sigma", "x-level" = "advanced")
    )]
    pub accept_z: f64,
    /// A trace value counts as an event above this many noise σ.
    #[schemars(
        title = "Event threshold",
        range(min = 0.0, max = 50.0),
        extend("x-unit" = "sigma", "x-level" = "advanced")
    )]
    pub event_z: f64,
    /// Held-out events a new cell needs.
    #[schemars(
        title = "Events to add a cell",
        range(min = 0, max = 100),
        extend("x-unit" = "count", "x-level" = "advanced")
    )]
    pub min_events: u32,
    /// Shortest transient that counts as an event; never fewer than 3
    /// frames, whatever the frame rate, since the run length is also what
    /// keeps white noise from making events.
    #[schemars(
        title = "Shortest event",
        range(min = 0.0, max = 10.0),
        extend("x-unit" = "s", "x-level" = "advanced")
    )]
    pub event_s: f64,
    /// A cell with no event in this time after its birth is deleted.
    #[schemars(
        title = "Probation",
        range(min = 1.0, max = 36000.0),
        extend("x-unit" = "s", "x-level" = "advanced")
    )]
    pub probation_s: f64,
    /// Half-life of the running footprint statistics.
    #[schemars(
        title = "Footprint statistics half-life",
        range(min = 1.0, max = 36000.0),
        extend("x-unit" = "s", "x-level" = "advanced")
    )]
    pub stats_half_life_s: f64,
    /// Base cooldown of a spot where a proposed cell was rejected.
    #[schemars(
        title = "Reject cooldown",
        range(min = 0.0, max = 3600.0),
        extend("x-unit" = "s", "x-level" = "internal")
    )]
    pub reject_cooldown_s: f64,
    /// Half-life of an event slot's priority in the reservoir.
    #[schemars(
        title = "Event-slot half-life",
        range(min = 0.05, max = 36000.0),
        extend("x-unit" = "s", "x-level" = "internal")
    )]
    pub event_half_life_s: f64,
    /// Shortest time between two keep-test probes of one cell.
    #[schemars(
        title = "Probe gap",
        range(min = 0.0, max = 3600.0),
        extend("x-unit" = "s", "x-level" = "internal")
    )]
    pub probe_gap_s: f64,
    /// A cell is refined from the reservoir only within this time after its
    /// birth; later, from its running statistics alone.
    #[schemars(
        title = "Reservoir refine window",
        range(min = 0.0, max = 36000.0),
        extend("x-unit" = "s", "x-level" = "internal")
    )]
    pub reservoir_refine_s: f64,
    /// Merge tests.
    #[schemars(title = "Merge")]
    pub merge: Merge,
    /// The joint footprint update of overlapping cells.
    #[schemars(title = "Clusters")]
    pub cluster: Cluster,
    /// The local background ring of each footprint.
    #[schemars(title = "Background ring")]
    pub ring: Ring,
    /// Side of a slow-loop tile, in pixels of the recording as saved: at
    /// `input.spatial_binning` K the tile is `ceil(tile_px / K)` processed
    /// pixels, the same tissue.
    #[schemars(
        title = "Tile side",
        range(min = 8, max = 1024),
        extend("x-unit" = "px", "x-level" = "internal")
    )]
    pub tile_px: u32,
    /// Margin stored around each tile, in pixels of the recording as saved
    /// (divided by `input.spatial_binning` and rounded up, as the tile); it
    /// must cover the background ring's outer radius. `null`: derived from
    /// that radius.
    #[schemars(
        title = "Tile margin",
        range(min = 0, max = 512),
        extend(
            "x-unit" = "px",
            "x-level" = "internal",
            "x-derived" = "max(ceil(24 ÷ spatial binning), ceil(1.2 × ring outer radius in px))"
        )
    )]
    pub margin_px: Option<u32>,
    /// Frames stored per tile for the add, merge and keep tests.
    #[schemars(
        title = "Frames per tile",
        range(min = 2, max = 4096),
        extend("x-unit" = "frames", "x-level" = "advanced")
    )]
    pub frames_per_tile: u32,
    /// Memory cap of the frame reservoir; fewer frames per tile are kept
    /// when the full count does not fit.
    #[schemars(
        title = "Reservoir memory",
        range(min = 1, max = 65536),
        extend("x-unit" = "MB", "x-level" = "advanced")
    )]
    pub reservoir_max_mb: u32,
    /// How often tiles are visited.
    #[schemars(title = "Visit rate")]
    pub visit: Visit,
    /// Fast-loop work units per frame the slow loop paces itself against.
    #[schemars(
        title = "Work per frame",
        range(min = 1.0, max = 1e12),
        extend("x-unit" = "work_per_frame", "x-level" = "internal")
    )]
    pub budget: f64,
    /// Fewest frames between two published library versions.
    #[schemars(
        title = "Commit interval",
        range(min = 1, max = 100000),
        extend("x-unit" = "frames", "x-level" = "internal")
    )]
    pub commit_interval_frames: u32,
    /// Seed of the held-out split and the reservoir's random sample.
    #[schemars(
        title = "Random seed",
        range(min = 0, max = 4294967295u32),
        extend("x-unit" = "none", "x-level" = "advanced")
    )]
    pub seed: u32,
    /// Family-wise error rate of one support construction: the chance that
    /// it admits at least one pixel without light.
    #[schemars(
        title = "Support error rate",
        extend(
            "exclusiveMinimum" = 0.0,
            "exclusiveMaximum" = 1.0,
            "x-unit" = "ratio",
            "x-level" = "internal"
        )
    )]
    pub support_alpha: f64,
    /// Refinements from the running statistics.
    #[schemars(title = "Refine")]
    pub refine: Refine,
    /// The background model of the published libraries.
    #[schemars(
        title = "Background model",
        extend("x-unit" = "none", "x-level" = "internal")
    )]
    pub background: BackgroundModel,
    /// Start each solve in a visit's comparisons at the reference model's
    /// solution.
    #[schemars(
        title = "Warm starts",
        extend("x-unit" = "none", "x-level" = "internal")
    )]
    pub warm_start: bool,
    /// Classification of adds as new, re-added or churned (display only).
    #[schemars(title = "Churn")]
    pub churn: Churn,
}

impl Default for Discover {
    fn default() -> Discover {
        Discover {
            accept_z: 5.0,
            event_z: 4.0,
            min_events: 2,
            event_s: 0.15,
            probation_s: 240.0,
            stats_half_life_s: 300.0,
            reject_cooldown_s: 20.0,
            event_half_life_s: 100.0,
            probe_gap_s: 5.0,
            reservoir_refine_s: 120.0,
            merge: Merge::default(),
            cluster: Cluster::default(),
            ring: Ring::default(),
            tile_px: 64,
            margin_px: None,
            frames_per_tile: 128,
            reservoir_max_mb: 1536,
            visit: Visit::default(),
            budget: 3e7,
            commit_interval_frames: 100,
            seed: 0,
            support_alpha: 0.05,
            refine: Refine::default(),
            background: BackgroundModel::Ring,
            warm_start: true,
            churn: Churn::default(),
        }
    }
}

/// Merge tests.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Merge {
    /// Trace correlation above which a merge of two cells is tested.
    #[schemars(
        title = "Merge correlation",
        range(min = 0.0, max = 1.0),
        extend("x-unit" = "r", "x-level" = "internal")
    )]
    pub corr: f64,
    /// Two cells are kept apart when separating them beats the best single
    /// cell on held-out frames by this many standard deviations.
    #[schemars(
        title = "Keep-apart threshold",
        range(min = 0.0, max = 50.0),
        extend("x-unit" = "sigma", "x-level" = "internal")
    )]
    pub z: f64,
    /// Which merge tests may merge.
    #[schemars(title = "Merge rule", extend("x-unit" = "none", "x-level" = "internal"))]
    pub rule: MergeRule,
    /// Pairs whose centres are at least this many cell diameters apart get
    /// the shape gate whatever their overlap. `null`: off.
    #[schemars(
        title = "Merge guard separation",
        range(min = 0.0, max = 10.0),
        extend("x-unit" = "d", "x-level" = "advanced")
    )]
    pub guard_min_sep_d: Option<f64>,
    /// The neighbour guards of a merge test apply to pairs whose footprints
    /// overlap (cosine) by less than this.
    #[schemars(
        title = "Merge guard overlap",
        range(min = 0.0, max = 2.0),
        extend("x-unit" = "ratio", "x-level" = "internal")
    )]
    pub guard_max_ovl: f64,
    /// The same bound for the refitted-pair baseline alone.
    #[schemars(
        title = "Refit guard overlap",
        range(min = 0.0, max = 2.0),
        extend("x-unit" = "ratio", "x-level" = "internal")
    )]
    pub refit_max_ovl: f64,
}

impl Default for Merge {
    fn default() -> Merge {
        Merge {
            corr: 0.6,
            z: 2.0,
            rule: MergeRule::SplitHalf,
            guard_min_sep_d: Some(0.6),
            guard_max_ovl: 0.5,
            refit_max_ovl: 0.5,
        }
    }
}

/// Which merge tests may merge.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum MergeRule {
    /// The held-out test alone.
    #[schemars(title = "Legacy")]
    Legacy,
    /// The held-out test, plus the same measured shape for a pair whose
    /// footprints do not largely coincide.
    #[schemars(title = "Split-half")]
    SplitHalf,
}

/// The joint footprint update of overlapping cells.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Cluster {
    /// Where overlapping cells are refitted jointly from a replay of their
    /// stored history.
    #[schemars(
        title = "Joint update",
        extend("x-unit" = "none", "x-level" = "internal")
    )]
    pub update: ClusterUpdate,
    /// Sign rule of the joint footprint step.
    #[schemars(title = "Sign rule", extend("x-unit" = "none", "x-level" = "internal"))]
    pub sign: ClusterSign,
    /// Cells join a cluster along whitened overlaps of at least this.
    #[schemars(
        title = "Cluster overlap",
        extend(
            "exclusiveMinimum" = 0.0,
            "exclusiveMaximum" = 1.0,
            "x-unit" = "r",
            "x-level" = "internal"
        )
    )]
    pub rho_min: f64,
    /// Most cells per cluster.
    #[schemars(
        title = "Cluster size",
        range(min = 2, max = 8),
        extend("x-unit" = "cells", "x-level" = "internal")
    )]
    pub max: u32,
    /// L1 weight of the replay's trace step, in trace-noise σ.
    #[schemars(
        title = "Replay L1 weight",
        range(min = 0.0, max = 100.0),
        extend("x-unit" = "sigma", "x-level" = "internal")
    )]
    pub l1: f64,
    /// In the add test, also check the candidate's trace against the nearby
    /// cells' traces jointly.
    #[schemars(
        title = "Joint neighbour test",
        extend("x-unit" = "none", "x-level" = "internal")
    )]
    pub neighbours: bool,
}

impl Default for Cluster {
    fn default() -> Cluster {
        Cluster {
            update: ClusterUpdate::All,
            sign: ClusterSign::All,
            rho_min: 0.05,
            max: 6,
            l1: 0.0,
            neighbours: false,
        }
    }
}

/// Where overlapping cells are refitted jointly.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ClusterUpdate {
    /// Per-cell statistics only.
    #[schemars(title = "Off")]
    Off,
    /// In refinement-only visits (the Final settle).
    #[schemars(title = "Refine")]
    Refine,
    /// In every visit.
    #[schemars(title = "All")]
    All,
}

/// Sign rule of the joint footprint step.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ClusterSign {
    /// A plain joint least-squares fit.
    #[schemars(title = "Off")]
    Off,
    /// Non-negative on the member's whole disk.
    #[schemars(title = "All")]
    All,
}

/// The local background ring of each footprint: its light is the level a
/// footprint is measured above. The radii are lengths at the sample and do
/// not follow the cell diameter.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Ring {
    /// Inner radius of the ring. A footprint whose support reaches past it
    /// gets its ring just outside the support.
    #[schemars(
        title = "Ring inner radius",
        range(min = 1.0, max = 500.0),
        extend("x-unit" = "um", "x-level" = "advanced")
    )]
    pub inner_um: f64,
    /// Outer radius of the ring.
    #[schemars(
        title = "Ring outer radius",
        range(min = 2.0, max = 1000.0),
        extend("x-unit" = "um", "x-level" = "advanced")
    )]
    pub outer_um: f64,
}

impl Default for Ring {
    fn default() -> Ring {
        Ring {
            inner_um: DEFAULT_RING_UM[0],
            outer_um: DEFAULT_RING_UM[1],
        }
    }
}

/// How often tiles are visited.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Visit {
    /// Fixed: always the target rate. Auto: lower while visits stop finding
    /// new cells.
    #[schemars(title = "Visit schedule", extend("x-unit" = "none", "x-level" = "advanced"))]
    pub mode: VisitMode,
    /// Tile visits per Discover frame.
    #[schemars(
        title = "Visit rate",
        range(min = 0.01, max = 4.0),
        extend("x-unit" = "visits_per_frame", "x-level" = "advanced")
    )]
    pub target: f64,
}

impl Default for Visit {
    fn default() -> Visit {
        Visit {
            mode: VisitMode::Fixed,
            target: 0.15,
        }
    }
}

/// The Discover visit schedule.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum VisitMode {
    /// Always the target rate.
    #[schemars(title = "Fixed")]
    Fixed,
    /// The target while visits find new cells, lower after.
    #[schemars(title = "Auto")]
    Auto,
}

/// Refinements from the running statistics.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Refine {
    /// When the statistics path proposes a refinement.
    #[schemars(title = "Refine gate", extend("x-unit" = "none", "x-level" = "internal"))]
    pub gate: RefineGate,
    /// A refinement is accepted when its held-out gains have a paired z
    /// above this.
    #[schemars(
        title = "Refine threshold",
        range(min = -10.0, max = 50.0),
        extend("x-unit" = "sigma", "x-level" = "internal")
    )]
    pub z: f64,
}

impl Default for Refine {
    fn default() -> Refine {
        Refine {
            gate: RefineGate::SplitHalf,
            z: 0.0,
        }
    }
}

/// When the statistics path proposes a refinement.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RefineGate {
    /// The estimate disagrees with the footprint beyond its χ² null.
    #[schemars(title = "Legacy")]
    Legacy,
    /// The change exceeds the estimate's own split-half noise.
    #[schemars(title = "Split-half")]
    SplitHalf,
}

/// The background model of the published libraries.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum BackgroundModel {
    /// No local background.
    #[schemars(title = "None")]
    None,
    /// A ring around each footprint (`discover.ring`).
    #[schemars(title = "Ring")]
    Ring,
}

/// Classification of adds (display only; changes no decision).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Churn {
    /// Removed cells are remembered this long for the re-add test.
    #[schemars(
        title = "Re-add window",
        range(min = 0.0, max = 36000.0),
        extend("x-unit" = "s", "x-level" = "internal")
    )]
    pub readd_window_s: f64,
    /// A cell removed within this time of its add is churn.
    #[schemars(
        title = "Churn window",
        range(min = 0.0, max = 36000.0),
        extend("x-unit" = "s", "x-level" = "internal")
    )]
    pub churn_s: f64,
}

impl Default for Churn {
    fn default() -> Churn {
        Churn {
            readd_window_s: 240.0,
            churn_s: 120.0,
        }
    }
}

// ---- look-back ----

/// Re-reading past frames for the slow loop during Discover.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Lookback {
    /// Re-read earlier frames of the recording for each new cell.
    #[schemars(
        title = "Look-back",
        extend("x-unit" = "none", "x-level" = "main", "x-when" = "recording")
    )]
    pub enabled: bool,
    /// How far before a cell's birth its frames are re-read.
    #[schemars(
        title = "Look-back horizon",
        range(min = 0.0, max = 36000.0),
        extend("x-unit" = "s", "x-level" = "advanced", "x-when" = "lookback")
    )]
    pub horizon_s: f64,
    /// Look-back frames read per Discover frame.
    #[schemars(
        title = "Look-back rate",
        range(min = 0.0, max = 64.0),
        extend("x-unit" = "ratio", "x-level" = "internal", "x-when" = "lookback")
    )]
    pub rate: f64,
}

impl Default for Lookback {
    fn default() -> Lookback {
        Lookback {
            enabled: true,
            horizon_s: 150.0,
            rate: 2.0,
        }
    }
}

// ---- settle ----

/// Background settle and Final settle.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Settle {
    /// Background settle during Discover.
    #[schemars(title = "Background settle")]
    pub background: BackgroundSettle,
    /// The Final settle at the end of Discover.
    #[schemars(title = "Final settle")]
    #[serde(rename = "final")]
    pub final_: FinalSettle,
    /// The slow-loop options of a Final settle on factors.
    #[schemars(title = "Settle on factors")]
    pub on_factors: OnFactors,
}

/// Background settle during Discover.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct BackgroundSettle {
    /// Most frames re-read per live frame to settle footprints. 0: off.
    #[schemars(
        title = "Background settle cap",
        extend(
            "x-unit" = "ratio",
            "x-level" = "main",
            "enum" = [0.0, 0.5, 1.0, 2.0],
            "x-enum-labels" = ["Off", "0.5×", "1×", "2×"]
        )
    )]
    pub cap: f64,
}

impl Default for BackgroundSettle {
    fn default() -> BackgroundSettle {
        BackgroundSettle { cap: 2.0 }
    }
}

/// The Final settle at the end of Discover.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct FinalSettle {
    /// How much of the final settle pass is read.
    #[schemars(
        title = "Final settle",
        extend("x-unit" = "none", "x-level" = "main", "x-when" = "recording")
    )]
    pub level: FinalSettleLevel,
    /// The most recording time the pass reads; a longer recording is
    /// sampled in blocks. `null`: three footprint-statistics half-lives.
    #[schemars(
        title = "Final settle length",
        range(min = 1.0, max = 360000.0),
        extend(
            "x-unit" = "s",
            "x-level" = "internal",
            "x-derived" = "3 × discover.stats_half_life_s"
        )
    )]
    pub max_s: Option<f64>,
}

impl Default for FinalSettle {
    fn default() -> FinalSettle {
        FinalSettle {
            level: FinalSettleLevel::Thorough,
            max_s: None,
        }
    }
}

/// How much of the final settle pass is read.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum FinalSettleLevel {
    /// The full pass.
    #[schemars(title = "Thorough")]
    Thorough,
    /// Most of the pass.
    #[schemars(title = "Standard")]
    Standard,
    /// A shorter pass.
    #[schemars(title = "Quick")]
    Quick,
}

/// The slow-loop options of a Final settle on factors.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct OnFactors {
    /// Where overlapping cells are refitted jointly.
    #[schemars(
        title = "Joint update on factors",
        extend("x-unit" = "none", "x-level" = "internal")
    )]
    pub cluster_update: ClusterUpdate,
    /// The merge guard separation on factors. `null`: off.
    #[schemars(
        title = "Merge guard separation on factors",
        range(min = 0.0, max = 10.0),
        extend("x-unit" = "d", "x-level" = "internal")
    )]
    pub guard_min_sep_d: Option<f64>,
    /// How a Final settle on factors feeds the slow loop (default: window;
    /// frame stays selectable).
    #[schemars(
        title = "Settle engine on factors",
        extend("x-unit" = "none", "x-level" = "internal")
    )]
    pub engine: SettleEngine,
    /// The window engine's budget: refining visits each tile gets per
    /// factor window, in sweeps over every tile after the window is
    /// observed. Applies with visit workers; the frame engine is budgeted
    /// per frame instead.
    #[schemars(
        title = "Refining visits per window",
        range(min = 1, max = 8),
        extend("x-unit" = "count", "x-level" = "internal")
    )]
    pub window_refines: u32,
}

impl Default for OnFactors {
    fn default() -> OnFactors {
        OnFactors {
            cluster_update: ClusterUpdate::Refine,
            guard_min_sep_d: None,
            engine: SettleEngine::Window,
            window_refines: 1,
        }
    }
}

/// How a Final settle on factors feeds the slow loop.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SettleEngine {
    /// Frame by frame: each frame rebuilt and solved, through the slow
    /// loop's ordinary per-frame input.
    #[schemars(title = "Frame")]
    Frame,
    /// One factor window at a time: its traces solved together, and the
    /// footprint statistics and cluster stores fed from the factors
    /// without rebuilding a frame; the slow loop refines between windows.
    #[schemars(title = "Window")]
    Window,
}

// ---- trace ----

/// The per-frame trace solve.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Trace {
    /// A solve has converged when a sweep moves no trace by more than this
    /// share of its noise σ.
    #[schemars(
        title = "Solve tolerance",
        range(min = 0.0001, max = 1.0),
        extend("x-unit" = "ratio", "x-level" = "internal")
    )]
    pub tol: f64,
    /// Most sweeps per frame.
    #[schemars(
        title = "Most sweeps",
        range(min = 1, max = 100000),
        extend("x-unit" = "count", "x-level" = "internal")
    )]
    pub max_sweeps: u32,
}

impl Default for Trace {
    fn default() -> Trace {
        Trace {
            tol: 0.05,
            max_sweeps: 200,
        }
    }
}

// ---- qc ----

/// Online quality control of the cells.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Qc {
    /// Compute the per-cell QC during the run.
    #[schemars(title = "Quality control", extend("x-unit" = "none", "x-level" = "advanced"))]
    pub enabled: bool,
    /// The per-cell pass rule.
    #[schemars(title = "Pass rule")]
    pub pass: PassRule,
}

impl Default for Qc {
    fn default() -> Qc {
        Qc {
            enabled: true,
            pass: PassRule::default(),
        }
    }
}

/// The per-cell pass rule.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct PassRule {
    /// Smallest peak SNR of a passing cell.
    #[schemars(
        title = "Minimum SNR",
        range(min = 0.0, max = 1000.0),
        extend("x-unit" = "ratio", "x-level" = "advanced")
    )]
    pub min_snr: f64,
    /// Trace correlation above which two overlapping cells are a correlated
    /// pair.
    #[schemars(
        title = "Pair correlation",
        range(min = 0.0, max = 1.0),
        extend("x-unit" = "r", "x-level" = "advanced")
    )]
    pub pair_r: f64,
    /// Share of a trace's variance explained by the frame's shift above
    /// which the cell is flagged as following motion.
    #[schemars(
        title = "Follows-motion flag",
        range(min = 0.0, max = 1.0),
        extend("x-unit" = "ratio", "x-level" = "advanced")
    )]
    pub motion_r2_flag: f64,
}

impl Default for PassRule {
    fn default() -> PassRule {
        PassRule {
            min_snr: 5.0,
            pair_r: 0.8,
            motion_r2_flag: 0.2,
        }
    }
}

// ---- factors ----

/// Windowed low-rank factors of the preprocessed frames.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Factors {
    /// Where factors come from and how they are used.
    #[schemars(title = "Factors", extend("x-unit" = "none", "x-level" = "advanced"))]
    pub mode: FactorsMode,
    /// Frames in one factor window: a compute block, so it does not follow
    /// the frame rate.
    #[schemars(
        title = "Factor window",
        range(min = 20, max = 72000),
        extend("x-unit" = "frames", "x-level" = "internal")
    )]
    pub window_frames: u32,
    /// Look back over the last 10 minutes of the compressed recording, every
    /// 8 factor windows and once more before the Final settle, for cells
    /// Discover missed; they join on probation. On sims its candidates are
    /// real cells, but mostly ones Discover finds later anyway. Costs about
    /// 0.4 GB and a short wait before the Final settle. Needs factors.
    #[schemars(
        title = "History review",
        extend("x-unit" = "none", "x-level" = "advanced")
    )]
    pub history_review: bool,
}

impl Default for Factors {
    fn default() -> Factors {
        Factors {
            mode: FactorsMode::Auto,
            window_frames: 600,
            history_review: false,
        }
    }
}

/// Where factors come from and how they are used.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum FactorsMode {
    /// The app's choice: factor files on the GPU for a recording, stream
    /// factors for a live stream.
    #[schemars(title = "Auto")]
    Auto,
    /// No factors.
    #[schemars(title = "Off")]
    Off,
    /// Factors on the CPU, kept in memory.
    #[schemars(title = "Plain")]
    Plain,
    /// Factors on the CPU, kept in files.
    #[schemars(title = "File")]
    File,
    /// Factors on the GPU.
    #[schemars(title = "GPU")]
    Gpu,
}

// ---- export ----

/// What is written to the export.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Export {
    /// Export only the cells that pass QC.
    #[schemars(
        title = "Only cells that pass QC",
        extend("x-unit" = "none", "x-level" = "main", "x-affects" = "output")
    )]
    pub pass_qc_only: bool,
}

impl Default for Export {
    fn default() -> Export {
        Export { pass_qc_only: true }
    }
}

// ---- compute ----

/// How much compute the run uses.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Compute {
    /// Identical results run to run at a target speed: results apply at
    /// fixed points in the frames, and the run waits there for a late one.
    /// The Final settle can be noticeably slower on long recordings. No
    /// effect at Max or on a live stream.
    #[schemars(
        title = "Repeatable",
        extend("x-unit" = "none", "x-level" = "main", "x-affects" = "results")
    )]
    pub repeatable: bool,
    /// The target processing speed.
    #[schemars(title = "Speed", extend("x-widget" = "speed"))]
    pub speed: Speed,
    /// Visit workers. `null`: from the machine's core count.
    #[schemars(
        title = "Visit workers",
        range(min = 0, max = 64),
        extend("x-unit" = "count", "x-level" = "internal", "x-affects" = "compute")
    )]
    pub visit_workers: Option<u32>,
    /// Settle look-back workers besides the first. `null`: from the
    /// machine's core count.
    #[schemars(
        title = "Settle pool",
        range(min = 0, max = 4),
        extend("x-unit" = "count", "x-level" = "internal", "x-affects" = "compute")
    )]
    pub settle_pool: Option<u32>,
}

/// The target processing speed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Speed {
    /// Max: as fast as the machine goes. Fixed: a target frame rate. Curve:
    /// a target that follows a preset curve. Auto: a time budget over Max.
    #[schemars(
        title = "Speed mode",
        extend(
            "x-unit" = "none",
            "x-level" = "main",
            "x-affects" = "results",
            "x-widget" = "speed"
        )
    )]
    pub mode: SpeedMode,
    /// The target in Fixed mode.
    #[schemars(
        title = "Target speed",
        range(min = 1.0, max = 1000.0),
        extend(
            "x-unit" = "Hz",
            "x-level" = "main",
            "x-affects" = "results",
            "x-widget" = "speed"
        )
    )]
    pub fps: f64,
    /// The preset curve of Curve mode.
    #[schemars(
        title = "Speed curve",
        extend(
            "x-unit" = "none",
            "x-level" = "main",
            "x-affects" = "results",
            "x-widget" = "speed"
        )
    )]
    pub curve: SpeedCurve,
    /// Auto's time budget: extra time over a Max run, as a share of it.
    #[schemars(
        title = "Auto time budget",
        extend(
            "x-unit" = "ratio",
            "x-level" = "main",
            "x-affects" = "results",
            "x-widget" = "speed",
            "enum" = [0.5, 1.0, 2.0],
            "x-enum-labels" = ["+50 %", "+100 %", "+200 %"]
        )
    )]
    pub auto_budget: f64,
}

impl Default for Speed {
    fn default() -> Speed {
        Speed {
            mode: SpeedMode::Max,
            fps: 30.0,
            curve: SpeedCurve::FindFast,
            auto_budget: 1.0,
        }
    }
}

/// The speed mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SpeedMode {
    /// As fast as the machine goes.
    #[schemars(title = "Max")]
    Max,
    /// A fixed target frame rate.
    #[schemars(title = "Fixed")]
    Fixed,
    /// A target that follows a preset curve.
    #[schemars(title = "Curve")]
    Curve,
    /// A time budget over a Max run.
    #[schemars(title = "Auto")]
    Auto,
}

/// The preset curves of Curve mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "kebab-case")]
pub enum SpeedCurve {
    /// Max for the first half, while most cells are found, then the floor.
    #[schemars(title = "Find fast, then settle")]
    FindFast,
    /// Max for the first third, every-frame-seen speed to two thirds, then
    /// the floor.
    #[schemars(title = "Step down")]
    StepDown,
}

//! [`resolve`]: params plus the recording's context to the engine's units.
//!
//! [`EngineView`] holds every engine value [`CalaParams`] sets, in the units
//! the engine counts in: frames, per-frame rates and pixels, all at the
//! recording's frame rate (`time.fps_override`, else the file's; a
//! recording without one is an error). Durations convert by [`frames`];
//! the background relaxation and the flat-field half-lives, first map and
//! refit interval use [`frames_f32`], the f32 expression of their engine's
//! `for_fps` functions. The engine's per-frame rates come from time
//! constants by [`per_frame_rate`] and [`half_life_weight`].
//! [`super::engine::Engine`] builds the engine's configs from the view. The
//! golden files in `crates/cala/tests/golden/` pin it at the default params,
//! so a change of an engine value shows up as a diff there.

use serde::{Deserialize, Serialize};

use super::ranges::{check_ranges, field_range};
use super::{
    BackgroundModel, CalaParams, ClusterSign, ClusterUpdate, FactorsMode, FinalSettleLevel,
    Flicker, Lines, MergeRule, RefineGate, SettleEngine,
};
use crate::discover::REFINE_EVERY_VISITS;

/// What [`resolve`] needs to know of the recording.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Context {
    /// The recording's frame rate, Hz (before `time.fps_override`); `None`
    /// when the recording does not give one (its timestamps and metadata).
    pub fps: Option<f64>,
    /// Frame width and height of the recording as saved, px (before
    /// `input.spatial_binning`).
    pub frame: [u32; 2],
}

/// Why params could not be resolved.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolveError {
    /// JSON pointer of the offending field.
    pub pointer: String,
    pub message: String,
}

impl std::fmt::Display for ResolveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.pointer, self.message)
    }
}

impl std::error::Error for ResolveError {}

/// How the footprint diameter in pixels was found. Tags are open: a later
/// source (an online estimate) adds a variant.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiameterSource {
    /// `scales.cell_diameter_px`, set directly.
    Px,
    /// `scales.cell_body_diameter_um` × `scales.footprint_spread` through
    /// the optics.
    Optics,
    /// The cell body × the spread through the assumed microscope's optics
    /// ([`super::ASSUMED_PRESET`], Miniscope V4 at binning 1): no pixel
    /// diameter set and the params do not give the optics.
    #[serde(rename = "assumed:miniscope-v4")]
    Assumed,
}

/// The resolved footprint diameter.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct CellDiameter {
    /// Diameter, px of the frame.
    pub px: f64,
    /// Where `px` came from.
    pub source: DiameterSource,
    /// Size of one frame pixel at the sample, µm: the optics', or the
    /// assumed microscope's when `source` is `Assumed`. None: a pixel
    /// diameter set without the optics.
    pub um_per_px: Option<f64>,
}

/// Where the point-spread σ in pixels came from. Persisted in run records:
/// never rename a tag.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PsfSource {
    /// `scales.psf_sigma_px`, set directly.
    Px,
    /// `scales.psf_sigma_um` through the pixel scale. The app tells a
    /// preset's value from the user's by the layer that set it.
    Um,
    /// Neither is set: the assumed microscope's σ
    /// ([`super::DEFAULT_PSF_SIGMA_UM`]) through the pixel scale, 1.5 px
    /// when the optics are not known either.
    Scaled,
}

/// The resolved point-spread σ.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct PsfSigma {
    /// σ, px of the frame.
    pub px: f64,
    /// σ at the sample, µm; None for a pixel σ (`source` `Px`).
    pub um: Option<f64>,
    /// Where `px` came from.
    pub source: PsfSource,
}

/// Every engine value the params set, in frames and pixels.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EngineView {
    /// The frame rate in force, Hz.
    pub fps: f64,
    /// The processed frame, px: the recording's binned by
    /// `input.spatial_binning` ([`crate::preprocess::binning::binned_dims`]).
    pub frame: [u32; 2],
    /// The recording's frame as saved, px ([`Context::frame`]).
    pub recorded_frame: [u32; 2],
    pub cell_diameter: CellDiameter,
    pub psf_sigma: PsfSigma,
    pub preprocess: PreprocessView,
    pub motion: MotionView,
    pub flat_field: FlatFieldView,
    pub slow_loop: SlowLoopView,
    pub visit: VisitView,
    pub lookback: LookbackView,
    pub settle: SettleView,
    pub trace: TraceView,
    pub qc: QcView,
    pub factors: FactorsView,
}

/// `PreprocessConfig` values.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PreprocessView {
    pub warmup_frames: u64,
    pub flicker: Flicker,
    pub lines: Lines,
    pub fov_rel_threshold: f64,
    pub fov_fit_disk: bool,
    pub fov_margin_px: u32,
    pub hot_pixel_k_sigma: f64,
    pub background_boxcar: u64,
    /// Frames, unrounded (the engine keeps a float).
    pub background_relax_frames: f64,
    /// Step of the noise map's median tracker, per frame.
    pub noise_eta: f64,
    pub flatten_cell_diameter_px: f64,
    pub flatten_sigma_px: f64,
}

/// `MotionConfig` values and the motion warm-up.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MotionView {
    /// The rigid search, px.
    pub max_shift: f64,
    pub false_peak_chance: f64,
    pub template_tau: f64,
    pub template_refresh: u64,
    pub warmup_frames: u64,
    /// Rate of the running brightness / quality statistics, per frame.
    pub stats_rate: f64,
    /// Rate of the running static-fraction moments, per frame.
    pub weight_rate: f64,
    /// `None`: rigid only.
    pub nonrigid: Option<NonRigidView>,
    pub session_fix: bool,
}

/// `NonRigidConfig` values.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NonRigidView {
    pub grid: [u32; 2],
    /// The patch search beyond the rigid shift, px.
    pub max_patch_shift: f64,
    /// Weight of the new residual in the temporal smoother, per frame.
    pub temporal_alpha: f64,
    /// Rate of the running per-patch noise and power, per frame.
    pub shrink_rate: f64,
}

/// `OnlineFlatFieldConfig` values.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FlatFieldView {
    pub enabled: bool,
    pub half_life_frames: u64,
    pub offset_half_life_frames: u64,
    pub first_frames: u64,
    pub refine_every_frames: u64,
}

/// `SlowLoopConfig` values.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SlowLoopView {
    pub cell_diameter_px: f64,
    pub psf_sigma_px: f64,
    /// Footprint smoothing σ, px.
    pub smooth_sigma_px: f64,
    pub tile_px: u32,
    pub margin_px: u32,
    pub frames_per_tile: u32,
    pub reservoir_max_bytes: u64,
    pub event_half_life_frames: u64,
    pub accept_z: f64,
    pub event_z: f64,
    pub min_events: u32,
    pub merge_corr: f64,
    pub commit_interval_frames: u32,
    pub reject_cooldown_frames: u64,
    pub event_frames: u64,
    /// Evidence ledger: baseline step per frame, in noise scales.
    pub ledger_base_rate: f64,
    /// Evidence ledger: relative noise-scale step per frame.
    pub ledger_scale_rate: f64,
    pub ledger_max_freeze_frames: u64,
    pub probation_frames: u64,
    pub probe_gap_frames: u64,
    pub stats_half_life_frames: u64,
    pub support_alpha: f64,
    pub refine_z: f64,
    pub refine_gate: RefineGate,
    pub merge_rule: MergeRule,
    pub reservoir_refine_frames: u64,
    pub merge_z: f64,
    pub merge_guard_max_ovl: f64,
    pub merge_refit_max_ovl: f64,
    /// Cell diameters; `None`: off.
    pub merge_guard_min_sep: Option<f64>,
    pub warm_start: bool,
    pub joint_neighbours: bool,
    pub joint_update: ClusterUpdate,
    pub cluster_rho_min: f64,
    pub cluster_max: u32,
    pub joint_sign_rule: ClusterSign,
    pub joint_l1: f64,
    pub churn_readd_window_frames: u64,
    pub churn_frames: u64,
    pub background: BackgroundModel,
    /// Inner and outer ring radius, px.
    pub ring_px: [f64; 2],
    pub seed: u32,
    /// Fast-loop work units per frame.
    pub budget: f64,
}

/// `VisitSchedule` values.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct VisitView {
    pub auto: bool,
    pub target: f64,
}

/// The look-back settings.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LookbackView {
    pub enabled: bool,
    pub rate: f64,
    pub max_frames: u64,
}

/// The settle settings.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SettleView {
    pub background_cap: f64,
    pub final_level: FinalSettleLevel,
    pub final_max_frames: u64,
    pub on_factors_joint_update: ClusterUpdate,
    pub on_factors_merge_guard_min_sep: Option<f64>,
    pub on_factors_engine: SettleEngine,
    /// The window engine's sweeps per window: `settle.on_factors.window_refines`
    /// x [`REFINE_EVERY_VISITS`], so each tile gets that many refining visits.
    pub on_factors_window_sweeps: u32,
}

/// `SolverConfig` values.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TraceView {
    pub tol: f64,
    pub max_sweeps: u32,
}

/// `QcConfig` values.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct QcView {
    pub enabled: bool,
    pub min_snr: f64,
    pub pair_r: f64,
    pub motion_r2_flag: f64,
}

/// The factor settings.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FactorsView {
    pub mode: FactorsMode,
    pub window_frames: u64,
    /// The history review runs (`factors.history_review`).
    pub history_review: bool,
}

/// `seconds` at `fps` as a whole number of frames: `max(1, round(s × fps))`,
/// in f64; 0 stays 0 (where 0 means off).
pub fn frames(seconds: f64, fps: f64) -> u64 {
    if seconds == 0.0 {
        0
    } else {
        (seconds * fps).round().max(1.0) as u64
    }
}

/// The fewest frames of an event (`discover.event_s`), whatever the frame
/// rate: white noise makes a run of 3 frames above 2 σ about once in 10⁵
/// frames, and fewer frames would let it make events.
pub const EVENT_MIN_FRAMES: u64 = 3;

/// The per-frame rate of an exponential tracker with time constant `tau_s`
/// (s) at `fps` (Hz): `min(1, 1 / (τ × fps))`, in f32. A rate that is the
/// reciprocal of a whole number of frames at some rate gives the same
/// f32 as that literal there (1 / 500 is `0.002f32`).
pub fn per_frame_rate(tau_s: f32, fps: f32) -> f32 {
    (1.0 / (tau_s * fps)).min(1.0)
}

/// The per-frame weight of an exponential smoother whose half-life is
/// `half_life_s` (s) at `fps` (Hz): `1 − 2^(−1 / (h × fps))`, in f32
/// (0.5 when the half-life is one frame).
pub fn half_life_weight(half_life_s: f32, fps: f32) -> f32 {
    1.0 - (-1.0 / (half_life_s * fps)).exp2()
}

/// [`frames`] in the engine's f32 arithmetic (`round(s × fps)` of two
/// f32), for the durations the engine has always converted at the
/// recording's frame rate: the same expression as its `for_fps`
/// functions, so a non-integer frame rate gives the same frame counts.
pub fn frames_f32(seconds: f64, fps: f64) -> u64 {
    if seconds == 0.0 {
        0
    } else {
        (seconds as f32 * fps as f32).round().max(1.0) as u64
    }
}

/// The size of one frame pixel at the sample, and where it came from: the
/// one place a physical length becomes pixels. Every spatial param given in
/// µm resolves through [`PixelScale::px`]; [`pixel_scale`] builds it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PixelScale {
    /// µm per frame pixel at the sample.
    pub um_per_px: f64,
    /// The optics are the assumed microscope's ([`super::ASSUMED_PRESET`]),
    /// the params not giving the sensor pixel size and the magnification.
    pub assumed: bool,
}

impl PixelScale {
    /// `um` at the sample in frame pixels, snapped to a 1e-6 px grid, so
    /// float rounding never moves a size derived from it (10 µm × 1.6 on a
    /// Miniscope V4 is exactly 10 px).
    pub fn px(self, um: f64) -> f64 {
        (um / self.um_per_px * 1e6).round() / 1e6
    }
}

/// The pixel scale of the processed frames of a recording saved at
/// `frame` px: the recording's µm per pixel × `input.spatial_binning`. The
/// recording's is the optics' when the sensor pixel size and the
/// magnification are both set (binning given, else [`derived_binning`] of
/// the saved width); else the assumed microscope's at full frame
/// ([`super::assumed_um_per_px`], binning 1 whatever the frame width).
pub fn pixel_scale(p: &CalaParams, frame: [u32; 2]) -> PixelScale {
    let k = p.input.spatial_binning.max(1);
    match optics_um_per_px(p, frame, k) {
        Some(um_per_px) => PixelScale {
            um_per_px,
            assumed: false,
        },
        None => PixelScale {
            um_per_px: super::assumed_um_per_px_binned(k),
            assumed: true,
        },
    }
}

/// The processed frame of a recording saved at `frame` px:
/// [`crate::preprocess::binning::binned_dims`] at `input.spatial_binning`.
pub fn processed_frame(p: &CalaParams, frame: [u32; 2]) -> [u32; 2] {
    let k = p.input.spatial_binning.max(1);
    [frame[0] / k, frame[1] / k]
}

/// `px` pixels of the recording as saved in processed pixels at spatial
/// binning `k`, rounded up (the slow-loop tile and margin).
fn recorded_px(px: u32, k: u32) -> u32 {
    px.div_ceil(k.max(1))
}

/// The footprint diameter in pixels: `scales.cell_diameter_px` when set,
/// else `scales.cell_body_diameter_um` × `scales.footprint_spread` through
/// [`pixel_scale`].
pub fn cell_diameter(p: &CalaParams, frame: [u32; 2]) -> CellDiameter {
    let scale = pixel_scale(p, frame);
    match p.scales.cell_diameter_px {
        Some(px) => CellDiameter {
            px: px / f64::from(p.input.spatial_binning.max(1)),
            source: DiameterSource::Px,
            um_per_px: (!scale.assumed).then_some(scale.um_per_px),
        },
        None => CellDiameter {
            px: scale.px(p.scales.cell_body_diameter_um * p.scales.footprint_spread),
            source: if scale.assumed {
                DiameterSource::Assumed
            } else {
                DiameterSource::Optics
            },
            um_per_px: Some(scale.um_per_px),
        },
    }
}

/// The footprint diameter `d` within the range of
/// `scales.cell_diameter_px`, whatever it was derived from (the app's form
/// checks the same, `diameterPlan` in `apps/cala/src/lib/param-layers.ts`).
/// A footprint too small from optics at acquisition `binning` > 1 names the
/// binning in its message.
fn check_footprint(d: &CellDiameter, binning: u32) -> Result<(), ResolveError> {
    let (min, max) = field_range("/scales/cell_diameter_px");
    let (min, max) = (min.unwrap_or(0.0), max.unwrap_or(f64::INFINITY));
    if d.px >= min && d.px <= max {
        return Ok(());
    }
    let pointer = match d.source {
        DiameterSource::Px => "/scales/cell_diameter_px",
        _ => "/scales/cell_body_diameter_um",
    };
    let cause = match d.um_per_px {
        Some(um) if d.px < min && binning > 1 && d.source != DiameterSource::Px => format!(
            " (sensor binning {binning} makes a pixel {um:.3} µm: too coarse for cells of this size)"
        ),
        _ => String::new(),
    };
    Err(ResolveError {
        pointer: pointer.into(),
        message: format!(
            "the footprint is {:.1} px; it must be {min}–{max} px{cause}",
            d.px
        ),
    })
}

/// The point-spread σ in pixels at pixel scale `scale`:
/// `scales.psf_sigma_px` when set, else `scales.psf_sigma_um`, else
/// [`super::DEFAULT_PSF_SIGMA_UM`], through the scale. Fails when the
/// σ is outside the range of `scales.psf_sigma_px` (the slow loop's limits),
/// as a coarse pixel can make a σ in µm.
fn psf_sigma(s: &super::Scales, scale: PixelScale, k: u32) -> Result<PsfSigma, ResolveError> {
    let psf = match (s.psf_sigma_px, s.psf_sigma_um) {
        (Some(px), _) => PsfSigma {
            px: px / f64::from(k),
            um: None,
            source: PsfSource::Px,
        },
        (None, um) => {
            let um_val = um.unwrap_or(super::DEFAULT_PSF_SIGMA_UM);
            PsfSigma {
                px: scale.px(um_val),
                um: Some(um_val),
                source: if um.is_some() {
                    PsfSource::Um
                } else {
                    PsfSource::Scaled
                },
            }
        }
    };
    let (min, max) = field_range("/scales/psf_sigma_px");
    let (min, max) = (min.unwrap_or(0.0), max.unwrap_or(f64::INFINITY));
    if psf.px >= min && psf.px <= max {
        return Ok(psf);
    }
    Err(ResolveError {
        pointer: "/scales/psf_sigma_um".into(),
        message: format!(
            "the point-spread σ is {:.2} px at {:.3} µm per pixel; it must be {min}–{max} px",
            psf.px, scale.um_per_px
        ),
    })
}

/// µm per processed pixel at the sample (the recording's binning × the
/// spatial binning `k`, one product, so 2 × 2 binned at acquisition and
/// 2 × 2 spatially binned give the same float), when the sensor pixel size
/// and the magnification are known.
fn optics_um_per_px(p: &CalaParams, frame: [u32; 2], k: u32) -> Option<f64> {
    let o = &p.optics;
    let (pixel, mag) = (o.sensor_pixel_um?, o.magnification?);
    Some(pixel * f64::from(acquisition_binning(p, frame) * k) / mag)
}

/// Sensor pixels per frame pixel along a side: `optics.binning` when set,
/// else [`derived_binning`] of the sensor width when that is known, else 1.
fn acquisition_binning(p: &CalaParams, frame: [u32; 2]) -> u32 {
    let o = &p.optics;
    match o.binning {
        Some(b) => b,
        None => o
            .sensor_width_px
            .map_or(1, |w| derived_binning(w, frame[0]).unwrap_or(1)),
    }
}

/// The binning a frame `frame_width` px wide of a sensor `sensor_width` px
/// wide shows: `n` when the width ratio is within
/// [`super::BINNING_RATIO_TOLERANCE`] of a whole number `n` ≥ 2; `None`
/// otherwise (a full frame, a crop, or a frame wider than the sensor), and
/// for an unknown (0) width. Only the width is compared: the optics do not
/// give the sensor height. `binnedFraction` in
/// `apps/cala/src/lib/param-layers.ts` is the same rule.
pub fn derived_binning(sensor_width: u32, frame_width: u32) -> Option<u32> {
    if frame_width == 0 {
        return None;
    }
    let ratio = f64::from(sensor_width) / f64::from(frame_width);
    let n = ratio.round();
    (n >= 2.0 && (ratio / n - 1.0).abs() <= super::BINNING_RATIO_TOLERANCE).then_some(n as u32)
}

/// The slow loop's background ring (inner, outer radius, px) and tile
/// margin (px) at pixel scale `scale` and spatial binning `k`: the ring is
/// `ring.*_um` through the scale, the margin `discover.margin_px` or, unset,
/// `max(24, ceil(1.2 × outer))`, where `discover.margin_px` and the 24 are
/// pixels of the recording as saved ([`recorded_px`]).
///
/// The margin must cover the ring: a cell centred on a tile core's edge
/// has its ring reach `outer` px into the margin. (The per-cell clamp in
/// the library can still widen a large cell's ring past it; that cell's
/// pixels outside the patch are left to the running statistics, as for a
/// support that reaches past it.)
fn ring_and_margin(
    dis: &super::Discover,
    scale: PixelScale,
    k: u32,
) -> Result<([f64; 2], u32), ResolveError> {
    let ring = [scale.px(dis.ring.inner_um), scale.px(dis.ring.outer_um)];
    // Snapped before the ceiling, so 1.2 × 20 px is 24, not 25.
    let slack = (1.2 * ring[1] * 1e6).round() / 1e6;
    let margin = dis.margin_px.map_or_else(
        || (slack.ceil() as u32).max(recorded_px(24, k)),
        |m| recorded_px(m, k),
    );
    if dis.background == super::BackgroundModel::Ring {
        if ring[1].partial_cmp(&ring[0]) != Some(std::cmp::Ordering::Greater) {
            return Err(ResolveError {
                pointer: "/discover/ring/outer_um".into(),
                message: format!(
                    "the background ring's outer radius ({:.1} px) must exceed its inner radius ({:.1} px)",
                    ring[1], ring[0]
                ),
            });
        }
        if f64::from(margin) < ring[1].ceil() {
            return Err(ResolveError {
                pointer: "/discover/margin_px".into(),
                message: format!(
                    "the tile margin ({margin} px) must cover the background ring's outer radius ({:.1} px)",
                    ring[1]
                ),
            });
        }
    }
    Ok((ring, margin))
}

/// The rigid and the non-rigid patch search (`motion.max_shift_um`,
/// `motion.nonrigid.max_patch_shift_um`) in px at pixel scale `scale`.
/// Fails where the motion corrector would: a rigid search under 1 px, or,
/// with non-rigid registration on, a patch search under 0.5 px.
fn motion_shifts(m: &super::Motion, scale: PixelScale) -> Result<(f64, f64), ResolveError> {
    let max_shift = scale.px(m.max_shift_um);
    if max_shift < 1.0 {
        return Err(ResolveError {
            pointer: "/motion/max_shift_um".into(),
            message: format!(
                "the largest shift is {max_shift:.2} px at {:.3} µm per pixel; it must be at least 1 px",
                scale.um_per_px
            ),
        });
    }
    let max_patch_shift = scale.px(m.nonrigid.max_patch_shift_um);
    if m.nonrigid.enabled && max_patch_shift < 0.5 {
        return Err(ResolveError {
            pointer: "/motion/nonrigid/max_patch_shift_um".into(),
            message: format!(
                "the largest patch shift is {max_patch_shift:.2} px at {:.3} µm per pixel; it must be at least 0.5 px",
                scale.um_per_px
            ),
        });
    }
    Ok((max_shift, max_patch_shift))
}

/// `p` in the engine's units for a recording described by `ctx`.
/// Fails on a field outside its schema range ([`check_ranges`]), a
/// footprint diameter outside the range of `scales.cell_diameter_px`, a
/// motion search too small in px ([`motion_shifts`]), a point-spread σ
/// outside the range of `scales.psf_sigma_px` ([`psf_sigma`]), and
/// at `/time/fps_override` when neither it nor the recording gives a
/// positive frame rate.
pub fn resolve(p: &CalaParams, ctx: Context) -> Result<EngineView, ResolveError> {
    check_ranges(p)?;
    resolve_binned(p, ctx).map_err(|e| {
        // A spatial binning the recording's scales cannot take: the refusal
        // names the binning when the same params resolve unbinned.
        if p.input.spatial_binning <= 1 || e.pointer == "/time/fps_override" {
            return e;
        }
        let mut unbinned = p.clone();
        unbinned.input.spatial_binning = 1;
        match resolve_binned(&unbinned, ctx) {
            Ok(_) => ResolveError {
                pointer: "/input/spatial_binning".into(),
                message: format!(
                    "{} × {} spatial binning is too coarse for this recording: {}",
                    p.input.spatial_binning, p.input.spatial_binning, e.message
                ),
            },
            Err(_) => e,
        }
    })
}

/// [`resolve`] after the range check.
fn resolve_binned(p: &CalaParams, ctx: Context) -> Result<EngineView, ResolveError> {
    let err = |message: String| ResolveError {
        pointer: "/time/fps_override".into(),
        message,
    };
    let fps = p.time.fps_override.or(ctx.fps).ok_or_else(|| {
        err(
            "the recording has no frame rate (no usable timeStamps.csv or metaData.json); \
             set the frame rate override"
                .into(),
        )
    })?;
    if !(fps.is_finite() && fps > 0.0) {
        return Err(err(format!("the frame rate must be positive, got {fps}")));
    }
    let lf = |s: f64| frames(s, fps);
    let rf = |s: f64| frames_f32(s, fps);
    let fps32 = fps as f32;
    let rate = |tau_s: f32| f64::from(per_frame_rate(tau_s, fps32));
    let d = cell_diameter(p, ctx.frame);
    check_footprint(&d, acquisition_binning(p, ctx.frame))?;
    let dpx = d.px;
    let scale = pixel_scale(p, ctx.frame);
    let s = &p.scales;
    let pre = &p.preprocess;
    let m = &p.motion;
    let ff = &p.flat_field;
    let dis = &p.discover;
    let k = p.input.spatial_binning.max(1);
    let (ring_px, margin_px) = ring_and_margin(dis, scale, k)?;
    let (max_shift, max_patch_shift) = motion_shifts(m, scale)?;
    let psf = psf_sigma(s, scale, k)?;
    Ok(EngineView {
        fps,
        frame: processed_frame(p, ctx.frame),
        recorded_frame: ctx.frame,
        cell_diameter: d,
        psf_sigma: psf,
        preprocess: PreprocessView {
            warmup_frames: u64::from(pre.warmup_frames),
            flicker: pre.flicker,
            lines: pre.lines,
            fov_rel_threshold: pre.fov.rel_threshold,
            fov_fit_disk: pre.fov.fit_disk,
            fov_margin_px: recorded_px(pre.fov.margin_px, k),
            hot_pixel_k_sigma: pre.hot_pixel_k_sigma,
            background_boxcar: u64::from(pre.background.boxcar_frames),
            background_relax_frames: f64::from(pre.background.relax_s as f32 * fps32),
            noise_eta: rate(crate::preprocess::noise::TRACKER_STEP_S),
            flatten_cell_diameter_px: dpx,
            flatten_sigma_px: s
                .flatten_sigma_px
                .map_or_else(|| scale.px(s.flatten_sigma_um), |v| v / f64::from(k)),
        },
        motion: MotionView {
            max_shift,
            false_peak_chance: m.false_peak_chance,
            template_tau: lf(m.template_tau_s) as f64,
            template_refresh: u64::from(m.template_refresh_frames),
            warmup_frames: u64::from(m.warmup_frames),
            stats_rate: rate(crate::motion::corrector::STATS_TAU_S),
            weight_rate: rate(crate::motion::corrector::WEIGHT_TAU_S),
            nonrigid: m.nonrigid.enabled.then_some(NonRigidView {
                grid: [m.nonrigid.grid, m.nonrigid.grid],
                max_patch_shift,
                temporal_alpha: f64::from(half_life_weight(
                    crate::motion::corrector::TEMPORAL_HALF_LIFE_S,
                    fps32,
                )),
                shrink_rate: rate(crate::motion::corrector::SHRINK_TAU_S),
            }),
            session_fix: m.session_fix,
        },
        flat_field: FlatFieldView {
            enabled: ff.enabled,
            half_life_frames: rf(ff.gain_half_life_s),
            offset_half_life_frames: rf(ff.offset_half_life_s),
            // At least one frame: 0 does not mean off here.
            first_frames: rf(ff.first_map_s).max(1),
            refine_every_frames: rf(ff.refine_every_s).max(1),
        },
        slow_loop: SlowLoopView {
            cell_diameter_px: dpx,
            psf_sigma_px: psf.px,
            smooth_sigma_px: scale.px(s.smooth_sigma_um),
            tile_px: recorded_px(dis.tile_px, k),
            margin_px,
            frames_per_tile: dis.frames_per_tile,
            reservoir_max_bytes: u64::from(dis.reservoir_max_mb) << 20,
            event_half_life_frames: lf(dis.event_half_life_s),
            accept_z: dis.accept_z,
            event_z: dis.event_z,
            min_events: dis.min_events,
            merge_corr: dis.merge.corr,
            commit_interval_frames: dis.commit_interval_frames,
            reject_cooldown_frames: lf(dis.reject_cooldown_s),
            event_frames: lf(dis.event_s).max(EVENT_MIN_FRAMES),
            ledger_base_rate: rate(crate::discover::LEDGER_BASE_STEP_S),
            ledger_scale_rate: rate(crate::discover::LEDGER_SCALE_STEP_S),
            ledger_max_freeze_frames: lf(crate::discover::LEDGER_MAX_FREEZE_S),
            probation_frames: lf(dis.probation_s),
            probe_gap_frames: lf(dis.probe_gap_s),
            stats_half_life_frames: lf(dis.stats_half_life_s),
            support_alpha: dis.support_alpha,
            refine_z: dis.refine.z,
            refine_gate: dis.refine.gate,
            merge_rule: dis.merge.rule,
            reservoir_refine_frames: lf(dis.reservoir_refine_s),
            merge_z: dis.merge.z,
            merge_guard_max_ovl: dis.merge.guard_max_ovl,
            merge_refit_max_ovl: dis.merge.refit_max_ovl,
            merge_guard_min_sep: dis.merge.guard_min_sep_d,
            warm_start: dis.warm_start,
            joint_neighbours: dis.cluster.neighbours,
            joint_update: dis.cluster.update,
            cluster_rho_min: dis.cluster.rho_min,
            cluster_max: dis.cluster.max,
            joint_sign_rule: dis.cluster.sign,
            joint_l1: dis.cluster.l1,
            churn_readd_window_frames: lf(dis.churn.readd_window_s),
            churn_frames: lf(dis.churn.churn_s),
            background: dis.background,
            ring_px,
            seed: dis.seed,
            budget: dis.budget,
        },
        visit: VisitView {
            auto: dis.visit.mode == super::VisitMode::Auto,
            target: dis.visit.target,
        },
        lookback: LookbackView {
            enabled: p.lookback.enabled,
            rate: p.lookback.rate,
            max_frames: lf(p.lookback.horizon_s),
        },
        settle: SettleView {
            background_cap: p.settle.background.cap,
            final_level: p.settle.final_.level,
            final_max_frames: lf(p.settle.final_.max_s.unwrap_or(3.0 * dis.stats_half_life_s)),
            on_factors_joint_update: p.settle.on_factors.cluster_update,
            on_factors_merge_guard_min_sep: p.settle.on_factors.guard_min_sep_d,
            on_factors_engine: p.settle.on_factors.engine,
            on_factors_window_sweeps: p.settle.on_factors.window_refines * REFINE_EVERY_VISITS,
        },
        trace: TraceView {
            tol: p.trace.tol,
            max_sweeps: p.trace.max_sweeps,
        },
        qc: QcView {
            enabled: p.qc.enabled,
            min_snr: p.qc.pass.min_snr,
            pair_r: p.qc.pass.pair_r,
            motion_r2_flag: p.qc.pass.motion_r2_flag,
        },
        factors: FactorsView {
            mode: p.factors.mode,
            window_frames: u64::from(p.factors.window_frames),
            history_review: p.factors.history_review,
        },
    })
}

/// Frame rates of the golden files: 20 (the rate the defaults were tuned
/// at, where every frame count and rate is the engine's own default) and
/// 30.
pub const GOLDEN_FPS: [u32; 2] = [20, 30];

/// The frame of the golden files, px.
pub const GOLDEN_FRAME: [u32; 2] = [600, 600];

/// The golden file of `fps`, relative to the crate root.
pub fn golden_path(fps: u32) -> String {
    format!("tests/golden/engine-view-fps{fps}.json")
}

/// The golden file's text: the default params resolved at `fps` on a
/// [`GOLDEN_FRAME`] frame, pretty-printed with a trailing newline.
pub fn golden_text(fps: u32) -> String {
    let view = resolve(
        &CalaParams::default(),
        Context {
            fps: Some(f64::from(fps)),
            frame: GOLDEN_FRAME,
        },
    )
    .expect("the default params resolve");
    let mut s = serde_json::to_string_pretty(&view).expect("the view serialises");
    s.push('\n');
    s
}

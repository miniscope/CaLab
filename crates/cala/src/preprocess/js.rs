//! wasm-bindgen surface of the preprocessing chain, for a Web Worker.
//!
//! Frames cross the boundary in batches: one contiguous buffer of `count`
//! frames (`u8` or `u16` in, `f32` out, row-major, frame after frame), so a
//! worker can hand over what `readFrames` produced without per-frame calls.
//! Per-frame records come back as one flat `Float64Array` with a fixed stride
//! ([`RECORD_STRIDE`] fields per frame, documented on
//! [`JsPreprocessor::process_frames`]).
//!
//! Motion correction runs between the two halves of the chain: `frontFrames`
//! (or `frontFrames16`), register the frames (`MotionCorrector`), then
//! `backFramesRegistered` (or a `backTrace*FramesRegistered` variant, which
//! also solves the traces); `processFrames` is the no-motion shortcut.

use wasm_bindgen::prelude::*;

use crate::js_util::{init_panic_hook, js_err};
use crate::params::js::ResolvedParams;
use crate::qc::js::JsQcMonitor;
use crate::trace::js::JsTraceEngine;

use super::flatfield::{FlatFieldSeed, FlatFieldUpdate, OnlineFlatField, RefineOutcome};
use super::flicker::FlickerRecord;
use super::projection::FovAccumulator;
use super::warmup::WarmupAccumulator;
use super::{Calibration, Dims, PreprocessConfig, PreprocessState, Preprocessor, RawPixel};

/// Fields per frame in the record array of `processFrames`.
pub const RECORD_STRIDE: usize = 10;
/// Fields per frame from `frontFrames`.
pub const FRONT_RECORD_STRIDE: usize = 6;
/// Fields per frame from `backFramesRegistered`.
pub const HALF_RECORD_STRIDE: usize = 4;

/// `count` frames of `n` samples each, or an error naming the mismatch.
fn check_batch(func: &str, len: usize, count: u32, n: usize) -> Result<usize, JsError> {
    let count = count as usize;
    match count.checked_mul(n) {
        Some(total) if total == len => Ok(count),
        _ => Err(JsError::new(&format!(
            "{func}: buffer holds {len} samples, expected {count} frames of {n}"
        ))),
    }
}

/// `src` (whole 8-bit frames of `width × height`) binned `k` × `k`
/// ([`super::binning::bin_frames`]): `⌊width / k⌋ × ⌊height / k⌋` per frame.
#[wasm_bindgen(js_name = binFrames)]
pub fn bin_frames(src: &[u8], width: u32, height: u32, k: u32) -> Result<Vec<u8>, JsError> {
    bin_into("binFrames", src, width, height, k)
}

/// [`bin_frames`] for 16-bit frames.
#[wasm_bindgen(js_name = binFrames16)]
pub fn bin_frames16(src: &[u16], width: u32, height: u32, k: u32) -> Result<Vec<u16>, JsError> {
    bin_into("binFrames16", src, width, height, k)
}

fn bin_into<T: super::binning::BinSample + Default>(
    func: &str,
    src: &[T],
    width: u32,
    height: u32,
    k: u32,
) -> Result<Vec<T>, JsError> {
    if k == 0 {
        return Err(JsError::new(&format!(
            "{func}: spatial binning must be at least 1"
        )));
    }
    let (w, h, k) = (width as usize, height as usize, k as usize);
    let (bw, bh) = super::binning::binned_dims(w, h, k);
    let frames = src.len().checked_div(w * h).unwrap_or(0);
    let mut dst = vec![T::default(); frames * bw * bh];
    super::binning::bin_frames(src, w, h, k, &mut dst).map_err(|e| js_err(func, e))?;
    Ok(dst)
}

/// Accumulates the warm-up frames, then builds a [`JsPreprocessor`].
#[wasm_bindgen(js_name = PreprocessWarmup)]
pub struct JsWarmup {
    acc: WarmupAccumulator,
    cfg: PreprocessConfig,
}

#[wasm_bindgen(js_class = PreprocessWarmup)]
impl JsWarmup {
    /// Every stage's settings come from `params` (`ResolvedParams`).
    #[wasm_bindgen(constructor)]
    pub fn new(width: u32, height: u32, params: &ResolvedParams) -> Result<JsWarmup, JsError> {
        init_panic_hook();
        let dims = Dims::new(width as usize, height as usize)
            .map_err(|e| js_err("PreprocessWarmup", e))?;
        let cfg = params.engine().preprocess;
        cfg.validate().map_err(|e| js_err("PreprocessWarmup", e))?;
        Ok(JsWarmup {
            acc: WarmupAccumulator::new(dims),
            cfg,
        })
    }

    /// Add `count` 8-bit frames from one contiguous buffer.
    #[wasm_bindgen(js_name = pushFrames)]
    pub fn push_frames(&mut self, frames: &[u8], count: u32) -> Result<(), JsError> {
        self.push(frames, count)
    }

    /// Add `count` 16-bit frames.
    #[wasm_bindgen(js_name = pushFrames16)]
    pub fn push_frames16(&mut self, frames: &[u16], count: u32) -> Result<(), JsError> {
        self.push(frames, count)
    }

    fn push<T: RawPixel>(&mut self, frames: &[T], count: u32) -> Result<(), JsError> {
        let n = self.acc.dims().pixels();
        check_batch("pushFrames", frames.len(), count, n)?;
        for f in frames.chunks_exact(n) {
            self.acc.push(f).map_err(|e| js_err("pushFrames", e))?;
        }
        Ok(())
    }

    /// Frames pushed so far.
    #[wasm_bindgen(getter)]
    pub fn count(&self) -> f64 {
        self.acc.count() as f64
    }

    /// Estimate the calibration (FOV mask, hot pixels) and build the chain.
    pub fn finish(&self) -> Result<JsPreprocessor, JsError> {
        let cal =
            Calibration::from_warmup(&self.acc, &self.cfg).map_err(|e| js_err("finish", e))?;
        let inner = Preprocessor::new(cal, &self.cfg).map_err(|e| js_err("finish", e))?;
        Ok(JsPreprocessor {
            inner,
            held: Vec::new(),
        })
    }
}

/// The preprocessing chain for one recording.
#[wasm_bindgen(js_name = Preprocessor)]
pub struct JsPreprocessor {
    inner: Preprocessor,
    /// The samples without data of the last batch back-processed by
    /// `back_registered` (index into the batch, held level).
    held: Vec<(u32, f32)>,
}

impl JsPreprocessor {
    fn process<T: RawPixel>(
        &mut self,
        input: &[T],
        count: u32,
        out: &mut [f32],
    ) -> Result<Vec<f64>, JsError> {
        let n = self.inner.dims().pixels();
        let count = check_batch("processFrames", input.len(), count, n)?;
        check_batch("processFrames (output)", out.len(), count as u32, n)?;
        let mut rec = Vec::with_capacity(count * RECORD_STRIDE);
        for (raw, o) in input.chunks_exact(n).zip(out.chunks_exact_mut(n)) {
            let r = self
                .inner
                .process_frame(raw, o)
                .map_err(|e| js_err("processFrames", e))?;
            rec.extend_from_slice(&[
                r.back.frame_index as f64,
                f64::from(r.front.input_mean),
                f64::from(r.front.lowpass_mean),
                f64::from(r.front.row_rms),
                f64::from(r.front.col_rms),
                f64::from(r.back.floor_mean),
                f64::from(r.back.floor_lowered_fraction),
                f64::from(u8::from(r.back.snapshot)),
                f64::from(r.front.flicker.offset),
                f64::from(r.front.flicker.gain),
            ]);
        }
        Ok(rec)
    }

    fn front<T: RawPixel>(
        &mut self,
        input: &[T],
        count: u32,
        out: &mut [f32],
    ) -> Result<Vec<f64>, JsError> {
        let n = self.inner.dims().pixels();
        let count = check_batch("frontFrames", input.len(), count, n)?;
        check_batch("frontFrames (output)", out.len(), count as u32, n)?;
        let mut rec = Vec::with_capacity(count * FRONT_RECORD_STRIDE);
        for (raw, o) in input.chunks_exact(n).zip(out.chunks_exact_mut(n)) {
            let r = self
                .inner
                .front(raw, o)
                .map_err(|e| js_err("frontFrames", e))?;
            rec.extend_from_slice(&[
                f64::from(r.input_mean),
                f64::from(r.lowpass_mean),
                f64::from(r.row_rms),
                f64::from(r.col_rms),
                f64::from(r.flicker.offset),
                f64::from(r.flicker.gain),
            ]);
        }
        Ok(rec)
    }
}

impl JsPreprocessor {
    /// [`Self::front`] with recorded flicker (`offset`, `gain` per frame) instead of new estimates.
    fn front_replay<T: RawPixel>(
        &mut self,
        input: &[T],
        count: u32,
        offset: &[f32],
        gain: &[f32],
        out: &mut [f32],
    ) -> Result<Vec<f64>, JsError> {
        let n = self.inner.dims().pixels();
        let count = check_batch("frontFramesReplay", input.len(), count, n)?;
        check_batch("frontFramesReplay (output)", out.len(), count as u32, n)?;
        if offset.len() != count || gain.len() != count {
            return Err(JsError::new(&format!(
                "frontFramesReplay: {} offsets and {} gains for {count} frames",
                offset.len(),
                gain.len()
            )));
        }
        let mut rec = Vec::with_capacity(count * FRONT_RECORD_STRIDE);
        for (i, (raw, o)) in input
            .chunks_exact(n)
            .zip(out.chunks_exact_mut(n))
            .enumerate()
        {
            let flicker = FlickerRecord {
                offset: offset[i],
                gain: gain[i],
                ..FlickerRecord::default()
            };
            let r = self
                .inner
                .front_replay(raw, o, &flicker)
                .map_err(|e| js_err("frontFramesReplay", e))?;
            rec.extend_from_slice(&[
                f64::from(r.input_mean),
                f64::from(r.lowpass_mean),
                f64::from(r.row_rms),
                f64::from(r.col_rms),
                f64::from(r.flicker.offset),
                f64::from(r.flicker.gain),
            ]);
        }
        Ok(rec)
    }

    /// The batch of `backFramesRegistered`, with `fov` (if any, and of more
    /// than 0 pixels) folded around the back half.
    fn back_registered(
        &mut self,
        frames: &mut [f32],
        count: u32,
        dy: &[f32],
        dx: &[f32],
        fov: Option<&mut FovAccumulator>,
    ) -> Result<Vec<f64>, JsError> {
        const FUNC: &str = "backFramesRegistered";
        let n = self.inner.dims().pixels();
        let count = check_batch(FUNC, frames.len(), count, n)?;
        if dy.len() < count || dx.len() < count {
            return Err(JsError::new(&format!(
                "{FUNC}: {count} frames but {} / {} shifts",
                dy.len(),
                dx.len()
            )));
        }
        self.held.clear();
        let mut rec = Vec::with_capacity(count * HALF_RECORD_STRIDE);
        let mut back = |frames: &mut [f32]| -> Result<(), JsError> {
            for (i, f) in frames.chunks_exact_mut(n).enumerate() {
                let r = self
                    .inner
                    .back_rigid(f, (dy[i], dx[i]))
                    .map_err(|e| js_err(FUNC, e))?;
                let inner = &self.inner;
                inner.missing_samples(f, inner.last_valid(), (i * n) as u32, &mut self.held);
                rec.extend_from_slice(&[
                    r.frame_index as f64,
                    f64::from(r.floor_mean),
                    f64::from(r.floor_lowered_fraction),
                    f64::from(u8::from(r.snapshot)),
                ]);
            }
            Ok(())
        };
        match fov {
            Some(acc) if acc.pixels() > 0 => {
                if acc.pixels() != n {
                    return Err(JsError::new(&format!(
                        "{FUNC}: FOV images of {} pixels for frames of {n}",
                        acc.pixels()
                    )));
                }
                acc.fold_around(frames, back)?;
            }
            _ => back(frames)?,
        }
        Ok(rec)
    }
}

#[wasm_bindgen(js_class = Preprocessor)]
impl JsPreprocessor {
    /// The whole chain without motion correction, `count` 8-bit frames from
    /// `input` into `out` (`count · width · height` floats). Returns
    /// [`RECORD_STRIDE`] numbers per frame: frame index, input mean in the
    /// FOV, subtracted glow mean, row and column offset RMS, subtracted
    /// background mean, fraction of pixels whose background snapped down,
    /// snapshot taken (0/1), flicker offset `a_t` (grey levels), flicker gain
    /// `m_t` (relative).
    #[wasm_bindgen(js_name = processFrames)]
    pub fn process_frames(
        &mut self,
        input: &[u8],
        count: u32,
        out: &mut [f32],
    ) -> Result<Vec<f64>, JsError> {
        self.process(input, count, out)
    }

    /// The sensor-coordinate half (hot pixels, flicker, flattening, lines).
    /// Advances the flicker reference; everything else is stateless. Returns
    /// [`FRONT_RECORD_STRIDE`] numbers per frame: input mean, glow mean, row
    /// RMS, column RMS, flicker offset `a_t`, flicker gain `m_t`.
    #[wasm_bindgen(js_name = frontFrames)]
    pub fn front_frames(
        &mut self,
        input: &[u8],
        count: u32,
        out: &mut [f32],
    ) -> Result<Vec<f64>, JsError> {
        self.front(input, count, out)
    }

    #[wasm_bindgen(js_name = frontFrames16)]
    pub fn front_frames16(
        &mut self,
        input: &[u16],
        count: u32,
        out: &mut [f32],
    ) -> Result<Vec<f64>, JsError> {
        self.front(input, count, out)
    }

    /// [`Self::front_frames`] replaying recorded flicker (`offset`, `gain`
    /// per frame, as `frontFrames` returned them) instead of estimating it:
    /// stateless, so any frames in any order reproduce the original front
    /// half bit for bit. Same record layout as `frontFrames`.
    #[wasm_bindgen(js_name = frontFramesReplay)]
    pub fn front_frames_replay(
        &mut self,
        input: &[u8],
        count: u32,
        offset: &[f32],
        gain: &[f32],
        out: &mut [f32],
    ) -> Result<Vec<f64>, JsError> {
        self.front_replay(input, count, offset, gain, out)
    }

    #[wasm_bindgen(js_name = frontFramesReplay16)]
    pub fn front_frames_replay16(
        &mut self,
        input: &[u16],
        count: u32,
        offset: &[f32],
        gain: &[f32],
        out: &mut [f32],
    ) -> Result<Vec<f64>, JsError> {
        self.front_replay(input, count, offset, gain, out)
    }

    /// The tissue-coordinate half (background, noise map), in place on
    /// frames motion-corrected by the rigid shifts `dy[i]`, `dx[i]`
    /// (bicubic). Returns [`HALF_RECORD_STRIDE`] numbers per frame: frame
    /// index, background mean, lowered fraction, snapshot (0/1). Pixels the
    /// shift moved in from outside the sensor's FOV mask are missing, so
    /// they do not enter the noise map or the background, and come out at
    /// their recent level (NaN before their first valid sample; see
    /// `Preprocessor::back_masked`).
    #[wasm_bindgen(js_name = backFramesRegistered)]
    pub fn back_frames_registered(
        &mut self,
        frames: &mut [f32],
        count: u32,
        dy: &[f32],
        dx: &[f32],
    ) -> Result<Vec<f64>, JsError> {
        self.back_registered(frames, count, dy, dx, None)
    }

    /// NaN in `frames` (the batch the last `backFramesRegistered` returned)
    /// at its samples that hold no data, for a trace solve: the solve gives
    /// them zero weight instead of reading the back half's held level.
    /// `restoreMissing` puts the levels back. The fused calls do both.
    #[wasm_bindgen(js_name = hideMissing)]
    pub fn hide_missing(&self, frames: &mut [f32]) -> Result<(), JsError> {
        self.check_held("hideMissing", frames)?;
        super::hide_missing(frames, &self.held);
        Ok(())
    }

    /// Puts back the levels `hideMissing` replaced in `frames`.
    #[wasm_bindgen(js_name = restoreMissing)]
    pub fn restore_missing(&self, frames: &mut [f32]) -> Result<(), JsError> {
        self.check_held("restoreMissing", frames)?;
        super::restore_missing(frames, &self.held);
        Ok(())
    }

    fn check_held(&self, func: &str, frames: &[f32]) -> Result<(), JsError> {
        match self.held.last() {
            Some(&(i, _)) if i as usize >= frames.len() => Err(JsError::new(&format!(
                "{func}: {} samples, fewer than the last backFramesRegistered batch",
                frames.len()
            ))),
            _ => Ok(()),
        }
    }

    /// Back-process and solve one registered batch while its pixels are in
    /// WASM memory. `frames` is copied back to JS once, after both operations;
    /// the separate calls copy the whole batch into WASM twice. The solve
    /// sees the samples that hold no data (moved in from outside the FOV
    /// mask) as missing (NaN); `frames` comes back with the back half's
    /// levels there, as `backFramesRegistered` gives them.
    ///
    /// `fov`: the FOV images of the session these frames belong to, folded
    /// from the frames in WASM memory (`FovAccumulator::fold_around`): the
    /// mean from the frames as passed in, the max from the frames after the
    /// back half (the solve leaves them as they are). An accumulator of 0
    /// pixels takes nothing.
    #[wasm_bindgen(js_name = backTraceFramesRegistered)]
    pub fn back_trace_frames_registered(
        &mut self,
        engine: &mut JsTraceEngine,
        frames: &mut [f32],
        count: u32,
        dy: &[f32],
        dx: &[f32],
        fov: &mut JsFovAccumulator,
    ) -> Result<Vec<f32>, JsError> {
        self.back_registered(frames, count, dy, dx, Some(&mut fov.inner))?;
        super::hide_missing(frames, &self.held);
        let traces = engine.process_frames(frames, count);
        super::restore_missing(frames, &self.held);
        traces
    }

    /// As `backTraceFramesRegistered`, with online QC. A newly made or
    /// periodically refreshed monitor receives the post-back noise map,
    /// matching the separate back and solve calls. `fov` as in
    /// `backTraceFramesRegistered`.
    #[wasm_bindgen(js_name = backTraceQcFramesRegistered)]
    #[allow(clippy::too_many_arguments)] // Flat batch ABI: objects, pixels, shifts, refresh policy, images.
    pub fn back_trace_qc_frames_registered(
        &mut self,
        engine: &mut JsTraceEngine,
        qc: &mut JsQcMonitor,
        frames: &mut [f32],
        count: u32,
        dy: &[f32],
        dx: &[f32],
        refresh_qc_noise: bool,
        fov: &mut JsFovAccumulator,
    ) -> Result<Vec<f32>, JsError> {
        self.back_registered(frames, count, dy, dx, Some(&mut fov.inner))?;
        if refresh_qc_noise {
            qc.set_noise(&self.inner.noise().sigma())?;
        }
        super::hide_missing(frames, &self.held);
        let traces = qc.process_frames_shifted(engine, frames, count, dy, dx);
        super::restore_missing(frames, &self.held);
        traces
    }

    /// A new session starts with the next frame of `frontFrames`: re-seat
    /// the flicker reference (see the Rust `preprocess::session` module).
    #[wasm_bindgen(js_name = beginSessionFront)]
    pub fn begin_session_front(&mut self) {
        self.inner.begin_session_front();
    }

    /// A new session starts with the next frame of `backFramesRegistered`:
    /// `frames` are its first registered frames (whole frames, read only),
    /// `dy`, `dx` their shifts. Rescales the background floor and / or the
    /// noise map to the new session. Returns `[floor gain, floor offset,
    /// floor fit kept share, noise ratio]`.
    #[wasm_bindgen(js_name = beginSessionBack)]
    pub fn begin_session_back(
        &mut self,
        frames: &[f32],
        count: u32,
        dy: &[f32],
        dx: &[f32],
        rescale_floor: bool,
        rescale_noise: bool,
    ) -> Result<Vec<f64>, JsError> {
        let n = self.inner.dims().pixels();
        let count = check_batch("beginSessionBack", frames.len(), count, n)?;
        if dy.len() < count || dx.len() < count {
            return Err(JsError::new("beginSessionBack: one shift per frame"));
        }
        let shifts: Vec<(f32, f32)> = dy
            .iter()
            .zip(dx)
            .take(count)
            .map(|(&a, &b)| (a, b))
            .collect();
        let cfg = super::session::SessionBackConfig {
            rescale_floor,
            rescale_noise,
        };
        let fit = self
            .inner
            .begin_session_back_rigid(&frames[..count * n], &shifts, &cfg)
            .map_err(|e| js_err("beginSessionBack", e))?;
        Ok(vec![
            f64::from(fit.floor.gain),
            f64::from(fit.floor.offset),
            f64::from(fit.floor.kept_fraction),
            f64::from(fit.noise_ratio),
        ])
    }

    /// The validity source of `backFramesRegistered` from now on: `mask`
    /// (the FOV mask as a session warp moved it, `SessionAligner.sourceMask`),
    /// or the FOV mask again when empty.
    #[wasm_bindgen(js_name = setSourceMask)]
    pub fn set_source_mask(&mut self, mask: &[u8]) -> Result<(), JsError> {
        self.inner
            .set_source_mask((!mask.is_empty()).then_some(mask))
            .map_err(|e| js_err("setSourceMask", e))
    }

    /// Serialized config, calibration and running state.
    pub fn state(&self) -> Vec<u8> {
        self.inner.state().to_bytes()
    }

    /// A preprocessor that continues exactly where `state` was taken.
    #[wasm_bindgen(js_name = fromState)]
    pub fn from_state(state: &[u8]) -> Result<JsPreprocessor, JsError> {
        init_panic_hook();
        let st = PreprocessState::from_bytes(state).map_err(|e| js_err("fromState", e))?;
        let inner = Preprocessor::from_state(&st).map_err(|e| js_err("fromState", e))?;
        Ok(JsPreprocessor {
            inner,
            held: Vec::new(),
        })
    }

    /// Restore the running state (same recording, same calibration).
    pub fn restore(&mut self, state: &[u8]) -> Result<(), JsError> {
        let st = PreprocessState::from_bytes(state).map_err(|e| js_err("restore", e))?;
        self.inner.restore(&st).map_err(|e| js_err("restore", e))
    }

    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.inner.dims().width as u32
    }

    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.inner.dims().height as u32
    }

    /// 1 inside the field of view, 0 outside.
    #[wasm_bindgen(js_name = fovMask)]
    pub fn fov_mask(&self) -> Vec<u8> {
        self.inner.calibration().fov().mask().to_vec()
    }

    /// The current background floor.
    pub fn background(&self) -> Vec<f32> {
        self.inner.background().final_estimate().to_vec()
    }

    /// Per-pixel noise σ of the output.
    #[wasm_bindgen(js_name = noiseSigma)]
    pub fn noise_sigma(&self) -> Vec<f32> {
        self.inner.noise().sigma()
    }
}

#[wasm_bindgen(js_class = Preprocessor)]
impl JsPreprocessor {
    /// Set the sensor flat field applied to every raw frame from now on:
    /// `(raw − offset) / gain + level` (`offset` undefined: `raw / gain`;
    /// `gain` undefined: off). See `FlatFieldEstimator`.
    #[wasm_bindgen(js_name = setFlatField)]
    pub fn set_flat_field(
        &mut self,
        gain: Option<Vec<f32>>,
        offset: Option<Vec<f32>>,
        level: f32,
    ) -> Result<(), JsError> {
        let map = gain.as_deref().map(|g| (g, offset.as_deref(), level));
        self.inner
            .set_flat_field_map(map)
            .map_err(|e| js_err("setFlatField", e))
    }
}

/// The online sensor flat field ([`super::flatfield::OnlineFlatField`]):
/// push raw frames with their rigid shifts (cheap), call `refine()` when
/// `due` (the expensive solve: run it in a worker), read the map.
#[wasm_bindgen(js_name = FlatFieldEstimator)]
pub struct JsFlatFieldEstimator {
    inner: OnlineFlatField,
    last: Option<FlatFieldUpdate>,
    message: String,
}

#[wasm_bindgen(js_class = FlatFieldEstimator)]
impl JsFlatFieldEstimator {
    /// `fovMask`: the calibration's (1 inside). The half-lives and the
    /// schedule come from `params` (`flat_field`). A seed (`seedGain`,
    /// optional `seedOffset`, `seedDark`, `seedFrames`) is a stored map of
    /// the same sensor: in force from the first frame and blended into
    /// every solve by its weight, which decays with the gain half-life.
    #[wasm_bindgen(constructor)]
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        width: u32,
        height: u32,
        fov_mask: &[u8],
        params: &ResolvedParams,
        seed_gain: Option<Vec<f32>>,
        seed_offset: Option<Vec<f32>>,
        seed_dark: f32,
        seed_frames: f64,
    ) -> Result<JsFlatFieldEstimator, JsError> {
        init_panic_hook();
        let dims = Dims::new(width as usize, height as usize)
            .map_err(|e| js_err("FlatFieldEstimator", e))?;
        let cfg = params.engine().flat_field;
        let seed = seed_gain.map(|gain| FlatFieldSeed {
            gain,
            offset: seed_offset,
            dark: seed_dark,
            frames: seed_frames,
        });
        let inner = OnlineFlatField::new(dims, fov_mask, cfg, seed)
            .map_err(|e| js_err("FlatFieldEstimator", e))?;
        Ok(JsFlatFieldEstimator {
            inner,
            last: None,
            message: String::new(),
        })
    }

    /// Add `count` 8-bit raw frames and their rigid shifts (`dy`, `dx`).
    #[wasm_bindgen(js_name = pushFrames)]
    pub fn push_frames(
        &mut self,
        frames: &[u8],
        count: u32,
        dy: &[f32],
        dx: &[f32],
    ) -> Result<(), JsError> {
        self.push(frames, count, dy, dx)
    }

    /// Add `count` 16-bit raw frames and their rigid shifts.
    #[wasm_bindgen(js_name = pushFrames16)]
    pub fn push_frames16(
        &mut self,
        frames: &[u16],
        count: u32,
        dy: &[f32],
        dx: &[f32],
    ) -> Result<(), JsError> {
        self.push(frames, count, dy, dx)
    }

    fn push<T: RawPixel>(
        &mut self,
        frames: &[T],
        count: u32,
        dy: &[f32],
        dx: &[f32],
    ) -> Result<(), JsError> {
        let n = self.inner.estimator().dims().pixels();
        let count = check_batch("FlatFieldEstimator.pushFrames", frames.len(), count, n)?;
        if dy.len() < count || dx.len() < count {
            return Err(JsError::new(
                "FlatFieldEstimator.pushFrames: fewer shifts than frames",
            ));
        }
        for (i, f) in frames.chunks_exact(n).enumerate() {
            self.inner
                .push(f, (dy[i], dx[i]))
                .map_err(|e| js_err("FlatFieldEstimator.pushFrames", e))?;
        }
        Ok(())
    }

    /// Whether `refine()` should run now.
    #[wasm_bindgen(getter)]
    pub fn due(&self) -> bool {
        self.inner.due()
    }

    /// Frames pushed.
    #[wasm_bindgen(getter)]
    pub fn frames(&self) -> f64 {
        self.inner.frames() as f64
    }

    /// Solve for a new map. Returns true when it produced one (then `gain`,
    /// `offset` and the stats describe it); false when it was skipped
    /// (`message` says why; the current map stays).
    pub fn refine(&mut self) -> bool {
        match self.inner.refine() {
            RefineOutcome::Updated(u) => {
                self.message.clear();
                self.last = Some(u);
                true
            }
            RefineOutcome::Skipped(m) => {
                self.message = m;
                false
            }
        }
    }

    /// Why the last `refine()` was skipped (empty after an update).
    #[wasm_bindgen(getter)]
    pub fn message(&self) -> String {
        self.message.clone()
    }

    /// Whether a map is in force (a seed or a solve).
    #[wasm_bindgen(getter, js_name = hasMap)]
    pub fn has_map(&self) -> bool {
        self.inner.current().is_some()
    }

    /// Solves that produced a map.
    #[wasm_bindgen(getter)]
    pub fn updates(&self) -> u32 {
        self.inner.updates()
    }

    /// The current gain map (1 = nominal; empty without a map).
    pub fn gain(&self) -> Vec<f32> {
        self.inner
            .current()
            .map_or_else(Vec::new, |c| c.gain.clone())
    }

    /// The current per-pixel dark offset (empty without the offset model).
    pub fn offset(&self) -> Vec<f32> {
        self.inner
            .current()
            .and_then(|c| c.offset.clone())
            .unwrap_or_default()
    }

    /// The dark level added back after the correction.
    #[wasm_bindgen(getter)]
    pub fn dark(&self) -> f64 {
        self.inner.current().map_or(0.0, |c| c.dark)
    }

    /// Shift bins and effective frames behind the current map.
    #[wasm_bindgen(getter, js_name = binsUsed)]
    pub fn bins_used(&self) -> u32 {
        self.inner.current().map_or(0, |c| c.bins_used as u32)
    }

    #[wasm_bindgen(getter, js_name = framesUsed)]
    pub fn frames_used(&self) -> f64 {
        self.inner.current().map_or(0.0, |c| c.frames_used as f64)
    }

    /// SD of the log gain in the FOV.
    #[wasm_bindgen(getter, js_name = gainSd)]
    pub fn gain_sd(&self) -> f64 {
        self.inner.current().map_or(0.0, |c| c.gain_sd)
    }

    /// The last update's change of the corrected mean image, in noise
    /// units: median, 99th percentile, maximum (NaN before any update).
    #[wasm_bindgen(getter, js_name = changeMedian)]
    pub fn change_median(&self) -> f64 {
        self.last.as_ref().map_or(f64::NAN, |u| u.change_median)
    }

    #[wasm_bindgen(getter, js_name = changeP99)]
    pub fn change_p99(&self) -> f64 {
        self.last.as_ref().map_or(f64::NAN, |u| u.change_p99)
    }

    #[wasm_bindgen(getter, js_name = changeMax)]
    pub fn change_max(&self) -> f64 {
        self.last.as_ref().map_or(f64::NAN, |u| u.change_max)
    }
}

/// Mean and max images of one span of frames ([`super::projection::FovAccumulator`]):
/// the export's FOV images, fed batch by batch from the trace stage.
#[wasm_bindgen(js_name = FovAccumulator)]
pub struct JsFovAccumulator {
    inner: FovAccumulator,
}

#[wasm_bindgen(js_class = FovAccumulator)]
impl JsFovAccumulator {
    /// An empty accumulator for frames of `pixels` values (0: one that takes
    /// nothing, for a `backTrace*FramesRegistered` call without images).
    #[wasm_bindgen(constructor)]
    pub fn new(pixels: u32) -> JsFovAccumulator {
        init_panic_hook();
        JsFovAccumulator {
            inner: FovAccumulator::new(pixels as usize),
        }
    }

    /// Frames folded into the mean so far.
    #[wasm_bindgen(getter)]
    pub fn frames(&self) -> u32 {
        self.inner.frames()
    }

    /// Folds `count` whole frames (frame after frame) into the mean.
    #[wasm_bindgen(js_name = addMean)]
    pub fn add_mean(&mut self, frames: &[f32], count: u32) -> Result<(), JsError> {
        check_batch("addMean", frames.len(), count, self.inner.pixels())?;
        self.inner.add_mean(frames);
        Ok(())
    }

    /// Folds `count` whole frames into the max.
    #[wasm_bindgen(js_name = addMax)]
    pub fn add_max(&mut self, frames: &[f32], count: u32) -> Result<(), JsError> {
        check_batch("addMax", frames.len(), count, self.inner.pixels())?;
        self.inner.add_max(frames);
        Ok(())
    }

    /// The mean image (NaN: a pixel with no finite value).
    pub fn mean(&self) -> Vec<f32> {
        self.inner.mean()
    }

    /// The max image (NaN: a pixel no value reached).
    pub fn max(&self) -> Vec<f32> {
        self.inner.max()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::trace::js::JsTraceLibraryBuilder;

    const W: usize = 24;
    const H: usize = 20;

    /// A glow (whose bright disc becomes the FOV) with a little noise; plus
    /// `act` in rows 0..6, columns 8..16 (a cell at the top of the FOV).
    fn frame(t: usize, act: f32) -> Vec<f32> {
        (0..W * H)
            .map(|i| {
                let (x, y) = ((i % W) as f32, (i / W) as f32);
                let d =
                    ((x - W as f32 / 2.0).powi(2) + (y - H as f32 / 2.0).powi(2)).sqrt() / W as f32;
                let glow = (120.0 * (1.0 - 2.0 * d)).max(0.0);
                let noise = ((i * 7919 + t * 104729) % 7) as f32 - 3.0;
                let cell = if y < 6.0 && (8.0..16.0).contains(&x) {
                    act
                } else {
                    0.0
                };
                glow + noise + cell
            })
            .collect()
    }

    fn preprocessor() -> JsPreprocessor {
        let dims = Dims::new(W, H).unwrap();
        let cfg = PreprocessConfig::for_fps(20.0);
        let mut acc = WarmupAccumulator::new(dims);
        for t in 0..40 {
            let f: Vec<u8> = frame(t, 0.0)
                .iter()
                .map(|&v| v.clamp(0.0, 255.0) as u8)
                .collect();
            acc.push(&f).unwrap();
        }
        let cal = Calibration::from_warmup(&acc, &cfg).unwrap();
        JsPreprocessor {
            inner: Preprocessor::new(cal, &cfg).unwrap(),
            held: Vec::new(),
        }
    }

    #[test]
    fn the_fused_solve_sees_the_samples_without_data_as_missing() {
        let params = ResolvedParams::new(
            crate::params::CalaParams::default(),
            crate::params::resolve::Context {
                fps: Some(20.0),
                frame: [W as u32, H as u32],
            },
        )
        .unwrap();
        let mut b = JsTraceLibraryBuilder::new(W as u32, H as u32).unwrap();
        b.add_footprint(1, 0, 8, 6, 8, &[1.0; 48]).unwrap();
        let lib = b.build_unfiltered().unwrap();
        let mut fused = preprocessor();
        let mut split = preprocessor();
        let mut e_fused = JsTraceEngine::new(&lib, &params).unwrap();
        let mut e_split = JsTraceEngine::new(&lib, &params).unwrap();
        let mut e_held = JsTraceEngine::new(&lib, &params).unwrap();
        let mut none = JsFovAccumulator::new(0);
        let bits = |v: &[f32]| v.iter().map(|x| x.to_bits()).collect::<Vec<_>>();
        let n = W * H;
        let mut hidden_any = false;
        // Unshifted batches, then batches shifted down 3 rows: the top rows
        // of the FOV were valid and now hold no data.
        for (k, s) in [0.0f32, 0.0, 3.0, 3.0].into_iter().enumerate() {
            let mut batch: Vec<f32> = (0..4)
                .flat_map(|t| frame(4 * k + t, 20.0 * ((4 * k + t) % 3) as f32))
                .collect();
            let (dy, dx) = ([s; 4], [0.0f32; 4]);
            let mut by_hand = batch.clone();
            let traces = fused
                .back_trace_frames_registered(&mut e_fused, &mut batch, 4, &dy, &dx, &mut none)
                .unwrap();
            split
                .back_frames_registered(&mut by_hand, 4, &dy, &dx)
                .unwrap();
            // The frames come back as the back half gives them.
            assert_eq!(bits(&batch), bits(&by_hand), "batch {k}");
            // The solve saw NaN at each FOV sample without data this frame.
            let mut valid = vec![0u8; n];
            split
                .inner
                .source_mask()
                .fill_rigid((s, 0.0), &mut valid)
                .unwrap();
            let fov = split.inner.calibration().fov().mask().to_vec();
            let mut nan = by_hand.clone();
            for f in nan.chunks_exact_mut(n) {
                for i in 0..n {
                    if fov[i] != 0 && valid[i] == 0 && f[i].is_finite() {
                        f[i] = f32::NAN;
                        hidden_any = true;
                    }
                }
            }
            // `hideMissing` writes the same NaN; `restoreMissing` undoes it.
            let mut hidden = by_hand.clone();
            split.hide_missing(&mut hidden).unwrap();
            assert_eq!(bits(&hidden), bits(&nan), "batch {k}");
            split.restore_missing(&mut hidden).unwrap();
            assert_eq!(bits(&hidden), bits(&by_hand), "batch {k}");
            let want = e_split.process_frames(&nan, 4).unwrap();
            assert_eq!(bits(&traces), bits(&want), "batch {k}");
            // Solving on the held levels instead gives other traces.
            let held = e_held.process_frames(&by_hand, 4).unwrap();
            if s != 0.0 {
                assert_ne!(bits(&traces), bits(&held), "batch {k}");
            }
        }
        assert!(hidden_any);
    }
}

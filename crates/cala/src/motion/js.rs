//! wasm-bindgen surface of the motion corrector, batched: every call takes
//! one contiguous buffer of `count` frames (as `readFrames` produces) and
//! writes corrected `f32` frames plus flat records into caller-owned arrays.
//!
//! A flat record is `[dy, dx, quality, flags, residual...]`
//! (`recordLen` values; see `MotionRecord::write_flat`).

use wasm_bindgen::prelude::*;

use super::filter::{box_sizes, gaussian_kernel};
use super::{Frames, MotionCorrector};
use crate::js_util::{init_panic_hook, js_err};
use crate::params::js::ResolvedParams;

/// Streaming motion corrector (see the Rust `MotionCorrector`).
#[wasm_bindgen(js_name = MotionCorrector)]
pub struct JsMotionCorrector {
    inner: MotionCorrector,
}

#[wasm_bindgen(js_class = MotionCorrector)]
impl JsMotionCorrector {
    /// The motion settings come from `params` (`motion`).
    #[wasm_bindgen(constructor)]
    pub fn new(
        width: u32,
        height: u32,
        params: &ResolvedParams,
    ) -> Result<JsMotionCorrector, JsError> {
        init_panic_hook();
        let cfg = params.engine().motion.clone();
        MotionCorrector::new(height as usize, width as usize, cfg)
            .map(|inner| JsMotionCorrector { inner })
            .map_err(|e| js_err("MotionCorrector", e))
    }

    /// Values per flat record.
    #[wasm_bindgen(getter, js_name = recordLen)]
    pub fn record_len(&self) -> u32 {
        self.inner.record_len() as u32
    }

    /// Lit field-of-view mask (`width * height`, nonzero = inside) bounding
    /// the automatic registration region. Call before initialising.
    #[wasm_bindgen(js_name = setFovMask)]
    pub fn set_fov_mask(&mut self, mask: &[u8]) -> Result<(), JsError> {
        self.inner
            .set_fov_mask(mask)
            .map_err(|e| js_err("setFovMask", e))
    }

    /// Open a streaming warm-up. Push batches with `warmupPushF32`, then
    /// `warmupFinish`: the warm-up template without a JS-side frame stack.
    #[wasm_bindgen(js_name = warmupBegin)]
    pub fn warmup_begin(&mut self) {
        self.inner.warmup_begin();
    }

    /// Add a batch of float frames to the open warm-up.
    #[wasm_bindgen(js_name = warmupPushF32)]
    pub fn warmup_push_f32(&mut self, frames: &[f32]) -> Result<(), JsError> {
        self.inner
            .warmup_push(Frames::F32(frames))
            .map_err(|e| js_err("warmupPushF32", e))
    }

    /// Build the template from every pushed frame and start streaming.
    #[wasm_bindgen(js_name = warmupFinish)]
    pub fn warmup_finish(&mut self) -> Result<(), JsError> {
        self.inner
            .warmup_finish()
            .map_err(|e| js_err("warmupFinish", e))
    }

    /// Correct a batch of float frames into `out`, records into `records`.
    #[wasm_bindgen(js_name = processF32)]
    pub fn process_f32(
        &mut self,
        frames: &[f32],
        out: &mut [f32],
        records: &mut [f32],
    ) -> Result<(), JsError> {
        self.inner
            .process_batch(Frames::F32(frames), out, records)
            .map_err(|e| js_err("processF32", e))
    }

    /// Replay a batch of float frames with their records (no estimation).
    #[wasm_bindgen(js_name = applyF32)]
    pub fn apply_f32(
        &mut self,
        frames: &[f32],
        records: &[f32],
        out: &mut [f32],
    ) -> Result<(), JsError> {
        self.inner
            .apply_batch(Frames::F32(frames), records, out)
            .map_err(|e| js_err("applyF32", e))
    }

    /// `[y0, x0, height, width]` of the registration region (empty before
    /// initialisation).
    pub fn roi(&self) -> Vec<u32> {
        self.inner.geometry().map_or_else(Vec::new, |g| {
            vec![
                g.roi.y0 as u32,
                g.roi.x0 as u32,
                g.roi.height as u32,
                g.roi.width as u32,
            ]
        })
    }

    /// Parameters of the prefilter for an external (GPU) implementation:
    /// `[extY0, extX0, extH, extW, roiY0, roiX0, roiH, roiW, median,
    /// sigmaSmall, sigmaLarge, kernelLen, kernel..., box0, box1, box2]`
    /// (the boxes are the three box-blur widths of the large sigma; empty
    /// before initialisation).
    #[wasm_bindgen(js_name = prefilterParams)]
    pub fn prefilter_params(&self) -> Vec<f32> {
        let Some(p) = self.inner.prefilter_params() else {
            return Vec::new();
        };
        let mut v = vec![
            p.ext.y0 as f32,
            p.ext.x0 as f32,
            p.ext.height as f32,
            p.ext.width as f32,
            p.roi.y0 as f32,
            p.roi.x0 as f32,
            p.roi.height as f32,
            p.roi.width as f32,
            if p.median { 1.0 } else { 0.0 },
            p.sigma_small,
            p.sigma_large,
        ];
        let k = if p.sigma_small > 0.0 {
            gaussian_kernel(p.sigma_small)
        } else {
            vec![1.0]
        };
        v.push(k.len() as f32);
        v.extend(k);
        v.extend(box_sizes(p.sigma_large, 3).into_iter().map(|b| b as f32));
        v
    }

    /// Estimate the motion of a batch of float frames whose band-passed
    /// extended regions were computed elsewhere (`filtered`, back to back);
    /// writes the flat records only. Pair with a GPU prefilter and warp.
    #[wasm_bindgen(js_name = estimateF32Prefiltered)]
    pub fn estimate_f32_prefiltered(
        &mut self,
        frames: &[f32],
        filtered: &[f32],
        records: &mut [f32],
    ) -> Result<(), JsError> {
        self.inner
            .estimate_batch_prefiltered(frames, filtered, records)
            .map_err(|e| js_err("estimateF32Prefiltered", e))
    }

    /// The current band-passed template of the registration region.
    pub fn template(&self) -> Vec<f32> {
        self.inner.template().map_or_else(Vec::new, |t| t.to_vec())
    }
}

/// Session-level re-registration (see the Rust `motion::session` module):
/// collects the reference (the previous session's last registered frames),
/// estimates the new session's similarity transform from its first frames,
/// and warps that session's frames before the per-frame corrector.
#[wasm_bindgen(js_name = SessionAligner)]
pub struct JsSessionAligner {
    h: usize,
    w: usize,
    reference: super::session::ReferenceMean,
    /// Within-session blocks of registered frames for the boundary
    /// correlation's null (`nullSample`); an observer only.
    null_block: super::session::ReferenceMean,
    warp: Option<super::SessionWarp>,
    scratch: Vec<f32>,
    cfg: super::SessionAlignConfig,
}

#[wasm_bindgen(js_class = SessionAligner)]
impl JsSessionAligner {
    /// The search settings come from `params` (`session_align`).
    #[wasm_bindgen(constructor)]
    pub fn new(
        width: u32,
        height: u32,
        params: &ResolvedParams,
    ) -> Result<JsSessionAligner, JsError> {
        if width == 0 || height == 0 {
            return Err(JsError::new("SessionAligner: empty frame"));
        }
        Ok(JsSessionAligner {
            cfg: params.engine().session_align.clone(),
            h: height as usize,
            w: width as usize,
            reference: super::session::ReferenceMean::new(),
            null_block: super::session::ReferenceMean::new(),
            warp: None,
            scratch: Vec::new(),
        })
    }

    /// Add registered frames (whole frames, before the background stage) to
    /// the reference.
    #[wasm_bindgen(js_name = pushReference)]
    pub fn push_reference(&mut self, frames: &[f32]) {
        self.reference.push(frames, self.h * self.w);
    }

    /// Add registered frames to the current within-session null block
    /// (observer: nothing the pipeline does depends on it).
    #[wasm_bindgen(js_name = pushNull)]
    pub fn push_null(&mut self, frames: &[f32]) {
        self.null_block.push(frames, self.h * self.w);
    }

    /// Frames in the current null block.
    #[wasm_bindgen(getter, js_name = nullFrames)]
    pub fn null_frames(&self) -> u32 {
        self.null_block.frames()
    }

    /// One sample of the boundary correlation's within-session null: the
    /// mean of `frames` (front half output, after the session warp) against
    /// the null block's mean, as `beginSession` scores a session's first
    /// batch without rotation (`session::block_ncc`). Clears the block.
    /// NaN without a block or a correlation square.
    #[wasm_bindgen(js_name = nullSample)]
    pub fn null_sample(&mut self, frames: &[f32], fov: &[u8]) -> Result<f32, JsError> {
        let px = self.h * self.w;
        if frames.is_empty() || !frames.len().is_multiple_of(px) || fov.len() != px {
            return Err(JsError::new("SessionAligner.nullSample: frame sizes"));
        }
        let Some(r) = self.null_block.mean() else {
            return Ok(f32::NAN);
        };
        self.null_block.clear();
        let moving = super::session::frames_mean(frames, px);
        let v = super::session::block_ncc(&r, &moving, self.h, self.w, fov, &self.cfg)
            .map_err(|e| js_err("SessionAligner.nullSample", e))?;
        Ok(v.unwrap_or(f32::NAN))
    }

    /// A session starts: register the mean of its first frames `frames`
    /// (front half output, whole frames) onto the reference, install the
    /// transform and clear the reference (and the null block: a null block
    /// never spans a boundary). Without a reference the transform is the
    /// identity. Returns `[applied rotation°, dy, dx, fitted rotation°, dy,
    /// dx, ncc, ncc unrotated, chance ncc, pinned rotation (0/1), pinned
    /// shift (0/1)]` (see `session::SessionEstimate`).
    #[wasm_bindgen(js_name = beginSession)]
    pub fn begin_session(&mut self, frames: &[f32], fov: &[u8]) -> Result<Vec<f32>, JsError> {
        let px = self.h * self.w;
        if frames.is_empty() || !frames.len().is_multiple_of(px) || fov.len() != px {
            return Err(JsError::new("SessionAligner.beginSession: frame sizes"));
        }
        let moving = super::session::frames_mean(frames, px);
        let est = match self.reference.mean() {
            Some(r) => Some(
                super::session::estimate(&r, &moving, self.h, self.w, fov, &self.cfg)
                    .map_err(|e| js_err("SessionAligner.beginSession", e))?,
            ),
            None => None,
        };
        self.reference.clear();
        self.null_block.clear();
        let t = est.map_or(super::SessionTransform::IDENTITY, |e| e.transform);
        self.set(t)?;
        let f = est.map_or(super::SessionTransform::IDENTITY, |e| e.fitted);
        let (ncc, ncc0) = est.map_or((0.0, 0.0), |e| (e.ncc, e.ncc_unrotated));
        let chance = est.map_or(f32::NAN, |e| e.chance_ncc);
        let flag = |b: bool| if b { 1.0 } else { 0.0 };
        let (pin_r, pin_s) = est.map_or((0.0, 0.0), |e| {
            (flag(e.pinned_rotation), flag(e.pinned_shift))
        });
        Ok(vec![
            t.rotation_deg,
            t.dy,
            t.dx,
            f.rotation_deg,
            f.dy,
            f.dx,
            ncc,
            ncc0,
            chance,
            pin_r,
            pin_s,
        ])
    }

    /// Install a recorded transform (a replay), `[rotation°, dy, dx]`.
    #[wasm_bindgen(js_name = setTransform)]
    pub fn set_transform(&mut self, rotation_deg: f32, dy: f32, dx: f32) -> Result<(), JsError> {
        let t = super::SessionTransform::from_array([rotation_deg, dy, dx])
            .map_err(|e| js_err("SessionAligner.setTransform", e))?;
        self.set(t)
    }

    fn set(&mut self, t: super::SessionTransform) -> Result<(), JsError> {
        self.warp = if t.is_identity() {
            None
        } else {
            Some(
                super::SessionWarp::new(self.h, self.w, t)
                    .map_err(|e| js_err("SessionAligner", e))?,
            )
        };
        Ok(())
    }

    /// The transform in force, `[rotation°, dy, dx]`.
    pub fn transform(&self) -> Vec<f32> {
        self.warp
            .as_ref()
            .map_or(super::SessionTransform::IDENTITY, |w| w.transform())
            .to_array()
            .to_vec()
    }

    /// The transform in force is the identity.
    #[wasm_bindgen(getter, js_name = isIdentity)]
    pub fn is_identity(&self) -> bool {
        self.warp.is_none()
    }

    /// Warp whole frames in place by the transform in force (nothing for
    /// the identity).
    #[wasm_bindgen(js_name = warpF32)]
    pub fn warp_f32(&mut self, frames: &mut [f32]) -> Result<(), JsError> {
        let Some(w) = &self.warp else {
            return Ok(());
        };
        w.apply_in_place(frames, &mut self.scratch)
            .map_err(|e| js_err("SessionAligner.warpF32", e))
    }

    /// The sensor FOV mask `fov` as the transform in force moves it: the
    /// validity source of the session's registered frames
    /// (`Preprocessor.setSourceMask`).
    #[wasm_bindgen(js_name = sourceMask)]
    pub fn source_mask(&self, fov: &[u8]) -> Result<Vec<u8>, JsError> {
        if fov.len() != self.h * self.w {
            return Err(JsError::new("SessionAligner.sourceMask: mask size"));
        }
        match &self.warp {
            None => Ok(fov.to_vec()),
            Some(w) => w
                .source_mask(fov)
                .map_err(|e| js_err("SessionAligner.sourceMask", e)),
        }
    }
}

/// The keep region of a rigidly registered recording (see the Rust
/// `KeepRegion`): the pixels that held data in every frame so far. It only
/// shrinks, except at a session's first shift, which replaces the unmoved
/// source mask it starts from.
#[wasm_bindgen(js_name = KeepRegion)]
pub struct JsKeepRegion {
    inner: super::KeepRegion,
}

#[wasm_bindgen(js_class = KeepRegion)]
impl JsKeepRegion {
    /// Keep before any frame: `source_mask` (`width * height`, nonzero =
    /// inside; the sensor's FOV mask).
    #[wasm_bindgen(constructor)]
    pub fn new(width: u32, height: u32, source_mask: &[u8]) -> Result<JsKeepRegion, JsError> {
        init_panic_hook();
        let inner = super::KeepRegion::new(height as usize, width as usize, source_mask)
            .map_err(|e| js_err("KeepRegion", e))?;
        Ok(JsKeepRegion { inner })
    }

    /// Take every frame of a batch, registered by the rigid shifts `dy[i]`,
    /// `dx[i]` (the motion records' shifts). Returns whether keep changed.
    pub fn extend(&mut self, dy: &[f32], dx: &[f32]) -> Result<bool, JsError> {
        if dy.len() != dx.len() {
            return Err(js_err("KeepRegion.extend", "one dx per dy"));
        }
        let mut changed = false;
        for (&a, &b) in dy.iter().zip(dx) {
            changed |= self
                .inner
                .extend((a, b))
                .map_err(|e| js_err("KeepRegion.extend", e))?;
        }
        Ok(changed)
    }

    /// A new session of a Joint run starts: its frames are registered from
    /// `source_mask` (the FOV mask as the session warp moved it). Keep stays
    /// the intersection with the earlier sessions' keep. Returns whether keep
    /// changed.
    #[wasm_bindgen(js_name = beginSession)]
    pub fn begin_session(&mut self, source_mask: &[u8]) -> Result<bool, JsError> {
        self.inner
            .begin_session(source_mask)
            .map_err(|e| js_err("KeepRegion.beginSession", e))
    }

    /// 1 = kept, `width * height`.
    pub fn mask(&self) -> Vec<u8> {
        self.inner.mask().to_vec()
    }

    /// Pixels kept.
    #[wasm_bindgen(getter)]
    pub fn area(&self) -> u32 {
        self.inner.area() as u32
    }

    /// Times keep changed (0: never).
    #[wasm_bindgen(getter)]
    pub fn version(&self) -> u32 {
        self.inner.version()
    }

    /// The band lost per side, px: `[top, bottom, left, right]`.
    pub fn bounds(&self) -> Vec<u32> {
        let b = self.inner.bounds();
        [b.top, b.bottom, b.left, b.right]
            .iter()
            .map(|&v| v as u32)
            .collect()
    }
}

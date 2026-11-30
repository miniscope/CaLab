//! wasm-bindgen surface of the fast loop, for a Web Worker.
//!
//! Wrap a library (`TraceLibrary.fromBytes`, as the slow loop publishes it,
//! or `TraceLibraryBuilder` for tests and scripts) in a `TraceEngine`, and
//! feed preprocessed frames in batches. A new library (from the slow loop)
//! is swapped in with `setLibrary` between batches.

use std::sync::Arc;

use wasm_bindgen::prelude::*;

use super::library::{IdentityFilter, Library, LibraryBuilder};
use super::{Footprint, FrameTraces, TraceEngine, TraceError};
use crate::compress::js::JsFactorWindow;
use crate::compress::project::SeededProjection;
use crate::js_util::{init_panic_hook, js_err};
use crate::params::js::ResolvedParams;
use crate::preprocess::Dims;

/// Collects footprints and settings for a [`JsTraceLibrary`].
#[wasm_bindgen(js_name = TraceLibraryBuilder)]
pub struct JsTraceLibraryBuilder {
    inner: Option<LibraryBuilder>,
    dims: Dims,
}

#[wasm_bindgen(js_class = TraceLibraryBuilder)]
impl JsTraceLibraryBuilder {
    #[wasm_bindgen(constructor)]
    pub fn new(width: u32, height: u32) -> Result<JsTraceLibraryBuilder, JsError> {
        init_panic_hook();
        let dims = Dims::new(width as usize, height as usize)
            .map_err(|e| js_err("TraceLibraryBuilder", e))?;
        Ok(JsTraceLibraryBuilder {
            inner: Some(LibraryBuilder::new(dims)),
            dims,
        })
    }

    fn take(&mut self, func: &str) -> Result<LibraryBuilder, JsError> {
        self.inner
            .take()
            .ok_or_else(|| JsError::new(&format!("{func}: builder already used")))
    }

    /// One unfiltered footprint: `values` is `height * width`, row-major.
    #[wasm_bindgen(js_name = addFootprint)]
    pub fn add_footprint(
        &mut self,
        id: u32,
        y0: u32,
        x0: u32,
        height: u32,
        width: u32,
        values: &[f32],
    ) -> Result<(), JsError> {
        let b = self
            .inner
            .as_mut()
            .ok_or_else(|| JsError::new("addFootprint: builder already used"))?;
        b.push(Footprint {
            id: u64::from(id),
            y0: y0 as usize,
            x0: x0 as usize,
            height: height as usize,
            width: width as usize,
            values: values.to_vec(),
        });
        Ok(())
    }

    /// Per-pixel noise σ of the preprocessed frames (the noise map).
    #[wasm_bindgen(js_name = setNoise)]
    pub fn set_noise(&mut self, sigma: &[f32]) -> Result<(), JsError> {
        let b = self.take("setNoise")?;
        self.inner = Some(b.noise(sigma.to_vec()));
        Ok(())
    }

    /// Build without filtering the footprints.
    #[wasm_bindgen(js_name = buildUnfiltered)]
    pub fn build_unfiltered(&mut self) -> Result<JsTraceLibrary, JsError> {
        let lib = self
            .take("buildUnfiltered")?
            .build(&mut IdentityFilter(self.dims))
            .map_err(|e| js_err("buildUnfiltered", e))?;
        Ok(JsTraceLibrary {
            inner: Arc::new(lib),
        })
    }
}

/// An immutable, versioned footprint library.
#[wasm_bindgen(js_name = TraceLibrary)]
pub struct JsTraceLibrary {
    inner: Arc<Library>,
}

#[wasm_bindgen(js_class = TraceLibrary)]
impl JsTraceLibrary {
    #[wasm_bindgen(getter)]
    pub fn version(&self) -> f64 {
        self.inner.version() as f64
    }

    #[wasm_bindgen(getter, js_name = cellCount)]
    pub fn cell_count(&self) -> u32 {
        self.inner.len() as u32
    }

    /// Cell ids in trace order.
    pub fn ids(&self) -> Vec<u32> {
        self.inner.ids().iter().map(|&v| v as u32).collect()
    }

    /// The library as bytes, to send to another worker (`fromBytes`).
    #[wasm_bindgen(js_name = toBytes)]
    pub fn to_bytes(&self) -> Vec<u8> {
        self.inner.to_bytes()
    }

    /// A library from `toBytes` (same version). The bytes carry the
    /// solver's precomputed terms too, so this is a copy (a few ms), not a
    /// rebuild: the fast loop calls it between frames.
    #[wasm_bindgen(js_name = fromBytes)]
    pub fn from_bytes(bytes: &[u8]) -> Result<JsTraceLibrary, JsError> {
        init_panic_hook();
        let lib = Library::from_bytes(bytes).map_err(|e| js_err("fromBytes", e))?;
        Ok(JsTraceLibrary::from_arc(Arc::new(lib)))
    }

    /// Support centre `(y, x)` of each cell, interleaved, slot order.
    pub fn centers(&self) -> Vec<f32> {
        (0..self.inner.len())
            .flat_map(|i| {
                let ((y, x), _) = self.inner.support(i);
                [y, x]
            })
            .collect()
    }

    /// Support radius of each cell, px, slot order.
    pub fn radii(&self) -> Vec<f32> {
        (0..self.inner.len())
            .map(|i| self.inner.support(i).1)
            .collect()
    }

    /// Offsets into `supportPixels` / `footprintValues`: cell `i` owns
    /// `[starts[i], starts[i + 1])` (length `cellCount + 1`).
    #[wasm_bindgen(js_name = supportStarts)]
    pub fn support_starts(&self) -> Vec<u32> {
        let mut out = Vec::with_capacity(self.inner.len() + 1);
        let mut at = 0u32;
        out.push(at);
        for i in 0..self.inner.len() {
            at += self.inner.unfiltered(i).0.len() as u32;
            out.push(at);
        }
        out
    }

    /// Row-major pixel index of every support pixel, cell after cell.
    #[wasm_bindgen(js_name = supportPixels)]
    pub fn support_pixels(&self) -> Vec<u32> {
        (0..self.inner.len())
            .flat_map(|i| self.inner.unfiltered(i).0.iter().copied())
            .collect()
    }

    /// Unfiltered footprint value of every support pixel (as `supportPixels`).
    #[wasm_bindgen(js_name = footprintValues)]
    pub fn footprint_values(&self) -> Vec<f32> {
        (0..self.inner.len())
            .flat_map(|i| self.inner.unfiltered(i).1.iter().copied())
            .collect()
    }

    /// Offsets into `skirtBlocks` / `skirtValues`: cell `i` owns
    /// `[starts[i], starts[i + 1])` (length `cellCount + 1`; all zero when no
    /// cell has a skirt).
    #[wasm_bindgen(js_name = skirtStarts)]
    pub fn skirt_starts(&self) -> Vec<u32> {
        let mut out = Vec::with_capacity(self.inner.len() + 1);
        let mut at = 0u32;
        out.push(at);
        for i in 0..self.inner.len() {
            at += self.inner.skirt(i).0.len() as u32;
            out.push(at);
        }
        out
    }

    /// Moat grid block (`by * ceil(width / blockPx) + bx`) of every skirt
    /// entry, cell after cell, ascending within a cell.
    #[wasm_bindgen(js_name = skirtBlocks)]
    pub fn skirt_blocks(&self) -> Vec<u32> {
        (0..self.inner.len())
            .flat_map(|i| self.inner.skirt(i).0.iter().copied())
            .collect()
    }

    /// Block mean of every skirt entry (as `skirtBlocks`).
    #[wasm_bindgen(js_name = skirtValues)]
    pub fn skirt_values(&self) -> Vec<f32> {
        (0..self.inner.len())
            .flat_map(|i| self.inner.skirt(i).1.iter().copied())
            .collect()
    }

    /// Side of the moat grid's blocks, px (0: no moat).
    #[wasm_bindgen(getter, js_name = blockPx)]
    pub fn block_px(&self) -> u32 {
        self.inner.block_px() as u32
    }
}

impl JsTraceLibrary {
    pub(crate) fn from_arc(inner: Arc<Library>) -> JsTraceLibrary {
        JsTraceLibrary { inner }
    }

    pub(crate) fn arc(&self) -> &Arc<Library> {
        &self.inner
    }
}

/// The per-frame trace solver.
#[wasm_bindgen(js_name = TraceEngine)]
pub struct JsTraceEngine {
    pub(crate) inner: TraceEngine,
    pub(crate) out: FrameTraces,
    /// Background coefficients of the last batch, frame after frame.
    pub(crate) batch_background: Vec<f32>,
    /// Signed traces of the last batch, frame after frame (empty unless
    /// `setSigned(true)`).
    pub(crate) batch_signed: Vec<f32>,
    /// The projectors of `processFactorFrames`.
    pub(crate) seeded: SeededProjection,
}

#[wasm_bindgen(js_class = TraceEngine)]
impl JsTraceEngine {
    /// The solver's settings come from `params` (`trace`).
    #[wasm_bindgen(constructor)]
    pub fn new(
        library: &JsTraceLibrary,
        params: &ResolvedParams,
    ) -> Result<JsTraceEngine, JsError> {
        init_panic_hook();
        let cfg = params.engine().solver;
        let inner =
            TraceEngine::new(library.inner.clone(), cfg).map_err(|e| js_err("TraceEngine", e))?;
        Ok(JsTraceEngine {
            inner,
            out: FrameTraces::default(),
            batch_background: Vec::new(),
            batch_signed: Vec::new(),
            seeded: SeededProjection::default(),
        })
    }

    /// Swap the library before the next frame (warm starts follow cell ids).
    #[wasm_bindgen(js_name = setLibrary)]
    pub fn set_library(&mut self, library: &JsTraceLibrary) -> Result<(), JsError> {
        self.inner
            .set_library(library.inner.clone())
            .map_err(|e| js_err("setLibrary", e))
    }

    /// Solve `count` preprocessed frames; returns `count x cells` traces,
    /// frame after frame, in the library's id order.
    #[wasm_bindgen(js_name = processFrames)]
    pub fn process_frames(&mut self, frames: &[f32], count: u32) -> Result<Vec<f32>, JsError> {
        let n = self.inner.library().dims().pixels();
        if frames.len() != n * count as usize {
            return Err(js_err(
                "processFrames",
                TraceError::LengthMismatch {
                    what: "frames",
                    expected: n * count as usize,
                    got: frames.len(),
                },
            ));
        }
        let mut out = Vec::with_capacity(count as usize * self.inner.library().len());
        self.batch_background.clear();
        self.batch_signed.clear();
        for f in frames.chunks_exact(n) {
            self.inner
                .process_into(f, &mut self.out)
                .map_err(|e| js_err("processFrames", e))?;
            out.extend_from_slice(&self.out.traces);
            self.batch_background
                .extend_from_slice(&self.out.background);
            self.batch_signed.extend_from_slice(&self.out.signed);
        }
        Ok(out)
    }

    /// `processFrames` for frames `t0..t0 + count` of `window`, rebuilt
    /// from it in `frames` (NaN where the window has no data), with the
    /// solve's sums projected from the window's factors except those a pixel
    /// without data reaches (`SeededProjection`). The traces equal
    /// `processFrames`' to rounding; `lastBackground` and `lastSigned` as
    /// after `processFrames`.
    #[wasm_bindgen(js_name = processFactorFrames)]
    pub fn process_factor_frames(
        &mut self,
        frames: &[f32],
        count: u32,
        window: &JsFactorWindow,
        t0: u32,
    ) -> Result<Vec<f32>, JsError> {
        let n = self.inner.library().dims().pixels();
        if frames.len() != n * count as usize {
            return Err(js_err(
                "processFactorFrames",
                TraceError::LengthMismatch {
                    what: "frames",
                    expected: n * count as usize,
                    got: frames.len(),
                },
            ));
        }
        let wf = window.factors();
        let mut out = Vec::with_capacity(count as usize * self.inner.library().len());
        self.batch_background.clear();
        self.batch_signed.clear();
        for (k, f) in frames.chunks_exact(n).enumerate() {
            self.seeded
                .process(&mut self.inner, wf, t0 as usize + k, f, &mut self.out)
                .map_err(|e| js_err("processFactorFrames", e))?;
            out.extend_from_slice(&self.out.traces);
            self.batch_background
                .extend_from_slice(&self.out.background);
            self.batch_signed.extend_from_slice(&self.out.signed);
        }
        Ok(out)
    }

    /// Also compute the signed (unclipped) traces, `lastSigned` (off by
    /// default; the non-negative traces are the same either way).
    /// Use consolidated ring gradients for a replay with frozen footprints.
    /// Off by default; discovery/refinement retain their original arithmetic.
    #[wasm_bindgen(js_name = setConsolidatedRingGradient)]
    pub fn set_consolidated_ring_gradient(&mut self, on: bool) {
        self.inner.set_consolidated_ring_gradient(on);
    }

    #[wasm_bindgen(js_name = setSigned)]
    pub fn set_signed(&mut self, on: bool) {
        self.inner.set_signed(on);
    }

    /// The signed (unclipped) traces of the last `processFrames` batch (also
    /// `QcMonitor.processFrames`), laid out as its traces (`count x cells`,
    /// frame after frame): each cell's trace plus the residual's projection
    /// on it (CNMF's `C + YrA`), so a quiet cell sits at 0 with symmetric
    /// noise instead of being clipped there. Empty unless `setSigned(true)`.
    #[wasm_bindgen(js_name = lastSigned)]
    pub fn last_signed(&self) -> Vec<f32> {
        self.batch_signed.clone()
    }

    /// The background coefficients of the last `processFrames` batch (also
    /// `QcMonitor.processFrames`), frame after frame: `count x` the
    /// library's background length, in its slot order under the ring model
    /// (one local level per cell). The slow loop takes one frame's
    /// worth with the traces (`SlowLoop.observe`).
    #[wasm_bindgen(js_name = lastBackground)]
    pub fn last_background(&self) -> Vec<f32> {
        self.batch_background.clone()
    }

    /// Residual of the last solved frame: `frame` (that frame, as passed to
    /// `processFrames`) minus the model the solve drew (see
    /// `Library::residual`). Empty before the first frame or after a library
    /// swap with no frame solved since.
    #[wasm_bindgen(js_name = residualOfLast)]
    pub fn residual_of_last(&self, frame: &[f32]) -> Result<Vec<f32>, JsError> {
        let lib = self.inner.library();
        if self.out.traces.len() != lib.len() || self.out.library_version != lib.version() {
            return Ok(Vec::new());
        }
        let mut out = vec![0.0f32; lib.dims().pixels()];
        lib.residual(frame, &self.out, &mut out)
            .map_err(|e| js_err("residualOfLast", e))?;
        Ok(out)
    }
}

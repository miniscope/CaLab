//! wasm-bindgen surface of the slow loop, for a Web Worker of its own.
//!
//! The app runs the fast loop (preprocessing, motion, trace solve) and the
//! slow loop in separate workers so the slow loop's stalls never hold up a
//! frame. The fast worker sends each preprocessed frame with its traces and
//! the version of the library that produced them; `observe` looks that
//! library up among the versions this slow loop published (plus the empty
//! version 0 the fast loop starts with) and skips frames from versions it no
//! longer holds. Published libraries go back to the fast worker as
//! `TraceLibrary.toBytes()`.
//!
//! With visit workers (`VisitWorker`, one per Web Worker; see `shard.rs`)
//! the slow loop only observes: `takeJob` hands out a tile visit as bytes,
//! a `VisitWorker` built with the same arguments runs it, `applyJob` takes
//! its result back, and `housekeep` publishes.
//!
//! Run stages (`apps/cala/docs/stages.md`): Discover is a run with the
//! default edit scope from an empty library; the Final settle keeps this
//! loop (all its state) and sets the `refine` scope.

use std::sync::Arc;

use wasm_bindgen::prelude::*;

use super::inproc::{JobLoop, JobRunner};
use super::schedule::{
    ApplyLedger, BatchHost, DiscoverSchedule, DueError, OutItem, OutKind,
    LOOKBACK_APPLY_LAG_BATCHES, PACE_BATCH, VISIT_APPLY_LAG_FRAMES, VISIT_SLOTS,
};
use super::seed::{align, place, AlignMethod, ExportFootprints, Placement};
use super::{
    EditScope, HeldOutRecord, LookBack, LookbackNext, LookbackOutcome, SlowLoop, VisitJob,
    VisitResult, VisitRunner, VisitSchedule,
};
use crate::js_util::{init_panic_hook, js_err};
use crate::motion::SessionAlignConfig;
use crate::params::js::ResolvedParams;
use crate::preprocess::flatten::GlowFlattener;
use crate::preprocess::fov::FovMask;
use crate::preprocess::Dims;
use crate::trace::js::JsTraceLibrary;
use crate::trace::{FrameTraces, Library, LibraryBuilder, TraceError};

/// Published versions kept for `observe` (frames in flight from the fast
/// worker may still carry traces of a recent older version).
const KEEP_VERSIONS: usize = 6;

/// Streaming cell discovery (see the `discover` module docs).
#[wasm_bindgen(js_name = SlowLoop)]
pub struct JsSlowLoop {
    inner: SlowLoop,
    /// Version 0 (empty) and the most recent published versions.
    libs: Vec<Arc<Library>>,
    /// A published version kept in `libs` however many are published after it (`holdLibrary`).
    held_version: Option<u64>,
    traces: FrameTraces,
    /// Held-out decision per stream frame (`observe` with `stream`).
    held: HeldOutRecord,
    /// Look-back (concurrent Refine; reads no frame at the params' `lookback.rate` 0).
    lookback: Option<LookBack>,
    /// The params' Discover visit schedule (`setVisitSchedule` installs it).
    visit: VisitSchedule,
    lb: LbCounts,
    /// Feature `timing`: ms inside the Rust side of `observe` (all of it,
    /// lookup and trace copy included), summed. Measurement only.
    observe_rust_ms: f64,
    /// The params' session registration settings (`seedFrom` registers the
    /// new session onto the seed's reference with them).
    session_align: SessionAlignConfig,
}

/// Look-back counters of the JS surface (`lookbackStats`).
#[derive(Clone, Copy, Debug, Default)]
struct LbCounts {
    pushed: u64,
    held_out: u64,
    dropped: u64,
}

/// The footprints of a past run's export, for `SlowLoop.seedFrom` (see the
/// Rust `discover::seed` module): the export's arrays, its skirts (format
/// version 9; absent in older exports) and its `fov_mean`, the reference the
/// new session is registered onto.
#[wasm_bindgen(js_name = SeedSource)]
pub struct JsSeedSource {
    width: usize,
    height: usize,
    ids: Vec<u32>,
    starts: Vec<u32>,
    pixels: Vec<u32>,
    values: Vec<f32>,
    centers: Vec<f32>,
    radii: Vec<f32>,
    skirt_starts: Vec<u32>,
    skirt_blocks: Vec<u32>,
    skirt_values: Vec<f32>,
    skirt_block_px: usize,
    reference: Vec<f32>,
}

#[wasm_bindgen(js_class = SeedSource)]
impl JsSeedSource {
    /// The export's `fov_shape` (as width, height), `cell_ids`, CSR
    /// footprints (`footprint_starts`, `_pixels`, `_values`),
    /// `centroids_yx` and `radii_px`.
    #[wasm_bindgen(constructor)]
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        width: u32,
        height: u32,
        ids: Vec<u32>,
        starts: Vec<u32>,
        pixels: Vec<u32>,
        values: Vec<f32>,
        centers: Vec<f32>,
        radii: Vec<f32>,
    ) -> Result<JsSeedSource, JsError> {
        init_panic_hook();
        let s = JsSeedSource {
            width: width as usize,
            height: height as usize,
            ids,
            starts,
            pixels,
            values,
            centers,
            radii,
            skirt_starts: Vec::new(),
            skirt_blocks: Vec::new(),
            skirt_values: Vec::new(),
            skirt_block_px: 0,
            reference: Vec::new(),
        };
        s.arrays().validate().map_err(|e| js_err("SeedSource", e))?;
        Ok(s)
    }

    /// The export's skirts (`footprint_skirt_starts`, `_blocks`, `_values`,
    /// `_block_px`).
    #[wasm_bindgen(js_name = setSkirts)]
    pub fn set_skirts(
        &mut self,
        starts: Vec<u32>,
        blocks: Vec<u32>,
        values: Vec<f32>,
        block_px: u32,
    ) -> Result<(), JsError> {
        let old = (
            std::mem::replace(&mut self.skirt_starts, starts),
            std::mem::replace(&mut self.skirt_blocks, blocks),
            std::mem::replace(&mut self.skirt_values, values),
            std::mem::replace(&mut self.skirt_block_px, block_px as usize),
        );
        if let Err(e) = self.arrays().validate() {
            (
                self.skirt_starts,
                self.skirt_blocks,
                self.skirt_values,
                self.skirt_block_px,
            ) = old;
            return Err(js_err("SeedSource.setSkirts", e));
        }
        Ok(())
    }

    /// The image the new session is registered onto (the export's
    /// `fov_mean`, `height x width`; NaN where it had no data).
    #[wasm_bindgen(js_name = setReference)]
    pub fn set_reference(&mut self, image: Vec<f32>) -> Result<(), JsError> {
        if image.len() != self.width * self.height {
            return Err(JsError::new("SeedSource.setReference: image size"));
        }
        self.reference = image;
        Ok(())
    }

    /// Cells in the source.
    #[wasm_bindgen(getter, js_name = cellCount)]
    pub fn cell_count(&self) -> u32 {
        self.ids.len() as u32
    }
}

impl JsSeedSource {
    fn arrays(&self) -> ExportFootprints<'_> {
        ExportFootprints {
            width: self.width,
            height: self.height,
            ids: &self.ids,
            starts: &self.starts,
            pixels: &self.pixels,
            values: &self.values,
            centers: &self.centers,
            radii: &self.radii,
            skirt_starts: &self.skirt_starts,
            skirt_blocks: &self.skirt_blocks,
            skirt_values: &self.skirt_values,
            skirt_block_px: self.skirt_block_px,
        }
    }
}

/// Values before the kept ids in `SlowLoop.seedFrom`'s answer.
const SEED_REPORT_HEAD: usize = 12;

#[wasm_bindgen(js_class = SlowLoop)]
impl JsSlowLoop {
    /// `fov` and `noise` (per-pixel σ of the preprocessed frames) come from
    /// the preprocessor, which must have been built from the same `params`
    /// (the slow loop's flattening copies its). The loop always has
    /// look-back, at the params' rate (0 reads none), so
    /// `observe` needs the stream index of every frame (its held-out
    /// decision is recorded).
    #[wasm_bindgen(constructor)]
    pub fn new(
        width: u32,
        height: u32,
        fov: &[u8],
        noise: &[f32],
        params: &ResolvedParams,
    ) -> Result<JsSlowLoop, JsError> {
        let (inner, empty) = build("SlowLoop", width, height, fov, noise, params)?;
        let e = params.engine();
        let mut out = JsSlowLoop::wrap(inner, Arc::new(empty), e.visit, e.session_align.clone());
        out.lookback = Some(LookBack::new(e.lookback.clone()));
        Ok(out)
    }

    /// Hand out the next tile visit for a `VisitWorker` (bytes), or
    /// `undefined` when no tile is due or every due one conflicts with a
    /// visit out. The slow loop never waits for it.
    #[wasm_bindgen(js_name = takeJob)]
    pub fn take_job(&mut self) -> Option<Vec<u8>> {
        self.inner.take_job_bytes()
    }

    /// Apply a `VisitWorker` result (bytes from `run`).
    #[wasm_bindgen(js_name = applyJob)]
    pub fn apply_job(&mut self, bytes: &[u8]) -> Result<(), JsError> {
        let r = VisitResult::from_bytes(bytes).map_err(|e| js_err("applyJob", e))?;
        self.inner.apply_job(r).map_err(|e| js_err("applyJob", e))
    }

    /// With visit workers, instead of `step`: trimming decisions, and a new
    /// library when edits are due to be published.
    pub fn housekeep(&mut self) -> Result<Option<JsTraceLibrary>, JsError> {
        let out = self.inner.housekeep().map_err(|e| js_err("housekeep", e))?;
        Ok(out.map(|lib| self.keep(lib)))
    }

    /// Cap ordinary Discover visits at `rate` per observed frame (0: off,
    /// the default), with no schedule (see `discover/visitrate.rs`).
    #[wasm_bindgen(js_name = setVisitRate)]
    pub fn set_visit_rate(&mut self, rate: f64) {
        self.inner.set_visit_rate(rate);
    }

    /// Run the Discover visit cap from the params' schedule
    /// (`discover.visit`: fixed or Auto, and its target). Without this call
    /// there is no schedule. `cap_at_target`: the cap is the target in force
    /// (cap ratio 1, as `qc_eval` runs it), for a driver that delivers every
    /// visit the credit allows (the app's frame-indexed schedule of a
    /// recording); otherwise the schedule's own ratio (4/3, a live stream).
    #[wasm_bindgen(js_name = setVisitSchedule)]
    pub fn set_visit_schedule(&mut self, cap_at_target: bool) {
        let s = if cap_at_target {
            VisitSchedule {
                cap_ratio: 1.0,
                ..self.visit
            }
        } else {
            self.visit
        };
        self.inner.set_visit_schedule(s);
    }

    /// The schedule in force (empty: none): `[auto, target, steps,
    /// fullYield, slowHalfLife, fastHalfLife, warmupVisitsPerTile,
    /// capRatio, floor, areaFactor]`. `target` is the
    /// params' target times `areaFactor` (the tiled native area over a
    /// 600 x 600 field).
    #[wasm_bindgen(js_name = visitSchedule)]
    pub fn visit_schedule(&self) -> Vec<f64> {
        match self.inner.visit_schedule() {
            None => Vec::new(),
            Some(s) => vec![
                f64::from(u8::from(s.auto)),
                s.target,
                f64::from(s.steps),
                s.full_yield,
                s.slow_half_life,
                s.fast_half_life,
                s.warmup_visits_per_tile,
                s.cap_ratio,
                s.floor(),
                self.inner.visit_area_factor(),
            ],
        }
    }

    /// The visit cap's counters: `[rate, credit, frames, visits,
    /// cappedFrames, dueTiles, earned, target, auto, rung,
    /// yieldSlow, yieldFast, fedVisits, fedNew, rungChanges]`.
    #[wasm_bindgen(js_name = visitRateStats)]
    pub fn visit_rate_stats(&self) -> Vec<f64> {
        let v = self.inner.visit_rate_stats();
        vec![
            v.rate,
            v.credit,
            v.frames as f64,
            v.visits as f64,
            v.capped_frames as f64,
            v.due_tiles as f64,
            v.earned,
            v.target,
            f64::from(u8::from(v.auto)),
            f64::from(v.rung),
            v.yield_slow,
            v.yield_fast,
            v.fed_visits as f64,
            v.fed_new as f64,
            v.rung_changes as f64,
        ]
    }

    /// Work spent so far (about multiply-adds), visits included.
    #[wasm_bindgen(getter)]
    pub fn work(&self) -> f64 {
        self.inner.work() as f64
    }

    /// Replace the noise map (the preprocessor's estimate keeps improving).
    #[wasm_bindgen(js_name = setNoise)]
    pub fn set_noise(&mut self, noise: &[f32]) -> Result<(), JsError> {
        self.inner
            .set_noise(noise.to_vec())
            .map_err(|e| js_err("setNoise", e))
    }

    /// Replace the FOV mask with keep region `keep` (`width * height`, 1 =
    /// kept) of version `version` (`KeepRegion.version`), between visits
    /// (`SlowLoop::set_keep`): footprints are cropped to it, and a cell whose
    /// centre left it is removed and counted (`cellsDroppedByCrop`). Every
    /// published library this loop holds for `observe` is replaced by its
    /// copy cropped to `keep` (`TraceLibrary.cropped`; the empty version 0
    /// stays), so frames the fast loop and look-back solve with their cropped
    /// copy find it by version.
    #[wasm_bindgen(js_name = setKeep)]
    pub fn set_keep(&mut self, keep: &[u8], version: u32) -> Result<(), JsError> {
        self.inner
            .set_keep(keep)
            .map_err(|e| js_err("setKeep", e))?;
        let held = self.held_version;
        // Version 0 (the empty start library) stays: the fast loop sends
        // frames under it before it holds a library to crop.
        for lib in self.libs.iter_mut() {
            if lib.version() == 0 || lib.fov_within(keep) {
                continue;
            }
            let was = lib.version();
            let c = lib
                .cropped_for_keep(keep, version)
                .map_err(|e| js_err("setKeep", e))?;
            *lib = Arc::new(c);
            if held == Some(was) {
                self.held_version = Some(lib.version());
            }
        }
        Ok(())
    }

    /// Cells removed because their centre left the keep region (`setKeep`).
    #[wasm_bindgen(getter, js_name = cellsDroppedByCrop)]
    pub fn cells_dropped_by_crop(&self) -> f64 {
        self.inner.cells_dropped_by_crop() as f64
    }

    /// Restrict the structural edits from now on: `all` (Discover, the
    /// default), `refine` (the Final settle, and runs that keep their cell
    /// set: footprints keep converging, the cell set is frozen), `refine-prune` or
    /// `refine-merge` (see `EditScope`; not used by the app). Visits handed
    /// out from now on carry the scope.
    #[wasm_bindgen(js_name = setEditScope)]
    pub fn set_edit_scope(&mut self, scope: &str) -> Result<(), JsError> {
        let s = EditScope::from_name(scope)
            .ok_or_else(|| js_err("setEditScope", format!("unknown scope {scope:?}")))?;
        self.inner.set_edit_scope(s);
        Ok(())
    }

    /// Feed one preprocessed frame and its traces (library slot order) from
    /// the library with `version`, with the background coefficients the same
    /// solve gave (`TraceEngine.lastBackground`, one frame's worth: the
    /// per-cell ring levels under the ring model). Without `background` the
    /// ledger and footprint statistics carry the local background, so pass
    /// it. Returns `false`, observing nothing, when that version is no
    /// longer held.
    pub fn observe(
        &mut self,
        frame: &[f32],
        version: f64,
        traces: &[f32],
        background: Option<Vec<f32>>,
        stream: Option<f64>,
    ) -> Result<bool, JsError> {
        if !self.stream_ok(stream) {
            // Without it the frame's held-out decision is not recorded and a
            // look-back re-read could fit on a test frame.
            return Err(js_err("observe", "look-back is on: pass the stream index"));
        }
        let mut lap = crate::timing::Lap::start();
        let Some(lib) = self.lib(version) else {
            return Ok(false);
        };
        let slow_index = self.inner.frames();
        self.fill_traces(&lib, traces, background, "observe")?;
        self.inner
            .observe(frame, &lib, &self.traces)
            .map_err(|e| js_err("observe", e))?;
        if let Some(s) = stream {
            self.held.note(s as u64, slow_index, &self.inner);
        }
        lap.lap(&mut self.observe_rust_ms);
        Ok(true)
    }

    /// Measurement (feature `timing`; all zero without it): the stage
    /// timers, `[observe_calls, observe stages (render, whiten, scale,
    /// ncorr, ledger, fpstats, clusters, reservoir, probes).., visit_calls,
    /// visit phases (keep, load, solve, split, refine, merge, add)..,
    /// visit edits (7 per phase: adds, merges, refines, splits, deletes,
    /// absorbs, proposals).., observe_rust_ms, timing_on]`, ms summed.
    #[wasm_bindgen(js_name = stageTiming)]
    pub fn stage_timing(&self) -> Vec<f64> {
        let mut v = self.inner.stage.to_vec();
        v.push(self.observe_rust_ms);
        v.push(f64::from(u8::from(crate::timing::ON)));
        v
    }

    // ---- look-back (concurrent Refine inside Discover) -------------------
    //
    // The scheduler (`discover/lookback.rs`) lives here, beside the slow
    // loop; a driver re-reads the frames it asks for (`lookbackTake`),
    // preprocesses them as the live pipeline did, solves them with a trace
    // engine on a published library and hands them back with
    // `observeLookback`. Feed Discover's frames with `observe(.., stream)`
    // so re-read frames keep their held-out decision.

    /// Discover has seen stream frames `0..seen`, `frames` of them new
    /// since the last call: note births in the newest published library and
    /// add `rate * frames` of look-back budget.
    #[wasm_bindgen(js_name = lookbackNote)]
    pub fn lookback_note(&mut self, seen: f64, frames: f64) {
        let lib = self.libs.last().expect("version 0").clone();
        if let Some(lb) = self.lookback.as_mut() {
            lb.note_frame(&lib, seen.max(0.0) as usize);
            let rate = lb.config().rate;
            lb.add_credit(rate * frames.max(0.0));
        }
    }

    /// Look back from stream frame `frame` on only (it only rises): the
    /// first frame of the current session of a multi-session recording
    /// (the app's Joint run). Frames before it are never handed out again.
    #[wasm_bindgen(js_name = setLookbackFloor)]
    pub fn set_lookback_floor(&mut self, frame: f64) {
        let f = frame.max(0.0) as usize;
        if let Some(lb) = self.lookback.as_mut() {
            lb.set_floor(f);
        }
    }

    /// Take up to `max` look-back frames to supply, flattened as
    /// `[frame, block, n, id_1..id_n, frame, block, n, ...]` (stream frame
    /// index; block sequence number: start a fresh copy of the live
    /// preprocessor state when it changes; the cell ids that take it). The
    /// budget is spent at hand-out. Empty when the budget is spent or no
    /// cell needs anything.
    #[wasm_bindgen(js_name = lookbackTake)]
    pub fn lookback_take(&mut self, max: u32) -> Vec<f64> {
        let mut out = Vec::new();
        let lib = self.libs.last().expect("version 0").clone();
        let Some(lb) = self.lookback.as_mut() else {
            return out;
        };
        for _ in 0..max {
            match lb.next(&self.inner, &lib) {
                LookbackNext::Frame(r) => {
                    out.push(r.frame as f64);
                    out.push(r.block as f64);
                    out.push(r.ids.len() as f64);
                    out.extend(r.ids.iter().map(|&i| i as f64));
                    lb.frame_done(LookbackOutcome::Observed);
                }
                LookbackNext::NoCredit | LookbackNext::Idle => break,
            }
        }
        out
    }

    /// Feed a look-back frame (`lookbackTake`): the preprocessed stream
    /// frame `stream`, its traces from library `version` (and background,
    /// as `observe`), for the cells `ids` only. Only the running footprint
    /// statistics and cluster stores take it; the slow loop's clocks do not
    /// move. `false` when the version is no longer held (dropped) or the
    /// frame is held out.
    #[wasm_bindgen(js_name = observeLookback)]
    #[allow(clippy::too_many_arguments)]
    pub fn observe_lookback(
        &mut self,
        frame: &[f32],
        version: f64,
        traces: &[f32],
        background: Option<Vec<f32>>,
        stream: f64,
        ids: &[f64],
    ) -> Result<bool, JsError> {
        let Some(lib) = self.lib(version) else {
            self.lb.dropped += 1;
            return Ok(false);
        };
        self.fill_traces(&lib, traces, background, "observeLookback")?;
        let held = self.held.held_out(stream.max(0.0) as u64, &self.inner);
        let only: Vec<u64> = ids.iter().map(|&i| i as u64).collect();
        let fit = self
            .inner
            .observe_lookback_flagged(frame, &lib, &self.traces, held, Some(&only))
            .map_err(|e| js_err("observeLookback", e))?;
        if fit {
            self.lb.pushed += 1;
        } else {
            self.lb.held_out += 1;
        }
        Ok(fit)
    }

    /// The Final settle's window engine (`settle.on_factors.engine`
    /// `window`): one factor window of past frames, `factors` its file
    /// bytes, solved with published library `version`: `traces` frame-major
    /// (`frames x cells`) and `background` the ring levels the same way
    /// (absent without a ring). Each frame keeps the held-out side
    /// Discover's `observe` gave its stream index (`window start + t`); the
    /// statistics and cluster stores take the fitting frames, the slow
    /// loop's clocks do not move (`SlowLoop::observe_window`). Returns the
    /// fitting frames taken; 0 when the version is no longer held.
    #[wasm_bindgen(js_name = observeWindow)]
    pub fn observe_window(
        &mut self,
        factors: &[u8],
        version: f64,
        traces: &[f32],
        background: Option<Vec<f32>>,
    ) -> Result<u32, JsError> {
        const F: &str = "observeWindow";
        let Some(lib) = self.lib(version) else {
            self.lb.dropped += 1;
            return Ok(0);
        };
        let wf = crate::compress::WindowFactors::from_bytes(factors)
            .ok_or_else(|| js_err(F, "not a factor file"))?;
        let (n, frames) = (lib.len(), wf.frames);
        if traces.len() != n * frames {
            return Err(js_err(
                F,
                format!("{} traces for {frames} frames of {n} cells", traces.len()),
            ));
        }
        let nb = lib.background_len();
        if let Some(bg) = &background {
            if bg.len() != nb * frames {
                return Err(js_err(
                    F,
                    format!("{} levels for {frames} frames of {nb}", bg.len()),
                ));
            }
        }
        let mut tr = crate::compress::moments::WindowTraces::new(n, frames);
        let mut ft = crate::trace::FrameTraces {
            library_version: lib.version(),
            ..crate::trace::FrameTraces::default()
        };
        let mut held = Vec::with_capacity(frames);
        for t in 0..frames {
            ft.traces.clear();
            ft.traces.extend_from_slice(&traces[t * n..(t + 1) * n]);
            ft.background.clear();
            if let Some(bg) = &background {
                ft.background.extend_from_slice(&bg[t * nb..(t + 1) * nb]);
            }
            tr.set(t, &ft).map_err(|e| js_err(F, e))?;
            held.push(self.held.held_out(wf.start + t as u64, &self.inner));
        }
        let step = self
            .inner
            .observe_window(&lib, &wf, &tr, &held)
            .map_err(|e| js_err(F, e))?;
        self.lb.pushed += step.fitting;
        self.lb.held_out += step.held_out;
        Ok(step.fitting as u32)
    }

    /// Split-half noise of every cell's footprint in the newest published
    /// library (`SlowLoop::footprint_noise` on its filtered support):
    /// `[id, noise, id, noise, ...]`, NaN where there is no estimate. The
    /// noise is relative to the footprint's size, so it compares with a
    /// relative footprint change (the settle's checkpoints and the Refine
    /// readout: the share of cells that moved more than their own noise).
    #[wasm_bindgen(js_name = footprintNoise)]
    pub fn footprint_noise(&self) -> Vec<f64> {
        let lib = self.libs.last().expect("version 0").clone();
        let mut out = Vec::with_capacity(2 * lib.len());
        for slot in 0..lib.len() {
            let id = lib.ids()[slot];
            let (pix, _) = lib.filtered(slot);
            out.push(id as f64);
            out.push(self.inner.footprint_noise(id, pix).unwrap_or(f64::NAN));
        }
        out
    }

    /// Split-half noise of one cell's footprint estimate on the given pixels
    /// (`SlowLoop::footprint_noise` on `support`), relative to the norm of the
    /// mean estimate on those pixels; NaN without an estimate. The "still
    /// moving" hint divides each region's change (core, edge) by the noise on
    /// that region.
    #[wasm_bindgen(js_name = footprintNoiseOn)]
    pub fn footprint_noise_on(&self, id: f64, support: &[u32]) -> f64 {
        self.inner
            .footprint_noise(id as u64, support)
            .unwrap_or(f64::NAN)
    }

    /// Mark every tile due for a visit (the drain: visits turn the
    /// look-back statistics into footprints without new frames).
    #[wasm_bindgen(js_name = markAllDue)]
    pub fn mark_all_due(&mut self) {
        self.inner.mark_all_due();
    }

    /// Start a sweep: every tile is made due and, until `sweepEnd` or the
    /// next `sweepStart`, `takeJob` hands each tile out once (a tile that a
    /// visit's edits make due again waits). See `SlowLoop::begin_sweep`.
    #[wasm_bindgen(js_name = sweepStart)]
    pub fn sweep_start(&mut self) {
        self.inner.begin_sweep();
    }

    /// End the sweep: `takeJob` hands out any due tile again.
    #[wasm_bindgen(js_name = sweepEnd)]
    pub fn sweep_end(&mut self) {
        self.inner.end_sweep();
    }

    /// Tiles the sweep has not reached (a visit handed out counts, and so
    /// does one passed over as idle); 0 without a sweep.
    #[wasm_bindgen(js_name = sweepLeft)]
    pub fn sweep_left(&self) -> u32 {
        self.inner.sweep_left() as u32
    }

    /// `?debug`: of the visit handed out last, `[tile, zone px, cells, support
    /// px, longest box side, statistics px, cells with per-pixel moments,
    /// cluster store bytes, visits out, tiles due and not out, those free of
    /// every visit out, px of the union box of the zones out]`
    /// (`SlowLoop::hand_out_diag`); empty with no visit out.
    #[wasm_bindgen(js_name = handOutDiag)]
    pub fn hand_out_diag(&self) -> Vec<f64> {
        self.inner.hand_out_diag()
    }

    /// `?debug`: every tile's zone now, `[y0, x0, h, w]` per tile.
    #[wasm_bindgen(js_name = tileZones)]
    pub fn tile_zones(&self) -> Vec<f64> {
        self.inner.tile_zones()
    }

    /// `[requested, pushed, heldOut, dropped, births, inNeed, recordBytes]`:
    /// look-back frames handed out, observed, held out, dropped (library
    /// version gone), births noted, cells still in need, held-out record
    /// size.
    #[wasm_bindgen(js_name = lookbackStats)]
    pub fn lookback_stats(&self) -> Vec<f64> {
        let (req, births, need) = self
            .lookback
            .as_ref()
            .map_or((0, 0, 0), |l| (l.frames(), l.births(), l.in_need()));
        [
            req,
            self.lb.pushed,
            self.lb.held_out,
            self.lb.dropped,
            births,
            need as u64,
            self.held.bytes() as u64,
        ]
        .map(|v| v as f64)
        .to_vec()
    }

    /// Spend about `budget` work units on discovery; returns the new
    /// library when edits were published.
    pub fn step(&mut self, budget: f64) -> Result<Option<JsTraceLibrary>, JsError> {
        let out = self
            .inner
            .step(budget.max(0.0) as u64)
            .map_err(|e| js_err("step", e))?;
        Ok(out.map(|lib| self.keep(lib)))
    }

    /// The last published library (none before the first publish), without
    /// publishing: for a look-back worker that joins a run mid-way.
    #[wasm_bindgen(js_name = publishedLibrary)]
    pub fn published_library(&self) -> Option<JsTraceLibrary> {
        self.inner
            .library()
            .map(|l| JsTraceLibrary::from_arc(l.clone()))
    }

    /// Keep published library `version` for `observeWindow` however many
    /// libraries are published after it, until another version is held
    /// (0: hold none). The window engine of the Final settle holds the
    /// version a window request out is solved with. Returns false, holding
    /// none, when the version is no longer kept.
    #[wasm_bindgen(js_name = holdLibrary)]
    pub fn hold_library(&mut self, version: f64) -> bool {
        self.held_version = None;
        if version == 0.0 {
            return true;
        }
        let Some(lib) = self.lib(version) else {
            return false;
        };
        self.held_version = Some(lib.version());
        true
    }

    /// Publish any accepted edits now (end of the recording).
    pub fn finalize(&mut self) -> Result<JsTraceLibrary, JsError> {
        let lib = self.inner.finalize().map_err(|e| js_err("finalize", e))?;
        Ok(self.keep(lib))
    }

    /// Cells in the working set (published or not).
    #[wasm_bindgen(getter, js_name = cellCount)]
    pub fn cell_count(&self) -> u32 {
        self.inner.len() as u32
    }

    /// Frames observed so far.
    #[wasm_bindgen(getter)]
    pub fn frames(&self) -> f64 {
        self.inner.frames() as f64
    }

    #[wasm_bindgen(getter, js_name = reservoirBytes)]
    pub fn reservoir_bytes(&self) -> f64 {
        self.inner.reservoir_bytes() as f64
    }

    /// Frames the reservoir stores per tile (event plus random slots).
    #[wasm_bindgen(getter, js_name = framesPerTile)]
    pub fn frames_per_tile(&self) -> u32 {
        self.inner.reservoir_plan().frames_per_tile as u32
    }

    /// Why discovery is slower than it could be, when the reservoir's
    /// memory cap limits the frames per tile (large sensors).
    #[wasm_bindgen(getter, js_name = reservoirWarning)]
    pub fn reservoir_warning(&self) -> Option<String> {
        self.inner.reservoir_plan().warning()
    }

    /// Start from the cells of a past run (`source`): those listed in `keep`
    /// (empty: every cell), moved into this run's frame and added as they
    /// are, ids kept (new cells get ids above them). `moving` holds this
    /// run's first registered frames before the background floor (whole
    /// frames, the reference's domain; the app sends their mean): their mean is
    /// registered onto the source's reference (none, or no frames: no
    /// transform) with the session settings of this run's params. Call it
    /// before the first `observe`; the cells are published with the next
    /// commit. Returns `[method (0 shift, 1 rotation, 2 failed, 3 none),
    /// applied rotation°, dy, dx, fitted rotation°, dy, dx, ncc, chance ncc,
    /// cells offered, cells kept, cells dropped, kept id...]`.
    #[wasm_bindgen(js_name = seedFrom)]
    pub fn seed_from(
        &mut self,
        source: &JsSeedSource,
        keep: &[u32],
        moving: &[f32],
    ) -> Result<Vec<f64>, JsError> {
        let dims = self.inner.dims();
        let (h, w) = (dims.height, dims.width);
        let px = h * w;
        let src = source.arrays();
        let aligned = if source.reference.is_empty() || moving.is_empty() {
            None
        } else {
            if source.width != w || source.height != h {
                return Err(JsError::new(
                    "seedFrom: the source frame differs from this run's",
                ));
            }
            if !moving.len().is_multiple_of(px) {
                return Err(JsError::new("seedFrom: frame sizes"));
            }
            let mean = crate::motion::session::frames_mean(moving, px);
            Some(
                align(
                    &source.reference,
                    &mean,
                    h,
                    w,
                    self.inner.fov_mask(),
                    &self.session_align,
                )
                .map_err(|e| js_err("seedFrom", e))?,
            )
        };
        let mut at = Placement::identity(dims);
        if let Some(a) = aligned {
            at.transform = a.transform;
        }
        let keep_set: std::collections::HashSet<u32> = keep.iter().copied().collect();
        let offered = if keep.is_empty() {
            src.len()
        } else {
            src.ids.iter().filter(|i| keep_set.contains(i)).count()
        };
        let placed = place(
            &src,
            |id| keep.is_empty() || keep_set.contains(&id),
            &at,
            dims,
            self.inner.fov_mask(),
            self.inner.moat_block_px(),
        )
        .map_err(|e| js_err("seedFrom", e))?;
        let kept = self
            .inner
            .seed_placed(&placed.cells)
            .map_err(|e| js_err("seedFrom", e))?;
        let (method, t, f, ncc, chance) = match aligned {
            Some(a) => (
                f64::from(a.method.code()),
                a.transform,
                a.fitted,
                a.ncc,
                a.chance_ncc,
            ),
            None => (
                3.0,
                crate::motion::SessionTransform::IDENTITY,
                crate::motion::SessionTransform::IDENTITY,
                f32::NAN,
                f32::NAN,
            ),
        };
        debug_assert!(AlignMethod::Failed.code() == 2);
        let mut out = Vec::with_capacity(SEED_REPORT_HEAD + kept.len());
        out.push(method);
        out.extend(
            [
                t.rotation_deg,
                t.dy,
                t.dx,
                f.rotation_deg,
                f.dy,
                f.dx,
                ncc,
                chance,
            ]
            .map(f64::from),
        );
        out.extend([offered, kept.len(), placed.dropped.len()].map(|v| v as f64));
        out.extend(kept.iter().map(|&id| id as f64));
        debug_assert_eq!(out.len(), SEED_REPORT_HEAD + kept.len());
        Ok(out)
    }

    /// Publish the cells again at the next commit, edited or not (an Apply
    /// run, before `finalize`: its library is rebuilt against the newest
    /// noise map).
    pub fn touch(&mut self) {
        self.inner.republish();
    }

    /// Counters: visits, proposals, adds, rejects, merges, merge tests,
    /// refines, commits, deletes, splits, absorbs, then the add
    /// classification: new adds, re-adds, churned adds, churned re-adds,
    /// established removals (all cumulative; see `ChurnCounts`).
    pub fn stats(&self) -> Vec<f64> {
        let s = self.inner.stats();
        let c = self.inner.churn_counts();
        [
            s.visits,
            s.proposals,
            s.adds,
            s.rejects,
            s.merges,
            s.merge_tests,
            s.refines,
            s.commits,
            s.deletes,
            s.splits,
            s.absorbs,
            c.adds_new,
            c.adds_readd,
            c.churned,
            c.churned_readd,
            c.established_removals,
        ]
        .map(|v| v as f64)
        .to_vec()
    }

    /// Evidence status of every working-set cell: `(id, established 0/1,
    /// transients since birth)` triples.
    #[wasm_bindgen(js_name = cellStatus)]
    pub fn cell_status(&self) -> Vec<f64> {
        self.inner
            .cell_infos()
            .iter()
            .flat_map(|c| {
                [
                    c.id as f64,
                    if c.status == super::CellStatus::Established {
                        1.0
                    } else {
                        0.0
                    },
                    c.transients as f64,
                ]
            })
            .collect()
    }
}

/// The slow loop and the empty version-0 library, from the params.
fn build(
    func: &str,
    width: u32,
    height: u32,
    fov: &[u8],
    noise: &[f32],
    params: &ResolvedParams,
) -> Result<(SlowLoop, Library), JsError> {
    init_panic_hook();
    let dims = Dims::new(width as usize, height as usize).map_err(|e| js_err(func, e))?;
    let mask = FovMask::from_mask(dims, fov).map_err(|e| js_err(func, e))?;
    let e = params.engine();
    let cfg = e.slow_loop.clone();
    let mut flat = GlowFlattener::new(&mask, &e.preprocess.flatten).map_err(|e| js_err(func, e))?;
    let empty = LibraryBuilder::new(dims)
        .fov(fov.to_vec())
        .noise(noise.to_vec())
        .background(cfg.background.clone())
        .version(0)
        .build(&mut flat)
        .map_err(|e| js_err(func, e))?;
    let inner = SlowLoop::new(dims, fov.to_vec(), noise.to_vec(), flat, cfg)
        .map_err(|e| js_err(func, e))?;
    Ok((inner, empty))
}

/// Runs tile visits handed out by a `SlowLoop` in another worker. Build it
/// with the same arguments as that loop and give it the same noise maps in
/// the same order.
#[wasm_bindgen(js_name = VisitWorker)]
pub struct JsVisitWorker {
    inner: VisitRunner,
}

#[wasm_bindgen(js_class = VisitWorker)]
impl JsVisitWorker {
    /// The arguments of the `SlowLoop` it serves, and the same `params`
    /// (a job from a loop with another fingerprint is refused).
    #[wasm_bindgen(constructor)]
    pub fn new(
        width: u32,
        height: u32,
        fov: &[u8],
        noise: &[f32],
        params: &ResolvedParams,
    ) -> Result<JsVisitWorker, JsError> {
        let (inner, _) = build("VisitWorker", width, height, fov, noise, params)?;
        Ok(JsVisitWorker {
            inner: VisitRunner::new(inner),
        })
    }

    #[wasm_bindgen(js_name = setNoise)]
    pub fn set_noise(&mut self, noise: &[f32]) -> Result<(), JsError> {
        self.inner
            .set_noise(noise.to_vec())
            .map_err(|e| js_err("setNoise", e))
    }

    /// The keep region the slow loop it serves took (`SlowLoop.setKeep`),
    /// before the next visit.
    #[wasm_bindgen(js_name = setKeep)]
    pub fn set_keep(&mut self, keep: &[u8]) -> Result<(), JsError> {
        self.inner.set_keep(keep).map_err(|e| js_err("setKeep", e))
    }

    /// Run one visit (`SlowLoop.takeJob` bytes); returns the result bytes
    /// for `SlowLoop.applyJob`.
    pub fn run(&mut self, job: &[u8]) -> Result<Vec<u8>, JsError> {
        let job = VisitJob::from_bytes(job).map_err(|e| js_err("run", e))?;
        let r = self.inner.run(job).map_err(|e| js_err("run", e))?;
        Ok(r.to_bytes())
    }

    /// Measurement (feature `timing`): this worker's visit phase timers, as
    /// `SlowLoop.stageTiming` lays them out (observe parts zero).
    #[wasm_bindgen(js_name = stageTiming)]
    pub fn stage_timing(&self) -> Vec<f64> {
        let mut v = self.inner.stage_timing().to_vec();
        v.push(0.0);
        v.push(f64::from(u8::from(crate::timing::ON)));
        v
    }
}

impl JsSlowLoop {
    fn wrap(
        inner: SlowLoop,
        start: Arc<Library>,
        visit: VisitSchedule,
        session_align: SessionAlignConfig,
    ) -> JsSlowLoop {
        JsSlowLoop {
            inner,
            libs: vec![start],
            held_version: None,
            traces: FrameTraces::default(),
            held: HeldOutRecord::default(),
            lookback: None,
            visit,
            lb: LbCounts::default(),
            observe_rust_ms: 0.0,
            session_align,
        }
    }

    /// `observe` may go ahead: with look-back on, only with the stream
    /// index (its held-out decision must be recorded).
    pub(crate) fn stream_ok(&self, stream: Option<f64>) -> bool {
        self.lookback.is_none() || stream.is_some()
    }

    /// A loop built from parts (tests: another config, a seeded library),
    /// with look-back when `lookback` is given.
    #[cfg(test)]
    pub(crate) fn from_parts(
        inner: SlowLoop,
        start: Arc<Library>,
        lookback: Option<super::LookbackConfig>,
    ) -> JsSlowLoop {
        let mut out = JsSlowLoop::wrap(
            inner,
            start,
            VisitSchedule::fixed(),
            SessionAlignConfig::default(),
        );
        out.lookback = lookback.map(LookBack::new);
        out
    }

    /// `self.traces` from a JS frame's traces and background.
    fn fill_traces(
        &mut self,
        lib: &Library,
        traces: &[f32],
        background: Option<Vec<f32>>,
        func: &str,
    ) -> Result<(), JsError> {
        self.traces.frame_index = self.inner.frames();
        self.traces.library_version = lib.version();
        self.traces.traces.clear();
        self.traces.traces.extend_from_slice(traces);
        self.traces.background.clear();
        if let Some(bg) = background {
            if bg.len() != lib.background_len() {
                return Err(js_err(
                    func,
                    format!(
                        "background has {} values, library {} expects {}",
                        bg.len(),
                        lib.version(),
                        lib.background_len()
                    ),
                ));
            }
            self.traces.background = bg;
        }
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn inner(&self) -> &SlowLoop {
        &self.inner
    }

    fn lib(&self, version: f64) -> Option<Arc<Library>> {
        self.libs
            .iter()
            .find(|l| l.version() as f64 == version)
            .cloned()
    }

    fn keep(&mut self, lib: Arc<Library>) -> JsTraceLibrary {
        keep_version(&mut self.libs, &lib, self.held_version);
        JsTraceLibrary::from_arc(lib)
    }
}

/// Add `lib` to `libs` (its first entry is version 0) unless its version is
/// there, then drop the oldest entries but the first and `held` until at
/// most `KEEP_VERSIONS` others are left besides `held`.
fn keep_version(libs: &mut Vec<Arc<Library>>, lib: &Arc<Library>, held: Option<u64>) {
    if libs.iter().any(|l| l.version() == lib.version()) {
        return;
    }
    libs.push(lib.clone());
    let held_in = held.is_some_and(|v| libs[1..].iter().any(|l| l.version() == v));
    while libs.len() > KEEP_VERSIONS + 1 + usize::from(held_in) {
        let Some(k) = (1..libs.len()).find(|&k| Some(libs[k].version()) != held) else {
            break;
        };
        libs.remove(k);
    }
}

/// The frame-indexed schedule's ledger ([`ApplyLedger`]) for the app's slow worker: what is out,
/// applied in hand-out order at a fixed later frame. The answers themselves stay with the caller,
/// keyed by the `seq` this returns. Kinds: 0 a visit, 1 a look-back request. An item crosses as
/// five numbers: `[seq, due, kind, key, id]`.
#[wasm_bindgen(js_name = ApplyLedger)]
pub struct JsApplyLedger {
    inner: ApplyLedger<()>,
}

fn out_kind(kind: u8) -> Result<OutKind, JsError> {
    match kind {
        0 => Ok(OutKind::Visit),
        1 => Ok(OutKind::Lookback),
        k => Err(js_err("ApplyLedger", format!("unknown kind {k}"))),
    }
}

fn pack_items(items: impl IntoIterator<Item = OutItem<()>>) -> Vec<f64> {
    let mut out = Vec::new();
    for it in items {
        let kind = match it.kind {
            OutKind::Visit => 0.0,
            OutKind::Lookback => 1.0,
        };
        out.extend([it.seq as f64, it.due, kind, it.key as f64, it.id as f64]);
    }
    out
}

#[wasm_bindgen(js_class = ApplyLedger)]
impl JsApplyLedger {
    /// `visitLag`, `lookbackLag`: frames of the caller's clock from a hand-out to its apply.
    #[wasm_bindgen(constructor)]
    pub fn new(visit_lag: f64, lookback_lag: f64) -> JsApplyLedger {
        JsApplyLedger {
            inner: ApplyLedger::new(visit_lag, lookback_lag),
        }
    }

    /// Things out or held.
    #[wasm_bindgen(getter)]
    pub fn size(&self) -> u32 {
        self.inner.len() as u32
    }

    /// Nothing more is waited for (`abort`).
    #[wasm_bindgen(getter)]
    pub fn aborted(&self) -> bool {
        self.inner.aborted()
    }

    /// Hand-out at the batch end whose last frame is `frame`; returns the item's `seq`.
    pub fn issue(&mut self, kind: u8, key: u32, frame: f64, id: u32) -> Result<f64, JsError> {
        Ok(self.inner.issue(out_kind(kind)?, key, frame, id) as f64)
    }

    /// Something is out on `kind`/`key` (and `id`) and not yet back.
    pub fn holds(&self, kind: u8, key: u32, id: Option<u32>) -> Result<bool, JsError> {
        Ok(self.inner.holds(out_kind(kind)?, key, id))
    }

    /// An answer came for `kind`/`key` (and `id`): the `seq` it answers, held until due; 0 when
    /// nothing of that is out here.
    pub fn arrive(&mut self, kind: u8, key: u32, id: Option<u32>) -> Result<f64, JsError> {
        Ok(self
            .inner
            .arrive(out_kind(kind)?, key, id, ())
            .map_or(0.0, |s| s as f64))
    }

    /// The earliest `due` of what is out or held (`Infinity`: nothing).
    #[wasm_bindgen(js_name = nextDue)]
    pub fn next_due(&self) -> f64 {
        self.inner.next_due()
    }

    /// Everything due by `frame` is back.
    pub fn ready(&self, frame: f64) -> bool {
        self.inner.ready(frame)
    }

    /// What is due by `frame`, in hand-out order, removed (all of it must be back).
    #[wasm_bindgen(js_name = takeDue)]
    pub fn take_due(&mut self, frame: f64) -> Result<Vec<f64>, JsError> {
        let due = self
            .inner
            .take_due(frame)
            .map_err(|e| js_err("takeDue", e))?;
        Ok(pack_items(due))
    }

    /// Remove every item of `kind`, back or not.
    #[wasm_bindgen(js_name = removeKind)]
    pub fn remove_kind(&mut self, kind: u8) -> Result<Vec<f64>, JsError> {
        Ok(pack_items(self.inner.remove_kind(out_kind(kind)?)))
    }

    /// Forget the first item on `kind`/`key` (and `id`), back or not (empty: none).
    pub fn cancel(&mut self, kind: u8, key: u32, id: Option<u32>) -> Result<Vec<f64>, JsError> {
        Ok(pack_items(self.inner.cancel(out_kind(kind)?, key, id)))
    }

    /// Stop waiting: `ready` is true from now on.
    pub fn abort(&mut self) {
        self.inner.abort();
    }
}

/// Discover's schedule ([`DiscoverSchedule`]) for the app's slow worker: the visit slots, the
/// ledger of what is out and the mode. The answers stay with the caller, keyed by the `seq` this
/// returns; ledger items cross as `[seq, due, kind, key, id]` (kind 0 a visit, 1 a look-back
/// request).
#[wasm_bindgen(js_name = DiscoverSchedule)]
pub struct JsDiscoverSchedule {
    inner: DiscoverSchedule,
}

#[wasm_bindgen(js_class = DiscoverSchedule)]
impl JsDiscoverSchedule {
    /// No slots yet; `frameIndexed`: a recording's schedule.
    #[wasm_bindgen(constructor)]
    pub fn new(frame_indexed: bool) -> JsDiscoverSchedule {
        JsDiscoverSchedule {
            inner: DiscoverSchedule::new(frame_indexed),
        }
    }

    /// The run's schedule: `true` for a recording's (set before `setSlots`).
    #[wasm_bindgen(js_name = setFrameIndexed)]
    pub fn set_frame_indexed(&mut self, frame_indexed: bool) {
        self.inner.set_frame_indexed(frame_indexed);
    }

    /// The slots of a run on `workers` visit workers (errors with a visit out).
    #[wasm_bindgen(js_name = setSlots)]
    pub fn set_slots(&mut self, workers: u32) -> Result<(), JsError> {
        self.inner
            .set_slots(workers)
            .map_err(|e| js_err("setSlots", e))
    }

    /// One slot per worker, whatever the schedule (a reset).
    #[wasm_bindgen(js_name = setWorkerSlots)]
    pub fn set_worker_slots(&mut self, workers: u32) {
        self.inner.set_worker_slots(workers);
    }

    /// Per slot, 1 when a visit is out.
    pub fn busy(&self) -> Vec<u8> {
        self.inner
            .slots()
            .busy()
            .iter()
            .map(|&b| u8::from(b))
            .collect()
    }

    /// Slots with a visit out.
    #[wasm_bindgen(js_name = busyCount)]
    pub fn busy_count(&self) -> u32 {
        self.inner.slots().busy_count() as u32
    }

    /// The first free slot at or after `from`, in slot order (undefined: none).
    #[wasm_bindgen(js_name = nextFree)]
    pub fn next_free(&self, from: u32) -> Option<u32> {
        self.inner.slots().next_free(from)
    }

    /// The last frame of the last batch, plus one (0: none yet).
    #[wasm_bindgen(getter, js_name = batchEnd)]
    pub fn batch_end(&self) -> f64 {
        self.inner.batch_end()
    }

    /// The batch end before the first gap of a frame-indexed run (undefined: no gap).
    #[wasm_bindgen(getter, js_name = lostAt)]
    pub fn lost_at(&self) -> Option<f64> {
        self.inner.lost_at()
    }

    /// Answers are held on the ledger until due (`live`: Discover runs its own scope).
    pub fn holding(&self, live: bool) -> bool {
        self.inner.holding(live)
    }

    /// A batch of `count` frames from `start` came in.
    pub fn batch(&mut self, start: f64, count: f64, live: bool) {
        self.inner.batch(start, count, live);
    }

    /// A visit goes out on the free slot `slot`: the worker it posts to.
    #[wasm_bindgen(js_name = visitSent)]
    pub fn visit_sent(&mut self, slot: u32, live: bool) -> Result<u32, JsError> {
        self.inner
            .visit_sent(slot, live)
            .map_err(|e| js_err("visitSent", e))
    }

    /// Worker `worker` answered a visit: `[slot, seq]`, `seq` 0 when it applies on arrival.
    #[wasm_bindgen(js_name = visitBack)]
    pub fn visit_back(&mut self, worker: u32) -> Vec<f64> {
        let b = self.inner.visit_back(worker);
        vec![b.slot as f64, b.held.map_or(0.0, |s| s as f64)]
    }

    /// The visit on `slot` was applied or dropped outside the ledger.
    pub fn release(&mut self, slot: u32) {
        self.inner.release(slot);
    }

    /// Look-back request `id` went out on worker `port` under the ledger; returns its `seq`.
    #[wasm_bindgen(js_name = lookbackSent)]
    pub fn lookback_sent(&mut self, port: u32, id: u32) -> f64 {
        self.inner.lookback_sent(port, id) as f64
    }

    /// Worker `port` answered look-back request `id`: the `seq` held (0: not on the ledger).
    #[wasm_bindgen(js_name = lookbackBack)]
    pub fn lookback_back(&mut self, port: u32, id: u32) -> f64 {
        self.inner.lookback_back(port, id).map_or(0.0, |s| s as f64)
    }

    /// Things out or held on the ledger.
    #[wasm_bindgen(getter)]
    pub fn size(&self) -> u32 {
        self.inner.ledger().len() as u32
    }

    /// Nothing more is waited for (`abort`).
    #[wasm_bindgen(getter)]
    pub fn aborted(&self) -> bool {
        self.inner.ledger().aborted()
    }

    /// Everything due by `frame` is back.
    pub fn ready(&self, frame: f64) -> bool {
        self.inner.ready(frame)
    }

    /// The earliest `due` on the ledger (`Infinity`: nothing).
    #[wasm_bindgen(js_name = nextDue)]
    pub fn next_due(&self) -> f64 {
        self.inner.ledger().next_due()
    }

    /// Apply what is due by `frame` in hand-out order: each visit through `host.applyVisit`, up to
    /// the first look-back request, returned as `[seq, due, kind, key, id]` for the host to apply
    /// before it calls again (empty: all of it is applied). The visits' slots are free again.
    /// The host must not call this schedule from `applyVisit`.
    #[wasm_bindgen(js_name = applyDue)]
    pub fn apply_due(&mut self, host: &JsBatchHost, frame: f64) -> Result<Vec<f64>, JsValue> {
        match self.inner.apply_due(&mut HostRef(host), frame) {
            Ok(it) => Ok(pack_items(it)),
            Err(DueError::NotBack(e)) => Err(js_err("applyDue", e).into()),
            Err(DueError::Host(e)) => Err(e),
        }
    }

    /// Hand out visits on the free slots in slot order through `host.postVisit`, while one is due
    /// (at most `limit`); returns how many went out. The host must not call this schedule from
    /// `postVisit`.
    #[wasm_bindgen(js_name = handOut)]
    pub fn hand_out(&mut self, host: &JsBatchHost, live: bool, limit: f64) -> Result<u32, JsValue> {
        let limit = if limit >= usize::MAX as f64 {
            usize::MAX
        } else {
            limit.max(0.0) as usize
        };
        Ok(self.inner.hand_out(&mut HostRef(host), live, limit)? as u32)
    }

    /// The look-back requests out stop being waited for.
    #[wasm_bindgen(js_name = dropLookbacks)]
    pub fn drop_lookbacks(&mut self) -> Vec<f64> {
        pack_items(self.inner.drop_lookbacks())
    }

    /// Stop waiting: `ready` is true from now on, until `reset`.
    pub fn abort(&mut self) {
        self.inner.abort();
    }

    /// The slow worker drops its run: an empty ledger, no batch, no gap.
    pub fn reset(&mut self) {
        self.inner.reset();
    }
}

#[wasm_bindgen]
extern "C" {
    /// The slow worker's side of a batch end ([`BatchHost`]): `applyVisit(slot, seq)` applies the
    /// answer it holds for that visit; `postVisit(slot, worker)` takes the next tile visit and posts
    /// it, returning `false` when none is due.
    #[wasm_bindgen(typescript_type = "BatchHost")]
    pub type JsBatchHost;

    #[wasm_bindgen(method, catch, js_name = applyVisit)]
    fn apply_visit(this: &JsBatchHost, slot: u32, seq: f64) -> Result<(), JsValue>;

    #[wasm_bindgen(method, catch, js_name = postVisit)]
    fn post_visit(this: &JsBatchHost, slot: u32, worker: u32) -> Result<bool, JsValue>;
}

#[wasm_bindgen(typescript_custom_section)]
const BATCH_HOST_TS: &str = r#"
/** The slow worker's side of a batch end (`DiscoverSchedule.applyDue`, `handOut`). */
export interface BatchHost {
  applyVisit(slot: number, seq: number): void;
  postVisit(slot: number, worker: number): boolean;
}
"#;

struct HostRef<'a>(&'a JsBatchHost);

impl BatchHost for HostRef<'_> {
    type Error = JsValue;
    fn apply_visit(&mut self, slot: u32, seq: u64) -> Result<(), JsValue> {
        self.0.apply_visit(slot, seq as f64)
    }
    fn post_visit(&mut self, slot: u32, worker: u32) -> Result<bool, JsValue> {
        self.0.post_visit(slot, worker)
    }
}

impl JobLoop for JsSlowLoop {
    fn take_job(&mut self) -> Option<Vec<u8>> {
        self.inner.take_job_bytes()
    }
    fn apply_job(&mut self, result: &[u8]) -> Result<(), TraceError> {
        self.inner.apply_job(VisitResult::from_bytes(result)?)
    }
    /// As `housekeep`: a library published here is kept for `observe` by its version.
    fn housekeep(&mut self) -> Result<Option<Arc<Library>>, TraceError> {
        let lib = self.inner.housekeep()?;
        if let Some(l) = &lib {
            keep_version(&mut self.libs, l, self.held_version);
        }
        Ok(lib)
    }
    fn visit_cap_on(&self) -> bool {
        self.inner.visit_rate_stats().rate > 0.0
    }
}

impl JobRunner for JsVisitWorker {
    fn run(&mut self, job: &[u8]) -> Result<Vec<u8>, TraceError> {
        JobRunner::run(&mut self.inner, job)
    }
}

/// The frame-indexed schedule's constants: `[PACE_BATCH, VISIT_APPLY_LAG_FRAMES,
/// LOOKBACK_APPLY_LAG_BATCHES, VISIT_SLOTS]`.
#[wasm_bindgen(js_name = scheduleConstants)]
pub fn schedule_constants() -> Vec<u32> {
    vec![
        PACE_BATCH,
        VISIT_APPLY_LAG_FRAMES,
        LOOKBACK_APPLY_LAG_BATCHES,
        VISIT_SLOTS,
    ]
}

#[cfg(test)]
mod determinism;

#[cfg(test)]
mod keep_tests {
    use super::*;
    use crate::trace::IdentityFilter;

    fn lib(v: u64) -> Arc<Library> {
        let dims = Dims::new(4, 4).unwrap();
        Arc::new(
            LibraryBuilder::new(dims)
                .version(v)
                .build(&mut IdentityFilter(dims))
                .unwrap(),
        )
    }

    fn versions(libs: &[Arc<Library>]) -> Vec<u64> {
        libs.iter().map(|l| l.version()).collect()
    }

    #[test]
    fn a_held_version_outlives_the_newest_ones() {
        let mut libs = vec![lib(0)];
        for v in 1..=3 {
            keep_version(&mut libs, &lib(v), None);
        }
        for v in 4..=20 {
            keep_version(&mut libs, &lib(v), Some(2));
        }
        let mut want = vec![0, 2];
        want.extend(20 - KEEP_VERSIONS as u64 + 1..=20);
        assert_eq!(versions(&libs), want);
        // Released: it goes as the oldest.
        keep_version(&mut libs, &lib(21), None);
        let mut want = vec![0];
        want.extend(21 - KEEP_VERSIONS as u64 + 1..=21);
        assert_eq!(versions(&libs), want);
    }

    #[test]
    fn a_held_version_already_gone_keeps_the_plain_count() {
        let mut libs = vec![lib(0)];
        for v in 1..=20 {
            keep_version(&mut libs, &lib(v), Some(99));
        }
        assert_eq!(libs.len(), KEEP_VERSIONS + 1);
        keep_version(&mut libs, &lib(20), Some(99));
        assert_eq!(libs.len(), KEEP_VERSIONS + 1);
    }
}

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

use super::seed::{align, place, AlignMethod, ExportFootprints, Placement};
use super::{
    EditScope, HeldOutRecord, LookBack, LookbackNext, LookbackOutcome, SettleSched, SlowLoop,
    VisitJob, VisitResult, VisitRunner, VisitSchedule, VISIT_HOLD_FLOOR_RATIO,
};
use crate::js_util::{init_panic_hook, js_err};
use crate::motion::SessionAlignConfig;
use crate::params::js::ResolvedParams;
use crate::preprocess::flatten::GlowFlattener;
use crate::preprocess::fov::FovMask;
use crate::preprocess::Dims;
use crate::trace::js::JsTraceLibrary;
use crate::trace::{FrameTraces, Library, LibraryBuilder};

/// Published versions kept for `observe` (frames in flight from the fast
/// worker may still carry traces of a recent older version).
const KEEP_VERSIONS: usize = 6;
/// Block numbers of the concurrent settle's chunks start below minus this
/// (`SlowLoop.settleTake`).
const SETTLE_BLOCK_BASE: f64 = 1_000_000.0;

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
    /// Look-back (concurrent Refine; on when the params' `lookback.enabled`).
    lookback: Option<LookBack>,
    /// The params' Discover visit schedule (`setVisitSchedule` installs it).
    visit: VisitSchedule,
    lb: LbCounts,
    /// The concurrent settle, frames only (off unless `enableSettle`): its
    /// frame picker, the chunks started, and its counters.
    settle: Option<SettleSched>,
    cs: CsCounts,
    /// Feature `timing`: ms inside the Rust side of `observe` (all of it,
    /// lookup and trace copy included), summed. Measurement only.
    observe_rust_ms: f64,
    /// The params' session registration settings (`seedFrom` registers the
    /// new session onto the seed's reference with them).
    session_align: SessionAlignConfig,
}

/// Counters of the concurrent settle's JS surface (`settleStats`).
#[derive(Clone, Copy, Debug, Default)]
struct CsCounts {
    chunks: u64,
    taken: u64,
    fit: u64,
    held_out: u64,
    dropped: u64,
}

/// Look-back counters of the JS surface (`lookbackStats`).
#[derive(Clone, Copy, Debug, Default)]
struct LbCounts {
    pushed: u64,
    held_out: u64,
    dropped: u64,
    /// The look-back floor (`setLookbackFloor`), for a settle enabled later.
    floor: usize,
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
    /// (the slow loop's flattening copies its). Look-back is on when the
    /// params turn it on; `observe` then needs the stream index of every
    /// frame (its held-out decision is recorded).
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
        out.lookback = e.lookback.clone().map(LookBack::new);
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
    /// there is no schedule.
    #[wasm_bindgen(js_name = setVisitSchedule)]
    pub fn set_visit_schedule(&mut self) {
        self.inner.set_visit_schedule(self.visit);
    }

    /// The schedule in force (empty: none): `[auto, target, steps,
    /// fullYield, slowHalfLife, fastHalfLife, warmupVisitsPerTile,
    /// capRatio, floor, holdFloorRatio]`.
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
                VISIT_HOLD_FLOOR_RATIO,
            ],
        }
    }

    /// The visit cap's counters: `[rate, credit, frames, visits,
    /// cappedFrames, dueTiles, earned, target, holdFloor, auto, rung,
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
            v.hold_floor,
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
    /// (the app's Joint run), for need-driven look-back and the concurrent
    /// settle alike. Frames before it are never handed out again.
    #[wasm_bindgen(js_name = setLookbackFloor)]
    pub fn set_lookback_floor(&mut self, frame: f64) {
        let f = frame.max(0.0) as usize;
        if let Some(lb) = self.lookback.as_mut() {
            lb.set_floor(f);
        }
        self.lb.floor = self.lb.floor.max(f);
        if let Some(s) = self.settle.as_mut() {
            s.set_floor(f);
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

    // ---- concurrent settle (settling while Discover runs) ---------------
    //
    // qc_eval's `--csettle S` with visit workers: while Discover runs, a
    // driver re-reads saved frames spread over everything seen so far
    // (`settleTake`), solves the ones on the fitting side with a published
    // library and hands them back (`observeSettle`); they update the
    // footprint statistics and cluster stores of every cell, and the
    // ordinary visits do all the refining. How many frames are due is the
    // driver's business.

    /// Turn the concurrent settle on: saved frames are
    /// re-read `chunk` in a row, the chunks spread evenly over the history
    /// (`SettleSched`). Needs look-back (on in the params), whose record
    /// holds every stream frame's held-out decision.
    #[wasm_bindgen(js_name = enableSettle)]
    pub fn enable_settle(&mut self, chunk: u32) -> Result<(), JsError> {
        if self.lookback.is_none() {
            return Err(js_err("enableSettle", "look-back is off in the params"));
        }
        if chunk == 0 {
            return Err(js_err("enableSettle", "chunk must be > 0"));
        }
        self.inner.enable_settle();
        // The share is unused here: the driver keeps the dose.
        let mut sched = SettleSched::new(0.0, chunk as usize);
        sched.set_floor(self.lb.floor);
        self.settle = Some(sched);
        Ok(())
    }

    /// Take up to `max` saved frames to re-read among stream frames
    /// `0..seen`, flattened as `[frame, block, held, frame, block, held,
    /// ...]`: the stream frame index; the chunk it belongs to (start a
    /// fresh copy of the live preprocessor state when it changes; values
    /// below -1,000,000, so never a look-back block's or the end settle's);
    /// and 1 when the frame is held out (preprocess it, so the chunk's
    /// preprocessor runs on, but do not solve it or hand it back). Empty
    /// while less than one chunk is saved, or with the settle off.
    #[wasm_bindgen(js_name = settleTake)]
    pub fn settle_take(&mut self, seen: f64, max: u32) -> Vec<f64> {
        let mut out = Vec::new();
        let Some(sched) = self.settle.as_mut() else {
            return out;
        };
        let seen = seen.max(0.0) as usize;
        for _ in 0..max {
            let Some((f, new)) = sched.next_frame(seen) else {
                break;
            };
            self.cs.chunks += u64::from(new);
            self.cs.taken += 1;
            out.push(f as f64);
            out.push(-(SETTLE_BLOCK_BASE + self.cs.chunks as f64));
            out.push(f64::from(u8::from(
                self.held.held_out(f as u64, &self.inner),
            )));
        }
        out
    }

    /// Feed a re-read frame of the concurrent settle (`settleTake`): the
    /// preprocessed stream frame `stream`, its traces from library
    /// `version` (and background, as `observe`). A fitting frame updates
    /// the footprint statistics and cluster stores of every cell; nothing
    /// else moves (no frame counter, reservoir, ledger or probes). A
    /// held-out frame is refused here whatever the driver did: it never
    /// reaches fitting. `false` when the frame is held out or the version
    /// is no longer held (dropped).
    #[wasm_bindgen(js_name = observeSettle)]
    pub fn observe_settle(
        &mut self,
        frame: &[f32],
        version: f64,
        traces: &[f32],
        background: Option<Vec<f32>>,
        stream: f64,
    ) -> Result<bool, JsError> {
        if self.settle.is_none() {
            return Err(js_err("observeSettle", "the concurrent settle is off"));
        }
        if self.held.held_out(stream.max(0.0) as u64, &self.inner) {
            self.cs.held_out += 1;
            return Ok(false);
        }
        let Some(lib) = self.lib(version) else {
            self.cs.dropped += 1;
            return Ok(false);
        };
        self.fill_traces(&lib, traces, background, "observeSettle")?;
        self.inner
            .observe_settle(frame, &lib, &self.traces, false)
            .map_err(|e| js_err("observeSettle", e))?;
        self.cs.fit += 1;
        Ok(true)
    }

    /// A held-out frame of `settleTake` was passed over by the driver
    /// (not solved, not handed back): count it.
    #[wasm_bindgen(js_name = settleSkipped)]
    pub fn settle_skipped(&mut self, frames: f64) {
        self.cs.held_out += frames.max(0.0) as u64;
    }

    /// `[taken, fit, heldOut, dropped]`: frames of the concurrent settle
    /// handed out, taken into the footprint statistics, held out (never
    /// fitted) and dropped (library version gone).
    #[wasm_bindgen(js_name = settleStats)]
    pub fn settle_stats(&self) -> Vec<f64> {
        [
            self.cs.taken,
            self.cs.fit,
            self.cs.held_out,
            self.cs.dropped,
        ]
        .map(|v| v as f64)
        .to_vec()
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
            settle: None,
            cs: CsCounts::default(),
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

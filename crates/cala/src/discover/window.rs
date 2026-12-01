//! The Final settle's statistics one factor window at a time
//! ([`SlowLoop::observe_window`]): the footprint statistics, the shared field
//! and the cluster stores take a whole window of frames from its factors
//! (`compress::moments`), without rebuilding a frame.
//!
//! It is the window form of feeding every frame of the window to
//! [`SlowLoop::observe_lookback_flagged`] with one library: the same
//! estimator, with the terms summed in another order, so the two agree to
//! rounding. Like that path it leaves the frame counter, the ledger, the
//! probes, the reservoir and the noise correlation alone.

use super::fpstats::SPLIT_BLOCK_FRAMES;
use super::{timing, SlowLoop};
use crate::compress::moments::{Disk, MomentPlan, WindowTraces};
use crate::compress::WindowFactors;
use crate::trace::{BackgroundModel, Library, TraceError};

/// What one [`SlowLoop::observe_window`] did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct WindowStep {
    /// Frames of the window taken (fitting) and passed over (held out).
    pub fitting: u64,
    pub held_out: u64,
    /// Cells whose statistics took the window in mean-field form, and in
    /// plain form (per-pixel moments, or a pixel without a sample in the
    /// window on the disk).
    pub mean_field: u32,
    pub plain: u32,
    /// Cluster stores that took the window, and that passed it over (a
    /// pixel without a sample in the window).
    pub clusters: u32,
    pub clusters_skipped: u32,
}

impl SlowLoop {
    /// Feed one factor window of *past* frames to the footprint statistics
    /// and the cluster stores, solved with one library: `tr` holds every
    /// frame's traces and ring levels under `lib` (the solve of the window
    /// by `compress::project` or on rebuilt frames), `held_out[t]` whether
    /// frame `t` of the window is held out (it is passed over, as
    /// [`SlowLoop::observe_lookback_flagged`] passes it over).
    ///
    /// The result equals, to rounding, `observe_lookback_flagged` of every
    /// frame of the window rebuilt from `wf` (pixels without a sample in the
    /// window missing) with the same traces. Nothing else of the slow loop
    /// changes: no frame counter, ledger, probes, reservoir or noise
    /// correlation.
    ///
    /// An error, with nothing changed, for a library or window of another
    /// frame size, a basis background, inputs of the wrong length, or a
    /// trace or level of a fitting frame that is not finite.
    pub fn observe_window(
        &mut self,
        lib: &Library,
        wf: &WindowFactors,
        tr: &WindowTraces,
        held_out: &[bool],
    ) -> Result<WindowStep, TraceError> {
        if lib.dims() != self.dims || wf.dims != self.dims {
            return Err(TraceError::Incompatible(
                "library or factors of another frame size".into(),
            ));
        }
        if matches!(lib.background_model(), BackgroundModel::Basis(_)) {
            return Err(TraceError::InvalidConfig(
                "window statistics: a basis background is not supported".into(),
            ));
        }
        let frames = wf.frames;
        crate::trace::check_len("held-out flags", frames, held_out.len())?;
        crate::trace::check_len("traces (cells)", lib.len(), tr.cells())?;
        crate::trace::check_len("traces (frames)", frames, tr.frames())?;
        for j in 0..lib.len() {
            let (c, l) = (tr.trace(j), tr.level(j));
            if (0..frames).any(|t| !held_out[t] && !(c[t].is_finite() && l[t].is_finite())) {
                return Err(TraceError::InvalidConfig(format!(
                    "window statistics: a trace or level of cell {j} is not finite"
                )));
            }
        }
        let n_fit = held_out.iter().filter(|&&h| !h).count() as u64;
        let mut out = WindowStep {
            fitting: n_fit,
            held_out: frames as u64 - n_fit,
            ..WindowStep::default()
        };
        if n_fit == 0 {
            return Ok(out);
        }
        let mut lap = timing::Lap::start();
        // The forgetting clock, frame by frame as `update_fpstats` runs it. A
        // renormalisation scales the state and the weights of the window's
        // earlier frames alike (their sums are added after the window).
        let mut w = vec![0.0f32; frames];
        for t in 0..frames {
            if held_out[t] {
                continue;
            }
            self.stats_w /= self.stats_gamma;
            if self.stats_w > 1024.0 {
                let f = 1.0 / self.stats_w;
                self.fpstats.values_mut().for_each(|s| s.scale(f));
                self.stats_p.iter_mut().for_each(|v| *v *= f64::from(f));
                self.clusters.iter_mut().for_each(|c| c.scale(f64::from(f)));
                w[..t].iter_mut().for_each(|v| *v *= f);
                self.stats_w = 1.0;
            }
            w[t] = self.stats_w;
        }
        let never = wf.never_valid();
        // Statistics of cells not in the library: the frame path drops them
        // at a fitting frame that finds more statistics than cells (its
        // first, and its second after creating the library's), and
        // excludes them from the field in between.
        let ids: std::collections::HashSet<u64> = lib.ids().iter().copied().collect();
        if self.fpstats.len() > lib.len() {
            self.fpstats.retain(|id, _| ids.contains(id));
        }
        let mut disks = Vec::with_capacity(lib.len());
        let mut k0 = Vec::with_capacity(lib.len());
        let mut plain = vec![false; lib.len()];
        for slot in 0..lib.len() {
            let st = self.prep_fpstats(lib, slot);
            let missing = st.pix.iter().any(|&q| never[q as usize]);
            plain[slot] = missing;
            disks.push(Disk {
                slot,
                pix: st.pix.clone(),
            });
            k0.push(st.k);
        }
        if n_fit >= 2 && self.fpstats.len() > lib.len() {
            self.fpstats.retain(|id, _| ids.contains(id));
        }
        for (slot, &id) in lib.ids().iter().enumerate() {
            let st = self.fpstats.get_mut(&id).expect("prepared");
            if plain[slot] {
                st.materialise(&self.stats_p);
            } else {
                st.rebase(&self.stats_p, self.stats_gen);
            }
        }
        // Cluster stores: prepared as at a frame; a store with a pixel
        // without a sample skips every frame of the window.
        let mut stores: Vec<(usize, Vec<usize>, usize)> = Vec::new();
        if self.joint_active() {
            let mut sorted = lib.ids().to_vec();
            sorted.sort_unstable();
            if sorted != self.cluster_ids {
                self.build_clusters(lib);
            }
            for ci in 0..self.clusters.len() {
                let Some(slots) = self.prep_cluster(ci, lib) else {
                    continue;
                };
                let st = &self.clusters[ci];
                if st.pix.is_empty() || st.pix.iter().any(|&q| never[q as usize]) {
                    self.replay_stats.skipped_frames += n_fit;
                    out.clusters_skipped += 1;
                    continue;
                }
                stores.push((ci, slots.clone(), disks.len()));
                for &s in &slots {
                    disks.push(Disk {
                        slot: s,
                        pix: st.pix.clone(),
                    });
                    k0.push(st.k);
                }
            }
        }
        let plan = MomentPlan::new(lib, wf, &disks, SPLIT_BLOCK_FRAMES)?;
        let sums = plan.window(lib, wf, tr, &w, &k0)?;
        let mut field = sums.field;
        for (v, &nv) in field.iter_mut().zip(&never) {
            if nv {
                *v = 0.0;
            }
        }
        let p0 = self.stats_p.clone();
        for (a, &v) in self.stats_p.iter_mut().zip(&field) {
            *a += v;
        }
        let gen = self.stats_gen + n_fit;
        let mut work = 0u64;
        for (slot, &id) in lib.ids().iter().enumerate() {
            let st = self.fpstats.get_mut(&id).expect("prepared");
            let cs = &sums.cells[slot];
            work += st.pix.len() as u64 * 3;
            match st.mean_field() {
                Some(mut mc) => {
                    mc.add_window(cs, &p0, &self.stats_p, gen);
                    out.mean_field += 1;
                }
                None => {
                    st.add_window_plain(&p0, cs, &field, &never);
                    out.plain += 1;
                }
            }
        }
        // Cells with statistics that are not in the library (one fitting
        // frame: the frame path's exclusion).
        for st in self.fpstats.values_mut() {
            if let Some(mut mc) = st.mean_field() {
                if mc.gen() != gen {
                    mc.exclude_window(&field, gen);
                }
            }
        }
        self.stats_gen = gen;
        lap.lap(&mut self.stage.observe[5]);
        for (ci, slots, base) in stores {
            let uis = self.clusters[ci].residual_weights().to_vec();
            let dots = if uis.is_empty() {
                Vec::new()
            } else {
                plan.frame_dots(lib, wf, tr, base, &uis)?
            };
            let st = &mut self.clusters[ci];
            let c: Vec<&[f32]> = slots.iter().map(|&s| tr.trace(s)).collect();
            let ring = matches!(lib.background_model(), BackgroundModel::Ring { .. });
            let lv: Option<Vec<&[f32]>> =
                ring.then(|| slots.iter().map(|&s| tr.level(s)).collect());
            let srx: Vec<f64> = st.pix.iter().map(|&q| field[q as usize]).collect();
            let cyx: Vec<&[f64]> = (0..slots.len())
                .map(|k| sums.cells[base + k].rcx.as_slice())
                .collect();
            st.push_window(&w, &c, lv.as_deref(), &srx, &cyx, &dots);
            work += (st.pix.len() * (3 * slots.len() + 3)) as u64;
            out.clusters += 1;
        }
        let bytes: usize = self.clusters.iter().map(|c| c.bytes()).sum();
        self.replay_stats.peak_bytes = self.replay_stats.peak_bytes.max(bytes as u64);
        lap.lap(&mut self.stage.observe[6]);
        work += self.dims.pixels() as u64;
        self.work += work;
        self.stats.work_stats += work;
        Ok(out)
    }
}

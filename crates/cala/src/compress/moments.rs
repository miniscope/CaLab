//! Window moments on factors: the sums the Final settle's footprint
//! statistics accumulate over a window of frames, computed from the window's
//! factors without rebuilding a frame.
//!
//! With the frame model of [`super::blend`],
//! `y_t(p) = Σ_b β_b(p) (μ_b(p) + W_b(p, :) · v_b(t))`, the library's model
//! image `m_t(p) = Σ_j ã_j(p) c_j(t)` (`ã_j` the cell's column as
//! [`Library::render`] draws it: `vc_j` on its support minus the moat's block
//! mean `low_j(B(p))` on every field-of-view pixel of a moat block) and the
//! residual `d_t = y_t − m_t`, every sum the statistics take is linear in
//! `y` and in the traces:
//!
//! ```text
//! Σ_t w_t d_t(p)       = Σ_b β_b(p) (μ_b(p) Σw + W_b(p,:) · V_bᵀw) − Σ_j ã_j(p) Σ_t w c_j
//! Σ_t w_t c_i d_t(p)   = Σ_b β_b(p) (μ_b(p) Σwc_i + W_b(p,:) · V_bᵀ(w∘c_i)) − Σ_j ã_j(p) G_ij
//! G_ij                 = Σ_t w_t c_i(t) c_j(t)
//! ```
//!
//! and the same with the split-half weights `w^A` (`w` on the frames of the
//! cell's block A, 0 elsewhere). The moat part of `ã_j` is constant over a
//! block's field-of-view pixels, so its terms are summed once per block, not
//! per pixel. The cost of a window is a few products per tile and frame, a
//! trace Gram of each cell with the cells that draw on its disk, and `rank`
//! multiply-adds per disk pixel.
//!
//! [`MomentPlan`] holds the geometry of one library and one set of disks
//! (which tiles, support pixels and moat blocks touch each disk); it serves
//! every window of the same tiling while the library does not change.
//! [`MomentPlan::window`] returns a [`WindowSums`]: the field `Σ w d` over
//! the frame and, per disk, the residual sums and the trace scalars, the
//! terms of the statistics' mean-field form (`discover::fpstats::MeanField`).
//! [`CellSums::plain`] combines them into the plain sums of statistics that
//! start empty at the window.
//!
//! The same call gives a cluster store's `Σ w c_k d` (a disk per member,
//! all on the cluster's pixels, each with the member's trace) and its
//! `Σ w d` (the field on those pixels).
//!
//! Missing samples: a factor window has none (a missing pixel reads its
//! window mean; [`super::TileFactors::valid`] says how often), so the
//! statistics' per-pixel-moment path for missing samples has no counterpart.

// Index loops over cells, tiles and frames read more clearly than zipped iterators here.
#![allow(clippy::needless_range_loop)]

use super::project::{bbox, overlaps};
use super::WindowFactors;
use crate::preprocess::Dims;
use crate::trace::{BackgroundModel, FrameTraces, Library, TraceError};

/// Traces and ring levels of every cell over the frames of one window,
/// cell-major.
#[derive(Debug, Clone)]
pub struct WindowTraces {
    cells: usize,
    frames: usize,
    c: Vec<f32>,
    level: Vec<f32>,
}

impl WindowTraces {
    /// All zero: `cells` traces of `frames` frames.
    pub fn new(cells: usize, frames: usize) -> WindowTraces {
        WindowTraces {
            cells,
            frames,
            c: vec![0.0; cells * frames],
            level: vec![0.0; cells * frames],
        }
    }

    /// Frame `t`'s solve: its traces, and its ring levels when it has one per
    /// cell (otherwise the levels stay 0, as the statistics read them).
    pub fn set(&mut self, t: usize, ft: &FrameTraces) -> Result<(), TraceError> {
        crate::trace::check_len("traces", self.cells, ft.traces.len())?;
        if t >= self.frames {
            return Err(TraceError::InvalidConfig(format!(
                "frame {t} of a window of {}",
                self.frames
            )));
        }
        let ring = ft.background.len() == self.cells;
        for j in 0..self.cells {
            self.c[j * self.frames + t] = ft.traces[j];
            self.level[j * self.frames + t] = if ring { ft.background[j] } else { 0.0 };
        }
        Ok(())
    }

    pub fn cells(&self) -> usize {
        self.cells
    }

    pub fn frames(&self) -> usize {
        self.frames
    }

    /// Cell `j`'s trace over the window.
    pub fn trace(&self, j: usize) -> &[f32] {
        &self.c[j * self.frames..(j + 1) * self.frames]
    }

    /// Cell `j`'s ring level over the window (0 without a ring).
    pub fn level(&self, j: usize) -> &[f32] {
        &self.level[j * self.frames..(j + 1) * self.frames]
    }
}

/// A set of pixels whose sums are taken against one cell's trace: a cell's
/// statistics disk, or a cluster store's pixels for one member.
#[derive(Debug, Clone)]
pub struct Disk {
    /// Library slot of the trace.
    pub slot: usize,
    /// Global pixel indices, ascending.
    pub pix: Vec<u32>,
}

/// The sums of one disk over one window. `d = y − model`, `c` the disk's
/// trace, `l` its ring level, `w` the frame weights and `w^A` the same on
/// the frames of the disk's split-half block A (0 elsewhere).
#[derive(Debug, Clone, Default)]
pub struct CellSums {
    /// Per disk pixel: `Σ w c d`.
    pub rcx: Vec<f64>,
    /// Per disk pixel: `Σ w^A d` and `Σ w^A c d`.
    pub half_d: Vec<f64>,
    pub half_rcx: Vec<f64>,
    /// `[Σ w l, Σ w c l]`, and the same with `w^A`.
    pub l: [f64; 2],
    pub hl: [f64; 2],
    /// `[Σ w c, Σ w c²]`, and the same with `w^A`.
    pub s: [f64; 2],
    pub hs: [f64; 2],
    /// Trace moments of the frames with `w > 0` (the statistics' class
    /// moments, the same for both pixel classes: the trace is instrument and
    /// regressor): `[Σ w, Σ w², Σ w c, Σ w c², Σ w c, Σ w c²]`; `half_m` over
    /// block A.
    pub m: [f64; 6],
    pub half_m: [f64; 6],
    /// Frames with `w > 0`: how far the disk's push counter advances.
    pub pushes: u64,
}

impl CellSums {
    /// The plain sums `[rc, r, half rc, half r]` (`r = d − l + col c`) of
    /// statistics that start empty at this window: `rc = Σ w c r`, `r =
    /// Σ w r` and their split halves. `pix` and `col` are the disk's pixels
    /// and the cell's filtered column on them (moat included); `field` is
    /// [`WindowSums::field`].
    pub fn plain(&self, pix: &[u32], col: &[f32], field: &[f64]) -> [Vec<f64>; 4] {
        let n = pix.len();
        let mut out = [(); 4].map(|_| Vec::with_capacity(n));
        for (k, &p) in pix.iter().enumerate() {
            let cv = col.get(k).map_or(0.0, |&v| f64::from(v));
            out[0].push(self.rcx[k] - self.l[1] + cv * self.s[1]);
            out[1].push(field[p as usize] - self.l[0] + cv * self.s[0]);
            out[2].push(self.half_rcx[k] - self.hl[1] + cv * self.hs[1]);
            out[3].push(self.half_d[k] - self.hl[0] + cv * self.hs[0]);
        }
        out
    }
}

/// The sums of one window: the field over the frame and one [`CellSums`]
/// per disk of the plan, in the plan's order.
#[derive(Debug, Clone, Default)]
pub struct WindowSums {
    /// Per frame pixel: `Σ w d`.
    pub field: Vec<f64>,
    pub cells: Vec<CellSums>,
}

/// One disk's geometry under one library and tiling.
#[derive(Debug, Clone)]
struct DiskPlan {
    slot: usize,
    pix: Vec<u32>,
    /// Slots of the cells whose model column is non-zero somewhere on the
    /// disk (support or moat), ascending; the trace Gram is taken with these.
    nb: Vec<u32>,
    /// Per tile touching the disk: `(tile, range in tpix)`.
    tiles: Vec<(u32, u32, u32)>,
    /// `(disk index, tile-local pixel, blend weight)`.
    tpix: Vec<(u32, u32, f32)>,
    /// Support terms: `(disk index, index in nb, vc)`.
    sup: Vec<(u32, u32, f32)>,
    /// Moat blocks touching the disk: `(range in blk_terms, range in blk_pix)`.
    blocks: Vec<(u32, u32, u32, u32)>,
    /// `(index in nb, low)` of every cell with a moat on the block.
    blk_terms: Vec<(u32, f32)>,
    /// Disk indices of the block's field-of-view pixels.
    blk_pix: Vec<u32>,
}

/// The geometry of a set of disks under one library and one tiling (see the
/// module docs).
#[derive(Debug, Clone)]
pub struct MomentPlan {
    dims: Dims,
    library_version: u64,
    cells: usize,
    split_block: u64,
    /// Per tile: `(x0, y0, w, h)` and the blend weights.
    grid: Vec<(usize, usize, usize, usize)>,
    weights: Vec<Vec<f32>>,
    disks: Vec<DiskPlan>,
}

impl MomentPlan {
    /// The geometry of `disks` under `lib` on the tiling of `wf` (every
    /// window of the same frame size, tile and tiling shares it).
    /// `split_block`: frames per split-half block (frame `t` is in block A
    /// of a disk when `(k0 + fitting frames before t) / split_block` is
    /// even, `k0` the disk's push counter at the window's start).
    ///
    /// An error for a basis background (not drawn here), a library of
    /// another frame size, a disk pixel or slot out of range, or tiles that
    /// do not fit their layout.
    pub fn new(
        lib: &Library,
        wf: &WindowFactors,
        disks: &[Disk],
        split_block: u64,
    ) -> Result<MomentPlan, TraceError> {
        if matches!(lib.background_model(), BackgroundModel::Basis(_)) {
            return Err(TraceError::InvalidConfig(
                "window moments: a basis background is not supported".into(),
            ));
        }
        if lib.dims() != wf.dims {
            return Err(TraceError::InvalidConfig(format!(
                "library of {:?}, factors of {:?}",
                lib.dims(),
                wf.dims
            )));
        }
        if split_block == 0 {
            return Err(TraceError::InvalidConfig("split block of 0 frames".into()));
        }
        let layout = wf.layout();
        let fits = layout.grid().len() == wf.tiles.len()
            && layout
                .grid()
                .iter()
                .zip(&wf.tiles)
                .all(|(g, t)| *g == (t.x0, t.y0, t.w, t.h));
        if !fits {
            return Err(TraceError::InvalidConfig(
                "the tiles of the factors do not fit their layout".into(),
            ));
        }
        let (n, n_px, width) = (lib.len(), wf.dims.pixels(), wf.dims.width);
        let fov = lib.fov();
        let has_moat = lib.block_px() > 0;
        // Support entries per pixel and moat entries per block, as CSR.
        let (sup_start, sup_ent) = csr(
            n_px,
            (0..n).flat_map(|j| {
                let (p, v) = lib.core_col(j);
                p.iter()
                    .zip(v)
                    .map(move |(&q, &a)| (q as usize, (j as u32, a)))
            }),
        );
        let (low_start, low_ent) = if has_moat {
            csr(
                lib.grid_len(),
                (0..n).flat_map(|j| {
                    let (b, v) = lib.lowpass(j);
                    b.iter()
                        .zip(v)
                        .map(move |(&q, &a)| (q as usize, (j as u32, a)))
                }),
            )
        } else {
            (vec![0], Vec::new())
        };
        let mut plans = Vec::with_capacity(disks.len());
        let mut nb_of = vec![u32::MAX; n];
        for disk in disks {
            if disk.slot >= n {
                return Err(TraceError::InvalidConfig(format!(
                    "disk of slot {} in a library of {n}",
                    disk.slot
                )));
            }
            if disk.pix.iter().any(|&p| p as usize >= n_px)
                || disk.pix.windows(2).any(|w| w[0] >= w[1])
            {
                return Err(TraceError::InvalidConfig(
                    "disk pixels out of the frame or not ascending".into(),
                ));
            }
            // Blocks of the disk, each with its field-of-view pixels.
            let mut blk_of_pix: Vec<(u32, u32)> = Vec::new();
            if has_moat {
                for (k, &p) in disk.pix.iter().enumerate() {
                    if fov[p as usize] != 0 {
                        blk_of_pix.push((lib.block_of(p) as u32, k as u32));
                    }
                }
                blk_of_pix.sort_unstable();
            }
            // Neighbours: support cells on a disk pixel, moat cells on a block.
            let mut nb: Vec<u32> = Vec::new();
            for &p in &disk.pix {
                let p = p as usize;
                nb.extend(sup_ent[sup_start[p]..sup_start[p + 1]].iter().map(|e| e.0));
            }
            let mut i = 0;
            while i < blk_of_pix.len() {
                let b = blk_of_pix[i].0 as usize;
                nb.extend(low_ent[low_start[b]..low_start[b + 1]].iter().map(|e| e.0));
                while i < blk_of_pix.len() && blk_of_pix[i].0 as usize == b {
                    i += 1;
                }
            }
            nb.sort_unstable();
            nb.dedup();
            for (ix, &j) in nb.iter().enumerate() {
                nb_of[j as usize] = ix as u32;
            }
            let mut sup = Vec::new();
            for (k, &p) in disk.pix.iter().enumerate() {
                let p = p as usize;
                for &(j, a) in &sup_ent[sup_start[p]..sup_start[p + 1]] {
                    sup.push((k as u32, nb_of[j as usize], a));
                }
            }
            let (mut blocks, mut blk_terms, mut blk_pix) = (Vec::new(), Vec::new(), Vec::new());
            let mut i = 0;
            while i < blk_of_pix.len() {
                let b = blk_of_pix[i].0 as usize;
                let (t0, p0) = (blk_terms.len() as u32, blk_pix.len() as u32);
                for &(j, a) in &low_ent[low_start[b]..low_start[b + 1]] {
                    blk_terms.push((nb_of[j as usize], a));
                }
                while i < blk_of_pix.len() && blk_of_pix[i].0 as usize == b {
                    blk_pix.push(blk_of_pix[i].1);
                    i += 1;
                }
                if blk_terms.len() as u32 > t0 {
                    blocks.push((t0, blk_terms.len() as u32, p0, blk_pix.len() as u32));
                } else {
                    blk_pix.truncate(p0 as usize);
                }
            }
            for &j in &nb {
                nb_of[j as usize] = u32::MAX;
            }
            // Tiles over the disk, with each disk pixel's blend weight.
            let bb = bbox(&disk.pix, width);
            let (mut tiles, mut tpix) = (Vec::new(), Vec::new());
            for (ti, (g, wt)) in layout.grid().iter().zip(layout.weights()).enumerate() {
                if !overlaps(&bb, *g) {
                    continue;
                }
                let (x0, y0, tw, th) = *g;
                let start = tpix.len() as u32;
                for (k, &p) in disk.pix.iter().enumerate() {
                    let (y, x) = (p as usize / width, p as usize % width);
                    if x >= x0 && x < x0 + tw && y >= y0 && y < y0 + th {
                        let q = (y - y0) * tw + (x - x0);
                        if wt[q] != 0.0 {
                            tpix.push((k as u32, q as u32, wt[q]));
                        }
                    }
                }
                if tpix.len() as u32 > start {
                    tiles.push((ti as u32, start, tpix.len() as u32));
                }
            }
            plans.push(DiskPlan {
                slot: disk.slot,
                pix: disk.pix.clone(),
                nb,
                tiles,
                tpix,
                sup,
                blocks,
                blk_terms,
                blk_pix,
            });
        }
        Ok(MomentPlan {
            dims: wf.dims,
            library_version: lib.version(),
            cells: n,
            split_block,
            grid: layout.grid().to_vec(),
            weights: layout.weights().to_vec(),
            disks: plans,
        })
    }

    /// Number of disks.
    pub fn disks(&self) -> usize {
        self.disks.len()
    }

    /// Disk `i`'s pixels.
    pub fn pix(&self, i: usize) -> &[u32] {
        &self.disks[i].pix
    }

    /// Mean over the disks of the cells drawn on them (the trace Gram's width).
    pub fn neighbours_mean(&self) -> f64 {
        let s: usize = self.disks.iter().map(|d| d.nb.len()).sum();
        s as f64 / self.disks.len().max(1) as f64
    }

    /// The sums of one window: `wf` (of the plan's tiling), `lib` (the
    /// plan's library), `tr` its solve of every frame of the window, `w` the
    /// weight of each frame (0: not accumulated, as a held-out frame), `k0`
    /// each disk's push counter at the window's start (for the split halves).
    ///
    /// An error when an input does not fit the plan, or a weight, trace or
    /// level of a weighted frame is not finite.
    pub fn window(
        &self,
        lib: &Library,
        wf: &WindowFactors,
        tr: &WindowTraces,
        w: &[f32],
        k0: &[u64],
    ) -> Result<WindowSums, TraceError> {
        self.check(lib, wf, tr, w, k0)?;
        let (t_len, n_px, width) = (wf.frames, self.dims.pixels(), self.dims.width);
        let wd: Vec<f64> = w.iter().map(|&v| f64::from(v)).collect();
        // Prefix sums over the window's frames: `Σ w`, each cell's `Σ w c`,
        // each tile's `Σ w v` (row `t` holds the frames before `t`).
        let pw = prefix(t_len, 1, |t, o| o[0] = wd[t]);
        let pc: Vec<Vec<f64>> = (0..self.cells)
            .map(|j| {
                let c = tr.trace(j);
                prefix(t_len, 1, |t, o| o[0] = wd[t] * f64::from(c[t]))
            })
            .collect();
        let pv: Vec<Vec<f64>> = wf
            .tiles
            .iter()
            .map(|tf| {
                let r = tf.rank;
                prefix(t_len, r, |t, o| {
                    for (x, &v) in o.iter_mut().zip(&tf.temporal[t * r..(t + 1) * r]) {
                        *x = wd[t] * f64::from(v);
                    }
                })
            })
            .collect();
        let field = self.field(lib, wf, &pw, &pc, &pv, t_len, n_px, width);
        let mut cells = Vec::with_capacity(self.disks.len());
        let mut seg = Vec::new();
        for (dp, &k) in self.disks.iter().zip(k0) {
            cells.push(self.disk_sums(wf, tr, &wd, k, dp, &pw, &pc, &pv, &mut seg));
        }
        Ok(WindowSums { field, cells })
    }

    fn check(
        &self,
        lib: &Library,
        wf: &WindowFactors,
        tr: &WindowTraces,
        w: &[f32],
        k0: &[u64],
    ) -> Result<(), TraceError> {
        if lib.version() != self.library_version || lib.len() != self.cells {
            return Err(TraceError::Incompatible(format!(
                "plan of library {} ({} cells), library {} ({})",
                self.library_version,
                self.cells,
                lib.version(),
                lib.len()
            )));
        }
        let fits = wf.dims == self.dims
            && wf.tiles.len() == self.grid.len()
            && wf.tiles.iter().zip(&self.grid).all(|(t, g)| {
                (t.x0, t.y0, t.w, t.h) == *g && t.temporal.len() == wf.frames * t.rank
            });
        if !fits {
            return Err(TraceError::Incompatible(
                "factors of another frame size or tiling than the plan".into(),
            ));
        }
        crate::trace::check_len("traces (cells)", self.cells, tr.cells())?;
        crate::trace::check_len("traces (frames)", wf.frames, tr.frames())?;
        crate::trace::check_len("weights", wf.frames, w.len())?;
        crate::trace::check_len("push counters", self.disks.len(), k0.len())?;
        for (t, &wt) in w.iter().enumerate() {
            if wt == 0.0 {
                continue;
            }
            let bad = !wt.is_finite()
                || wt < 0.0
                || (0..self.cells)
                    .any(|j| !tr.trace(j)[t].is_finite() || !tr.level(j)[t].is_finite());
            if bad {
                return Err(TraceError::InvalidConfig(format!(
                    "frame {t}: a weight, trace or level that is not finite (or a negative weight)"
                )));
            }
        }
        Ok(())
    }

    /// `Σ w d` over the frame.
    #[allow(clippy::too_many_arguments)]
    fn field(
        &self,
        lib: &Library,
        wf: &WindowFactors,
        pw: &[f64],
        pc: &[Vec<f64>],
        pv: &[Vec<f64>],
        t_len: usize,
        n_px: usize,
        width: usize,
    ) -> Vec<f64> {
        let sw = pw[t_len];
        let mut out = vec![0.0f64; n_px];
        for ((tf, wt), pvt) in wf.tiles.iter().zip(&self.weights).zip(pv) {
            let r = tf.rank;
            let z = &pvt[t_len * r..(t_len + 1) * r];
            for y in 0..tf.h {
                let row = (tf.y0 + y) * width + tf.x0;
                for x in 0..tf.w {
                    let q = y * tf.w + x;
                    let b = f64::from(wt[q]);
                    if b == 0.0 {
                        continue;
                    }
                    out[row + x] +=
                        b * (f64::from(tf.mean[q]) * sw + dot(&tf.spatial[q * r..(q + 1) * r], z));
                }
            }
        }
        let s: Vec<f64> = pc.iter().map(|p| p[t_len]).collect();
        for (j, &sj) in s.iter().enumerate() {
            if sj == 0.0 {
                continue;
            }
            let (p, v) = lib.core_col(j);
            for (&q, &a) in p.iter().zip(v) {
                out[q as usize] -= f64::from(a) * sj;
            }
        }
        if lib.block_px() > 0 {
            let mut blk = vec![0.0f64; lib.grid_len()];
            let mut any = false;
            for (j, &sj) in s.iter().enumerate() {
                if sj == 0.0 {
                    continue;
                }
                let (b, v) = lib.lowpass(j);
                for (&q, &a) in b.iter().zip(v) {
                    blk[q as usize] += f64::from(a) * sj;
                    any = true;
                }
            }
            if any {
                let fov = lib.fov();
                for (p, o) in out.iter_mut().enumerate() {
                    if fov[p] != 0 {
                        *o += blk[lib.block_of(p as u32)];
                    }
                }
            }
        }
        out
    }

    /// Per frame of the window, weighted sums of the residual on disk
    /// `disk`: `out[t · rows + j] = Σ_k wts[j · n + k] d_t(pix_k)` (`n` the
    /// disk's pixels, `rows = wts.len() / n`), for every frame of `wf`
    /// whatever its weight; `tr` gives the model's traces. A cluster store
    /// keeps this projection of its residual per frame.
    ///
    /// An error when an input does not fit the plan, `wts` is not a whole
    /// number of rows of the disk, or `disk` is out of range.
    pub fn frame_dots(
        &self,
        lib: &Library,
        wf: &WindowFactors,
        tr: &WindowTraces,
        disk: usize,
        wts: &[f32],
    ) -> Result<Vec<f64>, TraceError> {
        let frames = wf.frames;
        self.check(lib, wf, tr, &vec![0.0; frames], &vec![0; self.disks.len()])?;
        let Some(dp) = self.disks.get(disk) else {
            return Err(TraceError::InvalidConfig(format!(
                "disk {disk} of a plan of {}",
                self.disks.len()
            )));
        };
        let n = dp.pix.len();
        if n == 0 || !wts.len().is_multiple_of(n) {
            return Err(TraceError::InvalidConfig(format!(
                "{} weights for a disk of {n} pixels",
                wts.len()
            )));
        }
        let rows = wts.len() / n;
        // `y`: per row a constant and, per tile, a vector against the tile's
        // time courses.
        let mut konst = vec![0.0f64; rows];
        let mut per_tile: Vec<(usize, Vec<f64>)> = Vec::with_capacity(dp.tiles.len());
        for &(ti, a, b) in &dp.tiles {
            let tf = &wf.tiles[ti as usize];
            let r = tf.rank;
            let mut q = vec![0.0f64; rows * r];
            for &(kk, px, bw) in &dp.tpix[a as usize..b as usize] {
                let (kk, px, bw) = (kk as usize, px as usize, f64::from(bw));
                let row = &tf.spatial[px * r..(px + 1) * r];
                let m = f64::from(tf.mean[px]);
                for j in 0..rows {
                    let x = f64::from(wts[j * n + kk]) * bw;
                    if x == 0.0 {
                        continue;
                    }
                    konst[j] += x * m;
                    for (e, &s) in q[j * r..(j + 1) * r].iter_mut().zip(row) {
                        *e += x * f64::from(s);
                    }
                }
            }
            per_tile.push((ti as usize, q));
        }
        // The model, `Σ_ix e[j][ix] c_nb[ix](t)`: support terms per pixel,
        // moat terms per block (as in `disk_sums`).
        let nn = dp.nb.len();
        let mut e = vec![0.0f64; rows * nn];
        for &(kk, ix, a) in &dp.sup {
            let (kk, ix, a) = (kk as usize, ix as usize, f64::from(a));
            for j in 0..rows {
                e[j * nn + ix] += f64::from(wts[j * n + kk]) * a;
            }
        }
        for &(t0, t1, p0, p1) in &dp.blocks {
            for j in 0..rows {
                let sw: f64 = dp.blk_pix[p0 as usize..p1 as usize]
                    .iter()
                    .map(|&kk| f64::from(wts[j * n + kk as usize]))
                    .sum();
                if sw == 0.0 {
                    continue;
                }
                for &(ix, a) in &dp.blk_terms[t0 as usize..t1 as usize] {
                    e[j * nn + ix as usize] -= f64::from(a) * sw;
                }
            }
        }
        let mut out = vec![0.0f64; frames * rows];
        for t in 0..frames {
            let o = &mut out[t * rows..(t + 1) * rows];
            o.copy_from_slice(&konst);
            for (ti, q) in &per_tile {
                let tf = &wf.tiles[*ti];
                let r = tf.rank;
                let v = &tf.temporal[t * r..(t + 1) * r];
                for j in 0..rows {
                    o[j] += dot(v, &q[j * r..(j + 1) * r]);
                }
            }
            for (ix, &cj) in dp.nb.iter().enumerate() {
                let c = f64::from(tr.trace(cj as usize)[t]);
                if c == 0.0 {
                    continue;
                }
                for j in 0..rows {
                    o[j] -= e[j * nn + ix] * c;
                }
            }
        }
        Ok(out)
    }

    /// One disk's [`CellSums`]. `seg`: scratch for the disk's block-A spans.
    #[allow(clippy::too_many_arguments)]
    fn disk_sums(
        &self,
        wf: &WindowFactors,
        tr: &WindowTraces,
        wd: &[f64],
        k0: u64,
        dp: &DiskPlan,
        pw: &[f64],
        pc: &[Vec<f64>],
        pv: &[Vec<f64>],
        seg: &mut Vec<(usize, usize)>,
    ) -> CellSums {
        let t_len = wf.frames;
        let (ci, li) = (tr.trace(dp.slot), tr.level(dp.slot));
        let np = dp.pix.len();
        let mut out = CellSums {
            rcx: vec![0.0; np],
            half_d: vec![0.0; np],
            half_rcx: vec![0.0; np],
            ..CellSums::default()
        };
        // Block A spans, the scalars and the frames where `w c` is non-zero.
        // A frame of zero weight takes the block of the push counter as it
        // stands (it adds nothing either way), so spans break only where the
        // block changes.
        seg.clear();
        let mut in_a = vec![false; t_len];
        let mut active: Vec<(usize, f64)> = Vec::new();
        let mut k = k0;
        for t in 0..t_len {
            let a = (k / self.split_block).is_multiple_of(2);
            in_a[t] = a;
            if a {
                match seg.last_mut() {
                    Some(s) if s.1 == t => s.1 = t + 1,
                    _ => seg.push((t, t + 1)),
                }
            }
            if wd[t] == 0.0 {
                continue;
            }
            k += 1;
            let (w, c, l) = (wd[t], f64::from(ci[t]), f64::from(li[t]));
            let add = |sc: &mut [f64; 2], lv: &mut [f64; 2], m: &mut [f64; 6]| {
                sc[0] += w * c;
                sc[1] += w * c * c;
                lv[0] += w * l;
                lv[1] += w * c * l;
                m[0] += w;
                m[1] += w * w;
                m[2] += w * c;
                m[3] += w * c * c;
                m[4] += w * c;
                m[5] += w * c * c;
            };
            add(&mut out.s, &mut out.l, &mut out.m);
            if a {
                add(&mut out.hs, &mut out.hl, &mut out.half_m);
            }
            if c != 0.0 {
                active.push((t, w * c));
            }
        }
        out.pushes = k - k0;
        let span = |p: &[f64], stride: usize, q: usize| -> f64 {
            seg.iter()
                .map(|&(a, b)| p[b * stride + q] - p[a * stride + q])
                .sum()
        };
        let swa = span(pw, 1, 0);
        // Trace Gram with the neighbours, its block-A part, and `Σ w^A c_j`.
        let nn = dp.nb.len();
        let (mut g, mut ga) = (vec![0.0f64; nn], vec![0.0f64; nn]);
        for (ix, &j) in dp.nb.iter().enumerate() {
            let cj = tr.trace(j as usize);
            let (mut s0, mut s1) = (0.0, 0.0);
            for &(t, wc) in &active {
                let x = wc * f64::from(cj[t]);
                s0 += x;
                if in_a[t] {
                    s1 += x;
                }
            }
            g[ix] = s0;
            ga[ix] = s1;
        }
        let sa: Vec<f64> = dp.nb.iter().map(|&j| span(&pc[j as usize], 1, 0)).collect();
        // The frame part, tile by tile.
        let (si, sai) = (out.s[0], out.hs[0]);
        let mut z = Vec::new();
        for &(ti, a, b) in &dp.tiles {
            let tf = &wf.tiles[ti as usize];
            let r = tf.rank;
            z.clear();
            z.resize(3 * r, 0.0f64);
            for &(t, wc) in &active {
                let v = &tf.temporal[t * r..(t + 1) * r];
                if in_a[t] {
                    for q in 0..r {
                        let x = wc * f64::from(v[q]);
                        z[q] += x;
                        z[r + q] += x;
                    }
                } else {
                    for q in 0..r {
                        z[q] += wc * f64::from(v[q]);
                    }
                }
            }
            for q in 0..r {
                z[2 * r + q] = span(&pv[ti as usize], r, q);
            }
            for &(kk, q, bw) in &dp.tpix[a as usize..b as usize] {
                let (kk, q) = (kk as usize, q as usize);
                let row = &tf.spatial[q * r..(q + 1) * r];
                let (mut s0, mut s1, mut s2) = (0.0, 0.0, 0.0);
                for e in 0..r {
                    let x = f64::from(row[e]);
                    s0 += x * z[e];
                    s1 += x * z[r + e];
                    s2 += x * z[2 * r + e];
                }
                let (m, bw) = (f64::from(tf.mean[q]), f64::from(bw));
                out.rcx[kk] += bw * (m * si + s0);
                out.half_rcx[kk] += bw * (m * sai + s1);
                out.half_d[kk] += bw * (m * swa + s2);
            }
        }
        // The model: support terms per pixel, moat terms per block.
        for &(kk, ix, a) in &dp.sup {
            let (kk, ix, a) = (kk as usize, ix as usize, f64::from(a));
            out.rcx[kk] -= a * g[ix];
            out.half_rcx[kk] -= a * ga[ix];
            out.half_d[kk] -= a * sa[ix];
        }
        for &(t0, t1, p0, p1) in &dp.blocks {
            let (mut m0, mut m1, mut m2) = (0.0, 0.0, 0.0);
            for &(ix, a) in &dp.blk_terms[t0 as usize..t1 as usize] {
                let (ix, a) = (ix as usize, f64::from(a));
                m0 += a * g[ix];
                m1 += a * ga[ix];
                m2 += a * sa[ix];
            }
            for &kk in &dp.blk_pix[p0 as usize..p1 as usize] {
                let kk = kk as usize;
                out.rcx[kk] += m0;
                out.half_rcx[kk] += m1;
                out.half_d[kk] += m2;
            }
        }
        out
    }
}

/// Entries `(row, value)` grouped by row: `(start, values)` with row `i`'s
/// values at `values[start[i]..start[i + 1]]`, in the order met.
fn csr<T: Copy>(rows: usize, it: impl Iterator<Item = (usize, T)> + Clone) -> (Vec<usize>, Vec<T>) {
    let mut start = vec![0usize; rows + 1];
    for (r, _) in it.clone() {
        start[r + 1] += 1;
    }
    for i in 0..rows {
        start[i + 1] += start[i];
    }
    let mut at = start.clone();
    let mut vals: Vec<Option<T>> = vec![None; start[rows]];
    for (r, v) in it {
        vals[at[r]] = Some(v);
        at[r] += 1;
    }
    (
        start,
        vals.into_iter().map(|v| v.expect("filled")).collect(),
    )
}

/// Running sums over the frames, `stride` values per frame: row `t` holds the
/// sum of `f` over the frames before `t` (`frames + 1` rows).
fn prefix(frames: usize, stride: usize, mut f: impl FnMut(usize, &mut [f64])) -> Vec<f64> {
    let mut out = vec![0.0f64; (frames + 1) * stride];
    let mut cur = vec![0.0f64; stride];
    for t in 0..frames {
        f(t, &mut cur);
        let (prev, next) = out.split_at_mut((t + 1) * stride);
        let prev = &prev[t * stride..];
        for q in 0..stride {
            next[q] = prev[q] + cur[q];
        }
    }
    out
}

#[inline]
fn dot(a: &[f32], z: &[f64]) -> f64 {
    a.iter().zip(z).map(|(&x, &y)| f64::from(x) * y).sum()
}

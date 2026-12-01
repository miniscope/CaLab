//! The window moments of `compress::moments` against the per-frame kernels of
//! the footprint statistics on frames rebuilt from the same factors
//! (measurement and tests only; feature `timing` or `cfg(test)`).
//!
//! [`ShippedStats`] drives exactly the per-cell kernels of the slow loop's
//! `update_fpstats` for a frame pushed to every cell (`Library::render`,
//! `Residual::fill`, `FpStats::rebase` + `MeanCell::push_mean`,
//! `Residual::add_to`). [`FactorAccum`] adds up the window sums of the same
//! frames. Both start empty, so their plain sums must agree to rounding
//! ([`ShippedStats::compare`]). `examples/fpstats_bench.rs --windows` drives
//! [`window_bench`].

use super::config::SlowLoopConfig;
use super::fpstats::{parity_block, FpStats, PlainSums, Residual, Sums, SPLIT_BLOCK_FRAMES};
use super::math::column_on;
use crate::compress::moments::{Disk, MomentPlan, WindowSums, WindowTraces};
use crate::compress::project::{FactorExtractor, WindowProjector};
use crate::compress::WindowFactors;
use crate::trace::{FrameTraces, Library, SolverConfig, TraceError};
use std::sync::Arc;
use std::time::Instant;

/// The shipped per-frame statistics of a set of cells, on their statistics
/// disks under one library.
pub struct ShippedStats {
    sts: Vec<FpStats>,
    slots: Vec<usize>,
    stats_p: Vec<f64>,
    gen: u64,
    resid: Residual,
    model: Vec<f32>,
}

/// Agreement of the factor path with the shipped path for one cell: the
/// largest difference over the disk relative to the disk's largest
/// shipped value, per sum; the estimates' cosine; the class moments' largest
/// relative difference.
#[derive(Debug, Clone, Copy)]
pub struct Agreement {
    pub r: f64,
    pub rc: f64,
    pub half_r: f64,
    pub half_rc: f64,
    /// NaN when either side has no estimate.
    pub estimate: f64,
    pub cosine: f64,
    pub moments: f64,
}

impl ShippedStats {
    /// Statistics of the cell in each of `slots` on its support disk widened
    /// by `cfg`'s margin, push counters starting at `k0`.
    pub fn new(lib: &Library, slots: &[usize], k0: &[u64], cfg: &SlowLoopConfig) -> ShippedStats {
        let dims = lib.dims();
        let margin = cfg.stats_margin_cells * cfg.cell_diameter_px;
        let blk = parity_block(cfg.cell_diameter_px);
        let sts = slots
            .iter()
            .zip(k0)
            .map(|(&slot, &k)| {
                let (center, radius) = lib.support(slot);
                let mut st = FpStats::new(
                    center,
                    radius + margin,
                    dims.width,
                    dims.height,
                    lib.fov_mask(),
                    blk,
                );
                st.set_col(column_on(lib, slot, &st.pix));
                st.version = lib.version();
                st.k = k;
                st
            })
            .collect();
        ShippedStats {
            sts,
            slots: slots.to_vec(),
            stats_p: vec![0.0; dims.pixels()],
            gen: 0,
            resid: Residual::default(),
            model: vec![0.0; dims.pixels()],
        }
    }

    /// The disks, for a [`MomentPlan`].
    pub fn disks(&self) -> Vec<Disk> {
        self.sts
            .iter()
            .zip(&self.slots)
            .map(|(st, &slot)| Disk {
                slot,
                pix: st.pix.clone(),
            })
            .collect()
    }

    /// Each disk's column (moat included).
    pub fn cols(&self) -> Vec<Vec<f32>> {
        self.sts.iter().map(|s| s.col.clone()).collect()
    }

    /// Push counters.
    pub fn counters(&self) -> Vec<u64> {
        self.sts.iter().map(|s| s.k).collect()
    }

    /// One fitting frame `y` with every cell's trace and level, weight `w`.
    pub fn push(
        &mut self,
        lib: &Library,
        y: &[f32],
        c: &[f32],
        level: &[f32],
        w: f32,
    ) -> Result<(), TraceError> {
        lib.render(c, None, &mut self.model)?;
        self.resid.fill(y, &self.model);
        let gen = self.gen + 1;
        for (st, &slot) in self.sts.iter_mut().zip(&self.slots) {
            st.rebase(&self.stats_p, self.gen);
            // A factor window has no missing samples, so the cell has no
            // per-pixel moments and takes the mean-field form.
            let Some(mut mc) = st.mean_field() else {
                return Err(TraceError::InvalidConfig(
                    "statistics with per-pixel moments".into(),
                ));
            };
            mc.push_mean(
                &self.resid.d,
                &self.stats_p,
                level[slot],
                c[slot],
                w,
                true,
                gen,
            );
        }
        self.resid.add_to(&mut self.stats_p, w);
        self.gen = gen;
        Ok(())
    }

    /// Per cell, the factor path's accumulated sums against these.
    pub fn compare(&self, acc: &FactorAccum) -> Vec<Agreement> {
        let mut out = Vec::with_capacity(self.sts.len());
        for (i, st) in self.sts.iter().enumerate() {
            let m = st.plain(&self.stats_p);
            let s = &acc.sums[i];
            let f32s = |v: &[f64]| v.iter().map(|&v| v as f32).collect();
            let mut f = st.plain(&self.stats_p).into_stats();
            f.sums = Sums::Plain(PlainSums {
                rc: f32s(&s[0]),
                r: f32s(&s[1]),
                half_rc: f32s(&s[2]),
                half_r: f32s(&s[3]),
                pm: None,
                half_pm: None,
            });
            f.m = [acc.m[i]; 2];
            f.half_m = [acc.half_m[i]; 2];
            let (mut estimate, mut cosine) = (f64::NAN, f64::NAN);
            if let (Some(a), Some(b)) = (m.estimate(), f.plain(&self.stats_p).estimate()) {
                let b: Vec<f64> = b.iter().map(|&v| f64::from(v)).collect();
                estimate = rel(&a, &b);
                let (mut ab, mut aa, mut bb) = (0.0, 0.0, 0.0);
                for (x, y) in a.iter().zip(&b) {
                    let x = f64::from(*x);
                    ab += x * y;
                    aa += x * x;
                    bb += y * y;
                }
                cosine = ab / (aa * bb).sqrt().max(1e-300);
            }
            let mut moments = 0.0f64;
            for c in 0..2 {
                for (x, y) in m.m[c]
                    .iter()
                    .zip(&acc.m[i])
                    .chain(m.half_m[c].iter().zip(&acc.half_m[i]))
                {
                    moments = moments.max((x - y).abs() / x.abs().max(1e-300));
                }
            }
            out.push(Agreement {
                rc: rel(&m.sums().rc, &s[0]),
                r: rel(&m.sums().r, &s[1]),
                half_rc: rel(&m.sums().half_rc, &s[2]),
                half_r: rel(&m.sums().half_r, &s[3]),
                estimate,
                cosine,
                moments,
            });
        }
        out
    }
}

/// `max |a − b| / max |a|` over a disk.
fn rel(a: &[f32], b: &[f64]) -> f64 {
    let mx = a.iter().fold(0.0f64, |m, v| m.max(f64::from(v.abs())));
    let d = a
        .iter()
        .zip(b)
        .fold(0.0f64, |m, (x, y)| m.max((f64::from(*x) - y).abs()));
    d / mx.max(1e-300)
}

/// The factor path's window sums added up over windows, as plain sums of
/// statistics that start empty (one library, so the columns are fixed).
pub struct FactorAccum {
    pub sums: Vec<[Vec<f64>; 4]>,
    pub m: Vec<[f64; 6]>,
    pub half_m: Vec<[f64; 6]>,
    /// Push counters (start of the next window).
    pub k: Vec<u64>,
}

impl FactorAccum {
    pub fn new(plan: &MomentPlan, k0: &[u64]) -> FactorAccum {
        FactorAccum {
            sums: (0..plan.disks())
                .map(|i| [(); 4].map(|_| vec![0.0; plan.pix(i).len()]))
                .collect(),
            m: vec![[0.0; 6]; plan.disks()],
            half_m: vec![[0.0; 6]; plan.disks()],
            k: k0.to_vec(),
        }
    }

    pub fn add(&mut self, plan: &MomentPlan, cols: &[Vec<f32>], ws: &WindowSums) {
        for (i, cs) in ws.cells.iter().enumerate() {
            let p = cs.plain(plan.pix(i), &cols[i], &ws.field);
            for (acc, v) in self.sums[i].iter_mut().zip(&p) {
                acc.iter_mut().zip(v).for_each(|(a, b)| *a += b);
            }
            for q in 0..6 {
                self.m[i][q] += cs.m[q];
                self.half_m[i][q] += cs.half_m[q];
            }
            self.k[i] += cs.pushes;
        }
    }
}

/// Milliseconds of one window, per part.
#[derive(Debug, Clone, Default)]
pub struct WindowRow {
    pub start: u64,
    pub frames: usize,
    pub fitting: usize,
    pub mean_rank: f64,
    /// The window's traces from the factors (shared by both arms).
    pub solve_ms: f64,
    /// Shipped arm: frames rebuilt (`WindowFactors::reconstruct`, which
    /// builds the blend layout per call on a blended tiling, so an upper
    /// bound there); and the statistics kernels (render, residual, per-cell
    /// pushes, field), the gated number.
    pub rebuild_ms: f64,
    pub shipped_ms: f64,
    /// Factor arm: [`MomentPlan::window`], the gated number.
    pub factor_ms: f64,
}

/// Summary of a [`window_bench`] run.
#[derive(Debug, Clone, Default)]
pub struct WindowBench {
    pub cells: usize,
    pub disk_px_mean: f64,
    pub neighbours_mean: f64,
    /// [`MomentPlan::new`] once for the library.
    pub setup_ms: f64,
    pub rows: Vec<WindowRow>,
    pub agreement: Vec<Agreement>,
}

/// Both arms over `windows` (in stream order) with one library: traces from
/// the factors, weights growing at `cfg`'s half-life with 0 on held-out
/// frames, every cell's push counter starting at a spread phase. The arms
/// run alternately first per window.
pub fn window_bench(
    lib: Arc<Library>,
    windows: impl Iterator<Item = WindowFactors>,
    cfg: &SlowLoopConfig,
) -> Result<WindowBench, TraceError> {
    let n = lib.len();
    let slots: Vec<usize> = (0..n).collect();
    let k0: Vec<u64> = (0..n as u64)
        .map(|i| (i * 97) % (2 * SPLIT_BLOCK_FRAMES))
        .collect();
    let mut shipped = ShippedStats::new(&lib, &slots, &k0, cfg);
    let disks = shipped.disks();
    let cols = shipped.cols();
    let mut ex = FactorExtractor::new(lib.clone(), SolverConfig::default())?;
    let gamma = 0.5f32.powf(1.0 / cfg.stats_half_life_frames);
    let mut wcur = 1.0f32;
    let mut out = WindowBench {
        cells: n,
        disk_px_mean: disks.iter().map(|d| d.pix.len()).sum::<usize>() as f64 / n.max(1) as f64,
        ..WindowBench::default()
    };
    let mut plan: Option<MomentPlan> = None;
    let mut acc: Option<FactorAccum> = None;
    let mut y = vec![0.0f32; lib.dims().pixels()];
    let (mut c, mut lv) = (vec![0.0f32; n], vec![0.0f32; n]);
    for (wi, wf) in windows.enumerate() {
        if plan.is_none() {
            let t0 = Instant::now();
            let p = MomentPlan::new(&lib, &wf, &disks, SPLIT_BLOCK_FRAMES)?;
            out.setup_ms = t0.elapsed().as_secs_f64() * 1e3;
            out.neighbours_mean = p.neighbours_mean();
            acc = Some(FactorAccum::new(&p, &k0));
            plan = Some(p);
        }
        let (plan, acc) = (plan.as_ref().expect("set"), acc.as_mut().expect("set"));
        let t_len = wf.frames;
        let mut row = WindowRow {
            start: wf.start,
            frames: t_len,
            mean_rank: wf.mean_rank(),
            ..WindowRow::default()
        };
        let t0 = Instant::now();
        let proj = WindowProjector::new(&lib, &wf)?;
        let mut tr = WindowTraces::new(n, t_len);
        let mut t = 0;
        let mut err = Ok(());
        ex.solve(&wf, &proj, 0, t_len, |ft: &FrameTraces| {
            if err.is_ok() {
                err = tr.set(t, ft);
            }
            t += 1;
        })?;
        err?;
        row.solve_ms = t0.elapsed().as_secs_f64() * 1e3;
        let mut w = vec![0.0f32; t_len];
        for t in 0..t_len {
            if !cfg.is_test(wf.start + t as u64) {
                wcur /= gamma;
                w[t] = wcur;
                row.fitting += 1;
            }
        }
        let mut run_shipped = |row: &mut WindowRow| -> Result<(), TraceError> {
            for t in 0..t_len {
                if w[t] == 0.0 {
                    continue;
                }
                let t0 = Instant::now();
                wf.reconstruct(t, &mut y);
                let t1 = Instant::now();
                for j in 0..n {
                    c[j] = tr.trace(j)[t];
                    lv[j] = tr.level(j)[t];
                }
                shipped.push(&lib, &y, &c, &lv, w[t])?;
                row.rebuild_ms += (t1 - t0).as_secs_f64() * 1e3;
                row.shipped_ms += t1.elapsed().as_secs_f64() * 1e3;
            }
            Ok(())
        };
        let run_factor = |row: &mut WindowRow| -> Result<WindowSums, TraceError> {
            let t0 = Instant::now();
            let ws = plan.window(&lib, &wf, &tr, &w, &acc.k)?;
            row.factor_ms = t0.elapsed().as_secs_f64() * 1e3;
            Ok(ws)
        };
        let ws = if wi % 2 == 0 {
            run_shipped(&mut row)?;
            run_factor(&mut row)?
        } else {
            let ws = run_factor(&mut row)?;
            run_shipped(&mut row)?;
            ws
        };
        acc.add(plan, &cols, &ws);
        out.rows.push(row);
    }
    if let Some(acc) = &acc {
        debug_assert_eq!(acc.k, shipped.counters());
        out.agreement = shipped.compare(acc);
    }
    Ok(out)
}

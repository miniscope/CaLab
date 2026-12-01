//! `compress::moments` against the footprint statistics' per-frame kernels on
//! frames rebuilt from the same factors, and against a float64 evaluation of
//! the sums' definitions.

use super::config::SlowLoopConfig;
use super::fpstats::SPLIT_BLOCK_FRAMES;
use super::moments_bench::{FactorAccum, ShippedStats};
use crate::compress::blend::Tiling;
use crate::compress::moments::{Disk, MomentPlan, WindowSums, WindowTraces};
use crate::compress::project::tests::{library, library_with_a_partial_fov, models, window};
use crate::compress::WindowFactors;
use crate::trace::{BackgroundModel, FrameTraces, Library};

/// Traces with zero runs (each cell silent on part of the window) and, with
/// a ring, small varying levels.
fn traces(lib: &Library, frames: usize, seed: usize) -> WindowTraces {
    let n = lib.len();
    let ring = matches!(lib.background_model(), BackgroundModel::Ring { .. });
    let mut tr = WindowTraces::new(n, frames);
    for t in 0..frames {
        let x = (t + 31 * seed) as f32;
        let ft = FrameTraces {
            traces: (0..n)
                .map(|j| (4.0 * (x / (4.0 + j as f32)).sin() + 1.0).max(0.0))
                .collect(),
            background: if ring {
                (0..n).map(|j| 0.3 * (x / (9.0 + j as f32)).cos()).collect()
            } else {
                Vec::new()
            },
            ..FrameTraces::default()
        };
        tr.set(t, &ft).unwrap();
    }
    tr
}

/// Growing weights, 0 on every frame `t` with `(t + seed) % 3 == 0` (held out).
fn weights(frames: usize, seed: usize, w0: f32) -> Vec<f32> {
    (0..frames)
        .map(|t| {
            if (t + seed).is_multiple_of(3) {
                0.0
            } else {
                w0 * 1.002f32.powi(t as i32)
            }
        })
        .collect()
}

/// Frame `t` of `wf` in float64.
fn frame64(wf: &WindowFactors, t: usize) -> Vec<f64> {
    let layout = wf.layout();
    let width = wf.dims.width;
    let mut out = vec![0.0f64; wf.dims.pixels()];
    for (tf, wt) in wf.tiles.iter().zip(layout.weights()) {
        let r = tf.rank;
        let v = &tf.temporal[t * r..(t + 1) * r];
        for y in 0..tf.h {
            for x in 0..tf.w {
                let q = y * tf.w + x;
                let row = &tf.spatial[q * r..(q + 1) * r];
                let s: f64 = f64::from(tf.mean[q])
                    + row
                        .iter()
                        .zip(v)
                        .map(|(&a, &b)| f64::from(a) * f64::from(b))
                        .sum::<f64>();
                out[(tf.y0 + y) * width + tf.x0 + x] += f64::from(wt[q]) * s;
            }
        }
    }
    out
}

/// The model image of `c` in float64, as `Library::render` draws it.
fn model64(lib: &Library, c: &[f32]) -> Vec<f64> {
    let n_px = lib.dims().pixels();
    let mut out = vec![0.0f64; n_px];
    let mut blk = vec![0.0f64; lib.grid_len()];
    for (j, &cj) in c.iter().enumerate() {
        let (p, v) = lib.core_col(j);
        for (&q, &a) in p.iter().zip(v) {
            out[q as usize] += f64::from(a) * f64::from(cj);
        }
        let (b, v) = lib.lowpass(j);
        for (&q, &a) in b.iter().zip(v) {
            blk[q as usize] += f64::from(a) * f64::from(cj);
        }
    }
    if lib.block_px() > 0 {
        for (p, o) in out.iter_mut().enumerate() {
            if lib.fov()[p] != 0 {
                *o -= blk[lib.block_of(p as u32)];
            }
        }
    }
    out
}

/// The definitions of the sums, in float64 over rebuilt frames: per disk
/// `[Σ w c r, Σ w r, Σ w^A c r, Σ w^A r]` with `r = y − model − l + col c`,
/// and per disk `Σ w c d` (no own-signal or level term), and the field.
struct Brute {
    plain: Vec<[Vec<f64>; 4]>,
    cross: Vec<Vec<f64>>,
    field: Vec<f64>,
    k: Vec<u64>,
}

impl Brute {
    fn new(lib: &Library, disks: &[Disk], k0: &[u64]) -> Brute {
        Brute {
            plain: disks
                .iter()
                .map(|d| [(); 4].map(|_| vec![0.0; d.pix.len()]))
                .collect(),
            cross: disks.iter().map(|d| vec![0.0; d.pix.len()]).collect(),
            field: vec![0.0; lib.dims().pixels()],
            k: k0.to_vec(),
        }
    }

    fn window(
        &mut self,
        lib: &Library,
        wf: &WindowFactors,
        tr: &WindowTraces,
        w: &[f32],
        disks: &[Disk],
        cols: &[Vec<f32>],
    ) {
        let n = lib.len();
        for t in 0..wf.frames {
            if w[t] == 0.0 {
                continue;
            }
            let wt = f64::from(w[t]);
            let c: Vec<f32> = (0..n).map(|j| tr.trace(j)[t]).collect();
            let y = frame64(wf, t);
            let m = model64(lib, &c);
            for p in 0..y.len() {
                self.field[p] += wt * (y[p] - m[p]);
            }
            for (i, d) in disks.iter().enumerate() {
                let in_a = (self.k[i] / SPLIT_BLOCK_FRAMES).is_multiple_of(2);
                self.k[i] += 1;
                let (ci, li) = (f64::from(c[d.slot]), f64::from(tr.level(d.slot)[t]));
                for (k, &p) in d.pix.iter().enumerate() {
                    let dv = y[p as usize] - m[p as usize];
                    let r = dv - li + f64::from(cols[i][k]) * ci;
                    let s = &mut self.plain[i];
                    s[0][k] += wt * ci * r;
                    s[1][k] += wt * r;
                    if in_a {
                        s[2][k] += wt * ci * r;
                        s[3][k] += wt * r;
                    }
                    self.cross[i][k] += wt * ci * dv;
                }
            }
        }
    }
}

/// `max |a − b| / max |a|`.
fn rel(a: &[f64], b: &[f64]) -> f64 {
    let mx = a.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let d = a
        .iter()
        .zip(b)
        .fold(0.0f64, |m, (x, y)| m.max((x - y).abs()));
    d / mx.max(1e-300)
}

/// Every check of one case: `windows` given as `(factors, trace seed,
/// weight seed, first weight)`, all cells, push counters `k0`.
fn check(lib: &Library, windows: &[(&WindowFactors, usize, usize, f32)], k0: &[u64]) {
    let cfg = SlowLoopConfig::default();
    let n = lib.len();
    let slots: Vec<usize> = (0..n).collect();
    let mut shipped = ShippedStats::new(lib, &slots, k0, &cfg);
    let disks = shipped.disks();
    let cols = shipped.cols();
    let plan = MomentPlan::new(lib, windows[0].0, &disks, SPLIT_BLOCK_FRAMES).unwrap();
    let mut acc = FactorAccum::new(&plan, k0);
    let mut brute = Brute::new(lib, &disks, k0);
    let mut field = vec![0.0f64; lib.dims().pixels()];
    let mut cross: Vec<Vec<f64>> = disks.iter().map(|d| vec![0.0; d.pix.len()]).collect();
    let mut y = vec![0.0f32; lib.dims().pixels()];
    let mut saw_boundary = false;
    for &(wf, ts, ws, w0) in windows {
        let tr = traces(lib, wf.frames, ts);
        let w = weights(wf.frames, ws, w0);
        let sums: WindowSums = plan.window(lib, wf, &tr, &w, &acc.k).unwrap();
        for t in 0..wf.frames {
            if w[t] == 0.0 {
                continue;
            }
            wf.reconstruct(t, &mut y);
            let c: Vec<f32> = (0..n).map(|j| tr.trace(j)[t]).collect();
            let l: Vec<f32> = (0..n).map(|j| tr.level(j)[t]).collect();
            shipped.push(lib, &y, &c, &l, w[t]).unwrap();
        }
        brute.window(lib, wf, &tr, &w, &disks, &cols);
        for (i, cs) in sums.cells.iter().enumerate() {
            let k1 = acc.k[i] + cs.pushes;
            saw_boundary |= acc.k[i] / SPLIT_BLOCK_FRAMES != (k1 - 1) / SPLIT_BLOCK_FRAMES;
            cross[i].iter_mut().zip(&cs.rcx).for_each(|(a, b)| *a += b);
        }
        field.iter_mut().zip(&sums.field).for_each(|(a, b)| *a += b);
        acc.add(&plan, &cols, &sums);
    }
    assert!(saw_boundary, "the case must cross a split-half boundary");
    assert_eq!(acc.k, shipped.counters());
    assert_eq!(acc.k, brute.k);
    // Against the definitions, float64 on both sides.
    assert!(
        rel(&brute.field, &field) < 1e-9,
        "field {}",
        rel(&brute.field, &field)
    );
    for i in 0..n {
        for q in 0..4 {
            let e = rel(&brute.plain[i][q], &acc.sums[i][q]);
            assert!(e < 1e-6, "cell {i} sum {q}: {e:e} against the definitions");
        }
        let e = rel(&brute.cross[i], &cross[i]);
        assert!(e < 1e-6, "cell {i} Σ w c d: {e:e}");
    }
    // Against the shipped float32 kernels: the pre-declared lines.
    for (i, a) in shipped.compare(&acc).iter().enumerate() {
        for (name, v) in [
            ("rc", a.rc),
            ("r", a.r),
            ("half rc", a.half_rc),
            ("half r", a.half_r),
        ] {
            assert!(v <= 1e-4, "cell {i} {name}: {v:e}");
        }
        assert!(a.estimate <= 1e-3, "cell {i} estimate: {:e}", a.estimate);
        assert!(a.moments <= 1e-6, "cell {i} moments: {:e}", a.moments);
    }
}

#[test]
fn window_sums_on_offset_tiles_with_a_ring_equal_the_per_frame_statistics() {
    let wf = window(Tiling::Offset, 160, None);
    let lib = library(models().pop().unwrap(), 5);
    assert!(matches!(
        lib.background_model(),
        BackgroundModel::Ring { .. }
    ));
    assert!(lib.block_px() > 0, "the fixture library has a moat");
    // Phases that cross a block boundary inside the first or the second window.
    let k0 = [250, 0, 500, 255, 100];
    check(&lib, &[(&wf, 0, 0, 1.0), (&wf, 5, 1, 1.4)], &k0);
}

#[test]
fn window_sums_on_plain_tiles_with_a_partial_fov_and_a_rank_zero_tile() {
    let mut wf = window(Tiling::Plain, 120, None);
    let tf = &mut wf.tiles[1];
    tf.rank = 0;
    tf.spatial.clear();
    tf.temporal.clear();
    for model in [BackgroundModel::None, models().pop().unwrap()] {
        let lib = library_with_a_partial_fov(model);
        assert!(lib.fov().contains(&0));
        check(&lib, &[(&wf, 2, 2, 0.7)], &[200, 230, 0, 180, 60]);
    }
}

#[test]
fn a_cluster_store_s_sums_are_disks_on_its_pixels() {
    // A cluster of cells 0 and 3 (centres (20, 20) and (32, 32)): one disk
    // per member on the union of their statistics disks.
    let wf = window(Tiling::Offset, 90, None);
    let lib = library(models().pop().unwrap(), 5);
    let cfg = SlowLoopConfig::default();
    let disks = ShippedStats::new(&lib, &[0, 3], &[0, 0], &cfg).disks();
    let mut pix: Vec<u32> = disks.iter().flat_map(|d| d.pix.clone()).collect();
    pix.sort_unstable();
    pix.dedup();
    let members: Vec<Disk> = [0, 3]
        .iter()
        .map(|&slot| Disk {
            slot,
            pix: pix.clone(),
        })
        .collect();
    let plan = MomentPlan::new(&lib, &wf, &members, SPLIT_BLOCK_FRAMES).unwrap();
    let tr = traces(&lib, wf.frames, 3);
    let w = weights(wf.frames, 1, 1.0);
    let sums = plan.window(&lib, &wf, &tr, &w, &[0, 0]).unwrap();
    let zero_cols = vec![vec![0.0f32; pix.len()]; 2];
    let mut brute = Brute::new(&lib, &members, &[0, 0]);
    brute.window(&lib, &wf, &tr, &w, &members, &zero_cols);
    for (i, cs) in sums.cells.iter().enumerate() {
        // `Σ w c_k d`: the store's `cyx`.
        let e = rel(&brute.cross[i], &cs.rcx);
        assert!(e < 1e-6, "member {i}: {e:e}");
    }
    // `Σ w d` on the store's pixels: the field there.
    let srx: Vec<f64> = pix.iter().map(|&p| sums.field[p as usize]).collect();
    let want: Vec<f64> = pix.iter().map(|&p| brute.field[p as usize]).collect();
    assert!(rel(&want, &srx) < 1e-9);
}

#[test]
fn a_basis_background_a_non_finite_trace_and_a_foreign_window_are_refused() {
    let wf = window(Tiling::Offset, 60, None);
    let basis = library(models().swap_remove(1), 5);
    assert!(matches!(
        basis.background_model(),
        BackgroundModel::Basis(_)
    ));
    let disks = vec![Disk {
        slot: 0,
        pix: vec![10, 11, 12],
    }];
    assert!(MomentPlan::new(&basis, &wf, &disks, SPLIT_BLOCK_FRAMES).is_err());
    let lib = library(BackgroundModel::None, 5);
    assert!(MomentPlan::new(
        &lib,
        &wf,
        &[Disk {
            slot: 9,
            pix: vec![1]
        }],
        256
    )
    .is_err());
    assert!(MomentPlan::new(
        &lib,
        &wf,
        &[Disk {
            slot: 0,
            pix: vec![5, 4]
        }],
        256
    )
    .is_err());
    let plan = MomentPlan::new(&lib, &wf, &disks, SPLIT_BLOCK_FRAMES).unwrap();
    let mut tr = traces(&lib, wf.frames, 0);
    let w = weights(wf.frames, 0, 1.0);
    assert!(plan.window(&lib, &wf, &tr, &w, &[0]).is_ok());
    // A non-finite trace on a weighted frame; on a frame of weight 0 it is ignored.
    let held = (0..wf.frames).find(|&t| w[t] == 0.0).unwrap();
    let fitting = (0..wf.frames).find(|&t| w[t] != 0.0).unwrap();
    let bad = FrameTraces {
        traces: vec![f32::NAN; 5],
        ..FrameTraces::default()
    };
    tr.set(held, &bad).unwrap();
    assert!(plan.window(&lib, &wf, &tr, &w, &[0]).is_ok());
    tr.set(fitting, &bad).unwrap();
    assert!(plan.window(&lib, &wf, &tr, &w, &[0]).is_err());
    // Factors of another tiling, and another library version.
    let plain = window(Tiling::Plain, 60, None);
    let tr = traces(&lib, plain.frames, 0);
    assert!(plan.window(&lib, &plain, &tr, &w, &[0]).is_err());
    let other = crate::compress::project::tests::library_v(BackgroundModel::None, 5, 7);
    assert!(plan
        .window(&other, &wf, &traces(&other, wf.frames, 0), &w, &[0])
        .is_err());
}

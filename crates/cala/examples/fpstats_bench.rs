//! Micro-benchmark of the footprint statistics' per-frame kernels (plain
//! against mean-field push, serial against eight-lane ledger sum) on the cell
//! shapes of a finished run (`calab_cala::discover::bench`). Needs the
//! `timing` feature:
//!
//! ```text
//! cargo run --release --no-default-features --features timing --example fpstats_bench -- \
//!     RUN_DIR [--frames 600] [--margin 4] [--nan-border 0] [--version-every 100] \
//!     [--repeats 3] [--cells N] [--clusters]
//! ```
//!
//! `RUN_DIR` holds a `qc_eval` run's `footprints.bin` (`CALAFP01`) and
//! `cells.tsv`. Each cell's statistics disk is its support disk (the support
//! centre and radius as `trace::support_disk` computes them) plus `--margin`
//! px (`stats_margin_cells × cell_diameter_px`, 4 px at the defaults); its
//! trace is zero on a share of frames equal to its `zero_frac` in the last
//! QC row of `cells.tsv`. `--cells N` repeats or truncates the cell list to
//! N cells. Prints one TSV header and one row.
//!
//! `--clusters` benchmarks the cluster stores' push instead (plain against
//! mean-field, `discover::bench::cluster_bench`): the cells are clustered as
//! the slow loop does (normalised footprint overlaps, `--rho-min 0.05`,
//! `--k-max 6`), each cluster on the union of its members' statistics
//! disks, with ring levels; every `--version-every` frames each cluster
//! takes new columns.
//!
//! `--windows` compares the Final settle's per-frame statistics kernels with
//! the window moments on factors (`compress::moments`,
//! `discover::moments_bench::window_bench`) instead. `RUN_DIR` then holds
//! `factors/w*.fac` and the run's `library.bin`; without one the library is
//! rebuilt from `footprints.bin` (unit noise map, full field of view, the
//! default ring background: not the run's own library). Traces come from the
//! factors; both arms push the same frames with the default statistics
//! half-life, held-out frames and disk margin. Prints one TSV row per window
//! (`--max-windows N` limits them), then the totals and the agreement over
//! cells (median / p99 / max of each measure).

use calab_cala::compress::WindowFactors;
use calab_cala::discover::bench::{bench_clusters, cluster_bench, fpstats_bench, BenchCell};
use calab_cala::discover::moments_bench::window_bench;
use calab_cala::discover::SlowLoopConfig;
use calab_cala::preprocess::flatten::{FlattenConfig, GlowFlattener};
use calab_cala::preprocess::fov::FovMask;
use calab_cala::preprocess::Dims;
use calab_cala::trace::{Footprint, Library, LibraryBuilder};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

fn arg<T: std::str::FromStr>(args: &[String], name: &str, default: T) -> T {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .and_then(|v| v.parse().ok())
        .unwrap_or(default)
}

/// `(height, width, cells as (id, pixels, unfiltered values))`.
type Cells = Vec<(u32, Vec<u32>, Vec<f32>)>;

fn read_footprints(path: &PathBuf) -> (usize, usize, Cells) {
    let b = std::fs::read(path).expect("footprints.bin");
    assert_eq!(&b[..8], b"CALAFP01", "not a footprints.bin");
    let u = |o: usize| u32::from_le_bytes(b[o..o + 4].try_into().unwrap());
    let f = |o: usize| f32::from_le_bytes(b[o..o + 4].try_into().unwrap());
    let (h, w, n) = (u(8) as usize, u(12) as usize, u(16) as usize);
    let mut at = 20;
    let mut cells = Vec::with_capacity(n);
    for _ in 0..n {
        let (id, k) = (u(at), u(at + 4) as usize);
        at += 8;
        let pix = (0..k).map(|i| u(at + 4 * i)).collect();
        at += 4 * k;
        let val = (0..k).map(|i| f(at + 4 * i)).collect();
        at += 8 * k;
        cells.push((id, pix, val));
    }
    (h, w, cells)
}

/// `zero_frac` per cell id in the last frame's rows of `cells.tsv`.
fn zero_fracs(path: &PathBuf) -> HashMap<u32, f32> {
    let text = std::fs::read_to_string(path).expect("cells.tsv");
    let mut lines = text.lines();
    let head: Vec<&str> = lines.next().expect("header").split('\t').collect();
    let col = |n: &str| head.iter().position(|h| *h == n).expect(n);
    let (fi, ii, zi) = (col("frame"), col("id"), col("zero_frac"));
    let rows: Vec<Vec<&str>> = lines.map(|l| l.split('\t').collect()).collect();
    let last = rows
        .iter()
        .map(|r| r[fi])
        .max_by_key(|v| v.parse::<u64>().unwrap_or(0));
    rows.iter()
        .filter(|r| Some(r[fi]) == last)
        .filter_map(|r| {
            let id = r[ii].parse::<f32>().ok()? as u32;
            let z = r[zi].parse::<f32>().ok().filter(|z| z.is_finite())?;
            Some((id, z))
        })
        .collect()
}

/// Support centre (weighted over the values at least half the peak) and
/// radius (farthest positive value), as `trace::support_disk`.
fn support(pix: &[u32], val: &[f32], width: usize) -> ((f32, f32), f32) {
    let peak = val.iter().copied().fold(0.0f32, f32::max);
    let (mut sw, mut sy, mut sx) = (0.0f64, 0.0f64, 0.0f64);
    for (&p, &v) in pix.iter().zip(val) {
        if v >= 0.5 * peak {
            let (y, x) = ((p as usize / width) as f64, (p as usize % width) as f64);
            sw += f64::from(v);
            sy += f64::from(v) * y;
            sx += f64::from(v) * x;
        }
    }
    let (cy, cx) = ((sy / sw) as f32, (sx / sw) as f32);
    let mut r2 = 0.0f32;
    for (&p, &v) in pix.iter().zip(val) {
        if v > 0.0 {
            let (dy, dx) = (
                (p as usize / width) as f32 - cy,
                (p as usize % width) as f32 - cx,
            );
            r2 = r2.max(dy * dy + dx * dx);
        }
    }
    ((cy, cx), r2.sqrt() + 1e-3)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let run = PathBuf::from(args.get(1).expect("RUN_DIR"));
    if args.iter().any(|a| a == "--windows") {
        windows(&run, arg(&args, "--max-windows", usize::MAX));
        return;
    }
    let (h, w, fp) = read_footprints(&run.join("footprints.bin"));
    let zf = zero_fracs(&run.join("cells.tsv"));
    let margin: f32 = arg(&args, "--margin", 4.0);
    let mut cells: Vec<BenchCell> = fp
        .iter()
        .map(|(id, pix, val)| {
            let (center, r) = support(pix, val, w);
            let mut sup = pix.clone();
            sup.sort_unstable();
            BenchCell {
                center,
                disk_radius: r + margin,
                support: sup,
                zero_share: zf.get(id).copied().unwrap_or(0.0),
            }
        })
        .collect();
    if args.iter().any(|a| a == "--clusters") {
        let pix: Vec<Vec<u32>> = fp.iter().map(|c| c.1.clone()).collect();
        let vals: Vec<Vec<f32>> = fp.iter().map(|c| c.2.clone()).collect();
        let groups = bench_clusters(
            &pix,
            &vals,
            arg(&args, "--rho-min", 0.05),
            arg(&args, "--k-max", 6),
        );
        let rep = cluster_bench(
            w,
            h,
            &cells,
            &groups,
            arg(&args, "--frames", 600),
            arg(&args, "--version-every", 8),
            arg(&args, "--repeats", 3),
            1,
        );
        println!("clusters\tmembers\tpx_mean\trank_mean\tzero_share\told_ms\tnew_ms\tspeedup\tmax_rel_diff");
        println!(
            "{}\t{}\t{:.1}\t{:.2}\t{:.3}\t{:.4}\t{:.4}\t{:.2}\t{:.2e}",
            rep.clusters,
            rep.members,
            rep.px_mean,
            rep.rank_mean,
            rep.zero_share,
            rep.old_ms,
            rep.new_ms,
            rep.old_ms / rep.new_ms,
            rep.max_rel_diff
        );
        return;
    }
    let want: usize = arg(&args, "--cells", cells.len());
    let base = cells.clone();
    cells = (0..want).map(|i| base[i % base.len()].clone()).collect();
    let rep = fpstats_bench(
        w,
        h,
        &cells,
        arg(&args, "--frames", 600),
        arg(&args, "--version-every", 100),
        arg(&args, "--nan-border", 0),
        arg(&args, "--repeats", 3),
        1,
    );
    println!(
        "cells\tframes\tdisk_px\tsupport_px\tzero_share\tplain_cells\told_fp_ms\tnew_fp_ms\t\
         new_resid_ms\tnew_cells_ms\tnew_field_ms\tfp_speedup\told_ledger_ms\tnew_ledger_ms\t\
         ledger_speedup\tmax_rel_diff"
    );
    println!(
        "{}\t{}\t{:.1}\t{:.1}\t{:.3}\t{}\t{:.4}\t{:.4}\t{:.4}\t{:.4}\t{:.4}\t{:.2}\t{:.4}\t{:.4}\t{:.2}\t{:.2e}",
        rep.cells,
        rep.frames,
        rep.disk_px_mean,
        rep.support_px_mean,
        rep.zero_share,
        rep.plain_cells,
        rep.old_fp_ms,
        rep.new_fp_ms,
        rep.new_resid_ms,
        rep.new_cells_ms,
        rep.new_field_ms,
        rep.old_fp_ms / rep.new_fp_ms,
        rep.old_ledger_ms,
        rep.new_ledger_ms,
        rep.old_ledger_ms / rep.new_ledger_ms,
        rep.max_rel_diff
    );
}

/// The run's `library.bin`, or its footprints rebuilt into a library.
fn run_library(run: &std::path::Path) -> (Library, &'static str) {
    if let Ok(b) = std::fs::read(run.join("library.bin")) {
        return (Library::from_bytes(&b).expect("library.bin"), "library.bin");
    }
    let (h, w, cells) = read_footprints(&run.join("footprints.bin"));
    let dims = Dims::new(w, h).unwrap();
    let mut lb = LibraryBuilder::new(dims)
        .fov(vec![1u8; w * h])
        .noise(vec![1.0; w * h])
        .background(SlowLoopConfig::default().background.clone());
    for (id, pix, val) in cells {
        if !val.iter().any(|&v| v > 0.0) {
            continue;
        }
        let ys = pix.iter().map(|&q| q as usize / w);
        let xs = pix.iter().map(|&q| q as usize % w);
        let (y0, y1) = (ys.clone().min().unwrap(), ys.max().unwrap());
        let (x0, x1) = (xs.clone().min().unwrap(), xs.max().unwrap());
        let (fh, fw) = (y1 - y0 + 1, x1 - x0 + 1);
        let mut values = vec![0.0f32; fh * fw];
        for (&q, &v) in pix.iter().zip(&val) {
            let q = q as usize;
            values[(q / w - y0) * fw + (q % w - x0)] = v.max(0.0);
        }
        lb.push(Footprint {
            id: u64::from(id),
            y0,
            x0,
            height: fh,
            width: fw,
            values,
        });
    }
    let mut flat = GlowFlattener::new(&FovMask::full(dims), &FlattenConfig::default()).unwrap();
    (lb.build(&mut flat).unwrap(), "footprints.bin")
}

fn windows(run: &std::path::Path, max_windows: usize) {
    let (lib, source) = run_library(run);
    let mut files: Vec<PathBuf> = std::fs::read_dir(run.join("factors"))
        .expect("factors/")
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "fac"))
        .collect();
    files.sort();
    files.truncate(max_windows);
    let wfs = files
        .iter()
        .map(|f| WindowFactors::from_bytes(&std::fs::read(f).unwrap()).expect("a factor file"));
    let cfg = SlowLoopConfig::default();
    let rep = window_bench(Arc::new(lib), wfs, &cfg).expect("window bench");
    println!(
        "# library {source}, cells {}, disk_px_mean {:.0}, neighbours_mean {:.1}, plan_setup_ms {:.2}",
        rep.cells, rep.disk_px_mean, rep.neighbours_mean, rep.setup_ms
    );
    println!(
        "start\tframes\tfitting\tmean_rank\tsolve_ms\trebuild_ms\tshipped_ms\tfactor_ms\tratio"
    );
    let (mut fit, mut sh, mut fa, mut rb, mut so) = (0usize, 0.0, 0.0, 0.0, 0.0);
    for r in &rep.rows {
        println!(
            "{}\t{}\t{}\t{:.2}\t{:.2}\t{:.2}\t{:.2}\t{:.2}\t{:.2}",
            r.start,
            r.frames,
            r.fitting,
            r.mean_rank,
            r.solve_ms,
            r.rebuild_ms,
            r.shipped_ms,
            r.factor_ms,
            r.shipped_ms / r.factor_ms
        );
        fit += r.fitting;
        sh += r.shipped_ms;
        fa += r.factor_ms;
        rb += r.rebuild_ms;
        so += r.solve_ms;
    }
    let nw = rep.rows.len().max(1) as f64;
    let ff = fit.max(1) as f64;
    println!(
        "total: windows {} fitting_frames {fit}; per window ms: solve {:.2} rebuild {:.2} shipped {:.2} factor {:.2}; \
         per fitting frame ms: shipped {:.4} factor {:.4}; ratio {:.2}",
        rep.rows.len(),
        so / nw,
        rb / nw,
        sh / nw,
        fa / nw,
        sh / ff,
        fa / ff,
        sh / fa
    );
    let q = |mut v: Vec<f64>, f: f64| -> f64 {
        v.retain(|x| x.is_finite());
        if v.is_empty() {
            return f64::NAN;
        }
        v.sort_by(f64::total_cmp);
        v[((v.len() - 1) as f64 * f).round() as usize]
    };
    let a = &rep.agreement;
    let measures: [(&str, Vec<f64>); 7] = [
        ("r", a.iter().map(|x| x.r).collect()),
        ("rc", a.iter().map(|x| x.rc).collect()),
        ("half_r", a.iter().map(|x| x.half_r).collect()),
        ("half_rc", a.iter().map(|x| x.half_rc).collect()),
        ("estimate", a.iter().map(|x| x.estimate).collect()),
        ("1-cosine", a.iter().map(|x| 1.0 - x.cosine).collect()),
        ("moments", a.iter().map(|x| x.moments).collect()),
    ];
    for (name, v) in measures {
        let n = v.iter().filter(|x| x.is_finite()).count();
        println!(
            "agree {name}: median {:.2e} p99 {:.2e} max {:.2e} (n {n})",
            q(v.clone(), 0.5),
            q(v.clone(), 0.99),
            q(v, 1.0)
        );
    }
}

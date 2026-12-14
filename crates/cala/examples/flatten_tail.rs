//! Characterises the flattener's low-pass and what the library build's
//! canvas packing does with it (tools/cala-eval/results/2026-11-29-flatten-tail.md).
//!
//! ```text
//! cargo run --release --example flatten_tail -- <sim dir with oracle.bin>
//! ```
//!
//! Prints: the low-pass impulse response against a Gaussian by distance, the
//! plane residual at a round FOV's edge, the moat's share of a filtered
//! footprint, and the difference between [`LibraryBuilder::build`] (every
//! footprint on its own window) and every footprint filtered on the whole
//! frame.

// Eval and test code: std's transcendental functions are allowed here (`clippy.toml`).
#![allow(clippy::disallowed_methods)]

#[path = "common/oracle.rs"]
mod oracle;

use calab_cala::preprocess::flatten::{FlattenConfig, GlowFlattener};
use calab_cala::preprocess::fov::FovMask;
use calab_cala::preprocess::{Dims, PreprocessError};
use calab_cala::trace::{Library, LibraryBuilder, LinearFilter};
use std::path::PathBuf;
use std::time::Instant;

/// The flattener without its windowed apply: [`LinearFilter::apply_window`]
/// falls back to the whole frame.
struct FullFrame<'a>(&'a mut GlowFlattener);

impl LinearFilter for FullFrame<'_> {
    fn dims(&self) -> Dims {
        self.0.dims()
    }
    fn lowpass_sigma_px(&self) -> f32 {
        self.0.sigma()
    }
    fn apply(&mut self, frame: &mut [f32]) -> Result<(), PreprocessError> {
        self.0.apply(frame).map(|_| ())
    }
}

/// Largest difference of filtered columns and of moat block means between
/// two libraries of the same footprints, per cell, relative to the cell's
/// column scale (its largest unfiltered or filtered magnitude).
fn library_diff(a: &Library, b: &Library) -> (Vec<f32>, Vec<f32>) {
    let (mut col, mut moat) = (Vec::new(), Vec::new());
    for s in 0..a.len() {
        let (fa, fb) = (a.filtered(s).1, b.filtered(s).1);
        let (la, lb) = (a.lowpass(s).1, b.lowpass(s).1);
        let scale = a
            .unfiltered(s)
            .1
            .iter()
            .chain(fa)
            .fold(0.0f32, |m, v| m.max(v.abs()));
        let d = |x: &[f32], y: &[f32]| {
            x.iter()
                .zip(y)
                .fold(0.0f32, |m, (u, v)| m.max((u - v).abs()))
                / scale
        };
        col.push(d(fa, fb));
        moat.push(d(la, lb));
    }
    (col, moat)
}

fn quantiles(v: &[f32]) -> String {
    let mut s = v.to_vec();
    s.sort_by(|a, b| a.total_cmp(b));
    let q = |p: f64| s[((s.len() - 1) as f64 * p).round() as usize];
    format!(
        "median {:.2e}  p90 {:.2e}  max {:.2e}",
        q(0.5),
        q(0.9),
        q(1.0)
    )
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let sim = PathBuf::from(args.get(1).expect("sim dir"));
    let o = oracle::read_oracle(&sim.join("oracle.bin"));
    let dims = o.dims;
    let (h, w) = (dims.height, dims.width);
    let cfg = FlattenConfig::default();
    let sigma = cfg.sigma();
    let (cy, cx) = (h / 2, w / 2);
    let disk: Vec<u8> = (0..h * w)
        .map(|i| {
            let (dy, dx) = ((i / w) as f32 - cy as f32, (i % w) as f32 - cx as f32);
            u8::from(dy * dy + dx * dx <= (0.47 * w as f32).powi(2))
        })
        .collect();
    let full = FovMask::full(dims);
    let round = FovMask::from_mask(dims, &disk).unwrap();

    // 1. Impulse response of the low-pass, full FOV, impulse at the centre.
    let mut fl = GlowFlattener::new(&full, &cfg).unwrap();
    let mut img = vec![0.0f32; h * w];
    img[cy * w + cx] = 1.0;
    fl.apply(&mut img).unwrap();
    let low = |y: usize, x: usize| {
        if (y, x) == (cy, cx) {
            1.0 - img[y * w + x]
        } else {
            -img[y * w + x]
        }
    };
    let peak = low(cy, cx);
    println!("# 1. low-pass impulse response / its peak (sigma {sigma} px, peak {peak:.3e})");
    println!("k_sigma\talong_axis\tdiagonal\tring_max\tgaussian");
    for k in [1.0f32, 2.0, 3.0, 4.0, 5.0, 6.0, 8.0, 10.0, 12.0, 14.0] {
        let d = (k * sigma).round() as usize;
        let dd = (k * sigma / std::f32::consts::SQRT_2).round() as usize;
        let mut ring = 0.0f32;
        for y in 0..h {
            for x in 0..w {
                let r = ((y as f32 - cy as f32).powi(2) + (x as f32 - cx as f32).powi(2)).sqrt();
                if (r - k * sigma).abs() <= 0.5 {
                    ring = ring.max(low(y, x).abs());
                }
            }
        }
        let on = |y: usize, x: usize| {
            if y < h && x < w {
                low(y, x) / peak
            } else {
                f32::NAN
            }
        };
        println!(
            "{k}\t{:+.3e}\t{:+.3e}\t{:.3e}\t{:.3e}",
            on(cy, cx + d),
            on(cy + dd, cx + dd),
            ring / peak,
            (-0.5 * k * k).exp()
        );
    }

    // 2. A plane on a round FOV: the residual the plane fit leaves.
    let mut fr = GlowFlattener::new(&round, &cfg).unwrap();
    let mut plane: Vec<f32> = (0..h * w)
        .map(|i| 100.0 + 0.5 * (i % w) as f32 + 0.3 * (i / w) as f32)
        .collect();
    fr.apply(&mut plane).unwrap();
    let (mut worst, mut inner) = (0.0f32, 0.0f32);
    for i in 0..h * w {
        if disk[i] != 0 {
            let r = (((i / w) as f32 - cy as f32).powi(2) + ((i % w) as f32 - cx as f32).powi(2))
                .sqrt();
            worst = worst.max(plane[i].abs());
            if r < 0.47 * w as f32 - 3.0 * sigma {
                inner = inner.max(plane[i].abs());
            }
        }
    }
    println!("# 2. plane 100 + 0.5 x + 0.3 y on a round FOV: max |out| {worst:.3e} (edge), {inner:.3e} (3 sigma inside)");

    // 3. Libraries of the detectable GT footprints, round FOV.
    let fps: Vec<_> = o
        .units
        .iter()
        .filter(|u| {
            let (dy, dx) = (u.center.0 - cy as f32, u.center.1 - cx as f32);
            u.detectable && (dy * dy + dx * dx).sqrt() < 0.47 * w as f32 - sigma
        })
        .map(|u| u.full.clone())
        .enumerate()
        .map(|(i, mut f)| {
            f.id = i as u64;
            f
        })
        .collect();
    let builder = || {
        let mut b = LibraryBuilder::new(dims).fov(disk.clone());
        for f in &fps {
            b.push(f.clone());
        }
        b
    };
    let t = Instant::now();
    let alone = builder().build(&mut FullFrame(&mut fr)).unwrap();
    let t_alone = t.elapsed().as_secs_f64() * 1e3;
    let t = Instant::now();
    let lib = builder().build(&mut fr).unwrap();
    let t_lib = t.elapsed().as_secs_f64() * 1e3;
    let (c, m) = library_diff(&alone, &lib);
    println!(
        "# 3. {} footprints: build {t_lib:.0} ms; each filtered on the whole frame {t_alone:.0} ms",
        fps.len()
    );
    println!("largest difference per cell, over its column scale");
    println!("filtered column: {}", quantiles(&c));
    println!("moat block means: {}", quantiles(&m));

    // 4. The moat's share: energy and sum of H a on the support, in the
    // moat blocks (exact pixels), and beyond them, per cell filtered alone.
    let b = alone.block_px();
    let gw = w.div_ceil(b);
    let (mut e_blocks, mut e_beyond, mut s_beyond, mut e_within) = (vec![], vec![], vec![], vec![]);
    for s in (0..alone.len()).step_by((alone.len() / 40).max(1)) {
        let (pix, raw) = alone.unfiltered(s);
        let mut im = vec![0.0f32; h * w];
        for (&p, &v) in pix.iter().zip(raw) {
            im[p as usize] = v;
        }
        fr.apply(&mut im).unwrap();
        let on: std::collections::HashSet<u32> = pix.iter().copied().collect();
        let (blks, lv) = alone.lowpass(s);
        let (mut es, mut em, mut eb, mut sm, mut sb, mut ew) =
            (0.0f64, 0.0f64, 0.0f64, 0.0f64, 0.0f64, 0.0f64);
        for (q, &v) in im.iter().enumerate() {
            let v = f64::from(v);
            if on.contains(&(q as u32)) {
                es += v * v;
            } else {
                let bq = ((q / w / b) * gw + (q % w) / b) as u32;
                match blks.binary_search(&bq) {
                    Ok(j) => {
                        em += v * v;
                        sm += v;
                        ew += (v + f64::from(lv[j])).powi(2);
                    }
                    Err(_) => {
                        eb += v * v;
                        sb += v;
                    }
                }
            }
        }
        let tot = es + em + eb;
        e_blocks.push((em / tot) as f32);
        e_beyond.push((eb / tot) as f32);
        e_within.push((ew / em.max(1e-30)) as f32);
        s_beyond.push((sb / (sm + sb)) as f32);
    }
    println!("# 4. share of a filtered footprint (energy of H a over the FOV)");
    println!("moat blocks: {}", quantiles(&e_blocks));
    println!("beyond the moat blocks: {}", quantiles(&e_beyond));
    println!(
        "within-block variation / moat energy: {}",
        quantiles(&e_within)
    );
    println!(
        "sum beyond the blocks / sum of the whole moat: {}",
        quantiles(&s_beyond)
    );
}

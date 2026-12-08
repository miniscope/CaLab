// Index loops over cells and frames read more clearly here.
#![allow(clippy::needless_range_loop)]

use super::*;
use crate::preprocess::flatten::{FlattenConfig, GlowFlattener};
use crate::preprocess::fov::FovMask;
use crate::test_rng::LcgBoxMuller;
use crate::trace::{BackgroundModel, Footprint, IdentityFilter, LibraryBuilder};

const W: usize = 64;
const H: usize = 48;

fn gauss(id: u64, cy: usize, cx: usize, s: f32) -> Footprint {
    let r = 6usize;
    let mut values = Vec::new();
    for y in 0..2 * r + 1 {
        for x in 0..2 * r + 1 {
            let (dy, dx) = (y as f32 - r as f32, x as f32 - r as f32);
            let v = (-(dy * dy + dx * dx) / (2.0 * s * s)).exp();
            values.push(if v > 0.05 { v } else { 0.0 });
        }
    }
    Footprint {
        id,
        y0: cy - r,
        x0: cx - r,
        height: 2 * r + 1,
        width: 2 * r + 1,
        values,
    }
}

/// Noise σ varies over the frame so the weights matter.
fn sigma_map() -> Vec<f32> {
    (0..W * H)
        .map(|p| 0.5 + (p % W) as f32 / W as f32)
        .collect()
}

/// Two overlapping cells and one isolated; with `flat`, filtered by a
/// flattener, so each column carries a moat.
fn library_with(flat: bool) -> Arc<Library> {
    let dims = Dims::new(W, H).unwrap();
    let mut b = LibraryBuilder::new(dims)
        .noise(sigma_map())
        .background(BackgroundModel::None)
        .version(1);
    for f in [
        gauss(1, 20, 20, 2.5),
        gauss(2, 20, 25, 2.5),
        gauss(3, 30, 48, 2.5),
    ] {
        b.push(f);
    }
    let lib = if flat {
        let cfg = FlattenConfig {
            cell_diameter_px: 4.0,
            ..FlattenConfig::default()
        };
        b.build(&mut GlowFlattener::new(&FovMask::full(dims), &cfg).unwrap())
    } else {
        b.build(&mut IdentityFilter(dims))
    };
    Arc::new(lib.unwrap())
}

fn library() -> Arc<Library> {
    library_with(false)
}

struct Frame {
    rows: Vec<[f32; 6]>,
    placebo: Vec<f32>,
}

struct Dump {
    placebo_centres: Vec<(f32, f32)>,
    v: Vec<f32>,
    v_loc: Vec<f32>,
    v_bg: Vec<f32>,
    pairs: Vec<(u32, u32, f32)>,
    placebo_v: Vec<f32>,
    frames: Vec<Frame>,
    footprints: Vec<(u8, u32)>,
}

struct Rd<'a>(&'a [u8]);

impl Rd<'_> {
    fn take(&mut self, n: usize) -> &[u8] {
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        a
    }
    fn u32(&mut self) -> u32 {
        u32::from_le_bytes(self.take(4).try_into().unwrap())
    }
    fn u64(&mut self) -> u64 {
        u64::from_le_bytes(self.take(8).try_into().unwrap())
    }
    fn f32(&mut self) -> f32 {
        f32::from_le_bytes(self.take(4).try_into().unwrap())
    }
    fn f32s(&mut self, n: usize) -> Vec<f32> {
        (0..n).map(|_| self.f32()).collect()
    }
}

fn read(path: &Path) -> Dump {
    let bytes = std::fs::read(path).unwrap();
    let mut r = Rd(&bytes);
    assert_eq!(r.take(8), b"CALAEV01");
    r.u32();
    r.u32();
    r.f32s(6);
    let np = r.u32() as usize;
    let placebo_centres = (0..np).map(|_| (r.f32(), r.f32())).collect();
    let mut d = Dump {
        placebo_centres,
        v: Vec::new(),
        v_loc: Vec::new(),
        v_bg: Vec::new(),
        pairs: Vec::new(),
        placebo_v: Vec::new(),
        frames: Vec::new(),
        footprints: Vec::new(),
    };
    let mut k = 0;
    while !r.0.is_empty() {
        let tag = r.take(1)[0];
        match tag {
            b'V' => {
                r.u64();
                r.u64();
                k = r.u32() as usize;
                (0..k).for_each(|_| {
                    r.u32();
                });
                d.v = r.f32s(k);
                d.v_loc = r.f32s(k);
                d.v_bg = r.f32s(k);
                let n = r.u32() as usize;
                d.pairs = (0..n).map(|_| (r.u32(), r.u32(), r.f32())).collect();
                d.placebo_v = r.f32s(np);
            }
            b'F' => {
                r.u64();
                let rows = (0..k)
                    .map(|_| {
                        let v = r.f32s(6);
                        [v[0], v[1], v[2], v[3], v[4], v[5]]
                    })
                    .collect();
                let placebo = r.f32s(np);
                d.frames.push(Frame { rows, placebo });
            }
            b'B' | b'D' | b'E' => {
                r.u64();
                let id = r.u32();
                r.f32s(2);
                let n = r.u32() as usize;
                r.take(8 * n);
                d.footprints.push((tag, id));
            }
            t => panic!("unknown record {t}"),
        }
    }
    d
}

/// Dense weighted least squares over the library's filtered columns.
fn dense_lsq(lib: &Library, y: &[f32]) -> Vec<f64> {
    let k = lib.len();
    let sig = sigma_map();
    let mut cols = vec![vec![0.0f64; W * H]; k];
    for s in 0..k {
        let mut img = vec![0.0f32; W * H];
        lib.add_columns(&[(s, 1.0)], &mut img).unwrap();
        for (c, &x) in cols[s].iter_mut().zip(&img) {
            *c = f64::from(x);
        }
    }
    let wt: Vec<f64> = sig.iter().map(|&s| 1.0 / f64::from(s * s)).collect();
    let mut g = vec![0.0f64; k * k];
    let mut b = vec![0.0f64; k];
    for i in 0..k {
        for p in 0..W * H {
            b[i] += cols[i][p] * wt[p] * f64::from(y[p]);
            for j in 0..k {
                g[i * k + j] += cols[i][p] * wt[p] * cols[j][p];
            }
        }
    }
    let l = cholesky(&g, k);
    chol_solve(&l, k, &mut b);
    b
}

fn record(frames: &[Vec<f32>], lib: &Arc<Library>, tag: &str) -> Dump {
    let dir = std::env::temp_dir().join(format!("cala-evidence-{tag}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let mut rec = EvidenceRecorder::new(&dir, EvidenceConfig::new(8.0, 30.0), lib).unwrap();
    for (t, y) in frames.iter().enumerate() {
        rec.frame(t as u64, y, lib).unwrap();
    }
    rec.finish(frames.len() as u64).unwrap();
    let d = read(&dir.join("evidence.bin"));
    std::fs::remove_dir_all(&dir).unwrap();
    d
}

fn model(lib: &Library, c: &[f32]) -> Vec<f32> {
    let mut y = vec![0.0f32; W * H];
    let coefs: Vec<(usize, f32)> = c.iter().copied().enumerate().collect();
    lib.add_columns(&coefs, &mut y).unwrap();
    y
}

#[test]
fn partial_coordinates_match_a_dense_solve() {
    for flat in [false, true] {
        partial_coordinates_match_a_dense_solve_on(library_with(flat));
    }
}

fn partial_coordinates_match_a_dense_solve_on(lib: Arc<Library>) {
    let mut rng = LcgBoxMuller(7);
    let sig = sigma_map();
    let mut frames = Vec::new();
    for t in 0..5 {
        let mut y = model(&lib, &[3.0, 1.0 + t as f32, 0.5]);
        for (v, s) in y.iter_mut().zip(&sig) {
            *v += s * rng.normal();
        }
        frames.push(y);
    }
    let d = record(&frames, &lib, "dense");
    assert_eq!(d.frames.len(), 5);
    for (f, y) in d.frames.iter().zip(&frames) {
        let u = dense_lsq(&lib, y);
        for s in 0..3 {
            let got = f64::from(f.rows[s][0]);
            assert!(
                (got - u[s]).abs() < 1e-3 * (1.0 + u[s].abs()),
                "{got} vs {}",
                u[s]
            );
        }
    }
    // One overlapping pair (slots 0 and 1), with a negative covariance.
    assert_eq!(d.pairs.len(), 1);
    assert_eq!((d.pairs[0].0, d.pairs[0].1), (0, 1));
    assert!(d.pairs[0].2 < 0.0);
    // Births at the first library, the end at finish.
    assert_eq!(d.footprints.iter().filter(|f| f.0 == b'B').count(), 3);
    assert_eq!(d.footprints.iter().filter(|f| f.0 == b'E').count(), 3);
}

#[test]
fn noise_free_frames_give_exact_coordinates_and_no_misfit() {
    let lib = library();
    let c = [2.0f32, 0.7, 4.0];
    let d = record(&[model(&lib, &c)], &lib, "exact");
    for s in 0..3 {
        let row = d.frames[0].rows[s];
        for k in 0..3 {
            assert!(
                (row[k] - c[s]).abs() < 1e-3,
                "slot {s} coordinate {k}: {}",
                row[k]
            );
        }
        for k in 3..6 {
            assert!(row[k].abs() < 1e-3, "slot {s} misfit {}: {}", k - 3, row[k]);
        }
    }
    // Placebos away from the cells read zero on a frame that is cells only.
    let far = d
        .placebo_centres
        .iter()
        .position(|&(y, x)| (y - 40.0).abs() < 7.0 && (x - 8.0).abs() < 7.0)
        .expect("a placebo in the empty corner");
    assert!(d.frames[0].placebo[far].abs() < 1e-4);
}

#[test]
fn null_coordinates_have_their_predicted_variances() {
    let lib = library();
    let mut rng = LcgBoxMuller(11);
    let sig = sigma_map();
    let n = 3000;
    let frames: Vec<Vec<f32>> = (0..n)
        .map(|_| sig.iter().map(|s| s * rng.normal()).collect())
        .collect();
    let d = record(&frames, &lib, "null");
    let var = |f: &dyn Fn(&Frame) -> f64| -> f64 {
        d.frames.iter().map(|x| f(x).powi(2)).sum::<f64>() / n as f64
    };
    for s in 0..3 {
        let vu = var(&|x| f64::from(x.rows[s][0]));
        assert!(
            (vu / f64::from(d.v[s]) - 1.0).abs() < 0.1,
            "u slot {s}: {vu}"
        );
        let vb = var(&|x| f64::from(x.rows[s][2]));
        assert!(
            (vb / f64::from(d.v_bg[s]) - 1.0).abs() < 0.1,
            "u_bg slot {s}: {vb}"
        );
        // The background difference is independent of u_loc, with variance
        // v_bg − v_loc.
        let dv = var(&|x| f64::from(x.rows[s][1] - x.rows[s][2]));
        let want = f64::from(d.v_bg[s] - d.v_loc[s]);
        assert!(
            (dv / want - 1.0).abs() < 0.1,
            "difference slot {s}: {dv} vs {want}"
        );
        let cross = d
            .frames
            .iter()
            .map(|x| f64::from(x.rows[s][1]) * f64::from(x.rows[s][1] - x.rows[s][2]))
            .sum::<f64>()
            / n as f64;
        assert!(
            cross.abs() < 0.1 * (want * f64::from(d.v_loc[s])).sqrt(),
            "cross {cross}"
        );
        for k in 3..6 {
            let vm = var(&|x| f64::from(x.rows[s][k]));
            assert!(
                (vm - 1.0).abs() < 0.1,
                "misfit slot {s} mode {}: {vm}",
                k - 3
            );
        }
    }
    for p in 0..d.placebo_centres.len() {
        let vp = var(&|x| f64::from(x.placebo[p]));
        assert!(
            (vp / f64::from(d.placebo_v[p]) - 1.0).abs() < 0.1,
            "placebo {p}: {vp}"
        );
    }
}

#[test]
fn a_shifted_cell_shows_in_its_shift_modes() {
    // The frame holds cell 3 moved by one pixel in x: its coordinate keeps
    // most of the light, and the x-derivative mode carries the misfit.
    let lib = library();
    let (p, v) = lib.filtered(2);
    let mut y = vec![0.0f32; W * H];
    for (&q, &x) in p.iter().zip(v) {
        y[q as usize + 1] += 10.0 * x;
    }
    let d = record(&[y], &lib, "shift");
    let row = d.frames[0].rows[2];
    assert!(row[3].abs() > 5.0 * row[4].abs(), "{row:?}");
    assert!(row[3].abs() > 3.0, "{row:?}");
}

#[test]
fn a_level_over_the_moat_barely_moves_the_coordinates() {
    // The full column (support and moat) sums to about zero, so a constant
    // level adds little to a cell's coordinate; the support alone would
    // read it as light. The frame edge cuts part of the moat here, so the
    // cancellation is partial.
    let lib = library_with(true);
    let c = [2.0f32, 0.7, 4.0];
    let y = model(&lib, &c);
    let lifted: Vec<f32> = y.iter().map(|v| v + 1.0).collect();
    let d = record(&[y, lifted], &lib, "level");
    let (p, v) = lib.filtered(2);
    let sig = sigma_map();
    let (mut num, mut den) = (0.0f32, 0.0f32);
    for (&q, &h) in p.iter().zip(v) {
        let w = 1.0 / (sig[q as usize] * sig[q as usize]);
        num += h * w;
        den += h * h * w;
    }
    let on_support = num / den;
    let moved = d.frames[1].rows[2][0] - d.frames[0].rows[2][0];
    assert!(
        moved.abs() < 0.4 * on_support,
        "a unit level moved the isolated cell by {moved}, the support alone by {on_support}"
    );
}

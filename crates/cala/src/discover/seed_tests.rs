//! Seeding from an export's footprints and Apply (`seed.rs`).

use std::sync::Arc;

use super::seed::{
    align, check_rebuild, library_of, place, AlignMethod, ExportBuffers, ExportFootprints,
    Placement, REBUILD_TOLERANCE,
};
use super::*;
use crate::motion::session::{SessionAlignConfig, SessionTransform};
use crate::params::engine::Engine;
use crate::params::resolve::Context;
use crate::params::CalaParams;
use crate::preprocess::flatten::{FlattenConfig, GlowFlattener};
use crate::preprocess::fov::FovMask;
use crate::test_rng::Lcg;
use crate::trace::{Footprint, LibraryBuilder, SolverConfig, TraceEngine};

const N: usize = 96;

fn dims() -> Dims {
    Dims::new(N, N).unwrap()
}

fn flattener() -> GlowFlattener {
    let cfg = FlattenConfig {
        cell_diameter_px: 10.0,
        ..FlattenConfig::default()
    };
    GlowFlattener::new(&FovMask::full(dims()), &cfg).unwrap()
}

fn config() -> SlowLoopConfig {
    SlowLoopConfig {
        tile_px: 48,
        frames_per_tile: 200,
        commit_interval_frames: 20,
        ..SlowLoopConfig::default()
    }
}

/// Gaussian soma (σ 2.5 px, peak 1).
fn blob(id: u64, cy: f32, cx: f32) -> Footprint {
    let r = 12usize;
    let (y0, x0) = (cy as usize - r, cx as usize - r);
    let side = 2 * r + 1;
    let mut values = vec![0.0f32; side * side];
    for y in 0..side {
        for x in 0..side {
            let (dy, dx) = ((y0 + y) as f32 - cy, (x0 + x) as f32 - cx);
            values[y * side + x] = (-(dy * dy + dx * dx) / (2.0 * 2.5 * 2.5)).exp();
        }
    }
    Footprint {
        id,
        y0,
        x0,
        height: side,
        width: side,
        values,
    }
}

/// The filtered movie of sparse transients on `cells` plus unit noise.
fn movie(cells: &[Footprint], t: usize, seed: u64) -> Vec<f32> {
    let n_px = N * N;
    let mut flat = flattener();
    let filt: Vec<Vec<f32>> = cells
        .iter()
        .map(|fp| {
            let mut img = vec![0.0f32; n_px];
            for y in 0..fp.height {
                for x in 0..fp.width {
                    img[(fp.y0 + y) * N + fp.x0 + x] = fp.values[y * fp.width + x];
                }
            }
            flat.apply(&mut img).unwrap();
            img
        })
        .collect();
    let mut rng = Lcg(seed);
    let mut level = vec![0.0f32; cells.len()];
    let mut out = vec![0.0f32; t * n_px];
    for k in 0..t {
        let f = &mut out[k * n_px..(k + 1) * n_px];
        for v in f.iter_mut() {
            *v = rng.normal();
        }
        for (c, img) in filt.iter().enumerate() {
            level[c] *= 0.8;
            if rng.next() < 0.03 {
                level[c] += 8.0 * (0.7 + 0.6 * rng.next());
            }
            if level[c] != 0.0 {
                for (o, &a) in f.iter_mut().zip(img) {
                    *o += a * level[c];
                }
            }
        }
    }
    out
}

/// A noise map that is not flat, so the rebuild has to use the right one.
fn noise_map() -> Vec<f32> {
    (0..N * N)
        .map(|g| 1.0 + 0.2 * ((g % N) as f32 / N as f32) + 0.1 * ((g / N) as f32 / N as f32))
        .collect()
}

/// Discover over the movie, from an empty library; the final library.
fn discover(m: &[f32], t: usize) -> Arc<Library> {
    let n_px = N * N;
    let mut slow =
        SlowLoop::new(dims(), vec![1; n_px], noise_map(), flattener(), config()).unwrap();
    let lib0 = slow.finalize().unwrap();
    let mut eng = TraceEngine::new(lib0, SolverConfig::default()).unwrap();
    for k in 0..t {
        let f = &m[k * n_px..(k + 1) * n_px];
        let tr = eng.process(f).unwrap();
        let lib = eng.library().clone();
        slow.observe(f, &lib, &tr).unwrap();
        if let Some(l) = slow.step(5_000_000).unwrap() {
            eng.set_library(l).unwrap();
        }
    }
    slow.finalize().unwrap()
}

fn cells() -> Vec<Footprint> {
    vec![
        blob(1, 24.0, 24.0),
        blob(2, 26.0, 66.0),
        blob(3, 66.0, 30.0),
        blob(4, 60.0, 64.0),
    ]
}

/// Library bytes with the version field cleared.
fn bytes_sans_version(lib: &Library) -> Vec<u8> {
    let mut b = lib.to_bytes();
    b[8..16].fill(0);
    b
}

fn traces_of(lib: Arc<Library>, m: &[f32], t: usize) -> Vec<f32> {
    let n_px = N * N;
    let mut eng = TraceEngine::new(lib, SolverConfig::default()).unwrap();
    let mut out = Vec::new();
    for k in 0..t {
        let tr = eng.process(&m[k * n_px..(k + 1) * n_px]).unwrap();
        out.extend_from_slice(&tr.traces);
    }
    out
}

/// The self-check of an export: its arrays, placed at the identity against
/// the same calibration, give back the final library bit for bit, by the
/// library builder (Apply) and through the slow loop (a seeded run), and the
/// same traces.
#[test]
fn export_arrays_rebuild_the_final_library_bit_for_bit() {
    let t = 900;
    let m = movie(&cells(), t, 7);
    let lib = discover(&m, t);
    assert!(lib.len() >= 3, "found {} cells", lib.len());
    let mut buf = ExportBuffers::default();
    let src = ExportFootprints::of_library(&lib, &mut buf);
    let fov = lib.fov_mask().to_vec();
    let placed = place(
        &src,
        |_| true,
        &Placement::identity(dims()),
        dims(),
        &fov,
        lib.block_px(),
    )
    .unwrap();
    assert!(placed.dropped.is_empty());
    assert_eq!(placed.cells.len(), lib.len());
    // Apply: the builder, against the final library's calibration.
    let builder = LibraryBuilder::new(dims())
        .fov(fov.clone())
        .noise(lib.noise_map().to_vec())
        .background(config().background.clone())
        .version(lib.version());
    let apply = library_of(&placed.cells, builder, &mut flattener()).unwrap();
    assert_eq!(apply.to_bytes(), lib.to_bytes());
    let check = check_rebuild(&lib, &apply).unwrap();
    assert!(check.passes() && check.max_relative == 0.0, "{check:?}");
    // A seeded run: the slow loop's cells, published.
    let mut slow =
        SlowLoop::new(dims(), fov, lib.noise_map().to_vec(), flattener(), config()).unwrap();
    let ids = slow.seed_placed(&placed.cells).unwrap();
    assert_eq!(ids, lib.ids());
    let seeded = slow.finalize().unwrap();
    assert_eq!(bytes_sans_version(&seeded), bytes_sans_version(&lib));
    let (a, b) = (traces_of(lib.clone(), &m, 200), traces_of(seeded, &m, 200));
    assert!(a.iter().zip(&b).all(|(x, y)| x.to_bits() == y.to_bits()));
}

/// The rebuild check catches a placement off by one pixel: the exact part
/// (support) fails, and the filtered columns differ by far more than the
/// rebuild tolerance.
#[test]
fn a_rebuild_one_pixel_off_fails_the_check() {
    let t = 900;
    let m = movie(&cells(), t, 7);
    let lib = discover(&m, t);
    let mut buf = ExportBuffers::default();
    let src = ExportFootprints::of_library(&lib, &mut buf);
    let fov = lib.fov_mask().to_vec();
    for (dy, dx) in [(-1.0, 0.0), (0.0, 1.0)] {
        let at = Placement {
            transform: SessionTransform {
                rotation_deg: 0.0,
                dy,
                dx,
            },
            ..Placement::identity(dims())
        };
        let placed = place(&src, |_| true, &at, dims(), &fov, lib.block_px()).unwrap();
        assert!(placed.dropped.is_empty());
        let builder = LibraryBuilder::new(dims())
            .fov(fov.clone())
            .noise(lib.noise_map().to_vec())
            .background(config().background.clone())
            .version(lib.version());
        let moved = library_of(&placed.cells, builder, &mut flattener()).unwrap();
        let check = check_rebuild(&lib, &moved).unwrap();
        assert!(!check.passes(), "{check:?}");
        assert!(
            check.first_failure.as_deref().unwrap().contains("support"),
            "{check:?}"
        );
        assert!(
            check.max_relative > 1e4 * REBUILD_TOLERANCE,
            "{} vs tolerance {REBUILD_TOLERANCE}",
            check.max_relative
        );
    }
}

/// Without the skirts (an export from before skirts were written) the rebuild
/// differs exactly when the run measured a skirt.
#[test]
fn a_rebuild_without_skirts_differs_only_where_skirts_were_measured() {
    let t = 900;
    let m = movie(&cells(), t, 7);
    let lib = discover(&m, t);
    let mut buf = ExportBuffers::default();
    let mut src = ExportFootprints::of_library(&lib, &mut buf);
    let measured = (0..lib.len()).any(|s| !lib.skirt(s).0.is_empty());
    src.skirt_starts = &[];
    src.skirt_blocks = &[];
    src.skirt_values = &[];
    let fov = lib.fov_mask().to_vec();
    let placed = place(
        &src,
        |_| true,
        &Placement::identity(dims()),
        dims(),
        &fov,
        lib.block_px(),
    )
    .unwrap();
    let builder = LibraryBuilder::new(dims())
        .fov(fov)
        .noise(lib.noise_map().to_vec())
        .background(config().background.clone())
        .version(lib.version());
    let plain = library_of(&placed.cells, builder, &mut flattener()).unwrap();
    assert_eq!(plain.to_bytes() == lib.to_bytes(), !measured);
}

fn one_cell_export<'a>(lib: &Library, buf: &'a mut ExportBuffers) -> ExportFootprints<'a> {
    ExportFootprints::of_library(lib, buf)
}

fn given(fps: &[Footprint]) -> Library {
    let mut b = LibraryBuilder::new(dims()).fov(vec![1; N * N]);
    for fp in fps {
        b.push(fp.clone());
    }
    b.build(&mut flattener()).unwrap()
}

/// A whole-pixel shift moves every support pixel and the centre by the
/// shift, values unchanged; the session transform's sign: the new session
/// shows the content at `+s` when `t = -s`.
#[test]
fn a_whole_pixel_shift_moves_footprints_exactly() {
    let lib = given(&[blob(5, 40.0, 40.0)]);
    let mut buf = ExportBuffers::default();
    let src = one_cell_export(&lib, &mut buf);
    let at = Placement {
        transform: SessionTransform {
            rotation_deg: 0.0,
            dy: -3.0,
            dx: -5.0,
        },
        ..Placement::identity(dims())
    };
    assert_eq!(at.whole_shift(), Some((3, 5)));
    let p = place(&src, |_| true, &at, dims(), &vec![1; N * N], lib.block_px()).unwrap();
    assert_eq!(p.cells.len(), 1);
    let c = &p.cells[0];
    let ((cy, cx), r) = lib.support(0);
    assert_eq!(c.center, (cy + 3.0, cx + 5.0));
    assert_eq!(c.radius, r);
    let (pix, raw) = lib.unfiltered(0);
    let fp = &c.footprint;
    for (&g, &v) in pix.iter().zip(raw) {
        let (y, x) = (g as usize / N + 3, g as usize % N + 5);
        assert_eq!(fp.values[(y - fp.y0) * fp.width + (x - fp.x0)], v);
    }
    // The same move through the general map.
    let (fy, fx) = at.forward(cy, cx);
    assert!((fy - (cy + 3.0)).abs() < 1e-4 && (fx - (cx + 5.0)).abs() < 1e-4);
    let (iy, ix) = at.inverse(fy, fx);
    assert!((iy - cy).abs() < 1e-4 && (ix - cx).abs() < 1e-4);
}

/// A cell whose centre leaves the frame, or lands outside the FOV, is
/// dropped and counted; a cell not selected is neither kept nor dropped.
#[test]
fn cells_leaving_the_frame_or_fov_are_dropped() {
    let lib = given(&[
        blob(1, 20.0, 20.0),
        blob(2, 50.0, 50.0),
        blob(3, 70.0, 20.0),
    ]);
    let mut buf = ExportBuffers::default();
    let src = one_cell_export(&lib, &mut buf);
    let at = Placement {
        transform: SessionTransform {
            rotation_deg: 0.0,
            dy: 0.0,
            dx: 25.0,
        },
        ..Placement::identity(dims())
    };
    // Cell 2 lands at x = 25, cell 3 at y = 70, x = -5 (out); cell 1 is not selected.
    let mut fov = vec![1u8; N * N];
    fov[50 * N + 25] = 0;
    let p = place(&src, |id| id != 1, &at, dims(), &fov, lib.block_px()).unwrap();
    assert!(p.cells.is_empty());
    assert_eq!(p.dropped, vec![2, 3]);
    let p = place(&src, |_| true, &at, dims(), &vec![1; N * N], lib.block_px()).unwrap();
    assert_eq!(
        p.cells.iter().map(|c| c.footprint.id).collect::<Vec<_>>(),
        vec![2]
    );
    assert_eq!(p.dropped, vec![1, 3]);
}

/// A rotation resamples (values stay >= 0, the centre follows the map) and
/// drops the skirt; a seeded cell keeps its id and a new cell gets one above
/// the largest seed id.
#[test]
fn rotated_seeds_keep_ids_and_new_cells_go_above() {
    let lib = given(&[blob(40, 30.0, 30.0), blob(7, 60.0, 60.0)]);
    let mut buf = ExportBuffers::default();
    let src = one_cell_export(&lib, &mut buf);
    let at = Placement {
        transform: SessionTransform {
            rotation_deg: 2.0,
            dy: 0.4,
            dx: -0.7,
        },
        ..Placement::identity(dims())
    };
    assert_eq!(at.whole_shift(), None);
    let p = place(&src, |_| true, &at, dims(), &vec![1; N * N], lib.block_px()).unwrap();
    assert_eq!(p.cells.len(), 2);
    for (k, c) in p.cells.iter().enumerate() {
        let ((cy, cx), _) = lib.support(k);
        let (fy, fx) = at.forward(cy, cx);
        assert_eq!(c.center, (fy, fx));
        assert!(c.skirt.is_empty());
        assert!(c.footprint.values.iter().all(|&v| v >= 0.0));
        assert!(c.footprint.values.iter().any(|&v| v > 0.5));
    }
    let n_px = N * N;
    let mut slow = SlowLoop::new(
        dims(),
        vec![1; n_px],
        vec![1.0; n_px],
        flattener(),
        config(),
    )
    .unwrap();
    let ids = slow.seed_placed(&p.cells).unwrap();
    assert_eq!(ids, vec![40, 7]);
    assert!(
        slow.seed_placed(&p.cells[..1]).is_err(),
        "a duplicate id is refused"
    );
    let mut fresh = blob(0, 30.0, 70.0);
    fresh.values.iter_mut().for_each(|v| *v *= 0.9);
    assert_eq!(slow.add_reviewed(&[fresh]).unwrap(), 1);
    let out = slow.finalize().unwrap();
    let new: Vec<u64> = out
        .ids()
        .iter()
        .copied()
        .filter(|&i| i != 40 && i != 7)
        .collect();
    assert_eq!(new.len(), 1);
    assert!(new[0] > 40, "new id {} above the seeds", new[0]);
}

/// The skirt follows a shift by whole blocks and is dropped otherwise.
#[test]
fn skirts_follow_whole_block_shifts_only() {
    let mut buf = ExportBuffers::default();
    let lib = given(&[blob(1, 40.0, 40.0)]);
    let mut src = one_cell_export(&lib, &mut buf);
    let b = lib.block_px();
    assert!(b > 0);
    let gw = N.div_ceil(b) as u32;
    let blocks = [5 * gw + 5, 5 * gw + 6];
    let values = [0.03f32, 0.02];
    let starts = [0u32, 2];
    src.skirt_starts = &starts;
    src.skirt_blocks = &blocks;
    src.skirt_values = &values;
    src.skirt_block_px = b;
    let shift = |dy: f32, dx: f32| Placement {
        transform: SessionTransform {
            rotation_deg: 0.0,
            dy: -dy,
            dx: -dx,
        },
        ..Placement::identity(dims())
    };
    let fov = vec![1u8; N * N];
    let whole = place(
        &src,
        |_| true,
        &shift(b as f32, 2.0 * b as f32),
        dims(),
        &fov,
        b,
    )
    .unwrap();
    assert_eq!(
        whole.cells[0].skirt,
        vec![(6 * gw + 7, 0.03), (6 * gw + 8, 0.02)]
    );
    let part = place(&src, |_| true, &shift(3.0, 0.0), dims(), &fov, b).unwrap();
    assert!(part.cells[0].skirt.is_empty());
    let other = place(&src, |_| true, &shift(0.0, 0.0), dims(), &fov, b + 1).unwrap();
    assert!(other.cells[0].skirt.is_empty());
}

/// A textured image shifted by `s`: [`align`] gives the transform `-s` and
/// the footprints move by `+s`; the image against itself gives the exact
/// identity.
#[test]
fn align_finds_the_shift_and_the_identity() {
    let (h, w) = (160usize, 160usize);
    let mut rng = Lcg(3);
    let spots: Vec<(f32, f32, f32)> = (0..90)
        .map(|_| {
            (
                rng.next() * h as f32,
                rng.next() * w as f32,
                0.5 + rng.next(),
            )
        })
        .collect();
    let img = |oy: f32, ox: f32| -> Vec<f32> {
        let mut v = vec![0.0f32; h * w];
        for y in 0..h {
            for x in 0..w {
                let mut s = 0.0;
                for &(cy, cx, a) in &spots {
                    let (dy, dx) = (y as f32 - cy - oy, x as f32 - cx - ox);
                    s += a * (-(dy * dy + dx * dx) / 18.0).exp();
                }
                v[y * w + x] = s;
            }
        }
        v
    };
    let reference = img(0.0, 0.0);
    let fov = vec![1u8; h * w];
    let v4 = SessionAlignConfig::default();
    let same = align(&reference, &reference, h, w, &fov, &v4).unwrap();
    assert_eq!(same.method, AlignMethod::Shift);
    assert_eq!(same.transform, SessionTransform::IDENTITY);
    let moved = img(3.0, 5.0);
    let a = align(&reference, &moved, h, w, &fov, &v4).unwrap();
    assert_eq!(a.method, AlignMethod::Shift);
    assert_eq!(
        a.transform,
        SessionTransform {
            rotation_deg: 0.0,
            dy: -3.0,
            dx: -5.0
        }
    );
    // Unrelated content is no better than chance: no transform.
    let mut noise = Lcg(11);
    let other: Vec<f32> = (0..h * w).map(|_| noise.normal()).collect();
    let none = align(&reference, &other, h, w, &fov, &v4).unwrap();
    assert_eq!(none.method, AlignMethod::Failed);
    assert_eq!(none.transform, SessionTransform::IDENTITY);
    let d = Dims::new(w, h).unwrap();
    let at = Placement {
        transform: a.transform,
        ..Placement::identity(d)
    };
    assert_eq!(at.whole_shift(), Some((3, 5)));
}

/// A cell far along a row (beyond six low-pass σ, where the recursive
/// low-pass still has weight) does not change a cell's moat: the builder
/// filters every footprint alone, so the rebuild check sees no difference
/// between a full build and one that reuses the first cell.
#[test]
fn a_far_cell_does_not_change_a_moat() {
    let d = Dims::new(240, 80).unwrap();
    let cfg = FlattenConfig {
        cell_diameter_px: 10.0,
        ..FlattenConfig::default()
    };
    let flat = GlowFlattener::new(&FovMask::full(d), &cfg).unwrap();
    let lib_of = |xs: &[f32], reuse: Option<Arc<Library>>| {
        let mut b = LibraryBuilder::new(d);
        if let Some(prev) = reuse {
            b = b.reuse(prev);
        }
        for (k, &x) in xs.iter().enumerate() {
            b.push_disk(blob(k as u64 + 1, 40.0, x), (40.0, x), 8.0);
        }
        b.build(&mut flat.clone()).unwrap()
    };
    let both = lib_of(&[40.0, 200.0], None);
    let alone = lib_of(&[40.0], None);
    let bits = |v: &[f32]| v.iter().map(|x| x.to_bits()).collect::<Vec<u32>>();
    assert_eq!(both.lowpass(0).0, alone.lowpass(0).0);
    assert_eq!(bits(both.lowpass(0).1), bits(alone.lowpass(0).1));
    let apart = lib_of(&[40.0, 200.0], Some(Arc::new(alone)));
    let check = check_rebuild(&both, &apart).unwrap();
    assert!(check.passes() && check.max_relative == 0.0, "{check:?}");
}

/// Spots (centre y, centre x, amplitude) over `[-pad, side + pad)`, so a
/// shifted view of the texture is textured to its edges.
fn texture(side: usize, pad: f32, n: usize, seed: u64) -> Vec<(f32, f32, f32)> {
    let mut rng = Lcg(seed);
    let span = side as f32 + 2.0 * pad;
    (0..n)
        .map(|_| {
            (
                rng.next() * span - pad,
                rng.next() * span - pad,
                0.5 + rng.next(),
            )
        })
        .collect()
}

/// `spots` rendered on a `side x side` frame with its content at `+(oy, ox)`.
fn render(spots: &[(f32, f32, f32)], side: usize, oy: f32, ox: f32) -> Vec<f32> {
    let mut v = vec![0.0f32; side * side];
    for &(cy, cx, a) in spots {
        let (cy, cx) = (cy + oy, cx + ox);
        let (y0, y1) = (
            (cy - 9.0).max(0.0) as usize,
            ((cy + 10.0).max(0.0) as usize).min(side),
        );
        let (x0, x1) = (
            (cx - 9.0).max(0.0) as usize,
            ((cx + 10.0).max(0.0) as usize).min(side),
        );
        for y in y0..y1 {
            for x in x0..x1 {
                let (dy, dx) = (y as f32 - cy, x as f32 - cx);
                v[y * side + x] += a * (-(dy * dy + dx * dx) / 18.0).exp();
            }
        }
    }
    v
}

/// [`align`] searches as far as the run's session settings say. On a V3
/// (1.0 µm/px) the params' search is 64 µm = 64 px, so a 50 px re-implant
/// offset is found; the V4 pixel defaults (40 px) would miss it.
#[test]
fn align_searches_the_runs_session_range() {
    let side = 256usize;
    let ctx = Context {
        fps: Some(20.0),
        frame: [752, 480],
    };
    let mut v3 = CalaParams::default();
    v3.optics.sensor_pixel_um = Some(6.0);
    v3.optics.magnification = Some(6.0);
    v3.optics.sensor_width_px = Some(752);
    let session = Engine::build(&v3, ctx).unwrap().session_align;
    assert_eq!(session.max_shift, 64.0);
    let spots = texture(side, 64.0, 700, 5);
    let reference = render(&spots, side, 0.0, 0.0);
    let moved = render(&spots, side, 50.0, -12.0);
    let fov = vec![1u8; side * side];
    let found = align(&reference, &moved, side, side, &fov, &session).unwrap();
    assert_eq!(found.method, AlignMethod::Shift);
    assert_eq!(
        found.transform,
        SessionTransform {
            rotation_deg: 0.0,
            dy: -50.0,
            dx: 12.0
        }
    );
    let v4 = align(
        &reference,
        &moved,
        side,
        side,
        &fov,
        &SessionAlignConfig::default(),
    )
    .unwrap();
    assert_ne!(v4.transform, found.transform);
}

/// A seed source with one cell on a `10 x 9` frame and one skirt on a grid
/// of 4 px blocks (3 x 3 blocks: the last row and column are partial).
struct OneCell {
    centers: Vec<f32>,
    radii: Vec<f32>,
    skirt_blocks: Vec<u32>,
    skirt_values: Vec<f32>,
}

impl OneCell {
    fn ok() -> OneCell {
        OneCell {
            centers: vec![4.0, 5.0],
            radii: vec![2.0],
            skirt_blocks: vec![8],
            skirt_values: vec![0.5],
        }
    }

    fn validate(&self) -> Result<(), crate::trace::TraceError> {
        ExportFootprints {
            width: 10,
            height: 9,
            ids: &[1],
            starts: &[0, 1],
            pixels: &[45],
            values: &[1.0],
            centers: &self.centers,
            radii: &self.radii,
            skirt_starts: &[0, self.skirt_blocks.len() as u32],
            skirt_blocks: &self.skirt_blocks,
            skirt_values: &self.skirt_values,
            skirt_block_px: 4,
        }
        .validate()
    }
}

/// `validate` refuses non-finite centres, radii outside `[0, the frame's
/// diagonal]`, skirt blocks outside the source grid and non-finite skirt
/// values, before anything is placed.
#[test]
fn validate_checks_centres_radii_and_skirt_blocks() {
    use crate::trace::TraceError;
    assert!(OneCell::ok().validate().is_ok());
    let diagonal = 10f32.hypot(9.0);
    for r in [0.0, diagonal] {
        let c = OneCell {
            radii: vec![r],
            ..OneCell::ok()
        };
        assert!(c.validate().is_ok(), "radius {r}");
    }
    let refused = |c: OneCell, what: &str| {
        assert!(
            matches!(c.validate(), Err(TraceError::InvalidFootprint(_))),
            "{what}"
        );
    };
    for r in [-1.0, diagonal + 1.0, f32::NAN, f32::INFINITY, 1e30] {
        refused(
            OneCell {
                radii: vec![r],
                ..OneCell::ok()
            },
            "radius",
        );
    }
    for c in [f32::NAN, f32::INFINITY] {
        refused(
            OneCell {
                centers: vec![4.0, c],
                ..OneCell::ok()
            },
            "centre",
        );
    }
    refused(
        OneCell {
            skirt_blocks: vec![9],
            ..OneCell::ok()
        },
        "skirt block",
    );
    refused(
        OneCell {
            skirt_values: vec![f32::NAN],
            ..OneCell::ok()
        },
        "skirt value",
    );
}

/// The arrays of a library on a frame that is not a whole number of moat
/// blocks, skirts included, pass `validate`.
#[test]
fn export_arrays_of_a_partial_block_frame_validate() {
    let d = Dims::new(N - 3, N - 5).unwrap();
    let mut b = LibraryBuilder::new(d).fov(vec![1; d.pixels()]);
    let fp = blob(5, 70.0, 72.0);
    b.push_disk_skirt(fp, (70.0, 72.0), 12.0, vec![(0, 0.25)]);
    let cfg = FlattenConfig {
        cell_diameter_px: 10.0,
        ..FlattenConfig::default()
    };
    let mut f = GlowFlattener::new(&FovMask::full(d), &cfg).unwrap();
    let lib = b.build(&mut f).unwrap();
    assert!(lib.block_px() > 0 && !(N - 3).is_multiple_of(lib.block_px()));
    let mut buf = ExportBuffers::default();
    let src = ExportFootprints::of_library(&lib, &mut buf);
    assert!(!src.skirt_blocks.is_empty());
    src.validate().unwrap();
}

// Index loops over cells read more clearly than zipped iterators here.
#![allow(clippy::needless_range_loop)]

use std::sync::Arc;

use super::library::CORE_MAGIC;
use super::*;
use crate::preprocess::flatten::{FlattenConfig, GlowFlattener};
use crate::preprocess::fov::FovMask;
use crate::preprocess::hot_pixels::HotPixelMap;
use crate::preprocess::{Calibration, Dims, NoRegistration, PreprocessConfig, Preprocessor};
use crate::test_rng::Lcg;

const W: usize = 64;
const H: usize = 56;

fn dims() -> Dims {
    Dims::new(W, H).unwrap()
}

/// Cell centres: two overlapping pairs and two isolated cells.
const CENTRES: [(f32, f32); 6] = [
    (14.0, 14.0),
    (17.0, 20.0),
    (40.0, 18.0),
    (28.0, 44.0),
    (33.0, 48.0),
    (12.0, 50.0),
];

fn footprint(id: u64, (cy, cx): (f32, f32)) -> Footprint {
    let r = 9usize;
    let (y0, x0) = (cy as usize - r, cx as usize - r);
    let mut values = Vec::new();
    for y in 0..2 * r + 1 {
        for x in 0..2 * r + 1 {
            let (dy, dx) = ((y0 + y) as f32 - cy, (x0 + x) as f32 - cx);
            values.push((-(dy * dy + dx * dx) / (2.0 * 2.2 * 2.2)).exp());
        }
    }
    Footprint {
        id,
        y0,
        x0,
        height: 2 * r + 1,
        width: 2 * r + 1,
        values,
    }
}

fn dense(fp: &Footprint) -> Vec<f32> {
    let mut out = vec![0.0f32; W * H];
    for y in 0..fp.height {
        for x in 0..fp.width {
            out[(fp.y0 + y) * W + fp.x0 + x] = fp.values[y * fp.width + x];
        }
    }
    out
}

/// Sparse bursty non-negative traces, `[cell][frame]`.
fn traces(n: usize, t: usize, seed: u64) -> Vec<Vec<f32>> {
    let mut rng = Lcg(seed);
    (0..n)
        .map(|_| {
            let mut c = 0.0f32;
            (0..t)
                .map(|_| {
                    c *= 0.8;
                    if rng.next() < 0.15 {
                        c += 5.0 + 10.0 * rng.next();
                    }
                    c
                })
                .collect()
        })
        .collect()
}

fn global_map() -> Vec<f32> {
    (0..W * H)
        .map(|i| {
            let (y, x) = ((i / W) as f32, (i % W) as f32);
            0.6 + 0.4 * (-((y - 28.0).powi(2) + (x - 30.0).powi(2)) / 1500.0).exp()
        })
        .collect()
}

fn flattener() -> GlowFlattener {
    let cfg = FlattenConfig {
        cell_diameter_px: 4.0,
        ..FlattenConfig::default()
    };
    GlowFlattener::new(&FovMask::full(dims()), &cfg).unwrap()
}

/// Preprocessed-domain frames: `H(Σ a_i c_i) + g s_t + noise`.
fn filtered_frames(c: &[Vec<f32>], noise: f32, seed: u64) -> Vec<Vec<f32>> {
    let mut flat = flattener();
    let fps: Vec<Vec<f32>> = (0..c.len())
        .map(|i| dense(&footprint(i as u64, CENTRES[i])))
        .collect();
    let g = global_map();
    let mut rng = Lcg(seed);
    (0..c[0].len())
        .map(|t| {
            let mut f = vec![0.0f32; W * H];
            for (fp, ci) in fps.iter().zip(c) {
                for (o, &a) in f.iter_mut().zip(fp) {
                    *o += a * ci[t];
                }
            }
            flat.apply(&mut f).unwrap();
            let s = 3.0 * (t as f32 * 0.9).sin();
            for (o, &gv) in f.iter_mut().zip(&g) {
                *o += gv * s + noise * rng.normal();
            }
            f
        })
        .collect()
}

fn library(ids: &[usize], model: BackgroundModel, version: u64) -> Library {
    let mut b = LibraryBuilder::new(dims())
        .background(model)
        .version(version);
    for &i in ids {
        b.push(footprint(i as u64, CENTRES[i]));
    }
    b.build(&mut flattener()).unwrap()
}

fn tight() -> SolverConfig {
    SolverConfig {
        tol: 1e-4,
        max_sweeps: 20_000,
        relax: 1.5,
    }
}

/// Unfiltered frames `Σ a_i c_i + g s_t` (no noise).
fn unfiltered_frames(c: &[Vec<f32>]) -> Vec<Vec<f32>> {
    let fps: Vec<Vec<f32>> = (0..c.len())
        .map(|i| dense(&footprint(i as u64, CENTRES[i])))
        .collect();
    let g = global_map();
    (0..c[0].len())
        .map(|t| {
            let s = 3.0 * (t as f32 * 0.9).sin();
            let mut f: Vec<f32> = g.iter().map(|&v| v * s).collect();
            for (fp, ci) in fps.iter().zip(c) {
                for (o, &a) in f.iter_mut().zip(fp) {
                    *o += a * ci[t];
                }
            }
            f
        })
        .collect()
}

#[test]
fn recovers_traces_exactly_when_the_model_is_exact() {
    // Identity filter and supports wide enough to hold every footprint: the
    // forward model is exact, so the non-negative solve returns the truth.
    let t = 30;
    let c = traces(6, t, 1);
    let frames = unfiltered_frames(&c);
    let mut b = LibraryBuilder::new(dims())
        .background(BackgroundModel::Basis(vec![global_map()]))
        .version(1);
    for (i, &centre) in CENTRES.iter().enumerate() {
        b.push(footprint(i as u64, centre));
    }
    let lib = Arc::new(b.build(&mut IdentityFilter(dims())).unwrap());
    let mut e = TraceEngine::new(lib, tight()).unwrap();
    for (s, f) in frames.iter().enumerate() {
        let r = e.process(f).unwrap();
        assert_eq!(r.frame_index, s as u64);
        assert_eq!(r.library_version, 1);
        for i in 0..6 {
            assert!(
                (r.traces[i] - c[i][s]).abs() < 1e-3,
                "frame {s} cell {i}: {} vs {}",
                r.traces[i],
                c[i][s]
            );
        }
        let beta = 3.0 * (s as f32 * 0.9).sin();
        assert!((r.background[0] - beta).abs() < 1e-3);
    }
}

#[test]
fn recovers_traces_through_the_high_pass() {
    // High-passed data, filtered footprints on their full windows plus the
    // high-pass moat around them.
    let t = 30;
    let c = traces(6, t, 1);
    let frames = filtered_frames(&c, 0.0, 2);
    let lib = Arc::new(library(
        &[0, 1, 2, 3, 4, 5],
        BackgroundModel::Basis(vec![global_map()]),
        1,
    ));
    // Full-extent supports (every value of the 19 px windows) couple
    // neighbours into overlap groups.
    assert!(lib.groups().len() < 6, "overlapping cells share a group");
    let mut e = TraceEngine::new(lib, tight()).unwrap();
    let peak = c.iter().flatten().fold(0.0f32, |m, &v| m.max(v));
    let mut worst = 0.0f32;
    for (s, f) in frames.iter().enumerate() {
        let r = e.process(f).unwrap();
        for i in 0..6 {
            worst = worst.max((r.traces[i] - c[i][s]).abs());
        }
    }
    // With the moat modelled (block means of `L a` out to 2σ) the model is
    // all but exact; dropping the moat would cost far more.
    assert!(worst < 0.002 * peak, "worst error {worst}, peak {peak}");
    // Clipping the filtered footprints at zero (the tempting shortcut) is
    // measurably worse on the same data.
    let mut clipped =
        LibraryBuilder::new(dims()).background(BackgroundModel::Basis(vec![global_map()]));
    let mut flat = flattener();
    for (i, &centre) in CENTRES.iter().enumerate() {
        let fp = footprint(i as u64, centre);
        let mut img = dense(&fp);
        flat.apply(&mut img).unwrap();
        let values = (0..fp.height * fp.width)
            .map(|k| img[(fp.y0 + k / fp.width) * W + fp.x0 + k % fp.width].max(0.0))
            .collect();
        clipped.push(Footprint { values, ..fp });
    }
    let lib = Arc::new(clipped.build(&mut IdentityFilter(dims())).unwrap());
    let mut e = TraceEngine::new(lib, tight()).unwrap();
    let mut worst_clipped = 0.0f32;
    for (s, f) in frames.iter().enumerate() {
        let r = e.process(f).unwrap();
        for i in 0..6 {
            worst_clipped = worst_clipped.max((r.traces[i] - c[i][s]).abs());
        }
    }
    assert!(
        worst_clipped > 1.25 * worst,
        "clipped {worst_clipped} vs {worst}"
    );
}

#[test]
fn noise_units_and_robustness_to_noise() {
    let t = 200;
    let c = traces(6, t, 3);
    let frames = filtered_frames(&c, 0.5, 4);
    let lib = Arc::new(
        LibraryBuilder::new(dims())
            .noise(vec![0.5; W * H])
            .background(BackgroundModel::Basis(vec![global_map()]))
            .footprint(footprint(0, CENTRES[0]))
            .footprint(footprint(1, CENTRES[1]))
            .footprint(footprint(2, CENTRES[2]))
            .footprint(footprint(3, CENTRES[3]))
            .footprint(footprint(4, CENTRES[4]))
            .footprint(footprint(5, CENTRES[5]))
            .build(&mut flattener())
            .unwrap(),
    );
    let mut e = TraceEngine::new(lib.clone(), SolverConfig::default()).unwrap();
    let mut err = [0.0f64; 6];
    for (s, f) in frames.iter().enumerate() {
        let r = e.process(f).unwrap();
        for i in 0..6 {
            err[i] += f64::from(r.traces[i] - c[i][s]).powi(2);
        }
    }
    for i in 0..6 {
        let rms = (err[i] / t as f64).sqrt() as f32;
        // Errors stay within a few trace-noise units (more where cells overlap).
        assert!(
            rms < 4.0 * lib.trace_noise()[i],
            "cell {i}: rms {rms} noise {}",
            lib.trace_noise()[i]
        );
    }
}

#[test]
fn library_swap_carries_warm_start_and_converges_to_the_new_model() {
    let t = 24;
    let c = traces(6, t, 5);
    let frames = filtered_frames(&c, 0.0, 6);
    let lib1 = Arc::new(library(&[0, 1, 2, 3], BackgroundModel::None, 10));
    let lib2 = Arc::new(library(
        &[1, 2, 3, 4, 5],
        BackgroundModel::Basis(vec![global_map()]),
        11,
    ));
    let mut a = TraceEngine::new(lib1.clone(), tight()).unwrap();
    let mut b = TraceEngine::new(lib2.clone(), tight()).unwrap();
    for (s, f) in frames.iter().enumerate() {
        if s == 12 {
            let before = a.state();
            a.set_library(lib2.clone()).unwrap();
            // Surviving cells keep their warm start; the new ones start at 0.
            let after = a.state();
            for (k, &id) in after.ids.iter().enumerate() {
                let old = before.ids.iter().position(|&x| x == id);
                let want = old.map_or(0.0, |o| before.traces[o]);
                assert_eq!(after.traces[k], want, "id {id}");
            }
        }
        let ra = a.process(f).unwrap();
        let rb = b.process(f).unwrap();
        if s < 12 {
            assert_eq!(ra.library_version, 10);
            assert_eq!(ra.traces.len(), 4);
        } else {
            assert_eq!(ra.library_version, 11);
            assert_eq!(ra.traces.len(), 5);
            for k in 0..5 {
                assert!(
                    (ra.traces[k] - rb.traces[k]).abs() < 1e-2,
                    "frame {s} slot {k}: {} vs {}",
                    ra.traces[k],
                    rb.traces[k]
                );
            }
        }
    }
    // A library of another frame size is refused.
    let other = LibraryBuilder::new(Dims::new(32, 32).unwrap())
        .footprint(footprint(0, (10.0, 10.0)))
        .build(&mut IdentityFilter(Dims::new(32, 32).unwrap()))
        .unwrap();
    assert!(matches!(
        a.set_library(Arc::new(other)),
        Err(TraceError::Incompatible(_))
    ));
}

#[test]
fn ring_model_and_no_background_run() {
    let c = traces(6, 20, 7);
    let frames = filtered_frames(&c, 0.1, 8);
    for model in [
        BackgroundModel::None,
        BackgroundModel::Ring {
            inner_px: 7.0,
            outer_px: 12.0,
        },
    ] {
        let lib = Arc::new(library(&[0, 1, 2, 3, 4, 5], model.clone(), 3));
        let mut e = TraceEngine::new(lib.clone(), SolverConfig::default()).unwrap();
        for f in &frames {
            let r = e.process(f).unwrap();
            assert!(r.traces.iter().all(|v| v.is_finite() && *v >= 0.0));
            assert_eq!(r.background.len(), lib.background_len());
        }
    }
}

#[test]
fn consolidated_ring_gradient_matches_two_walk_solver() {
    let model = BackgroundModel::Ring {
        inner_px: 7.0,
        outer_px: 12.0,
    };
    let mut lib = Arc::new(library(&[0, 1, 2, 3, 4, 5], model.clone(), 1));
    let mut fast = TraceEngine::new(lib.clone(), SolverConfig::default()).unwrap();
    let mut old = TraceEngine::new(lib.clone(), SolverConfig::default()).unwrap();
    fast.set_consolidated_ring_gradient(true);
    fast.set_signed(true);
    old.set_signed(true);
    let frames = filtered_frames(&traces(6, 14, 42), 0.2, 43);
    let close = |a: f32, b: f32, what: &str| {
        assert!(
            (a - b).abs() <= 0.002 + 0.0002 * a.abs().max(b.abs()),
            "{what}: {a} vs {b}"
        );
    };
    for (t, frame) in frames.iter().enumerate() {
        if t == 6 {
            let state = fast.state();
            fast.restore(&state).unwrap();
            old.restore(&state).unwrap();
        }
        if t == 9 {
            lib = Arc::new(library(&[0, 1, 2, 3, 5], model.clone(), 2));
            fast.set_library(lib.clone()).unwrap();
            old.set_library(lib.clone()).unwrap();
        }
        let mut frame = frame.clone();
        if t == 3 || t == 10 {
            for y in 8..25 {
                frame[y * W + 13] = f32::NAN;
            }
        }
        let a = fast.process(&frame).unwrap();
        let b = old.process(&frame).unwrap();
        for (name, va, vb) in [
            ("trace", &a.traces, &b.traces),
            ("signed", &a.signed, &b.signed),
            ("background", &a.background, &b.background),
        ] {
            for (&x, &y) in va.iter().zip(vb) {
                close(x, y, name);
            }
        }
        for i in 0..lib.len() {
            let (x, y) = fast.ring_gradient_pair(i);
            close(x, y, "gradient");
        }
        if t == 5 || t == 11 {
            let slot = a.traces.iter().position(|&c| c > 0.0).unwrap();
            let (mut fa, mut fb) = (Vec::new(), Vec::new());
            fast.drop_one(slot, &mut fa).unwrap();
            old.drop_one(slot, &mut fb).unwrap();
            assert_eq!(fa.len(), fb.len());
            for ((ia, xa), (ib, xb)) in fa.iter().zip(&fb) {
                assert_eq!(ia, ib);
                close(*xa, *xb, "drop one");
            }
        }
    }
}

#[test]
fn invalid_input_is_an_error_not_a_panic() {
    let mut fl = IdentityFilter(dims());
    let dup = LibraryBuilder::new(dims())
        .footprint(footprint(1, CENTRES[0]))
        .footprint(footprint(1, CENTRES[2]))
        .build(&mut fl);
    assert!(matches!(dup, Err(TraceError::InvalidFootprint(_))));
    let mut off = footprint(2, CENTRES[0]);
    off.x0 = W - 3;
    assert!(LibraryBuilder::new(dims())
        .footprint(off)
        .build(&mut fl)
        .is_err());
    let mut neg = footprint(3, CENTRES[0]);
    neg.values[0] = -1.0;
    assert!(LibraryBuilder::new(dims())
        .footprint(neg)
        .build(&mut fl)
        .is_err());
    let lib = Arc::new(library(&[0], BackgroundModel::None, 1));
    let mut e = TraceEngine::new(lib, SolverConfig::default()).unwrap();
    assert!(matches!(
        e.process(&[0.0; 10]),
        Err(TraceError::LengthMismatch { .. })
    ));
    let mut nan = vec![0.0f32; W * H];
    nan[(CENTRES[0].0 as usize) * W + CENTRES[0].1 as usize] = f32::NAN;
    // A non-finite pixel is a missing sample (zero weight), not an error.
    let r = e.process(&nan).unwrap();
    assert!(r.traces.iter().all(|v| v.is_finite()));
    assert!(SolverConfig {
        relax: 2.0,
        ..SolverConfig::default()
    }
    .validate()
    .is_err());
}

/// Raw frames: unfiltered cells on a glow, with noise.
fn raw_frames(c: &[Vec<f32>], seed: u64) -> Vec<Vec<f32>> {
    let fps: Vec<Vec<f32>> = (0..c.len())
        .map(|i| dense(&footprint(i as u64, CENTRES[i])))
        .collect();
    let g = global_map();
    let mut rng = Lcg(seed);
    (0..c[0].len())
        .map(|t| {
            let mut f: Vec<f32> = g.iter().map(|&v| 80.0 * v).collect();
            for (fp, ci) in fps.iter().zip(c) {
                for (o, &a) in f.iter_mut().zip(fp) {
                    *o += a * ci[t];
                }
            }
            for o in f.iter_mut() {
                *o += 0.5 * rng.normal();
            }
            f
        })
        .collect()
}

#[test]
fn reextraction_reproduces_the_online_pass() {
    let t = 30;
    let c = traces(6, t, 9);
    let raw = raw_frames(&c, 10);
    let cfg = PreprocessConfig {
        flatten: FlattenConfig {
            cell_diameter_px: 4.0,
            ..FlattenConfig::default()
        },
        ..PreprocessConfig::for_fps(20.0)
    };
    let cal = Calibration::new(FovMask::full(dims()), HotPixelMap::empty(dims())).unwrap();
    let mut pre = Preprocessor::new(cal.clone(), &cfg).unwrap();
    let mut flat = GlowFlattener::new(cal.fov(), &cfg.flatten).unwrap();
    let mut b = LibraryBuilder::new(dims()).version(7);
    for (i, &centre) in CENTRES.iter().enumerate() {
        b.push(footprint(i as u64, centre));
    }
    let lib = Arc::new(b.build(&mut flat).unwrap());
    let mut engine = TraceEngine::new(lib.clone(), SolverConfig::default()).unwrap();
    let mut online = Vec::new();
    let mut buf = vec![0.0f32; W * H];
    let split = 11;
    let mut saved = None;
    for (s, f) in raw.iter().enumerate() {
        if s == split {
            saved = Some((pre.state(), engine.state()));
        }
        pre.process_frame(f, &mut buf).unwrap();
        online.push(engine.process(&buf).unwrap());
    }
    // Pass 2 over the tail, from the saved states.
    let (pstate, tstate) = saved.unwrap();
    let records = vec![(); t - split];
    let span: Vec<(&[f32], &())> = raw[split..]
        .iter()
        .map(|f| f.as_slice())
        .zip(records.iter())
        .collect();
    let mut replayed = Vec::new();
    let end = extract_span(
        lib.clone(),
        SolverConfig::default(),
        &pstate,
        &NoRegistration,
        span,
        Some(&tstate),
        |r| replayed.push(r.clone()),
    )
    .unwrap();
    assert_eq!(replayed.len(), t - split);
    for (a, b) in online[split..].iter().zip(&replayed) {
        assert_eq!(a, b, "frame {}", a.frame_index);
    }
    assert_eq!(end, engine.state());

    // And the solve alone on stored preprocessed frames.
    let mut pre = Preprocessor::new(cal, &cfg).unwrap();
    let pp: Vec<Vec<f32>> = raw
        .iter()
        .map(|f| {
            let mut o = vec![0.0f32; W * H];
            pre.process_frame(f, &mut o).unwrap();
            o
        })
        .collect();
    let mut again = Vec::new();
    extract_preprocessed(
        lib,
        SolverConfig::default(),
        pp.iter().map(|f| f.as_slice()),
        None,
        |r| again.push(r.clone()),
    )
    .unwrap();
    assert_eq!(again, online);
}

#[test]
fn library_bytes_round_trip_solves_identically() {
    let c = traces(6, 15, 21);
    let frames = filtered_frames(&c, 0.1, 22);
    for model in [
        BackgroundModel::None,
        BackgroundModel::Ring {
            inner_px: 7.0,
            outer_px: 12.0,
        },
        BackgroundModel::Basis(vec![global_map()]),
    ] {
        let lib = library(&[0, 1, 2, 3, 4, 5], model, 41);
        let bytes = lib.to_bytes();
        let back = Library::from_bytes(&bytes).unwrap();
        assert_eq!(back.version(), 41);
        assert_eq!(back.ids(), lib.ids());
        assert_eq!(back.to_bytes(), bytes);
        let mut a = TraceEngine::new(Arc::new(lib), SolverConfig::default()).unwrap();
        let mut b = TraceEngine::new(Arc::new(back), SolverConfig::default()).unwrap();
        for f in &frames {
            let ra = a.process(f).unwrap();
            let rb = b.process(f).unwrap();
            assert_eq!(ra.traces, rb.traces);
            assert_eq!(ra.background, rb.background);
        }
    }
    // An empty library round-trips too, and damaged bytes are an error.
    let empty = LibraryBuilder::new(dims())
        .version(0)
        .build(&mut flattener())
        .unwrap();
    let bytes = empty.to_bytes();
    assert_eq!(Library::from_bytes(&bytes).unwrap().len(), 0);
    assert!(Library::from_bytes(&bytes[..bytes.len() - 1]).is_err());
    let mut wrong = bytes.clone();
    wrong[0] = b'X';
    assert!(Library::from_bytes(&wrong).is_err());
}

/// The fast loop installs a published library from its bytes between
/// frames. The bytes carry the precomputed terms, so the install is a copy;
/// a library rebuilt from the footprints alone (the footprints-only layout)
/// must solve bit-identically when
/// installed at the same frame, missing pixels (the EM refill) included.
#[test]
fn library_install_from_terms_matches_full_rebuild_at_the_same_frame() {
    let t = 30;
    let c = traces(6, t, 31);
    let mut frames = filtered_frames(&c, 0.1, 32);
    // Missing pixels (registration moved them in from outside the FOV) on
    // some frames, over a cell.
    for f in frames.iter_mut().skip(3).step_by(4) {
        for y in 10..14 {
            for x in 0..6 {
                f[y * W + x] = f32::NAN;
            }
        }
    }
    for model in [
        BackgroundModel::None,
        BackgroundModel::Ring {
            inner_px: 7.0,
            outer_px: 12.0,
        },
        BackgroundModel::Basis(vec![global_map()]),
    ] {
        let lib1 = Arc::new(library(&[0, 1, 2, 3], model.clone(), 50));
        let libs = [
            library(&[1, 2, 3, 4, 5], model.clone(), 51),
            library(&[0, 2, 4, 5], model.clone(), 52),
        ];
        let installs = [9usize, 20];
        let mut full = TraceEngine::new(lib1.clone(), SolverConfig::default()).unwrap();
        let mut fast = TraceEngine::new(lib1, SolverConfig::default()).unwrap();
        for (s, f) in frames.iter().enumerate() {
            if let Some(k) = installs.iter().position(|&i| i == s) {
                let rebuilt = Library::from_bytes(&libs[k].core_bytes(CORE_MAGIC)).unwrap();
                let copied = Library::from_bytes(&libs[k].to_bytes()).unwrap();
                // Same terms, bit for bit (the bytes carry all of them).
                assert_eq!(copied.to_bytes(), rebuilt.to_bytes());
                assert_eq!(copied.groups, rebuilt.groups);
                full.set_library(Arc::new(rebuilt)).unwrap();
                fast.set_library(Arc::new(copied)).unwrap();
            }
            let a = full.process(f).unwrap();
            let b = fast.process(f).unwrap();
            assert_eq!(a.library_version, b.library_version);
            let bits = |v: &[f32]| v.iter().map(|x| x.to_bits()).collect::<Vec<_>>();
            assert_eq!(bits(&a.traces), bits(&b.traces), "frame {s}");
            assert_eq!(bits(&a.background), bits(&b.background), "frame {s}");
        }
        assert_eq!(full.state().traces, fast.state().traces);
    }
}

/// A rebuild with `reuse` copies the pair terms of unchanged cells from the
/// previous library (`PairReuse`): its terms must be bit for bit those
/// computed from scratch from the same footprint columns, with cells
/// changed, moved, added, removed and reordered, under every background
/// model.
#[test]
fn rebuild_with_reuse_has_the_terms_of_a_full_assemble() {
    for model in [
        BackgroundModel::None,
        BackgroundModel::Ring {
            inner_px: 7.0,
            outer_px: 12.0,
        },
        BackgroundModel::Basis(vec![global_map()]),
    ] {
        let prev = Arc::new(library(&[0, 1, 2, 3, 4], model.clone(), 60));
        let scaled = |id: u64, c: (f32, f32), k: f32| {
            let mut fp = footprint(id, c);
            fp.values.iter_mut().for_each(|v| *v *= k);
            fp
        };
        let orders: [Vec<Footprint>; 3] = [
            // Nothing changed.
            (0..5).map(|i| footprint(i as u64, CENTRES[i])).collect(),
            // 1 rescaled, 3 moved, 4 removed, 5 added.
            vec![
                footprint(0, CENTRES[0]),
                scaled(1, CENTRES[1], 1.1),
                footprint(2, CENTRES[2]),
                footprint(3, (CENTRES[3].0 + 1.0, CENTRES[3].1)),
                footprint(5, CENTRES[5]),
            ],
            // Reordered (the Gram's orientation follows the slots).
            [4usize, 2, 0, 3, 1]
                .iter()
                .map(|&i| footprint(i as u64, CENTRES[i]))
                .collect(),
        ];
        for (k, fps) in orders.into_iter().enumerate() {
            let mut b = LibraryBuilder::new(dims())
                .background(model.clone())
                .version(61 + k as u64)
                .reuse(prev.clone());
            for fp in fps {
                b.push(fp);
            }
            let lib = b.build(&mut flattener()).unwrap();
            let full = Library::from_bytes(&lib.core_bytes(CORE_MAGIC)).unwrap();
            assert_eq!(lib.to_bytes(), full.to_bytes(), "{model:?}, case {k}");
            assert_eq!(lib.groups, full.groups);
        }
    }
}

/// A chain of rebuilds, each with `reuse` of the one before, as the slow
/// loop publishes them: besides the pair terms, a rebuild copies the block
/// FOV counts and noise, the `vc` columns, the diagonal and noise terms and
/// the ring sums and pixels of unchanged cells. Every step must have the
/// terms of a full assemble of the same footprint columns, bit for bit,
/// under random edits (rescaled, moved, added, removed and reordered
/// cells), noise-map and FOV changes (cells partly outside the FOV, a cell
/// whose ring lies outside it), and a `prev` read back from its bytes.
#[test]
fn rebuild_chain_with_reuse_has_the_terms_of_a_full_assemble() {
    let fov_cut: Vec<u8> = (0..W * H).map(|i| u8::from(i % W >= 6)).collect();
    // FOV without the annulus 14..=20 px around (14, 14): that cell's ring
    // (inner 7 → its support radius + 1, outer 12 → inner + 2) is empty.
    let fov_hole: Vec<u8> = (0..W * H)
        .map(|i| {
            let (dy, dx) = ((i / W) as f32 - 14.0, (i % W) as f32 - 14.0);
            let d = (dy * dy + dx * dx).sqrt();
            u8::from(!(14.0..=20.0).contains(&d))
        })
        .collect();
    let fovs = [vec![1u8; W * H], fov_cut, fov_hole];
    for model in [
        BackgroundModel::None,
        BackgroundModel::Ring {
            inner_px: 7.0,
            outer_px: 12.0,
        },
        BackgroundModel::Basis(vec![global_map()]),
    ] {
        let mut rng = Lcg(77);
        let mut noise: Vec<f32> = vec![1.0; W * H];
        let mut fov = 0usize;
        // (id, centre, scale)
        let mut cells: Vec<(u64, (f32, f32), f32)> =
            (0..5).map(|i| (i as u64, CENTRES[i], 1.0)).collect();
        let mut next_id = 10u64;
        let mut prev: Option<Arc<Library>> = None;
        let (mut copied, mut built) = (0usize, 0usize);
        for step in 0..24u64 {
            if step > 0 {
                let n = cells.len();
                match (rng.next() * 7.0) as usize {
                    0 => cells[(rng.next() * n as f32) as usize % n].2 *= 1.05,
                    1 => cells[(rng.next() * n as f32) as usize % n].1 .1 += 0.5,
                    2 if n > 3 => {
                        cells.remove((rng.next() * n as f32) as usize % n);
                    }
                    3 if n < 8 => {
                        let c = (10.0 + 35.0 * rng.next(), 10.0 + 43.0 * rng.next());
                        cells.push((next_id, c, 1.0));
                        next_id += 1;
                    }
                    4 => cells.rotate_left(1),
                    5 => {
                        noise = (0..W * H).map(|_| 0.5 + rng.next()).collect();
                    }
                    _ => fov = (fov + 1) % fovs.len(),
                }
            }
            let mut b = LibraryBuilder::new(dims())
                .background(model.clone())
                .fov(fovs[fov].clone())
                .noise(noise.clone())
                .version(100 + step);
            if let Some(p) = &prev {
                // Every third step, `prev` comes back from its bytes (no
                // per-cell noise terms to copy).
                let p = if step % 3 == 0 {
                    Arc::new(Library::from_bytes(&p.to_bytes()).unwrap())
                } else {
                    p.clone()
                };
                b = b.reuse(p);
            }
            for &(id, c, k) in &cells {
                let mut fp = footprint(id, c);
                fp.values.iter_mut().for_each(|v| *v *= k);
                b.push(fp);
            }
            let lib = match b.build(&mut flattener()) {
                Ok(l) => l,
                // A cell entirely outside the FOV is an error, as without
                // reuse; skip the step.
                Err(_) => continue,
            };
            let full = Library::from_bytes(&lib.core_bytes(CORE_MAGIC)).unwrap();
            assert_eq!(lib.to_bytes(), full.to_bytes(), "{model:?}, step {step}");
            assert_eq!(lib.groups, full.groups, "{model:?}, step {step}");
            if prev.is_some() {
                copied += 1;
            }
            built += 1;
            prev = Some(Arc::new(lib));
        }
        assert!(built >= 20 && copied >= 19, "{model:?}: {built} built");
    }
}

#[test]
fn library_bytes_with_damaged_terms_are_refused() {
    let lib = library(
        &[0, 1, 2],
        BackgroundModel::Ring {
            inner_px: 7.0,
            outer_px: 12.0,
        },
        60,
    );
    let core = lib.core_bytes(CORE_MAGIC);
    let bytes = lib.to_bytes();
    assert!(bytes.len() > core.len());
    // Terms cut short, or a model tag that does not match the model.
    assert!(Library::from_bytes(&bytes[..bytes.len() - 4]).is_err());
    let mut retag = core.clone();
    retag[..8].copy_from_slice(b"CALALIB3");
    assert!(Library::from_bytes(&retag).is_err());
    // A Gram column out of range.
    let mut bad = bytes.clone();
    let gram_start = core.len();
    let nnz = lib.gram.start[3];
    assert!(nnz > 0);
    let col_at = gram_start + 4 * 4;
    bad[col_at..col_at + 4].copy_from_slice(&99u32.to_le_bytes());
    assert!(Library::from_bytes(&bad).is_err());
}

/// One Gaussian cell (sigma 3 px, support radius 8) on a 64 x 64 field of view.
fn ring_probe_footprint() -> Footprint {
    let (cy, cx, r) = (32usize, 32usize, 8usize);
    let mut values = Vec::new();
    for y in 0..2 * r + 1 {
        for x in 0..2 * r + 1 {
            let (dy, dx) = (y as f32 - r as f32, x as f32 - r as f32);
            values.push((-(dy * dy + dx * dx) / (2.0 * 3.0 * 3.0)).exp());
        }
    }
    Footprint {
        id: 0,
        y0: cy - r,
        x0: cx - r,
        height: 2 * r + 1,
        width: 2 * r + 1,
        values,
    }
}

#[test]
fn ring_level_is_not_absorbed_into_the_trace() {
    // Ring background + high-pass + a background offset: with `s_i` summed
    // over the support only (not the whole column, moat included) the ring
    // level leaks into the trace by (s_support - s_full) * beta / |h|^2.
    let d = Dims::new(64, 64).unwrap();
    let mk_flat = || {
        let cfg = FlattenConfig {
            cell_diameter_px: 6.0,
            ..FlattenConfig::default()
        };
        GlowFlattener::new(&FovMask::full(d), &cfg).unwrap()
    };
    let fp = ring_probe_footprint();
    let mut dense_fp = vec![0.0f32; 64 * 64];
    for y in 0..fp.height {
        for x in 0..fp.width {
            dense_fp[(fp.y0 + y) * 64 + fp.x0 + x] = fp.values[y * fp.width + x];
        }
    }
    let mut lib_builder = LibraryBuilder::new(d)
        .background(BackgroundModel::Ring {
            inner_px: 12.0,
            outer_px: 20.0,
        })
        .version(1);
    lib_builder.push(fp);
    let lib = Arc::new(lib_builder.build(&mut mk_flat()).unwrap());

    let beta = 5.0f32;
    let c = 3.0f32;
    // `H(a c)` plus a flat offset: the offset is what the ring must carry.
    let frame = |level: f32| {
        let mut f: Vec<f32> = dense_fp.iter().map(|&a| a * level).collect();
        mk_flat().apply(&mut f).unwrap();
        for v in &mut f {
            *v += beta;
        }
        f
    };
    let mut e = TraceEngine::new(lib.clone(), tight()).unwrap();
    let r = e.process(&frame(c)).unwrap();
    assert!(
        (r.traces[0] - c).abs() < 1e-3 * c,
        "trace {} vs {c}",
        r.traces[0]
    );
    assert!(
        (r.background[0] - beta).abs() < 1e-3 * beta,
        "background {} vs {beta}",
        r.background[0]
    );
    // The same offset with no light: the trace stays at zero.
    let mut e = TraceEngine::new(lib, tight()).unwrap();
    let r = e.process(&frame(0.0)).unwrap();
    assert!(r.traces[0].abs() < 1e-3 * c, "trace {}", r.traces[0]);
    assert!((r.background[0] - beta).abs() < 1e-3 * beta);
}

#[test]
fn missing_pixels_get_zero_weight() {
    // A band of NaN pixels (data moved in from outside the FOV mask) cuts
    // through cells 0 and 1. Filled with the warm start's prediction, the
    // solve follows the valid pixels: exact once the traces are steady, and
    // far closer to the full-frame solve than filling the band with 0.
    let t = 40;
    let mut c = traces(6, t, 3);
    for ci in c.iter_mut() {
        for v in ci[20..].iter_mut() {
            *v = 2.0;
        }
    }
    let frames = filtered_frames(&c, 0.0, 4);
    let lib = Arc::new(library(
        &[0, 1, 2, 3, 4, 5],
        BackgroundModel::Basis(vec![global_map()]),
        1,
    ));
    // Three columns on the flank of cell 0 (2-4 px from its centre), as the
    // edge band cuts a cell near the lens edge.
    let band = |p: usize| (10..13).contains(&(p % W)) && p / W < 30;
    let mut full = TraceEngine::new(lib.clone(), tight()).unwrap();
    let mut nan = TraceEngine::new(lib.clone(), tight()).unwrap();
    let mut zero = TraceEngine::new(lib, tight()).unwrap();
    let peak = c.iter().flatten().fold(0.0f32, |m, &v| m.max(v));
    let (mut err_nan, mut err_zero) = (0.0f32, 0.0f32);
    for f in &frames {
        let want = full.process(f).unwrap();
        let mut f_nan = f.clone();
        let mut f_zero = f.clone();
        for p in 0..W * H {
            if band(p) {
                f_nan[p] = f32::NAN;
                f_zero[p] = 0.0;
            }
        }
        let got = nan.process(&f_nan).unwrap();
        let got0 = zero.process(&f_zero).unwrap();
        for i in 0..6 {
            err_nan = err_nan.max((got.traces[i] - want.traces[i]).abs());
            err_zero = err_zero.max((got0.traces[i] - want.traces[i]).abs());
        }
    }
    // Every frame, bursts included: the support part is exact, only the
    // small moat block means on the band lag one frame.
    assert!(err_nan < 0.03 * peak, "worst {err_nan}, peak {peak}");
    assert!(
        err_nan < 0.2 * err_zero,
        "nan fill {err_nan} vs zero fill {err_zero}"
    );
}

#[test]
fn ring_self_term_that_dominates_the_curvature_does_not_diverge() {
    // A large footprint at the FOV edge, its ring clipped to a few pixels
    // that its own moat fills, has `ã_iᵀã_i − s_i q_ii < 0`. Flooring that
    // curvature makes each SOR step far too long with the wrong sign: traces
    // run to inf, which would hang the QC event scan downstream. Reproduce the degenerate terms on
    // the ring probe by scaling `s_0` until the self term exceeds the Gram.
    let d = Dims::new(64, 64).unwrap();
    let cfg = FlattenConfig {
        cell_diameter_px: 6.0,
        ..FlattenConfig::default()
    };
    let mut flat = GlowFlattener::new(&FovMask::full(d), &cfg).unwrap();
    let mut b = LibraryBuilder::new(d)
        .background(BackgroundModel::Ring {
            inner_px: 12.0,
            outer_px: 20.0,
        })
        .version(1);
    b.push(ring_probe_footprint());
    let mut lib = b.build(&mut flat).unwrap();
    let gd = lib.gram_diag[0];
    let BgTerms::Ring { s, q, .. } = &mut lib.bg else {
        panic!("ring model expected");
    };
    let (cols, vals) = q.row(0);
    let qii = vals[cols.binary_search(&0).expect("self term in the ring")];
    assert!(qii != 0.0);
    // `ã_0ᵀã_0 − s_0 q_00 = −0.5 ã_0ᵀã_0`.
    s[0] = 1.5 * gd / qii;
    let mut mdiag = lib.gram_diag.clone();
    library::ring_self_curvature(&lib.gram_diag, s, q, &mut mdiag);
    lib.mdiag = mdiag;
    let lib = Arc::new(lib);

    let mut fp = vec![0.0f32; 64 * 64];
    let p = ring_probe_footprint();
    for y in 0..p.height {
        for x in 0..p.width {
            fp[(p.y0 + y) * 64 + p.x0 + x] = 3.0 * p.values[y * p.width + x];
        }
    }
    flat.apply(&mut fp).unwrap();
    fp.iter_mut().for_each(|v| *v += 5.0);
    let cfg = SolverConfig::default();
    for consolidated in [false, true] {
        let mut e = TraceEngine::new(lib.clone(), cfg).unwrap();
        e.set_consolidated_ring_gradient(consolidated);
        let first = e.process(&fp).unwrap();
        assert!(first.traces[0].is_finite(), "{first:?}");
        assert!(first.sweeps < cfg.max_sweeps, "did not converge: {first:?}");
        // The same frame again from the warm start: the same fixed point.
        for _ in 0..3 {
            let r = e.process(&fp).unwrap();
            assert!(r.sweeps < cfg.max_sweeps, "did not converge: {r:?}");
            let tol = cfg.tol * lib_noise(&e) * 2.0;
            assert!(
                (r.traces[0] - first.traces[0]).abs() <= tol,
                "{r:?} vs {first:?}"
            );
        }
    }
}

#[test]
fn ring_self_term_that_nearly_cancels_the_curvature_does_not_diverge() {
    // A footprint at the FOV edge with `ã_iᵀã_i − s_i q_ii` = 0.012
    // `ã_iᵀã_i` (positive, so the m <= 0 rule above leaves it alone) and a
    // large negative `s_i`: its row of the coordinate system is a small
    // curvature against ring couplings `−s_i q_ij` far above it to its
    // neighbours. Projected SOR then grows geometrically per sweep, the
    // traces run to inf within one frame's sweeps, and the next frame with
    // missing pixels fills them with NaN ("non-finite pixels under cell M"),
    // which would stop Refine or Extract. Reproduce the terms: the
    // ring probe plus a neighbour in its ring, `s_0` scaled to that ratio.
    let d = Dims::new(64, 64).unwrap();
    let cfg = FlattenConfig {
        cell_diameter_px: 6.0,
        ..FlattenConfig::default()
    };
    let mut flat = GlowFlattener::new(&FovMask::full(d), &cfg).unwrap();
    let mut b = LibraryBuilder::new(d)
        .background(BackgroundModel::Ring {
            inner_px: 12.0,
            outer_px: 20.0,
        })
        .version(1);
    let probe = ring_probe_footprint();
    let mut nb = ring_probe_footprint();
    nb.id = 1;
    nb.x0 += 14;
    b.push(probe.clone());
    b.push(nb.clone());
    let mut lib = b.build(&mut flat).unwrap();
    let gd = lib.gram_diag[0];
    {
        let BgTerms::Ring { s, q, .. } = &mut lib.bg else {
            panic!("ring model expected");
        };
        let (cols, vals) = q.row(0);
        let k00 = cols.binary_search(&0).expect("self term in the ring");
        let q01 = vals[cols
            .binary_search(&1)
            .expect("the neighbour is in the ring")];
        assert!(q01 != 0.0 && s[0] != 0.0);
        // `ã_0ᵀã_0 − s_0 q_00 = 0.012 ã_0ᵀã_0` (its own moat
        // filling a clipped ring: set `q_00`, the couplings stay as built).
        q.val[q.start[0] + k00] = (1.0 - 0.012) * gd / s[0];
    }
    // Terms built without the rule (that curvature kept), as in a library
    // saved by a build that lacked it, must be repaired when read back.
    let mut saved = lib.clone();
    saved.trace_noise[0] *= lib.mdiag[0] / (0.012 * gd);
    saved.mdiag[0] = 0.012 * gd;
    let mut mdiag = lib.gram_diag.clone();
    if let BgTerms::Ring { s, q, .. } = &mut lib.bg {
        library::ring_self_curvature(&lib.gram_diag, s, q, &mut mdiag);
    }
    lib.mdiag = mdiag;
    let read = Library::from_bytes(&saved.to_bytes()).unwrap();
    assert_eq!(read.mdiag, lib.mdiag);
    // The noise follows the curvature (`‖·‖ / mdiag`).
    let want = saved.trace_noise[0] * 0.012;
    assert!(
        (read.trace_noise[0] - want).abs() <= 1e-6 * want,
        "{read:?}"
    );
    assert_eq!(read.trace_noise[1], saved.trace_noise[1]);

    let mut fp = vec![0.0f32; 64 * 64];
    for (p, c) in [(&probe, 3.0f32), (&nb, 2.0)] {
        for y in 0..p.height {
            for x in 0..p.width {
                fp[(p.y0 + y) * 64 + p.x0 + x] += c * p.values[y * p.width + x];
            }
        }
    }
    flat.apply(&mut fp).unwrap();
    fp.iter_mut().for_each(|v| *v += 5.0);
    let cfg = SolverConfig::default();
    for consolidated in [false, true] {
        for lib in [&lib, &read] {
            let mut e = TraceEngine::new(Arc::new(lib.clone()), cfg).unwrap();
            e.set_consolidated_ring_gradient(consolidated);
            for _ in 0..4 {
                let r = e.process(&fp).unwrap();
                assert!(r.traces.iter().all(|v| v.is_finite() && *v < 1e3), "{r:?}");
                assert!(r.sweeps < cfg.max_sweeps, "did not converge: {r:?}");
            }
        }
    }
}

fn lib_noise(e: &TraceEngine) -> f32 {
    e.library().trace_noise()[0]
}

#[test]
fn residual_is_zero_when_the_model_is_exact_and_keeps_missing_pixels() {
    let t = 5;
    let c = traces(6, t, 3);
    let mut frames = unfiltered_frames(&c);
    let mut b = LibraryBuilder::new(dims())
        .background(BackgroundModel::Basis(vec![global_map()]))
        .version(4);
    for (i, &centre) in CENTRES.iter().enumerate() {
        b.push(footprint(i as u64, centre));
    }
    let lib = Arc::new(b.build(&mut IdentityFilter(dims())).unwrap());
    let mut e = TraceEngine::new(lib.clone(), tight()).unwrap();
    let last = frames.last_mut().unwrap();
    last[3] = f32::NAN;
    let mut r = None;
    for f in &frames {
        r = Some(e.process(f).unwrap());
    }
    let r = r.unwrap();
    let mut out = vec![0.0; dims().pixels()];
    lib.residual(frames.last().unwrap(), &r, &mut out).unwrap();
    assert!(out[3].is_nan());
    let worst = out
        .iter()
        .filter(|v| v.is_finite())
        .fold(0.0f32, |m, v| m.max(v.abs()));
    assert!(worst < 1e-2, "worst residual {worst}");
    // A frame with extra light: the residual is that light.
    let mut bright = frames.last().unwrap().clone();
    bright[0] += 5.0;
    lib.residual(&bright, &r, &mut out).unwrap();
    assert!((out[0] - 5.0).abs() < 1e-2);
    // Traces from another library version are refused.
    let mut stale = r.clone();
    stale.library_version += 1;
    assert!(lib.residual(&bright, &stale, &mut out).is_err());
}

/// Quiet cells: the non-negative trace is clipped at 0 (half-rectified
/// noise); the signed trace `c + g/m` is centred on 0 with symmetric noise
/// of the trace-noise scale, and active cells keep their trace.
#[test]
fn signed_traces_are_centred_and_symmetric_on_quiet_cells() {
    let t = 1500;
    let sigma = 0.5;
    let mut c = traces(6, t, 21);
    // Cell 5 is isolated, cell 1 overlaps an active neighbour (cell 0).
    let quiet = [1usize, 5];
    for &q in &quiet {
        c[q].iter_mut().for_each(|v| *v = 0.0);
    }
    let frames = filtered_frames(&c, sigma, 22);
    for model in [
        BackgroundModel::None,
        BackgroundModel::Basis(vec![global_map()]),
        BackgroundModel::Ring {
            inner_px: 7.0,
            outer_px: 12.0,
        },
    ] {
        // Without a background model the global term is unmodelled light.
        let frames: Vec<Vec<f32>> = if matches!(model, BackgroundModel::None) {
            filtered_frames(&c, sigma, 22)
                .into_iter()
                .zip(0..)
                .map(|(mut f, s)| {
                    let st = 3.0 * (s as f32 * 0.9).sin();
                    for (o, &gv) in f.iter_mut().zip(&global_map()) {
                        *o -= gv * st;
                    }
                    f
                })
                .collect()
        } else {
            frames.clone()
        };
        let mut b = LibraryBuilder::new(dims())
            .noise(vec![sigma; W * H])
            .background(model.clone());
        for (i, &centre) in CENTRES.iter().enumerate() {
            b.push(footprint(i as u64, centre));
        }
        let lib = Arc::new(b.build(&mut flattener()).unwrap());
        let mut e = TraceEngine::new(lib.clone(), SolverConfig::default()).unwrap();
        e.set_signed(true);
        let mut clipped = vec![Vec::new(); 6];
        let mut signed = vec![Vec::new(); 6];
        for f in &frames {
            let r = e.process(f).unwrap();
            assert_eq!(r.signed.len(), 6);
            for i in 0..6 {
                clipped[i].push(f64::from(r.traces[i]));
                signed[i].push(f64::from(r.signed[i]));
            }
        }
        let mean = |v: &[f64]| v.iter().sum::<f64>() / v.len() as f64;
        for &q in &quiet {
            let sd_noise = f64::from(lib.trace_noise()[q]);
            let (cm, sm) = (mean(&clipped[q]), mean(&signed[q]));
            let sd = (signed[q].iter().map(|v| (v - sm).powi(2)).sum::<f64>() / t as f64).sqrt();
            let skew = signed[q]
                .iter()
                .map(|v| ((v - sm) / sd).powi(3))
                .sum::<f64>()
                / t as f64;
            let neg = signed[q].iter().filter(|&&v| v < 0.0).count() as f64 / t as f64;
            let zeros = clipped[q].iter().filter(|&&v| v == 0.0).count() as f64 / t as f64;
            let msg = format!(
                "{model:?} cell {q}: clipped mean {cm:.4} zeros {zeros:.2}; signed mean {sm:.4} \
                 sd {sd:.4} (trace noise {sd_noise:.4}) skew {skew:.3} negative {neg:.2}"
            );
            // The clipped trace is half-rectified noise: biased up, often exactly 0.
            assert!(clipped[q].iter().all(|&v| v >= 0.0), "{msg}");
            assert!(zeros > 0.3 && cm > 0.2 * sd, "{msg}");
            // The signed trace is centred on 0 with symmetric noise of the
            // trace-noise scale.
            assert!(sm.abs() < 0.1 * sd, "{msg}");
            assert!((0.4..0.6).contains(&neg), "{msg}");
            assert!(skew.abs() < 0.25, "{msg}");
            assert!(sd > 0.7 * sd_noise && sd < 1.6 * sd_noise, "{msg}");
        }
        // Where the solve is not clipping, the signed trace is the trace to
        // within the solver's tolerance (a fraction of the trace noise).
        for i in 0..6 {
            let sd_noise = f64::from(lib.trace_noise()[i]);
            for (s, (&a, &b)) in clipped[i].iter().zip(&signed[i]).enumerate() {
                if a > 0.0 {
                    assert!(
                        (a - b).abs() < 0.5 * sd_noise,
                        "{model:?} cell {i} frame {s}: {a} vs {b} (noise {sd_noise})"
                    );
                } else {
                    // Clipped: the unconstrained minimum is at or below 0.
                    assert!(b <= 0.5 * sd_noise, "{model:?} cell {i} frame {s}: {b}");
                }
            }
        }
    }
}

/// The signed traces are read off the solution: turning them on changes
/// neither the traces nor the background, bit for bit (missing pixels and
/// their refill passes included); off, `signed` is empty.
#[test]
fn signed_traces_leave_the_solve_bit_identical() {
    let t = 80;
    let c = traces(6, t, 31);
    let mut frames = filtered_frames(&c, 0.5, 32);
    // A band of missing pixels on some frames (the EM refill path).
    for (s, f) in frames.iter_mut().enumerate() {
        if s % 3 == 0 {
            for y in 0..H {
                for x in 0..3 + s % 4 {
                    f[y * W + x] = f32::NAN;
                }
            }
        }
    }
    for model in [
        BackgroundModel::None,
        BackgroundModel::Basis(vec![global_map()]),
        BackgroundModel::Ring {
            inner_px: 7.0,
            outer_px: 12.0,
        },
    ] {
        let lib = Arc::new(library(&[0, 1, 2, 3, 4, 5], model.clone(), 4));
        let mut off = TraceEngine::new(lib.clone(), SolverConfig::default()).unwrap();
        let mut on = TraceEngine::new(lib.clone(), SolverConfig::default()).unwrap();
        on.set_signed(true);
        assert!(on.signed() && !off.signed());
        for f in &frames {
            let a = off.process(f).unwrap();
            let b = on.process(f).unwrap();
            assert!(a.signed.is_empty());
            assert_eq!(b.signed.len(), 6);
            let bits = |v: &[f32]| v.iter().map(|x| x.to_bits()).collect::<Vec<_>>();
            assert_eq!(bits(&a.traces), bits(&b.traces), "{model:?}");
            assert_eq!(bits(&a.background), bits(&b.background), "{model:?}");
            assert_eq!(a.sweeps, b.sweeps);
        }
    }
}

/// What `process_into` reads of a frame (full field of view), computed outside the engine.
fn projections_of(lib: &Library, frame: &[f32]) -> (Vec<f32>, Vec<f32>) {
    let bs = lib.block_px();
    let mut blocks = vec![0.0f32; lib.grid_len()];
    if bs > 0 {
        let gw = W.div_ceil(bs);
        for (y, row) in frame.chunks(W).enumerate() {
            for (bx, seg) in row.chunks(bs).enumerate() {
                blocks[(y / bs) * gw + bx] += seg.iter().sum::<f32>();
            }
        }
    }
    let cells = (0..lib.len())
        .map(|i| {
            let (p, v) = lib.core_col(i);
            let mut s: f32 = p.iter().zip(v).map(|(&q, &a)| a * frame[q as usize]).sum();
            let (bi, li) = lib.lowpass(i);
            for (&b, &l) in bi.iter().zip(li) {
                s -= l * blocks[b as usize];
            }
            s
        })
        .collect();
    let background = match &lib.bg {
        BgTerms::Basis { k, maps, .. } => (0..*k)
            .map(|a| {
                maps[a * W * H..(a + 1) * W * H]
                    .iter()
                    .zip(frame)
                    .map(|(&g, &y)| f64::from(g) * f64::from(y))
                    .sum::<f64>() as f32
            })
            .collect(),
        BgTerms::Ring {
            ring_start,
            ring_pix,
            ..
        } => (0..lib.len())
            .map(|i| {
                let px = &ring_pix[ring_start[i]..ring_start[i + 1]];
                if px.is_empty() {
                    0.0
                } else {
                    px.iter().map(|&q| frame[q as usize]).sum::<f32>() / px.len() as f32
                }
            })
            .collect(),
        BgTerms::None => Vec::new(),
    };
    (cells, background)
}

#[test]
fn projections_solve_like_the_frame() {
    let c = traces(6, 40, 3);
    let frames = filtered_frames(&c, 0.3, 9);
    for model in [
        BackgroundModel::None,
        BackgroundModel::Basis(vec![global_map()]),
        BackgroundModel::Ring {
            inner_px: 7.0,
            outer_px: 12.0,
        },
    ] {
        let lib = Arc::new(library(&[0, 1, 2, 3, 4, 5], model, 1));
        let mut by_frame = TraceEngine::new(lib.clone(), tight()).unwrap();
        let mut by_proj = TraceEngine::new(lib.clone(), tight()).unwrap();
        by_frame.set_consolidated_ring_gradient(true);
        by_proj.set_consolidated_ring_gradient(true);
        let (mut a, mut b) = (FrameTraces::default(), FrameTraces::default());
        for (t, f) in frames.iter().enumerate() {
            by_frame.process_into(f, &mut a).unwrap();
            let (cells, background) = projections_of(&lib, f);
            assert_eq!(background.len(), lib.background_len());
            by_proj
                .process_projected(&cells, &background, &mut b)
                .unwrap();
            assert_eq!((b.frame_index, b.library_version), (t as u64, 1));
            for (i, (x, y)) in a.traces.iter().zip(&b.traces).enumerate() {
                assert!(
                    (x - y).abs() <= 1e-3 * (1.0 + x.abs()),
                    "frame {t} cell {i}: {x} from the frame, {y} from its projections"
                );
            }
            assert_eq!(a.background.len(), b.background.len());
            for (x, y) in a.background.iter().zip(&b.background) {
                assert!((x - y).abs() <= 1e-3 * (1.0 + x.abs()));
            }
        }
        assert_eq!(by_proj.next_frame(), frames.len() as u64);
        // Wrong lengths are errors, not panics.
        assert!(by_proj.process_projected(&[0.0; 5], &[], &mut b).is_err());
        let bad = vec![0.0f32; lib.background_len() + 1];
        assert!(by_proj.process_projected(&[0.0; 6], &bad, &mut b).is_err());
        assert!(by_proj
            .process_projected(&[f32::NAN; 6], &bad[1..], &mut b)
            .is_err());
    }
}

#[test]
fn a_rejected_projection_leaves_the_engine_as_it_was() {
    let c = traces(6, 40, 3);
    let frames = filtered_frames(&c, 0.3, 9);
    for model in [
        BackgroundModel::None,
        BackgroundModel::Basis(vec![global_map()]),
        BackgroundModel::Ring {
            inner_px: 7.0,
            outer_px: 12.0,
        },
    ] {
        let lib = Arc::new(library(&[0, 1, 2, 3, 4, 5], model, 1));
        let mut hit = TraceEngine::new(lib.clone(), tight()).unwrap();
        let mut fresh = TraceEngine::new(lib.clone(), tight()).unwrap();
        let (mut a, mut b) = (FrameTraces::default(), FrameTraces::default());
        let (cells, background) = projections_of(&lib, &frames[0]);
        let mut nan_cells = cells.clone();
        nan_cells[2] = f32::NAN;
        assert!(hit
            .process_projected(&nan_cells, &background, &mut a)
            .is_err());
        if !background.is_empty() {
            let mut nan_bg = background.clone();
            nan_bg[0] = f32::INFINITY;
            assert!(hit.process_projected(&cells, &nan_bg, &mut a).is_err());
        }
        assert_eq!(hit.next_frame(), 0);
        for f in &frames[..3] {
            let (cells, background) = projections_of(&lib, f);
            hit.process_projected(&cells, &background, &mut a).unwrap();
            fresh
                .process_projected(&cells, &background, &mut b)
                .unwrap();
            assert_eq!(a.frame_index, b.frame_index);
            assert_eq!(a.traces, b.traces);
            assert_eq!(a.background, b.background);
        }
    }
}

/// A cell's filtered column and moat are a function of the cell alone:
/// bit for bit the same built alone, with other cells (near and far), in
/// another order, and when the others are reused from an earlier library.
#[test]
fn a_column_does_not_depend_on_the_other_cells() {
    let d = Dims::new(400, 300).unwrap();
    let mask: Vec<u8> = (0..d.pixels())
        .map(|i| {
            let (dy, dx) = ((i / 400) as f32 - 150.0, (i % 400) as f32 - 200.0);
            u8::from((dy / 148.0).powi(2) + (dx / 198.0).powi(2) < 1.0)
        })
        .collect();
    let cfg = FlattenConfig {
        cell_diameter_px: 5.0,
        ..FlattenConfig::default()
    };
    let mut flat = GlowFlattener::new(&FovMask::from_mask(d, &mask).unwrap(), &cfg).unwrap();
    // The probe, a neighbour, and cells further than six low-pass σ away
    // along both axes (where the recursive low-pass still has weight).
    let centres = [
        (150.0f32, 200.0f32),
        (156.0, 209.0),
        (150.0, 290.0),
        (150.0, 60.0),
        (60.0, 200.0),
        (240.0, 200.0),
        (70.0, 330.0),
        (20.0, 200.0),
    ];
    let build = |flat: &mut GlowFlattener, ids: &[usize], prev: Option<Arc<Library>>| {
        let mut b = LibraryBuilder::new(d).fov(mask.clone());
        if let Some(p) = prev {
            b = b.reuse(p);
        }
        for &i in ids {
            let mut fp = footprint(i as u64, centres[i]);
            fp.values.iter_mut().for_each(|v| *v *= 1.0 + i as f32);
            b.push(fp);
        }
        b.build(flat).unwrap()
    };
    let bits = |lib: &Library, id: u64| {
        let s = lib.slot(id).unwrap();
        let b = |v: &[f32]| v.iter().map(|x| x.to_bits()).collect::<Vec<_>>();
        (b(lib.filtered(s).1), b(lib.lowpass(s).1))
    };
    let alone = build(&mut flat, &[0], None);
    let want = bits(&alone, 0);
    assert!(want.1.iter().any(|&v| v != 0), "the probe has a moat");
    let all = build(&mut flat, &[0, 1, 2, 3, 4, 5, 6, 7], None);
    assert_eq!(bits(&all, 0), want);
    let reordered = build(&mut flat, &[7, 3, 5, 0, 6, 2, 4, 1], None);
    assert_eq!(bits(&reordered, 0), want);
    // The others reused, the probe filtered on its own in the rebuild.
    let others = Arc::new(build(&mut flat, &[1, 2, 3, 4, 5, 6, 7], None));
    let rebuilt = build(&mut flat, &[1, 2, 3, 4, 5, 6, 7, 0], Some(others.clone()));
    assert_eq!(bits(&rebuilt, 0), want);
    for id in 1..8 {
        assert_eq!(bits(&rebuilt, id), bits(&all, id), "cell {id}");
        assert_eq!(bits(&rebuilt, id), bits(&others, id), "cell {id}");
    }
}

/// The window the build filters a footprint on gives the terms of the
/// whole frame filtered with that footprint alone, at rounding level, with
/// or without a windowed filter.
#[test]
fn window_build_matches_the_whole_frame() {
    struct WholeFrame(GlowFlattener);
    impl LinearFilter for WholeFrame {
        fn dims(&self) -> Dims {
            self.0.dims()
        }
        fn lowpass_sigma_px(&self) -> f32 {
            self.0.sigma()
        }
        fn apply(&mut self, frame: &mut [f32]) -> Result<(), crate::preprocess::PreprocessError> {
            self.0.apply(frame).map(|_| ())
        }
    }
    let ids = [0usize, 1, 2, 3, 4, 5];
    // Every other cell carries a skirt on a few of its moat blocks.
    let plain = library(&ids, BackgroundModel::None, 1);
    let builder = || {
        let mut b = LibraryBuilder::new(dims()).version(1);
        for &i in &ids {
            let fp = footprint(i as u64, CENTRES[i]);
            let (c, r) = plain.support(i);
            let skirt: Vec<(u32, f32)> = if i % 2 == 0 {
                let blks = plain.lowpass(i).0;
                blks.iter().step_by(3).map(|&q| (q, 0.02)).collect()
            } else {
                Vec::new()
            };
            b.push_disk_skirt(fp, c, r, skirt);
        }
        b
    };
    let windowed = builder().build(&mut flattener()).unwrap();
    assert!(!windowed.skirt(0).0.is_empty());
    let whole = builder().build(&mut WholeFrame(flattener())).unwrap();
    for s in 0..ids.len() {
        for (a, b) in [
            (windowed.filtered(s).1, whole.filtered(s).1),
            (windowed.lowpass(s).1, whole.lowpass(s).1),
        ] {
            assert_eq!(a.len(), b.len());
            for (u, v) in a.iter().zip(b) {
                assert!((u - v).abs() <= 4.0 * f32::EPSILON, "slot {s}: {u} vs {v}");
            }
        }
    }
}

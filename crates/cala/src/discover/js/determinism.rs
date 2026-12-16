//! The Rust half of the app's Discover determinism test
//! (`apps/cala/src/__tests__/discover-determinism.test.ts`): the same movie and params, the app's
//! WASM objects driven natively on the in-process schedule ([`InProcess`]), the same digest.
//! The two halves must give the same final library.

use super::*;
use crate::discover::inproc::{InProcess, JobLoop};
use crate::trace::js::JsTraceEngine;

const W: usize = 256;
const H: usize = 256;
const PX: usize = W * H;
const BATCH: usize = 8;
const FRAMES: usize = 640;
/// The fast loop's noise map interval (`FAST_LOOP_DEFAULTS.noiseEvery`), frames.
const NOISE_EVERY: usize = 200;

/// The test's `lcgClassic`: JavaScript's f64 arithmetic, rounding included.
fn lcg_classic(seed: f64) -> impl FnMut() -> f64 {
    let mut s = seed;
    move || {
        s = (s * 1103515245.0 + 12345.0) % 2147483648.0;
        s / 2147483648.0
    }
}

fn cells() -> Vec<(i64, i64)> {
    let mut rand = lcg_classic(11.0);
    let mut out = Vec::new();
    for gy in 0..5 {
        for gx in 0..5 {
            let y = 16 + gy * 48 + (rand() * 12.0).floor() as i64;
            let x = 16 + gx * 48 + (rand() * 12.0).floor() as i64;
            out.push((y, x));
        }
    }
    out
}

/// The test's movie: each value is computed in f64 and stored to f32, as a `Float32Array` does
/// (`exp` from `libm`, whatever the host's; the digest below checks it agrees with `Math.exp`).
fn movie() -> Vec<f32> {
    let cells = cells();
    let mut rand = lcg_classic(3.0);
    let mut level = vec![0.0f64; cells.len()];
    let mut out = vec![0f32; FRAMES * PX];
    for t in 0..FRAMES {
        for l in level.iter_mut() {
            *l *= 0.7;
            if rand() < 0.08 {
                *l += 25.0;
            }
        }
        let f = &mut out[t * PX..(t + 1) * PX];
        for v in f.iter_mut() {
            let mut s = 0.0;
            for _ in 0..12 {
                s += rand();
            }
            *v = (s - 6.0) as f32;
        }
        for (c, &(cy, cx)) in cells.iter().enumerate() {
            for y in cy - 8..=cy + 8 {
                for x in cx - 8..=cx + 8 {
                    let d = ((y - cy).pow(2) + (x - cx).pow(2)) as f64;
                    let i = y as usize * W + x as usize;
                    f[i] = (f64::from(f[i]) + level[c] * libm::exp(-d / 8.0)) as f32;
                }
            }
        }
    }
    out
}

/// FNV-1a over little-endian bytes, as 8 hex digits (the test's `digest`).
fn fnv(parts: &[&[u8]]) -> String {
    let mut h: u32 = 0x811c9dc5;
    for p in parts {
        for &b in *p {
            h = (h ^ u32::from(b)).wrapping_mul(0x01000193);
        }
    }
    format!("{h:08x}")
}

fn bytes_u32(v: &[u32]) -> Vec<u8> {
    v.iter().flat_map(|x| x.to_le_bytes()).collect()
}

fn bytes_f32(v: &[f32]) -> Vec<u8> {
    v.iter().flat_map(|x| x.to_le_bytes()).collect()
}

/// Discover over `frames` as the app runs it; returns the digest of the final library's
/// footprints and its cell count.
fn discover(frames: &[f32]) -> (String, u32) {
    let json = include_str!("../../../tests/fixtures/discover-determinism-params.json");
    let params = ResolvedParams::from_json(json).unwrap();
    let fov = vec![1u8; PX];
    let noise = vec![1f32; PX];
    let mut sl = JsSlowLoop::new(W as u32, H as u32, &fov, &noise, &params).unwrap();
    sl.set_visit_schedule(true);
    let mut worker = JsVisitWorker::new(W as u32, H as u32, &fov, &noise, &params).unwrap();
    let mut visits = InProcess::new();
    let mut sched = DiscoverSchedule::new(true);
    sched.set_slots(1).unwrap();
    let mut engine: Option<JsTraceEngine> = None;
    let (mut version, mut cells) = (0.0, 0usize);
    let mut last_noise = 0;
    for start in (0..FRAMES).step_by(BATCH) {
        if let Some(lib) = visits.library_for(start as f64) {
            let lib = JsTraceLibrary::from_arc(lib);
            version = lib.version();
            cells = lib.cell_count() as usize;
            match engine.as_mut() {
                Some(e) => e.set_library(&lib).unwrap(),
                None => engine = Some(JsTraceEngine::new(&lib, &params).unwrap()),
            }
        }
        let batch = &frames[start * PX..(start + BATCH) * PX];
        let (traces, background) = match engine.as_mut() {
            Some(e) if cells > 0 => {
                let t = e.process_frames(batch, BATCH as u32).unwrap();
                (t, Some(e.last_background()))
            }
            _ => (Vec::new(), None),
        };
        if start - last_noise >= NOISE_EVERY {
            last_noise = start;
            sl.set_noise(&noise).unwrap();
            worker.set_noise(&noise).unwrap();
        }
        let nb = background.as_ref().map_or(0, |b| b.len() / BATCH);
        for i in 0..BATCH {
            let bg = background
                .as_ref()
                .map(|b| b[i * nb..(i + 1) * nb].to_vec());
            sl.observe(
                &batch[i * PX..(i + 1) * PX],
                version,
                &traces[i * cells..(i + 1) * cells],
                bg,
                Some((start + i) as f64),
            )
            .unwrap();
        }
        visits
            .batch_end(&mut sched, &mut sl, &mut worker, start as f64, BATCH as f64)
            .unwrap();
    }
    visits.end(&mut sched, &mut sl, &mut worker).unwrap();
    assert!(sl.visit_cap_on());
    let lib = sl.finalize().unwrap();
    let digest = fnv(&[
        &bytes_u32(&lib.support_starts()),
        &bytes_u32(&lib.support_pixels()),
        &bytes_f32(&lib.footprint_values()),
    ]);
    (digest, lib.cell_count())
}

#[test]
fn the_in_process_schedule_gives_the_apps_library() {
    let frames = movie();
    assert_eq!(fnv(&[&bytes_f32(&frames)]), "f4609c8b");
    let (digest, cells) = discover(&frames);
    assert!(cells >= 20, "{cells} cells");
    assert_eq!(digest, "5ce29edf");
}

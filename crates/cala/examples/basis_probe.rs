//! Offline emulation of a persistent spatial basis per tile, against
//! today's fresh basis per window.
//!
//! ```text
//! cargo run --release --example basis_probe -- <frames.i16> <out dir>
//!     [--tiling plain|offset] [--configs START:CAP[:EDGE],...] [--keep-share F]
//!     [--threads N] [--windows N]
//! ```
//!
//! `<frames.i16>` is `qc_eval --frames-out` (or `discover_eval
//! --compress-dump`): `CALAWIN1`, u32 width, height, frames, f32 quant, then
//! the quantized frames the compressor got. The frames are cut into
//! 600-frame windows (a last, shorter window is left out) and 64 px tiles.
//!
//! Every tile of every window is compressed as the app does today
//! ([`compress_tile`], the reference). Then, for each configuration
//! `START:CAP` (window index the basis starts at; largest rank, 0 for none),
//! the tile's persistent basis `U` (pixels x R, orthonormal) is updated:
//!
//! 1. coefficients `C = Uᵀ Y` of the window's centred frames `Y`;
//! 2. the leftover `Y − U C`, quantized as the compressor buffers frames, goes
//!    through [`compress_tile`]; of its components, those whose time course
//!    passes the shipped lag-1 cut ([`rank_threshold`]) are added to `U`
//!    (the shipped compressor keeps one component when none passes; here
//!    none is added);
//!    With `EDGE` > 0 a passing component is added only when its energy
//!    also exceeds `EDGE` times the white-noise edge of the leftover; the
//!    others stay the window's own (local) components, outside the basis;
//! 3. with a cap, when R exceeds it, the basis is compacted: the eigenvectors
//!    of the summed coefficient Gram of every stored window rotate `U` and the
//!    stored coefficients; a direction is dropped when its time course fails
//!    the lag-1 cut in every stored window, and the weakest of the rest when
//!    more than `keep-share x CAP` (default 0.75) are left.
//!
//! Stored coefficients are not kept: per tile and window the probe keeps the
//! coefficient Gram `CᵀC`, its lag-1 counterpart and `Uᵀ W` (the window's
//! reference factors in the basis), which is all a rotation and its losses
//! need.
//!
//! Writes to `<out dir>`:
//! - `windows.tsv`: per configuration, tile and window, the ranks, the
//!   leftover share of the window's energy (reference and persistent), the
//!   share of the reference factors' energy inside the basis, and the
//!   single-thread seconds of the reference compression and of the update;
//! - `compactions.tsv`: per compaction, the ranks and the energy it dropped;
//! - `final.tsv`: per capped configuration, tile and window, the same shares
//!   at the end of the run (after every later compaction);
//! - `basis_<START>_<CAP>.bin`: the final `U` per tile (u32 tile count, then
//!   per tile u32 x0, y0, w, h, R and f32 `P x R` row-major).

use std::io::{Read, Write};
use std::time::Instant;

use calab_cala::compress::blend::{grid_of, Tiling};
use calab_cala::compress::{
    compress_tile, k0_after, rank_threshold, tile_config, CompressConfig, TileFactors, MISSING,
};
use calab_cala::preprocess::Dims;

/// Frames per window, as the app's compressor.
const WINDOW: usize = 600;
/// A new direction is dropped when Gram-Schmidt against the basis leaves less
/// than this share of its norm (it is already in the span).
const ORTH_FLOOR: f64 = 1e-3;

#[derive(Clone, Copy)]
struct Config {
    start: usize,
    cap: usize,
    /// 0, or a leftover component is added only when its energy also exceeds
    /// this multiple of the white-noise edge `σ² (√P + √T)²`, `σ²` the
    /// leftover's energy per pixel and frame.
    edge: f64,
}

/// One stored window of a capped configuration, in the current basis.
struct WinGram {
    /// `CᵀC` and the symmetrized lag-1 Gram `½ Σ_t (c_t c_{t−1}ᵀ + c_{t−1} c_tᵀ)`,
    /// `r x r` row-major (`r` = the basis rank when stored, zero-padded later).
    m: Vec<f64>,
    l: Vec<f64>,
    r: usize,
    /// `Uᵀ W` of the window's reference factors, `r x rw` row-major.
    a: Vec<f64>,
    rw: usize,
    /// `‖Y‖²` (centred) and `‖W‖²` of the window.
    y_energy: f64,
    /// `Σ ⟨y_t, y_{t−1}⟩` of the window.
    y_lag: f64,
    w_energy: f64,
    win: usize,
}

struct TileState {
    /// Basis columns, each `P` long, orthonormal.
    u: Vec<Vec<f64>>,
    /// Components the last leftover SVD kept (sets its starting rank).
    prev_res: Option<usize>,
    grams: Vec<WinGram>,
}

struct WindowRow {
    r_before: usize,
    added: usize,
    r_after: usize,
    compacted: bool,
    leftover_persistent: f64,
    reference_held: f64,
    r_pass: usize,
    /// `Σ ⟨y_t, y_{t−1}⟩ / Σ ‖y_t‖²` of the window.
    y_lag_share: f64,
    /// Share of the window's lag-1 energy outside the reference factors,
    /// and outside the persistent basis.
    signal_left_ref: f64,
    signal_left_persistent: f64,
    /// `Σ ‖y_t‖²` and `Σ ⟨y_t, y_{t−1}⟩` of the window.
    y_energy: f64,
    y_lag: f64,
    /// Local components of the window (edge configurations), their energy
    /// and lag-1 energy.
    local: usize,
    local_energy: f64,
    local_lag: f64,
    res_svd_rank: usize,
    secs: f64,
}

struct CompactionRow {
    r_before: usize,
    alive: usize,
    r_after: usize,
    forced: usize,
    /// Share of the stored windows' frame energy the dropped directions held.
    drop_frame_energy: f64,
    /// The same, for the dropped directions that passed the lag-1 cut somewhere.
    drop_forced_energy: f64,
    /// Share of the stored windows' reference-factor energy lost.
    reference_loss: f64,
    /// Largest per-window leftover increase.
    max_win_increase: f64,
    /// Share of the stored windows' lag-1 energy the dropped directions held,
    /// and the largest per-window share.
    signal_drop: f64,
    max_win_signal_drop: f64,
    secs: f64,
}

fn lag1(v: &[f32], t: usize, k: usize, j: usize) -> f64 {
    let col = |i: usize| f64::from(v[i * k + j]);
    let mu = (0..t).map(col).sum::<f64>() / t as f64;
    let (mut num, mut den) = (0.0, 0.0);
    for i in 0..t {
        let a = col(i) - mu;
        den += a * a;
        if i > 0 {
            num += a * (col(i - 1) - mu);
        }
    }
    num / den.max(1e-30)
}

/// Cyclic Jacobi eigen-decomposition of a symmetric `n x n` matrix:
/// eigenvalues descending and eigenvectors as the columns of `n x n` row-major.
fn sym_eig_desc(a: &[f64], n: usize) -> (Vec<f64>, Vec<f64>) {
    let mut a = a.to_vec();
    let mut v = vec![0.0; n * n];
    for i in 0..n {
        v[i * n + i] = 1.0;
    }
    for _sweep in 0..60 {
        let off: f64 = (0..n)
            .flat_map(|i| (0..n).filter(move |&j| j != i).map(move |j| (i, j)))
            .map(|(i, j)| a[i * n + j] * a[i * n + j])
            .sum();
        let diag: f64 = (0..n).map(|i| a[i * n + i] * a[i * n + i]).sum();
        if off <= 1e-26 * diag.max(1e-300) {
            break;
        }
        for p in 0..n {
            for q in p + 1..n {
                let apq = a[p * n + q];
                if apq.abs() < 1e-300 {
                    continue;
                }
                let theta = (a[q * n + q] - a[p * n + p]) / (2.0 * apq);
                let t = theta.signum() / (theta.abs() + (theta * theta + 1.0).sqrt());
                let t = if theta == 0.0 { 1.0 } else { t };
                let c = 1.0 / (t * t + 1.0).sqrt();
                let s = t * c;
                for k in 0..n {
                    let (akp, akq) = (a[k * n + p], a[k * n + q]);
                    a[k * n + p] = c * akp - s * akq;
                    a[k * n + q] = s * akp + c * akq;
                }
                for k in 0..n {
                    let (apk, aqk) = (a[p * n + k], a[q * n + k]);
                    a[p * n + k] = c * apk - s * aqk;
                    a[q * n + k] = s * apk + c * aqk;
                }
                for k in 0..n {
                    let (vkp, vkq) = (v[k * n + p], v[k * n + q]);
                    v[k * n + p] = c * vkp - s * vkq;
                    v[k * n + q] = s * vkp + c * vkq;
                }
            }
        }
    }
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&i, &j| a[j * n + j].total_cmp(&a[i * n + i]));
    let vals = order.iter().map(|&i| a[i * n + i]).collect();
    let mut vecs = vec![0.0; n * n];
    for (c, &i) in order.iter().enumerate() {
        for k in 0..n {
            vecs[k * n + c] = v[k * n + i];
        }
    }
    (vals, vecs)
}

/// `qᵀ X q` for `X` `r x r` (zero-padded to `q.len()`).
fn quad(x: &[f64], r: usize, q: &[f64]) -> f64 {
    let mut s = 0.0;
    for i in 0..r {
        let mut row = 0.0;
        for j in 0..r {
            row += x[i * r + j] * q[j];
        }
        s += q[i] * row;
    }
    s
}

/// `Qᵀ X Q` for `X` `r x r` padded to `n`, `Q` `n x k` row-major.
fn rotate_gram(x: &[f64], r: usize, q: &[f64], n: usize, k: usize) -> Vec<f64> {
    let mut xq = vec![0.0; r * k];
    for i in 0..r {
        for j in 0..r {
            let xv = x[i * r + j];
            if xv == 0.0 {
                continue;
            }
            for c in 0..k {
                xq[i * k + c] += xv * q[j * k + c];
            }
        }
    }
    let _ = n;
    let mut out = vec![0.0; k * k];
    for i in 0..r {
        for a in 0..k {
            let qa = q[i * k + a];
            if qa == 0.0 {
                continue;
            }
            for b in 0..k {
                out[a * k + b] += qa * xq[i * k + b];
            }
        }
    }
    out
}

fn compact(st: &mut TileState, cap: usize, keep_share: f64, thr: f64) -> CompactionRow {
    let t0 = Instant::now();
    let n = st.u.len();
    let mut g = vec![0.0; n * n];
    for wg in &st.grams {
        for i in 0..wg.r {
            for j in 0..wg.r {
                g[i * n + j] += wg.m[i * wg.r + j];
            }
        }
    }
    let (vals, vecs) = sym_eig_desc(&g, n);
    let col = |c: usize| -> Vec<f64> { (0..n).map(|k| vecs[k * n + c]).collect() };
    let alive: Vec<bool> = (0..n)
        .map(|c| {
            let q = col(c);
            st.grams.iter().any(|wg| {
                let qr = &q[..wg.r];
                let m = quad(&wg.m, wg.r, qr);
                m > 0.0 && quad(&wg.l, wg.r, qr) / m > thr
            })
        })
        .collect();
    let target = ((cap as f64 * keep_share).round() as usize).max(1);
    let mut keep: Vec<usize> = (0..n).filter(|&c| alive[c]).collect();
    let n_alive = keep.len();
    keep.truncate(target);
    let forced = n_alive - keep.len();
    let k = keep.len();
    let mut qk = vec![0.0; n * k];
    for (c, &j) in keep.iter().enumerate() {
        for i in 0..n {
            qk[i * k + c] = vecs[i * n + j];
        }
    }
    let forced_energy: f64 = (0..n)
        .filter(|c| alive[*c] && !keep.contains(c))
        .map(|c| vals[c].max(0.0))
        .sum();
    // New basis U Q_k.
    let p = st.u[0].len();
    let mut u2 = vec![vec![0.0; p]; k];
    for (j, uj) in st.u.iter().enumerate() {
        for c in 0..k {
            let w = qk[j * k + c];
            if w != 0.0 {
                for (o, &x) in u2[c].iter_mut().zip(uj) {
                    *o += w * x;
                }
            }
        }
    }
    let (mut y_total, mut drop_total, mut w_total, mut w_loss, mut max_inc) =
        (0.0, 0.0, 0.0, 0.0, 0.0f64);
    let (mut lag_total, mut lag_drop, mut max_lag) = (0.0, 0.0, 0.0f64);
    for wg in st.grams.iter_mut() {
        let r = wg.r;
        let q_r: Vec<f64> = qk[..r * k].to_vec();
        let m2 = rotate_gram(&wg.m, r, &q_r, n, k);
        let l2 = rotate_gram(&wg.l, r, &q_r, n, k);
        let before: f64 = (0..r).map(|i| wg.m[i * r + i]).sum();
        let lag_before: f64 = (0..r).map(|i| wg.l[i * r + i]).sum();
        let lag_after: f64 = (0..k).map(|i| l2[i * k + i]).sum();
        lag_total += wg.y_lag;
        lag_drop += lag_before - lag_after;
        max_lag = max_lag.max((lag_before - lag_after) / wg.y_lag.max(1e-30));
        let after: f64 = (0..k).map(|i| m2[i * k + i]).sum();
        let mut a2 = vec![0.0; k * wg.rw];
        for i in 0..r {
            for c in 0..k {
                let qv = q_r[i * k + c];
                for j in 0..wg.rw {
                    a2[c * wg.rw + j] += qv * wg.a[i * wg.rw + j];
                }
            }
        }
        let a_before: f64 = wg.a.iter().map(|x| x * x).sum();
        let a_after: f64 = a2.iter().map(|x| x * x).sum();
        y_total += wg.y_energy;
        drop_total += before - after;
        w_total += wg.w_energy;
        w_loss += a_before - a_after;
        max_inc = max_inc.max((before - after) / wg.y_energy.max(1e-30));
        wg.m = m2;
        wg.l = l2;
        wg.a = a2;
        wg.r = k;
    }
    st.u = u2;
    CompactionRow {
        r_before: n,
        alive: n_alive,
        r_after: k,
        forced,
        drop_frame_energy: drop_total / y_total.max(1e-30),
        drop_forced_energy: forced_energy / y_total.max(1e-30),
        reference_loss: w_loss / w_total.max(1e-30),
        max_win_increase: max_inc,
        signal_drop: lag_drop / lag_total.max(1e-30),
        max_win_signal_drop: max_lag,
        secs: t0.elapsed().as_secs_f64(),
    }
}

/// `out (m x n) = a (m x k) · b (k x n)`, row-major f32, `beta` scales `out`.
fn sgemm(m: usize, k: usize, n: usize, a: &[f32], b: &[f32], beta: f32, out: &mut [f32]) {
    // SAFETY: row-major operands with the strides given; no overlap.
    unsafe {
        matrixmultiply::sgemm(
            m,
            k,
            n,
            1.0,
            a.as_ptr(),
            k as isize,
            1,
            b.as_ptr(),
            n as isize,
            1,
            beta,
            out.as_mut_ptr(),
            n as isize,
            1,
        );
    }
}

/// `aᵀ b` for `a` `(m x k)` and `b` `(m x n)` row-major f32: `(k x n)`.
fn sgemm_tn(m: usize, k: usize, n: usize, a: &[f32], b: &[f32], out: &mut [f32]) {
    // SAFETY: `aᵀ` is `a` with swapped strides; row-major `b` and `out`.
    unsafe {
        matrixmultiply::sgemm(
            k,
            m,
            n,
            1.0,
            a.as_ptr(),
            1,
            k as isize,
            b.as_ptr(),
            n as isize,
            1,
            0.0,
            out.as_mut_ptr(),
            n as isize,
            1,
        );
    }
}

/// One tile of one window, for every configuration.
#[allow(clippy::too_many_arguments)]
fn tile_window(
    raw: &[i16],
    t: usize,
    p: usize,
    win: usize,
    cfg: &CompressConfig,
    configs: &[Config],
    states: &mut [TileState],
    prev_ref: &mut Option<usize>,
    seed: u64,
    keep_share: f64,
) -> (
    TileFactors,
    f64,
    Vec<Option<WindowRow>>,
    Vec<Option<CompactionRow>>,
) {
    let thr = rank_threshold(cfg, t);
    let t0 = Instant::now();
    let reference = compress_tile(raw, t, p, &tile_config(cfg, *prev_ref), seed);
    let ref_secs = t0.elapsed().as_secs_f64();
    *prev_ref = Some(reference.rank);
    // Centred frames, (T, P) f32, a missing sample 0 after centring (as the
    // compressor's `TileMatrix`).
    let mut acc = vec![0i64; p];
    let mut cnt = vec![0u32; p];
    for row in raw.chunks_exact(p) {
        for ((a, c), &v) in acc.iter_mut().zip(cnt.iter_mut()).zip(row) {
            if v != MISSING {
                *a += i64::from(v);
                *c += 1;
            }
        }
    }
    let inv_q = 1.0 / cfg.quant;
    let mean: Vec<f32> = acc
        .iter()
        .zip(&cnt)
        .map(|(&a, &c)| {
            if c > 0 {
                (a as f64 / f64::from(c)) as f32 * inv_q
            } else {
                0.0
            }
        })
        .collect();
    let y: Vec<f32> = raw
        .chunks_exact(p)
        .flat_map(|row| {
            row.iter().zip(&mean).map(move |(&v, &m)| {
                if v == MISSING {
                    0.0
                } else {
                    f32::from(v) * inv_q - m
                }
            })
        })
        .collect();
    let y_energy: f64 = y.iter().map(|&v| f64::from(v) * f64::from(v)).sum();
    // Lag-1 energy `Σ_t ⟨y_t, y_{t−1}⟩`: white noise adds nothing to it in
    // expectation, so the part a projection leaves out estimates the
    // temporally correlated ("real") signal it misses, free of the noise a
    // projection also keeps.
    let y_lag: f64 = y
        .chunks_exact(p)
        .zip(y.chunks_exact(p).skip(1))
        .map(|(a, b)| {
            a.iter()
                .zip(b)
                .map(|(&x, &z)| f64::from(x) * f64::from(z))
                .sum::<f64>()
        })
        .sum();
    // The reference components that pass the cut (the compressor keeps one
    // that fails when none passes).
    let pass: Vec<usize> = (0..reference.rank)
        .filter(|&j| lag1(&reference.temporal, t, reference.rank, j) > thr)
        .collect();
    let rw = pass.len();
    let (sp, rr) = (&reference.spatial, reference.rank);
    let ws: Vec<f32> = (0..p)
        .flat_map(|i| pass.iter().map(move |&j| sp[i * rr + j]))
        .collect();
    let col_energy: Vec<f64> = (0..rw)
        .map(|c| (0..p).map(|i| f64::from(ws[i * rw + c]).powi(2)).sum())
        .collect();
    let w_energy: f64 = col_energy.iter().sum();
    // The reference's lag-1 energy: Σ_j s_j² Σ_t v_j(t) v_j(t−1).
    let ref_lag: f64 = pass
        .iter()
        .zip(&col_energy)
        .map(|(&j, &e)| {
            let v = |i: usize| f64::from(reference.temporal[i * rr + j]);
            e * (1..t).map(|i| v(i) * v(i - 1)).sum::<f64>()
        })
        .sum();
    let mut rows = Vec::with_capacity(configs.len());
    let mut comps = Vec::with_capacity(configs.len());
    for (c, st) in configs.iter().zip(states.iter_mut()) {
        if win < c.start {
            rows.push(None);
            comps.push(None);
            continue;
        }
        let t1 = Instant::now();
        let r0 = st.u.len();
        // C = Y U (T x R).
        let ub: Vec<f32> = (0..p)
            .flat_map(|i| st.u.iter().map(move |u| u[i] as f32))
            .collect();
        let mut coef = vec![0.0f32; t * r0];
        let mut left = y.clone();
        if r0 > 0 {
            sgemm(t, p, r0, &y, &ub, 0.0, &mut coef);
            // Leftover Y − C Uᵀ.
            let ubt: Vec<f32> =
                st.u.iter()
                    .flat_map(|u| u.iter().map(|&x| x as f32))
                    .collect();
            let neg: Vec<f32> = coef.iter().map(|&x| -x).collect();
            sgemm(t, r0, p, &neg, &ubt, 1.0, &mut left);
        }
        let lq: Vec<i16> = left
            .iter()
            .map(|&v| calab_cala::compress::quantize(v, cfg.quant))
            .collect();
        let rcfg = match (r0, st.prev_res) {
            (0, _) => tile_config(cfg, None),
            (_, prev) => CompressConfig {
                k0: k0_after(prev.unwrap_or(0), cfg.k0),
                ..cfg.clone()
            },
        };
        let res = compress_tile(&lq, t, p, &rcfg, seed ^ (1 << 40));
        let mut added = 0;
        // Components that pass the lag-1 cut but not the edge: kept as the
        // window's own (local) components, outside the basis.
        let (mut local, mut local_energy, mut local_lag) = (0usize, 0.0f64, 0.0f64);
        for j in 0..res.rank {
            if lag1(&res.temporal, t, res.rank, j) <= thr {
                continue;
            }
            if c.edge > 0.0 {
                let sigma2 = res.energy / (p * t) as f64;
                let edge = sigma2 * ((p as f64).sqrt() + (t as f64).sqrt()).powi(2);
                let e: f64 = (0..p)
                    .map(|i| f64::from(res.spatial[i * res.rank + j]).powi(2))
                    .sum();
                if e <= c.edge * edge {
                    let v = |i: usize| f64::from(res.temporal[i * res.rank + j]);
                    local += 1;
                    local_energy += e;
                    local_lag += e * (1..t).map(|i| v(i) * v(i - 1)).sum::<f64>();
                    continue;
                }
            }
            let mut d: Vec<f64> = (0..p)
                .map(|i| f64::from(res.spatial[i * res.rank + j]))
                .collect();
            let n0 = d.iter().map(|x| x * x).sum::<f64>().sqrt();
            if n0 <= 0.0 {
                continue;
            }
            for _ in 0..2 {
                for u in &st.u {
                    let dot: f64 = u.iter().zip(&d).map(|(a, b)| a * b).sum();
                    for (x, &uv) in d.iter_mut().zip(u) {
                        *x -= dot * uv;
                    }
                }
            }
            let n1 = d.iter().map(|x| x * x).sum::<f64>().sqrt();
            if n1 < ORTH_FLOOR * n0 {
                continue;
            }
            d.iter_mut().for_each(|x| *x /= n1);
            st.u.push(d);
            added += 1;
        }
        st.prev_res = Some(added);
        let r1 = st.u.len();
        // Coefficients of the new directions.
        let mut full = vec![0.0f32; t * r1];
        for i in 0..t {
            full[i * r1..i * r1 + r0].copy_from_slice(&coef[i * r0..(i + 1) * r0]);
        }
        if r1 > r0 {
            let nb: Vec<f32> = (0..p)
                .flat_map(|i| st.u[r0..].iter().map(move |u| u[i] as f32))
                .collect();
            let mut cn = vec![0.0f32; t * (r1 - r0)];
            sgemm(t, p, r1 - r0, &y, &nb, 0.0, &mut cn);
            for i in 0..t {
                full[i * r1 + r0..(i + 1) * r1]
                    .copy_from_slice(&cn[i * (r1 - r0)..(i + 1) * (r1 - r0)]);
            }
        }
        let secs = t1.elapsed().as_secs_f64();
        let held: f64 = full.iter().map(|&v| f64::from(v) * f64::from(v)).sum();
        // Uᵀ W (R x rw): the reference factors in the basis.
        let ub1: Vec<f32> = (0..p)
            .flat_map(|i| st.u.iter().map(move |u| u[i] as f32))
            .collect();
        let mut a32 = vec![0.0f32; r1 * rw];
        if rw > 0 && r1 > 0 {
            sgemm_tn(p, r1, rw, &ub1, &ws, &mut a32);
        }
        let a: Vec<f64> = a32.iter().map(|&v| f64::from(v)).collect();
        let a_energy: f64 = a.iter().map(|x| x * x).sum();
        let p_lag: f64 = full
            .chunks_exact(r1.max(1))
            .zip(full.chunks_exact(r1.max(1)).skip(1))
            .map(|(a_, b)| {
                a_.iter()
                    .zip(b)
                    .map(|(&x, &z)| f64::from(x) * f64::from(z))
                    .sum::<f64>()
            })
            .sum();
        if c.cap > 0 {
            let mut m = vec![0.0f64; r1 * r1];
            let mut l = vec![0.0f64; r1 * r1];
            for i in 0..t {
                let ci = &full[i * r1..(i + 1) * r1];
                for a_ in 0..r1 {
                    let x = f64::from(ci[a_]);
                    for b in 0..r1 {
                        m[a_ * r1 + b] += x * f64::from(ci[b]);
                    }
                }
                if i > 0 {
                    let cp = &full[(i - 1) * r1..i * r1];
                    for a_ in 0..r1 {
                        for b in 0..r1 {
                            l[a_ * r1 + b] += 0.5
                                * (f64::from(ci[a_]) * f64::from(cp[b])
                                    + f64::from(cp[a_]) * f64::from(ci[b]));
                        }
                    }
                }
            }
            st.grams.push(WinGram {
                m,
                l,
                r: r1,
                a,
                rw,
                y_energy,
                y_lag,
                w_energy,
                win,
            });
        }
        let compaction = (c.cap > 0 && r1 > c.cap).then(|| compact(st, c.cap, keep_share, thr));
        rows.push(Some(WindowRow {
            r_before: r0,
            added,
            r_after: st.u.len(),
            compacted: compaction.is_some(),
            leftover_persistent: 1.0 - held / y_energy.max(1e-30),
            reference_held: if w_energy > 0.0 {
                a_energy / w_energy
            } else {
                1.0
            },
            r_pass: rw,
            y_lag_share: y_lag / y_energy.max(1e-30),
            signal_left_ref: 1.0 - ref_lag / y_lag.max(1e-30),
            signal_left_persistent: 1.0 - p_lag / y_lag.max(1e-30),
            y_energy,
            y_lag,
            local,
            local_energy,
            local_lag,
            res_svd_rank: res.svd_rank,
            secs,
        }));
        comps.push(compaction);
    }
    (reference, ref_secs, rows, comps)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let value = |key: &str| {
        args.iter()
            .position(|a| a == key)
            .and_then(|i| args.get(i + 1))
            .cloned()
    };
    let path = &args[0];
    let out = std::path::PathBuf::from(&args[1]);
    std::fs::create_dir_all(&out).unwrap();
    let tiling = value("--tiling").map_or(Tiling::Plain, |s| Tiling::parse(&s).expect("--tiling"));
    let configs: Vec<Config> = value("--configs")
        .unwrap_or_else(|| "0:0".into())
        .split(',')
        .map(|s| {
            let f: Vec<&str> = s.split(':').collect();
            assert!(f.len() >= 2, "--configs START:CAP[:EDGE],...");
            Config {
                start: f[0].parse().unwrap(),
                cap: f[1].parse().unwrap(),
                edge: f.get(2).map_or(0.0, |e| e.parse().unwrap()),
            }
        })
        .collect();
    let keep_share: f64 = value("--keep-share").map_or(0.75, |s| s.parse().unwrap());
    let threads: usize = value("--threads").map_or(4, |s| s.parse().unwrap());
    let mut f = std::io::BufReader::with_capacity(1 << 24, std::fs::File::open(path).unwrap());
    let mut head = [0u8; 24];
    f.read_exact(&mut head).unwrap();
    assert_eq!(&head[..8], b"CALAWIN1", "not a frame dump");
    let u32_at = |o: usize| u32::from_le_bytes(head[o..o + 4].try_into().unwrap()) as usize;
    let (width, height, frames) = (u32_at(8), u32_at(12), u32_at(16));
    let quant = f32::from_le_bytes(head[20..24].try_into().unwrap());
    let dims = Dims::new(width, height).unwrap();
    let cfg = CompressConfig {
        quant,
        tiling,
        ..CompressConfig::default()
    };
    let grid = grid_of(dims, cfg.tile, tiling);
    let n_win = value("--windows").map_or(frames / WINDOW, |s| {
        s.parse::<usize>().unwrap().min(frames / WINDOW)
    });
    println!(
        "{path}: {width}x{height}, {frames} frames, {n_win} windows, {} tiles, {} configs",
        grid.len(),
        configs.len()
    );
    let mut states: Vec<Vec<TileState>> = grid
        .iter()
        .map(|_| {
            configs
                .iter()
                .map(|_| TileState {
                    u: Vec::new(),
                    prev_res: None,
                    grams: Vec::new(),
                })
                .collect()
        })
        .collect();
    let mut prev_ref: Vec<Option<usize>> = vec![None; grid.len()];
    let mut wrows = String::from(
        "config\ttile\tx0\ty0\tpixels\twin\tr_ref\tsvd_rank_ref\tleftover_ref\tref_bytes\tref_secs\tr_pass\tr_before\tadded\tr_after\tcompacted\tleftover_persistent\treference_held\ty_lag_share\tsignal_left_ref\tsignal_left_persistent\ty_energy\ty_lag\tlocal\tlocal_energy\tlocal_lag\tres_svd_rank\tsecs\n",
    );
    let mut crows = String::from(
        "config\ttile\twin\tr_before\talive\tr_after\tforced\tdrop_frame_energy\tdrop_forced_energy\treference_loss\tmax_win_increase\tsignal_drop\tmax_win_signal_drop\tsecs\n",
    );
    let cname = |c: &Config| {
        if c.edge > 0.0 {
            format!("{}:{}:{}", c.start, c.cap, c.edge)
        } else {
            format!("{}:{}", c.start, c.cap)
        }
    };
    let px = width * height;
    let mut frame_buf = vec![0u8; WINDOW * px * 2];
    let t_all = Instant::now();
    for win in 0..n_win {
        f.read_exact(&mut frame_buf).unwrap();
        let fr: Vec<i16> = frame_buf
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| i16::from_le_bytes(*b))
            .collect();
        let jobs: Vec<(usize, &mut Vec<TileState>, &mut Option<usize>)> = states
            .iter_mut()
            .zip(prev_ref.iter_mut())
            .enumerate()
            .map(|(i, (s, pr))| (i, s, pr))
            .collect();
        let mut lanes: Vec<Vec<_>> = (0..threads).map(|_| Vec::new()).collect();
        for (k, j) in jobs.into_iter().enumerate() {
            lanes[k % threads].push(j);
        }
        let (grid, fr, cfg, configs) = (&grid, &fr, &cfg, &configs);
        let mut results: Vec<_> = std::thread::scope(|s| {
            let hs: Vec<_> = lanes
                .into_iter()
                .map(|lane| {
                    s.spawn(move || {
                        lane.into_iter()
                            .map(|(i, st, pr)| {
                                let (x0, y0, w, h) = grid[i];
                                let p = w * h;
                                let mut raw = Vec::with_capacity(WINDOW * p);
                                for t in 0..WINDOW {
                                    for yy in 0..h {
                                        let o = t * px + (y0 + yy) * width + x0;
                                        raw.extend_from_slice(&fr[o..o + w]);
                                    }
                                }
                                let seed = cfg.seed ^ ((win as u64) << 20) ^ i as u64;
                                let r = tile_window(
                                    &raw, WINDOW, p, win, cfg, configs, st, pr, seed, keep_share,
                                );
                                (i, r)
                            })
                            .collect::<Vec<_>>()
                    })
                })
                .collect();
            hs.into_iter().flat_map(|h| h.join().unwrap()).collect()
        });
        results.sort_by_key(|r| r.0);
        for (i, (reference, ref_secs, rows, comps)) in results {
            let (x0, y0, w, h) = grid[i];
            let leftover_ref = 1.0 - reference.kept_energy / reference.energy.max(1e-30);
            for (c, (row, comp)) in configs.iter().zip(rows.iter().zip(&comps)) {
                let Some(r) = row else { continue };
                wrows.push_str(&format!(
                    "{}\t{i}\t{x0}\t{y0}\t{}\t{win}\t{}\t{}\t{leftover_ref:.6}\t{}\t{ref_secs:.6}\t{}\t{}\t{}\t{}\t{}\t{:.6}\t{:.6}\t{:.6}\t{:.6}\t{:.6}\t{:.6e}\t{:.6e}\t{}\t{:.6e}\t{:.6e}\t{}\t{:.6}\n",
                    cname(c),
                    w * h,
                    reference.rank,
                    reference.svd_rank,
                    reference.bytes(),
                    r.r_pass,
                    r.r_before,
                    r.added,
                    r.r_after,
                    u8::from(r.compacted),
                    r.leftover_persistent,
                    r.reference_held,
                    r.y_lag_share,
                    r.signal_left_ref,
                    r.signal_left_persistent,
                    r.y_energy,
                    r.y_lag,
                    r.local,
                    r.local_energy,
                    r.local_lag,
                    r.res_svd_rank,
                    r.secs
                ));
                if let Some(k) = comp {
                    crows.push_str(&format!(
                        "{}\t{i}\t{win}\t{}\t{}\t{}\t{}\t{:.6e}\t{:.6e}\t{:.6e}\t{:.6e}\t{:.6e}\t{:.6e}\t{:.6}\n",
                        cname(c),
                        k.r_before,
                        k.alive,
                        k.r_after,
                        k.forced,
                        k.drop_frame_energy,
                        k.drop_forced_energy,
                        k.reference_loss,
                        k.max_win_increase,
                        k.signal_drop,
                        k.max_win_signal_drop,
                        k.secs
                    ));
                }
            }
        }
        let ranks: Vec<String> = configs
            .iter()
            .enumerate()
            .map(|(c, _)| {
                let r: f64 =
                    states.iter().map(|s| s[c].u.len() as f64).sum::<f64>() / states.len() as f64;
                format!("{r:.1}")
            })
            .collect();
        println!(
            "window {win}: mean R per config {} ({:.0} s)",
            ranks.join(" "),
            t_all.elapsed().as_secs_f64()
        );
        std::fs::write(out.join("windows.tsv"), &wrows).unwrap();
        std::fs::write(out.join("compactions.tsv"), &crows).unwrap();
    }
    // End-of-run shares for capped configurations, and the final bases.
    let mut frows = String::from(
        "config\ttile\twin\tleftover_persistent_final\treference_held_final\tsignal_left_final\n",
    );
    for (c, cf) in configs.iter().enumerate() {
        let mut b = Vec::new();
        b.extend_from_slice(&(grid.len() as u32).to_le_bytes());
        for (i, s) in states.iter().enumerate() {
            let st = &s[c];
            let (x0, y0, w, h) = grid[i];
            for v in [x0, y0, w, h, st.u.len()] {
                b.extend_from_slice(&(v as u32).to_le_bytes());
            }
            for px_ in 0..w * h {
                for u in &st.u {
                    b.extend_from_slice(&(u[px_] as f32).to_le_bytes());
                }
            }
            for wg in &st.grams {
                let held: f64 = (0..wg.r).map(|k| wg.m[k * wg.r + k]).sum();
                let a: f64 = wg.a.iter().map(|x| x * x).sum();
                let lag: f64 = (0..wg.r).map(|k| wg.l[k * wg.r + k]).sum();
                frows.push_str(&format!(
                    "{}\t{i}\t{}\t{:.6}\t{:.6}\t{:.6}\n",
                    cname(cf),
                    wg.win,
                    1.0 - held / wg.y_energy.max(1e-30),
                    if wg.w_energy > 0.0 {
                        a / wg.w_energy
                    } else {
                        1.0
                    },
                    1.0 - lag / wg.y_lag.max(1e-30)
                ));
            }
        }
        let name = format!("basis_{}.bin", cname(cf).replace(':', "_"));
        std::fs::File::create(out.join(name))
            .unwrap()
            .write_all(&b)
            .unwrap();
    }
    std::fs::write(out.join("final.tsv"), &frows).unwrap();
    println!("done in {:.0} s", t_all.elapsed().as_secs_f64());
}

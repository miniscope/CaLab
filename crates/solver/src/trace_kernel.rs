//! Kernel estimate from the traces alone: two sign equations, no counts.
//!
//! The kernel loop estimates the kernel from the counts it has just placed, and
//! with noise that alternation has no resting point on the narrow side. This
//! module estimates the slow bi-exponential `(tau_rise, tau_decay)` from
//! third-order statistics of the traces themselves, so the loop only has to
//! place counts.
//!
//! **Decay equation (the arc).** Even and odd frames are taken as two half-rate
//! recordings `E`, `O` with independent frame noise. Each is band-passed on its
//! own and deconvolved by the candidate's AR(2) inverse at the half-rate poles.
//! With `q = (x^E + x^O) / 2`, the statistic
//!
//! ```text
//! S_k = mean_j[x^E_j x^O_j q_{j+k}] - mean_j[x^E_{j+k} x^O_{j+k} q_j],   k >= 3
//! ```
//!
//! has no noise term for frame-independent noise of any signal-dependent
//! variance, and is positive when the candidate decays too fast, negative when
//! too slow. A sign test across cells and a projection on the candidate's own
//! tail give one sign per candidate. For each rise row the decay is the change
//! point of that sign along the decay grid; the rows that have one form the arc.
//!
//! **Onset equation.** Frames are split into three classes (`t mod 3`), the
//! smallest split with three noise-independent factors. Each class is high-passed
//! on its own and deconvolved by the class-wise AR(2) inverse. The first
//! noise-free lag of `mean[chi_t chi_{t+1} chi_{t+1+g}] - mean[chi_t chi_{t+1} chi_{t-g}]`
//! (`g = 4`) is positive when the candidate onset is too fast, negative when too
//! slow. The kernel is the change point of that sign along the arc.
//!
//! Nothing here uses a noise level, a threshold or a fitted constant: only signs,
//! change points, the frame rate, the 5 s kernel window and the 0.5 s rise bound.
//! When no rise row has a sign change there is no arc and no estimate
//! (`TraceKernel::kernel == None`); the caller then keeps its ordinary loop.

use crate::filter::BandpassFilter;
use realfft::num_complex::Complex;
use realfft::RealFftPlanner;

/// Longest kernel decay searched (seconds): the app's kernel window.
const DECAY_MAX_S: f64 = 5.0;
/// Slowest rise searched (seconds): the app's rise bound.
const RISE_MAX_S: f64 = 0.5;
/// First lag of the decay statistic, in half-rate frames: the AR inverse spans
/// three frames, so trigger and test factor share no frame from lag 3 on.
const FIRST_LAG: usize = 3;
/// Frame classes of the onset statistic.
const CLASSES: usize = 3;

/// One rise row of the decay equation.
#[derive(Clone, Debug, PartialEq)]
pub struct ArcRow {
    pub tau_rise: f64,
    /// Decay at the sign change, or `None` when the sign never changes on this row.
    pub tau_decay: Option<f64>,
    /// Sign of the decay statistic along the row's decay grid (ascending decay).
    pub signs: Vec<f64>,
}

/// Result of [`estimate_trace_kernel`].
#[derive(Clone, Debug, PartialEq)]
pub struct TraceKernel {
    /// `(tau_rise, tau_decay)` in seconds, or `None` when the traces give no arc.
    pub kernel: Option<(f64, f64)>,
    /// Every rise row tried, ascending in rise.
    pub rows: Vec<ArcRow>,
    /// The rows that have a sign change, as `(tau_rise, tau_decay)`.
    pub arc: Vec<(f64, f64)>,
    /// Onset statistic at each arc point (+ = onset too fast, - = too slow).
    pub onset: Vec<f64>,
    /// Change point of the onset sign along the arc (0 = fastest point taken,
    /// `arc.len()` = slowest point taken).
    pub onset_cut: usize,
    /// Whether the fastest rise row reads "too narrow" at the narrowest decay and
    /// "too wide" at the widest, as any kernel inside the search window must.
    pub brackets: bool,
}

fn poles(tau_rise: f64, tau_decay: f64, fs: f64) -> (f64, f64) {
    let tr = if (tau_rise - tau_decay).abs() < 1e-6 * tau_rise.max(tau_decay) {
        tau_decay * 0.5
    } else {
        tau_rise
    };
    ((-1.0 / (fs * tau_decay)).exp(), (-1.0 / (fs * tr)).exp())
}

/// Cut `c` maximising `#(s > 0 below c) + #(s < 0 at or above c)`; the middle of
/// tied cuts (floor). `c == 0` or `c == len` means the sign never changes.
fn change_point(signs: &[f64]) -> usize {
    let n = signs.len();
    let neg_total = signs.iter().filter(|&&s| s < 0.0).count() as i64;
    let (mut pos_below, mut neg_below) = (0i64, 0i64);
    let (mut best, mut first, mut last) = (i64::MIN, 0usize, 0usize);
    for c in 0..=n {
        let score = pos_below + (neg_total - neg_below);
        if score > best {
            best = score;
            first = c;
            last = c;
        } else if score == best {
            last = c;
        }
        if c < n {
            if signs[c] > 0.0 {
                pos_below += 1;
            } else if signs[c] < 0.0 {
                neg_below += 1;
            }
        }
    }
    (first + last) / 2
}

fn sign(v: f64) -> f64 {
    if v > 0.0 {
        1.0
    } else if v < 0.0 {
        -1.0
    } else {
        0.0
    }
}

/// `5 s * 2^(-j/4)`, kept above `lo`, ascending.
fn decay_grid(lo: f64) -> Vec<f64> {
    let mut g: Vec<f64> = (0..60)
        .map(|j| DECAY_MAX_S * 2f64.powf(-(j as f64) / 4.0))
        .filter(|&td| td > lo)
        .collect();
    g.reverse();
    g
}

/// The rise floor `1 / fs` and `0.5 s * 2^(-j/2)` above it, ascending.
fn rise_rows(fs: f64) -> Vec<f64> {
    let floor = 1.0 / fs;
    let mut r: Vec<f64> = (0..40)
        .map(|j| RISE_MAX_S * 2f64.powf(-(j as f64) / 2.0))
        .filter(|&tr| tr > floor)
        .collect();
    r.push(floor);
    r.sort_by(|a, b| a.partial_cmp(b).unwrap());
    r
}

fn center(v: &mut [f64]) {
    if v.is_empty() {
        return;
    }
    let m = v.iter().sum::<f64>() / v.len() as f64;
    for x in v.iter_mut() {
        *x -= m;
    }
}

/// Per-cell third-order moments of the split statistic, tabulated so that any
/// candidate is a 27-term polynomial in its AR coefficients.
///
/// With `E_a`, `O_a` the half-rate series delayed by `a = 0, 1, 2` frames (each
/// centred) and `c = (1, -g1, -g2)`, the deconvolved series are
/// `x^E = sum_a c_a E_a`, `x^O = sum_a c_a O_a`, and
/// `S_k = sum_{a,b,e} c_a c_b c_e M[a][b][e][k]`.
struct SplitMoments {
    /// `m[(a * 3 + b) * 3 + e]`, each of length `n_lags`.
    m: Vec<Vec<f64>>,
    finite: bool,
}

fn split_moments(
    even: &[f64],
    odd: &[f64],
    n_lags: usize,
    planner: &mut RealFftPlanner<f64>,
) -> SplitMoments {
    let n = even.len().min(odd.len()).saturating_sub(2);
    let nfft = (2 * n.max(1)).next_power_of_two();
    let fwd = planner.plan_fft_forward(nfft);
    let inv = planner.plan_fft_inverse(nfft);
    let shifted = |x: &[f64], a: usize| -> Vec<f64> {
        let mut v = x[2 - a..2 - a + n].to_vec();
        center(&mut v);
        v
    };
    let e: Vec<Vec<f64>> = (0..3).map(|a| shifted(even, a)).collect();
    let o: Vec<Vec<f64>> = (0..3).map(|a| shifted(odd, a)).collect();
    let spectrum = |v: &[f64]| -> Vec<Complex<f64>> {
        let mut buf = vec![0.0; nfft];
        buf[..n].copy_from_slice(v);
        let mut out = fwd.make_output_vec();
        // The plan and buffers are sized together, so this cannot fail.
        let _ = fwd.process(&mut buf, &mut out);
        out
    };
    let q_spec: Vec<Vec<Complex<f64>>> = (0..3)
        .map(|c| {
            let q: Vec<f64> = (0..n).map(|t| 0.5 * (e[c][t] + o[c][t])).collect();
            spectrum(&q)
        })
        .collect();
    let mut m = Vec::with_capacity(27);
    let mut finite = true;
    for a in 0..3 {
        for b in 0..3 {
            let mut p: Vec<f64> = (0..n).map(|t| e[a][t] * o[b][t]).collect();
            center(&mut p);
            let p_spec = spectrum(&p);
            for qs in q_spec.iter() {
                let mut prod: Vec<Complex<f64>> =
                    p_spec.iter().zip(qs).map(|(x, y)| x.conj() * y).collect();
                let mut c = inv.make_output_vec();
                let _ = inv.process(&mut prod, &mut c);
                let scale = 1.0 / nfft as f64;
                let lags: Vec<f64> = (0..n_lags)
                    .map(|i| {
                        let k = FIRST_LAG + i;
                        (c[k] - c[nfft - k]) * scale / (n as f64 - k as f64)
                    })
                    .collect();
                finite &= lags.iter().all(|v| v.is_finite());
                m.push(lags);
            }
        }
    }
    SplitMoments { m, finite }
}

impl SplitMoments {
    /// `S_k` for AR coefficients `(g1, g2)`, written into `out`.
    fn stat(&self, g1: f64, g2: f64, out: &mut [f64]) {
        let c = [1.0, -g1, -g2];
        out.iter_mut().for_each(|v| *v = 0.0);
        for a in 0..3 {
            for b in 0..3 {
                for e in 0..3 {
                    let w = c[a] * c[b] * c[e];
                    for (o, &v) in out.iter_mut().zip(&self.m[(a * 3 + b) * 3 + e]) {
                        *o += w * v;
                    }
                }
            }
        }
    }
}

/// Even / odd frames of one trace as two half-rate series, each band-passed on
/// its own (rise floor `max(2 / fs, 5 ms)`, decay ceiling 5 s).
fn split_halves(trace: &[f32], fs: f64, filter: &mut BandpassFilter) -> (Vec<f64>, Vec<f64>) {
    let f2 = fs / 2.0;
    let n = trace.len() / 2;
    let clean = |v: f32| if v.is_finite() { v } else { 0.0 };
    let mut even: Vec<f32> = (0..n).map(|j| clean(trace[2 * j])).collect();
    let mut odd: Vec<f32> = (0..n).map(|j| clean(trace[2 * j + 1])).collect();
    filter.update_cutoffs((1.0 / f2).max(0.005), DECAY_MAX_S, f2);
    filter.set_enabled(true);
    filter.apply(&mut even);
    filter.apply(&mut odd);
    (
        even.iter().map(|&v| v as f64).collect(),
        odd.iter().map(|&v| v as f64).collect(),
    )
}

/// Sign of the decay statistic for one candidate: sign test across cells per lag,
/// projected on the candidate's own tail `d^(k - 3)`.
fn decay_sign(
    moments: &[SplitMoments],
    tau_rise: f64,
    tau_decay: f64,
    fs: f64,
    n_lags: usize,
    scratch: &mut [f64],
    z: &mut [f64],
) -> f64 {
    let (d, r) = poles(tau_rise, tau_decay, fs / 2.0);
    let (g1, g2) = (d + r, -d * r);
    z.iter_mut().for_each(|v| *v = 0.0);
    for m in moments.iter().filter(|m| m.finite) {
        m.stat(g1, g2, scratch);
        for (zk, &s) in z.iter_mut().zip(scratch.iter()) {
            *zk += sign(s);
        }
    }
    let mut t = 0.0;
    let mut w = 1.0;
    for zk in z.iter().take(n_lags) {
        t += zk * w;
        w *= d;
    }
    sign(t)
}

/// Second-order Butterworth high-pass, applied forward and backward with odd
/// edge padding and steady-state initial conditions (zero phase).
fn highpass_zero_phase(x: &[f64], wn: f64) -> Vec<f64> {
    const PAD: usize = 9;
    if x.len() <= PAD || wn.is_nan() || wn <= 0.0 || wn >= 1.0 {
        return x.to_vec();
    }
    let k = (std::f64::consts::PI * wn / 2.0).tan();
    let norm = 1.0 / (1.0 + std::f64::consts::SQRT_2 * k + k * k);
    let b = [norm, -2.0 * norm, norm];
    let a1 = 2.0 * (k * k - 1.0) * norm;
    let a2 = (1.0 - std::f64::consts::SQRT_2 * k + k * k) * norm;
    // Steady-state filter state for a unit step input.
    let (r0, r1) = (b[1] - a1 * b[0], b[2] - a2 * b[0]);
    let det = 1.0 + a1 + a2;
    let zi = [(r0 + r1) / det, (r1 * (1.0 + a1) - a2 * r0) / det];
    let n = x.len();
    let mut ext = Vec::with_capacity(n + 2 * PAD);
    for i in (1..=PAD).rev() {
        ext.push(2.0 * x[0] - x[i]);
    }
    ext.extend_from_slice(x);
    for i in 1..=PAD {
        ext.push(2.0 * x[n - 1] - x[n - 1 - i]);
    }
    let pass = |v: &mut [f64]| {
        let (mut z0, mut z1) = (zi[0] * v[0], zi[1] * v[0]);
        for s in v.iter_mut() {
            let xin = *s;
            let y = b[0] * xin + z0;
            z0 = b[1] * xin + z1 - a1 * y;
            z1 = b[2] * xin - a2 * y;
            *s = y;
        }
    };
    pass(&mut ext);
    ext.reverse();
    pass(&mut ext);
    ext.reverse();
    ext[PAD..PAD + n].to_vec()
}

/// One trace with each frame class (`t mod 3`) high-passed on its own at the 5 s window.
fn class_highpass(trace: &[f32], fs: f64) -> Vec<f64> {
    let n = trace.len();
    let mut out = vec![0.0; n];
    let wn = (1.0 / (2.0 * std::f64::consts::PI * DECAY_MAX_S)) / (0.5 * fs / CLASSES as f64);
    for c in 0..CLASSES {
        let x: Vec<f64> = (c..n)
            .step_by(CLASSES)
            .map(|t| {
                if trace[t].is_finite() {
                    trace[t] as f64
                } else {
                    0.0
                }
            })
            .collect();
        let y = highpass_zero_phase(&x, wn);
        for (i, v) in y.into_iter().enumerate() {
            out[c + i * CLASSES] = v;
        }
    }
    out
}

/// Onset statistic of one candidate: sign test across cells of the first
/// noise-free lag of the three-class moment.
fn onset_stat(prepped: &[Vec<f64>], tau_rise: f64, tau_decay: f64, fs: f64) -> f64 {
    let m = CLASSES;
    let g = 2 * m - 2;
    if g >= (DECAY_MAX_S * fs) as usize || prepped.is_empty() {
        return 0.0;
    }
    let dp = (-1.0 / (fs * tau_decay)).exp();
    let rp = (-1.0 / (fs * tau_rise)).exp();
    let (p1, p2) = (
        dp.powi(m as i32) + rp.powi(m as i32),
        (dp * rp).powi(m as i32),
    );
    let mut total = 0.0;
    for y in prepped {
        let n = y.len();
        if n < 2 * m + g + 3 {
            continue;
        }
        let t_len = n - 2 * m;
        let mut x: Vec<f64> = (0..t_len)
            .map(|t| y[t + 2 * m] - p1 * y[t + m] + p2 * y[t])
            .collect();
        for c in 0..m {
            let (mut s, mut cnt) = (0.0, 0usize);
            for t in (c..t_len).step_by(m) {
                s += x[t];
                cnt += 1;
            }
            if cnt > 0 {
                let mean = s / cnt as f64;
                for t in (c..t_len).step_by(m) {
                    x[t] -= mean;
                }
            }
        }
        // p_t = x_t x_{t+1}; forward factor x_{t+1+g}, backward factor x_{t-g}.
        let (mut fwd, mut bwd) = (0.0, 0.0);
        for t in 0..t_len - 1 {
            let p = x[t] * x[t + 1];
            if t + 1 + g < t_len {
                fwd += p * x[t + 1 + g];
            }
            if t >= g {
                bwd += p * x[t - g];
            }
        }
        total += sign((fwd - bwd) / (t_len as f64 - 1.0 - g as f64));
    }
    total / (prepped.len() as f64).sqrt()
}

/// Estimate the slow kernel from the traces alone.
///
/// `traces` holds `n_cells` rows of equal length, row-major, at the recording's
/// own frame rate `fs`.
pub fn estimate_trace_kernel(traces: &[f32], n_cells: usize, fs: f64) -> TraceKernel {
    let empty = TraceKernel {
        kernel: None,
        rows: Vec::new(),
        arc: Vec::new(),
        onset: Vec::new(),
        onset_cut: 0,
        brackets: false,
    };
    if n_cells == 0 || fs.is_nan() || fs <= 0.0 || traces.len() < n_cells * 16 {
        return empty;
    }
    let t_len = traces.len() / n_cells;
    let f2 = fs / 2.0;
    let half = t_len / 2;
    if half < 4 * FIRST_LAG + 2 {
        return empty;
    }
    let n_x = half - 2;
    let l_max = ((DECAY_MAX_S * f2).round() as usize).min(n_x / 4);
    if l_max < FIRST_LAG {
        return empty;
    }
    let n_lags = l_max - FIRST_LAG + 1;

    let mut filter = BandpassFilter::new();
    let mut planner = RealFftPlanner::<f64>::new();
    // A trace that never changes carries no statistic at all; after filtering it
    // would only contribute the sign of rounding error.
    let varies = |i: usize| {
        let row = &traces[i * t_len..(i + 1) * t_len];
        row.iter().any(|&v| v.is_finite() && v != row[0])
    };
    let cells: Vec<usize> = (0..n_cells).filter(|&i| varies(i)).collect();
    if cells.is_empty() {
        return empty;
    }
    let moments: Vec<SplitMoments> = cells
        .iter()
        .map(|&i| {
            let (even, odd) = split_halves(&traces[i * t_len..(i + 1) * t_len], fs, &mut filter);
            split_moments(&even, &odd, n_lags, &mut planner)
        })
        .collect();

    let (mut scratch, mut z) = (vec![0.0; n_lags], vec![0.0; n_lags]);
    let mut rows = Vec::new();
    for tr in rise_rows(fs) {
        let grid = decay_grid((2.0 / fs).max(tr * (1.0 + 1e-6)));
        let signs: Vec<f64> = grid
            .iter()
            .map(|&td| decay_sign(&moments, tr, td, fs, n_lags, &mut scratch, &mut z))
            .collect();
        let c = change_point(&signs);
        let tau_decay = if grid.is_empty() || c == 0 || c == grid.len() {
            None
        } else {
            Some((grid[c - 1] * grid[c]).sqrt())
        };
        rows.push(ArcRow {
            tau_rise: tr,
            tau_decay,
            signs,
        });
    }
    let brackets = rows
        .first()
        .map(|r| {
            r.signs.first().is_some_and(|&s| s > 0.0) && r.signs.last().is_some_and(|&s| s < 0.0)
        })
        .unwrap_or(false);
    let arc: Vec<(f64, f64)> = rows
        .iter()
        .filter_map(|r| r.tau_decay.map(|td| (r.tau_rise, td)))
        .collect();
    if arc.is_empty() {
        return TraceKernel {
            kernel: None,
            rows,
            arc,
            onset: Vec::new(),
            onset_cut: 0,
            brackets,
        };
    }

    let prepped: Vec<Vec<f64>> = cells
        .iter()
        .map(|&i| class_highpass(&traces[i * t_len..(i + 1) * t_len], fs))
        .collect();
    let onset: Vec<f64> = arc
        .iter()
        .map(|&(tr, td)| onset_stat(&prepped, tr, td, fs))
        .collect();
    let signs: Vec<f64> = onset.iter().map(|&v| sign(v)).collect();
    let c = change_point(&signs);
    let kernel = if c == 0 {
        arc[0]
    } else if c == arc.len() {
        arc[arc.len() - 1]
    } else {
        (
            (arc[c - 1].0 * arc[c].0).sqrt(),
            (arc[c - 1].1 * arc[c].1).sqrt(),
        )
    };
    TraceKernel {
        kernel: Some(kernel),
        rows,
        arc,
        onset,
        onset_cut: c,
        brackets,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Deterministic uniform numbers in [0, 1).
    fn lcg(state: &mut u64) -> f64 {
        *state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        ((*state >> 11) as f64) / ((1u64 << 53) as f64)
    }

    fn gauss(state: &mut u64) -> f64 {
        let (u, v) = (lcg(state).max(1e-12), lcg(state));
        (-2.0 * u.ln()).sqrt() * (2.0 * std::f64::consts::PI * v).cos()
    }

    /// Poisson spikes through an AR(2) kernel with signal-dependent noise.
    fn simulate(n_cells: usize, n: usize, fs: f64, tr: f64, td: f64, seed: u64) -> Vec<f32> {
        let (d, r) = poles(tr, td, fs);
        let mut imp = vec![0.0; 400];
        imp[1] = 1.0;
        for t in 2..400 {
            imp[t] = (d + r) * imp[t - 1] - d * r * imp[t - 2];
        }
        let peak = imp.iter().cloned().fold(0.0, f64::max);
        let mut out = Vec::with_capacity(n_cells * n);
        let mut state = seed;
        for _ in 0..n_cells {
            let mut c = vec![0.0; n];
            let mut prev_spike = 0.0;
            for t in 2..n {
                c[t] = (d + r) * c[t - 1] - d * r * c[t - 2] + prev_spike;
                prev_spike = if lcg(&mut state) < 1.0 / fs { 1.0 } else { 0.0 };
            }
            for &v in c.iter() {
                let s = 0.3 * v / peak;
                out.push((s + 0.06 * (1.0 + s).sqrt() * gauss(&mut state)) as f32);
            }
        }
        out
    }

    #[test]
    fn change_point_matches_definition() {
        assert_eq!(change_point(&[1.0, 1.0, -1.0, -1.0]), 2);
        assert_eq!(change_point(&[-1.0, -1.0, -1.0]), 0);
        assert_eq!(change_point(&[1.0, 1.0]), 2);
        // Ties: cuts 1 and 3 score equally -> the middle.
        assert_eq!(change_point(&[1.0, -1.0, 1.0, -1.0]), 2);
        assert_eq!(change_point(&[]), 0);
    }

    #[test]
    fn tabulated_moments_equal_the_direct_statistic() {
        let fs = 30.0;
        let tr = simulate(1, 1200, fs, 0.05, 0.6, 7);
        let mut filter = BandpassFilter::new();
        let mut planner = RealFftPlanner::<f64>::new();
        let (even, odd) = split_halves(&tr, fs, &mut filter);
        let n_lags = 40;
        let m = split_moments(&even, &odd, n_lags, &mut planner);
        let (d, r) = poles(0.08, 0.9, fs / 2.0);
        let (g1, g2) = (d + r, -d * r);
        let mut got = vec![0.0; n_lags];
        m.stat(g1, g2, &mut got);
        // Direct: deconvolve, centre, and sum the products.
        let n = even.len() - 2;
        let inv = |x: &[f64]| -> Vec<f64> {
            let mut v: Vec<f64> = (0..n)
                .map(|t| x[t + 2] - g1 * x[t + 1] - g2 * x[t])
                .collect();
            center(&mut v);
            v
        };
        let (xe, xo) = (inv(&even), inv(&odd));
        let mut p: Vec<f64> = (0..n).map(|t| xe[t] * xo[t]).collect();
        center(&mut p);
        let q: Vec<f64> = (0..n).map(|t| 0.5 * (xe[t] + xo[t])).collect();
        for i in 0..n_lags {
            let k = FIRST_LAG + i;
            let fwd: f64 = (0..n - k).map(|t| p[t] * q[t + k]).sum();
            let bwd: f64 = (0..n - k).map(|t| p[t + k] * q[t]).sum();
            let want = (fwd - bwd) / (n - k) as f64;
            assert!(
                (got[i] - want).abs() <= 1e-9 * (1.0 + want.abs()),
                "lag {k}: {} vs {want}",
                got[i]
            );
        }
    }

    #[test]
    fn highpass_matches_the_reference_zero_phase_filter() {
        // Reference: scipy.signal.filtfilt(*butter(2, 0.1, 'high'), x), default padding.
        let x: Vec<f64> = (0..40)
            .map(|t| (0.3 * t as f64).sin() + 0.01 * t as f64)
            .collect();
        let y = highpass_zero_phase(&x, 0.1);
        for (i, want) in [
            (0usize, -0.037835797603),
            (7, 0.382293862884),
            (20, -0.122880886007),
            (39, -0.08562498962),
        ] {
            assert!((y[i] - want).abs() < 1e-9, "sample {i}: {} vs {want}", y[i]);
        }
    }

    #[test]
    fn recovers_a_known_kernel_within_a_grid_step() {
        let (fs, tr, td) = (30.0, 0.10, 0.60);
        let traces = simulate(40, 9000, fs, tr, td, 11);
        let est = estimate_trace_kernel(&traces, 40, fs);
        assert!(
            est.brackets,
            "the statistic must bracket a kernel on clean simulated data"
        );
        let (r, d) = est.kernel.expect("an arc must exist");
        // Decay grid steps are 2^(1/4); allow two steps. Rise rows are 2^(1/2) apart.
        assert!(
            (d / td).ln().abs() < 2.0 * 0.25 * 2f64.ln(),
            "decay {d} vs {td}"
        );
        assert!(
            (r / tr).ln().abs() < 1.5 * 0.5 * 2f64.ln(),
            "rise {r} vs {tr}"
        );
    }

    #[test]
    fn degenerate_inputs_return_no_kernel() {
        assert_eq!(estimate_trace_kernel(&[], 0, 30.0).kernel, None);
        assert_eq!(estimate_trace_kernel(&[0.0; 64], 2, 30.0).kernel, None);
        assert_eq!(estimate_trace_kernel(&[1.0; 4000], 2, 0.0).kernel, None);
        // Constant traces: every statistic is exactly zero, so no row has a sign change.
        assert_eq!(estimate_trace_kernel(&[1.0; 4000], 2, 30.0).kernel, None);
    }
}

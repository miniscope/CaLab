/// Two-component bi-exponential fitting: extract tau_rise and tau_decay from a free-form kernel.
///
/// # Physical motivation
///
/// Iterative deconvolution alternates between two steps:
///   1. **Spike solve**: given a kernel K, find spikes s that explain the trace y ≈ K*s + b
///   2. **Kernel solve**: given spikes s, re-estimate the free-form kernel h_free
///
/// The spike solver detects events by correlating the trace with the current kernel.
/// Where noise happens to correlate with the kernel's rising edge (bins 1-3), the
/// solver produces false-positive spikes. When these spurious spikes are fed back
/// into kernel estimation, they imprint an artifact onto h_free whose shape is
/// determined by the noise autocorrelation structure, not the calcium kernel's
/// time constants.
///
/// A single biexponential fit would try to explain both the true calcium kernel and
/// this artifact with one curve, causing tau_rise to collapse toward zero. The
/// two-component model explicitly separates them.
///
/// # Model
///
/// Fits h(t) = beta_s * T_s(t) + beta_f * T_f(t)
/// where:
/// - **Slow component** (calcium kernel): T_s(t) = exp(-t/tau_d) - exp(-t/tau_r)
/// - **Fast component** (noise artifact):  T_f(t) = exp(-t/tau_d_fast) - exp(-t/tau_r_fast)
///
/// The fast component has independent time constants (tau_r_fast, tau_d_fast),
/// decoupled from the slow component. This avoids the oscillation problem that
/// occurred when the fast component was parameterized as a uniform time-scaling
/// of the slow component (tau_r*r, tau_d*r) — with large tau_d the fast template's
/// decay would extend too far, overlapping the calcium rise.
///
/// Both components are 0 at t=0 by the biexponential identity (exp(0)-exp(0)=0),
/// so no skip or null hacks are needed at bin 0.
///
/// When no artifact exists, beta_f converges to ~0, recovering the single-biexp result.
///
/// Uses grid search over (tau_r, tau_d, tau_r_fast, tau_d_fast) with 2-variable NNLS
/// for (beta_s, beta_f), optionally refined by golden-section search. Supports warm-
/// starting from a previous result.
///
/// # Sequential-ceiling on the fast component
///
/// In the iterative deconvolution loop, the slow component's tau_rise starts
/// too high and gradually converges to the true value.  While it is still
/// converging, the slow template under-predicts the kernel's rise, leaving
/// a residual that the fast template can absorb.  Because the joint NNLS
/// optimizes both amplitudes simultaneously, the fast component can "steal"
/// slow-component amplitude — the overall fit improves on the current
/// (still-evolving) kernel, but both components drift from their true values.
///
/// To prevent this we compute a **sequential estimate** of beta_f at each
/// grid point: first fit the slow component alone (beta_s = <h, T_s> / <T_s, T_s>),
/// then fit the fast component to the slow residual:
///
///   bf_seq = max(0,  (<h, T_f> − beta_s · <T_s, T_f>) / <T_f, T_f>)
///
/// This gives the fast component's amplitude if it could only explain what
/// the slow template at this grid point leaves behind — it cannot steal
/// slow amplitude.  The joint NNLS is then gated with  bf ≤ bf_seq × HEADROOM,
/// which lets the joint solve redistribute some amplitude (essential — the
/// fast component must absorb the artifact so the slow component doesn't
/// distort) while preventing unbounded redistribution.
///
/// Key properties:
///   • Self-contained: computed from the same inner products already
///     available inside eval_two_component — zero extra O(n) work.
///   • Self-calibrating: large artifact → large residual → generous ceiling.
///   • Physically motivated: the fast component picks up features that
///     the slow component at this (tau_r, tau_d) genuinely cannot explain.
///   • No external state: works identically on iteration 1 and iteration N,
///     no dependence on warm-start or previous iteration history.
///
/// **Design decision — the ceiling is retained.**  The fast grid ranges were
/// since tightened (tau_r_fast ≤ 2×dt, tau_d_fast ≤ min(8×dt, tau_d×0.15),
/// sub-sample floors), which addresses the *original* trigger of slow/fast
/// mixing: fast grid floors that were too high (tau_r_fast ≥ dt,
/// tau_d_fast ≥ 2×dt) left almost no search range at low sampling rates and
/// forced wide fast templates overlapping the slow component.  Even so, the
/// sequential ceiling is kept as defence in depth rather than reverted to a
/// plain `bs >= bf` gate: it is O(1) (reuses inner products already computed),
/// self-calibrating (large artifact → generous ceiling), and independent of
/// the grid — so it still bounds redistribution for any (tau_r, tau_d) the
/// joint NNLS reaches, including warm-started points outside the cold grid.
/// The two guards are complementary, and the cost of keeping both is nil.

/// Explicit outcome of a bi-exponential fit, so a degenerate / fallback fit is
/// reported rather than silently inferred by the caller from `beta_fast == 0`.
///
/// Serializes to its variant name ("TwoComponent", ...) for the JS/Python FFI.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
#[cfg_attr(feature = "jsbindings", derive(serde::Serialize))]
pub enum FitMode {
    /// Slow + fast bi-exponential — a distinct fast component was resolved.
    TwoComponent,
    /// Single (slow-only) bi-exponential — no fast component (the default fit).
    #[default]
    SlowOnly,
    /// A fit was produced but has no positive slow amplitude (beta <= 0):
    /// the free kernel had no real transient (noise/flat) — result is untrustworthy.
    Degenerate,
    /// No fit could be produced (empty input): sentinel defaults, residual = inf.
    Empty,
}

impl FitMode {
    /// Stable string form for the PyO3 tuple return.
    pub fn as_str(&self) -> &'static str {
        match self {
            FitMode::TwoComponent => "TwoComponent",
            FitMode::SlowOnly => "SlowOnly",
            FitMode::Degenerate => "Degenerate",
            FitMode::Empty => "Empty",
        }
    }
}

#[derive(Clone)]
#[cfg_attr(feature = "jsbindings", derive(serde::Serialize))]
pub struct BiexpResult {
    pub tau_rise: f64,
    pub tau_decay: f64,
    pub beta: f64,
    pub residual: f64,
    pub tau_rise_fast: f64,
    pub tau_decay_fast: f64,
    pub beta_fast: f64,
    /// Outcome classification; authoritative only on the value returned by
    /// `fit_biexponential` (intermediate candidates carry a placeholder).
    pub fit_mode: FitMode,
    /// Frames the counts behind the free kernel were moved before this shape
    /// was fitted (positive = later, i.e. they were placed early): 0 from
    /// [`fit_biexponential`]; from [`fit_biexponential_realigned`] the shift it
    /// picked. A diagnostic of the counts' timing; never part of the kernel.
    pub count_shift: f64,
}

impl BiexpResult {
    fn sentinel() -> Self {
        BiexpResult {
            tau_rise: 0.02,
            tau_decay: 0.4,
            beta: 0.0,
            residual: f64::INFINITY,
            tau_rise_fast: 0.0,
            tau_decay_fast: 0.0,
            beta_fast: 0.0,
            fit_mode: FitMode::Empty,
            count_shift: 0.0,
        }
    }

    /// Returns true if the fit includes a fast component.
    pub fn has_fast_component(&self) -> bool {
        self.tau_rise_fast > 0.0 && self.tau_decay_fast > self.tau_rise_fast
    }

    /// Classify the fit outcome from the fitted parameters. Called once on the
    /// final result so the reported mode reflects what was actually selected.
    fn classify(&self) -> FitMode {
        if !self.residual.is_finite() {
            return FitMode::Empty;
        }
        if self.beta <= 0.0 {
            return FitMode::Degenerate;
        }
        if self.has_fast_component() && self.beta_fast > 0.0 {
            FitMode::TwoComponent
        } else {
            FitMode::SlowOnly
        }
    }
}

/// Fit a two-component bi-exponential model to a free-form kernel.
///
/// Uses a 20×20×(5×8+1) grid search over (tau_r, tau_d, tau_r_fast, tau_d_fast)
/// with 2-variable NNLS at each grid point, followed by optional golden-section
/// refinement. The cold grid always runs; when `warm_start` is provided its
/// parameters are refined as an additional candidate and the best fit wins.
///
/// Arguments:
/// - `h_free`: the free-form kernel to fit (from estimate_free_kernel)
/// - `fs`: sampling rate used for the kernel
/// - `refine`: whether to apply golden-section refinement after grid search
/// - `skip`: number of early kernel samples to exclude from the least-squares fit
/// - `warm_start`: optional previous BiexpResult to warm-start refinement from
///
/// The model rises from lag 0. [`fit_biexponential_realigned`] first realigns
/// the counts the free kernel came from.
pub fn fit_biexponential(
    h_free: &[f32],
    fs: f64,
    refine: bool,
    skip: usize,
    warm_start: Option<&BiexpResult>,
) -> BiexpResult {
    fit_at_delay(h_free, fs, refine, skip, warm_start, 0.0)
}

/// [`fit_biexponential`] after realigning the counts behind `h_free` by the
/// shift, in frames and in either direction, that fits best; the shift is in
/// [`BiexpResult::count_shift`] and is never part of the kernel.
///
/// # Why realign
///
/// The free kernel is measured from wherever the counts were placed. Counts
/// moved `s` frames early and a kernel moved `s` frames late explain the trace
/// equally, so the free kernel step cannot tell them apart:
///
/// - counts placed early: the free kernel starts late (a flat or smeared lead);
/// - counts placed late: the free kernel is cut at lag 0 (its rise is missing).
///
/// A bi-exponential that must rise at lag 0 turns the first into a slower rise
/// and the second into a faster one. The next counting pass then misplaces the
/// counts the same way, so the loop barely moves along this direction and stops
/// on the wrong shape from either side. From the peak seed, whose kernel is a
/// burst response and rises too slowly, the counts land early (simulated rise
/// 0.10 s / decay 0.60 s at 30 Hz: the loop stops with the peak 2.4 frames late
/// and the counts 0.5 frame early).
///
/// Realigning takes the timing step in the shape fit: the shape is fitted as
/// if the counts had been `s` frames later, the kernel keeps its rise at the
/// spike, and the next counting pass places the counts with it.
///
/// # How
///
/// Moving the counts `s` frames later shifts the free kernel `s` frames
/// earlier, so shift `s` is scored as the zero-onset model shifted by `s`
/// against `h_free`. For `s > 0` the frames before the onset still count
/// against the fit, so a shift that cuts into a real rise fits worse. `s` runs
/// from minus to plus the free kernel's peak frame (a rise cannot start after
/// its own peak). A coarse pass scores every whole-frame shift with the
/// slow-only cold grid; the full fit runs at the best frame and its two
/// neighbours, and once more at the vertex of the parabola through those three
/// residuals, so the shift is continuous with no step or cap chosen by hand.
/// The best of those fits is returned.
pub fn fit_biexponential_realigned(
    h_free: &[f32],
    fs: f64,
    refine: bool,
    skip: usize,
    warm_start: Option<&BiexpResult>,
) -> BiexpResult {
    let peak = h_free
        .iter()
        .enumerate()
        .fold((0usize, f32::NEG_INFINITY), |b, (i, &v)| {
            if v > b.1 {
                (i, v)
            } else {
                b
            }
        })
        .0;
    if peak == 0 || fs.is_nan() || fs <= 0.0 {
        return fit_biexponential(h_free, fs, refine, skip, warm_start);
    }
    let dt = 1.0 / fs;
    let sk = skip.min(h_free.len().saturating_sub(1));
    let p = peak as i64;
    // Coarse: every whole-frame shift on both sides, slow-only cold grid.
    let d0 = coarse_shift(h_free, fs, dt, sk, p);
    // Full fits at the best whole frame and its neighbours, then once more at
    // the vertex of the parabola through those three residuals: the shift is
    // continuous, with no step chosen by hand.
    let fit = |shift: f64| {
        let mut r = fit_at_delay(h_free, fs, refine, skip, warm_start, shift * dt);
        r.count_shift = shift;
        r
    };
    let mid = fit(d0 as f64);
    let mut best = mid.clone();
    if d0 > -p && d0 < p {
        let (lo, hi) = (fit((d0 - 1) as f64), fit((d0 + 1) as f64));
        let curve = lo.residual - 2.0 * mid.residual + hi.residual;
        if curve > 0.0 && curve.is_finite() {
            let v = (0.5 * (lo.residual - hi.residual) / curve).clamp(-1.0, 1.0);
            if v != 0.0 {
                let at = fit(d0 as f64 + v);
                if at.residual < best.residual {
                    best = at;
                }
            }
        }
        for r in [lo, hi] {
            if r.residual < best.residual {
                best = r;
            }
        }
    }
    best
}

/// Best slow-only residual over the cold grid's slow (tau_r, tau_d) points at
/// one onset delay: the coarse score of [`fit_biexponential_realigned`].
fn slow_grid_residual(h_free: &[f32], fs: f64, dt: f64, skip: usize, delay: f64) -> f64 {
    let ev = Evaluator::new(h_free, dt, skip, delay);
    let (lr_lo, lr_hi) = ((1.0 / fs).max(0.005_f64).ln(), TAU_R_HI.ln());
    let (ld_lo, ld_hi) = (0.05_f64.ln(), TAU_D_HI.ln());
    let mut best = f64::INFINITY;
    for a in 0..20 {
        let tau_r = (lr_lo + (lr_hi - lr_lo) * a as f64 / 19.0).exp();
        for b in 0..20 {
            let tau_d = (ld_lo + (ld_hi - ld_lo) * b as f64 / 19.0).exp();
            if tau_d > tau_r {
                best = best.min(ev.eval(tau_r, tau_d, 0.0, 0.0).2);
            }
        }
    }
    best
}

/// The coarse pass of [`fit_biexponential_realigned`]: the first whole-frame
/// shift in `-p..=p` with the smallest [`slow_grid_residual`].
///
/// # Same answer, fewer evaluations
///
/// Scoring every shift directly costs `2p + 1` slow grids. [`coarse_bounds`]
/// gives, for every shift at once, an interval `[lo, up]` that contains the
/// score the direct loop computes (closed-form sums plus a bound on the
/// rounding of both computations). With `U` the smallest `up`, a shift whose
/// `lo > U` scores more than some other shift, so it cannot be the direct
/// loop's pick; every other shift is scored exactly, in order, with the direct
/// loop's strict `<`. The pick is therefore the direct loop's. Non-finite
/// values fall back to the direct loop.
fn coarse_shift(h_free: &[f32], fs: f64, dt: f64, sk: usize, p: i64) -> i64 {
    let direct = || {
        let mut coarse = (f64::INFINITY, 0i64);
        for d in -p..=p {
            let res = slow_grid_residual(h_free, fs, dt, sk, d as f64 * dt);
            if res < coarse.0 {
                coarse = (res, d);
            }
        }
        coarse.1
    };
    #[cfg(test)]
    if DIRECT_EVAL.with(|d| d.get()) {
        return direct();
    }
    let Some((lo, up)) = coarse_bounds(h_free, fs, dt, sk, p) else {
        return direct();
    };
    let ceiling = up.iter().cloned().fold(f64::INFINITY, f64::min);
    let mut coarse = (f64::INFINITY, 0i64);
    for (idx, &l) in lo.iter().enumerate() {
        if l <= ceiling {
            let d = idx as i64 - p;
            let res = slow_grid_residual(h_free, fs, dt, sk, d as f64 * dt);
            if res < coarse.0 {
                coarse = (res, d);
            }
        }
    }
    if coarse.0.is_finite() {
        coarse.1
    } else {
        direct()
    }
}

/// For every whole-frame shift `d` in `-p..=p` (index `d + p`), bounds
/// `(lo, up)` on the score [`slow_grid_residual`] returns there; `None` if an
/// estimate or bound is not a number or the smallest `up` is infinite.
///
/// With `q = exp(-dt / tau)` and `E[k] = q^k`, the slow template at shift `d`
/// is `E_d[i - d] - E_r[i - d]` on the samples `i >= L = max(skip, d + 1)`
/// (0 before). With `k0 = L - d` and `k1 = n - 1 - d`:
///
/// - `<h,T_s> = E_d[k0] S_d[L] - E_r[k0] S_r[L]`, `S[m] = sum_{i>=m} h[i] q^(i-m)`
///   (one backward pass per distinct tau, `S[m] = h[m] + q S[m+1]`);
/// - `<T_s,T_s> = Q[k0] - Q[k1+1]`, `Q[k]` the sum of `(E_d - E_r)^2` from lag
///   `k` on (one backward pass per (rise, decay) point). Summing from the tail
///   keeps it accurate when the window starts far out on a fast kernel, where
///   a running sum from lag 1 cancels (seen in the app: estimates off by up to
///   1.7% of `<h,h>`).
///
/// Rounding bound. Each of these sums, and the direct loop's sums, takes at
/// most `m = kmax + 2p + 8` operations on terms bounded by `(E_d + E_r)^2`
/// (summed from `k0`: `W[k0]`) and `|h| (E_d + E_r)` (summed:
/// `E_d[k0] Sa_d[L] + E_r[k0] Sa_r[L]`, `Sa` as `S` on `|h|`), each with
/// relative error at most `eps`, so the two computations differ by at most
/// `dg = 4 eps m W[k0]` in `<T,T>` and `dr = 4 eps m (...)` in `<h,T>`. The
/// slow-only score is `<h,h> - <h,T>^2 / <T,T>` (or `<h,h>` if `<h,T> <= 0`):
/// its change is bounded to first order, plus the branch switch when
/// `|<h,T>| <= dr`, and the result is widened 4x. Where `<T,T> - dg <= 0` the
/// bound is infinite and that shift is always scored exactly. Checked by
/// `coarse_bounds_contain_the_direct_scores`.
fn coarse_bounds(
    h_free: &[f32],
    fs: f64,
    dt: f64,
    sk: usize,
    p: i64,
) -> Option<(Vec<f64>, Vec<f64>)> {
    type TauVectors = std::rc::Rc<(Vec<f64>, Vec<f64>, Vec<f64>)>;
    let n = h_free.len();
    let h: Vec<f64> = h_free.iter().map(|&v| v as f64).collect();
    let mut dot_hh = 0.0_f64;
    for &v in &h[sk..] {
        dot_hh += v * v;
    }
    let pp = p.max(0) as usize;
    let kmax = n + pp + 1;
    let eps = f64::EPSILON;
    let m = (kmax + 2 * pp + 8) as f64;
    let mut per_tau: std::collections::HashMap<u64, TauVectors> = Default::default();
    let mut tau_vectors = |tau: f64| -> TauVectors {
        per_tau
            .entry(tau.to_bits())
            .or_insert_with(|| {
                let e: Vec<f64> = (0..=kmax).map(|k| (-(k as f64) * dt / tau).exp()).collect();
                let q = e[1];
                let (mut s, mut sa) = (vec![0.0_f64; n + 1], vec![0.0_f64; n + 1]);
                for i in (0..n).rev() {
                    s[i] = h[i] + q * s[i + 1];
                    sa[i] = h[i].abs() + q * sa[i + 1];
                }
                std::rc::Rc::new((e, s, sa))
            })
            .clone()
    };
    let (lr_lo, lr_hi) = ((1.0 / fs).max(0.005_f64).ln(), TAU_R_HI.ln());
    let (ld_lo, ld_hi) = (0.05_f64.ln(), TAU_D_HI.ln());
    let shifts = (2 * p + 1) as usize;
    let (mut lo, mut up) = (vec![f64::INFINITY; shifts], vec![f64::INFINITY; shifts]);
    let (mut tail_tt, mut tail_w) = (vec![0.0_f64; kmax + 2], vec![0.0_f64; kmax + 2]);
    for a in 0..20 {
        let tau_r = (lr_lo + (lr_hi - lr_lo) * a as f64 / 19.0).exp();
        for b in 0..20 {
            let tau_d = (ld_lo + (ld_hi - ld_lo) * b as f64 / 19.0).exp();
            if tau_d <= tau_r {
                continue;
            }
            let vd = tau_vectors(tau_d);
            let vr = tau_vectors(tau_r);
            let (ed, sd, sad) = (&vd.0, &vd.1, &vd.2);
            let (er, sr, sar) = (&vr.0, &vr.1, &vr.2);
            for k in (1..=kmax).rev() {
                let t = ed[k] - er[k];
                let w = ed[k] + er[k];
                tail_tt[k] = tail_tt[k + 1] + t * t;
                tail_w[k] = tail_w[k + 1] + w * w;
            }
            for d in -p..=p {
                let l = (sk as i64).max(d + 1);
                let (est, bound) = if l >= n as i64 {
                    (dot_hh, 0.0)
                } else {
                    let (k0, k1) = ((l - d) as usize, (n as i64 - 1 - d) as usize);
                    let lu = l as usize;
                    let g = tail_tt[k0] - tail_tt[k1 + 1];
                    let rhs = ed[k0] * sd[lu] - er[k0] * sr[lu];
                    let est = solve_from_sums(g, 0.0, 0.0, rhs, 0.0, dot_hh, false).2;
                    let dg = 4.0 * eps * m * tail_w[k0];
                    let dr = 4.0 * eps * m * (ed[k0] * sad[lu] + er[k0] * sar[lu]);
                    let gl = g - dg;
                    let bound = if gl > 0.0 {
                        let ra = rhs.abs() + dr;
                        let mut bb = 2.0 * ra * dr / gl
                            + (ra / gl) * (ra / gl) * dg
                            + 8.0 * eps * m * (dot_hh + ra * ra / gl);
                        if rhs.abs() <= dr {
                            bb += ra * ra / gl;
                        }
                        4.0 * bb
                    } else {
                        f64::INFINITY
                    };
                    (est, bound)
                };
                if est.is_nan() || bound.is_nan() {
                    return None;
                }
                let i = (d + p) as usize;
                lo[i] = lo[i].min(est - bound);
                up[i] = up[i].min(est + bound);
            }
        }
    }
    let ceiling = up.iter().cloned().fold(f64::INFINITY, f64::min);
    if ceiling.is_finite() {
        Some((lo, up))
    } else {
        None
    }
}

/// One fit at a fixed onset `delay` (seconds): the body of both entry points.
fn fit_at_delay(
    h_free: &[f32],
    fs: f64,
    refine: bool,
    skip: usize,
    warm_start: Option<&BiexpResult>,
    delay: f64,
) -> BiexpResult {
    let n = h_free.len();
    let skip = skip.min(n.saturating_sub(1));
    if n == 0 {
        return BiexpResult::sentinel();
    }

    let dt = 1.0 / fs;
    let ev = Evaluator::new(h_free, dt, skip, delay);

    // Always run cold grid search so the fast component can be discovered
    // at any iteration (the artifact builds up over the spike↔kernel loop).
    // The grid is ~16k O(n) evals — negligible vs kernel FISTA.
    let (mut best_slow, mut best_two) = cold_grid_search(h_free, fs, dt, skip, delay);

    if refine {
        refine_candidate(h_free, &mut best_slow, dt, 40, skip, delay);
        if best_two.residual < f64::INFINITY {
            refine_candidate(h_free, &mut best_two, dt, 40, skip, delay);
        }
    }

    // If warm-start provided, also refine from previous values as an
    // additional candidate. This gives faster convergence when the kernel
    // is evolving smoothly between iterations.
    if let Some(warm) = warm_start {
        let mut warm_candidate = warm.clone();
        // The warm start is a fit at its own delay; this fit reports no shift.
        warm_candidate.count_shift = 0.0;
        // Re-evaluate on the CURRENT h_free (warm residual was from previous h_free)
        let (bs, bf, res) = ev.eval(
            warm_candidate.tau_rise,
            warm_candidate.tau_decay,
            warm_candidate.tau_rise_fast,
            warm_candidate.tau_decay_fast,
        );
        warm_candidate.beta = bs;
        warm_candidate.beta_fast = bf;
        warm_candidate.residual = res;

        if refine {
            refine_candidate(h_free, &mut warm_candidate, dt, 40, skip, delay);
        }
        // Warm candidate competes with the appropriate track
        if warm_candidate.has_fast_component() {
            if warm_candidate.residual < best_two.residual {
                best_two = warm_candidate;
            }
        } else if warm_candidate.residual < best_slow.residual {
            best_slow = warm_candidate;
        }
    }

    // Pick whichever path (slow-only or two-component) achieved the lowest
    // residual after independent refinement. Both were grid-searched and
    // golden-section refined separately, so the better fit wins naturally.
    let mut best = if best_two.residual < best_slow.residual {
        best_two
    } else {
        best_slow
    };

    // Recompute residual over the FULL kernel (skip=0) so it captures early-bin
    // divergence. When skip=0 this is a no-op (both components are 0 at t=0).
    if skip > 0 {
        let (_, _, full_residual) = eval_two_component(
            h_free,
            best.tau_rise,
            best.tau_decay,
            best.tau_rise_fast,
            best.tau_decay_fast,
            dt,
            0,
            delay,
        );
        best.residual = full_residual;
    }

    best.fit_mode = best.classify();
    best
}

/// Refine a candidate BiexpResult in-place via golden-section search.
///
/// # Why `max_steps` is a budget and not a tolerance
///
/// Every caller passes 40. That is a step budget, not a convergence target,
/// and it usually binds: measured over 42 synthetic kernels (3 sampling rates
/// x 7 decay constants x with/without a fast component), the sweep reaches an
/// exact fixed point inside 40 steps in only ~20% of cases. In another ~30% it
/// converges by ~160 steps. The remaining ~30% never converge at all — they
/// settle into a limit cycle at `golden_bracket`'s own `REL_TOL` resolution,
/// alternating between two nearby states forever.
///
/// So the budget cannot simply be raised: on a limit-cycling kernel a 4000-step
/// budget costs ~110,000 model evaluations against ~1,100 for 40 steps, a 100x
/// regression, and buys nothing. What it does cost to stop at 40 was measured
/// too: tau_decay lands within 0.5% of the fully converged value in the worst
/// case and under 0.1% typically, which is below the percent-level precision
/// the statistics support anyway.
///
/// The real fix is to stop hill-climbing a non-unimodal objective with
/// coordinate descent — the betas are closed-form, so variable projection plus
/// Gauss-Newton would give a genuine convergence criterion. That is the LM
/// upgrade the decision log already anticipates, and it is out of scope here.
fn refine_candidate(
    h_free: &[f32],
    candidate: &mut BiexpResult,
    dt: f64,
    max_steps: usize,
    skip: usize,
    delay: f64,
) {
    let ev = Evaluator::new(h_free, dt, skip, delay);
    let (refined_tr, refined_td, refined_trf, refined_tdf) =
        golden_section_refine(h_free, candidate, dt, max_steps, skip, delay);
    let (beta_s, beta_f, residual) = ev.eval(refined_tr, refined_td, refined_trf, refined_tdf);
    if residual < candidate.residual {
        *candidate = BiexpResult {
            tau_rise: refined_tr,
            tau_decay: refined_td,
            beta: beta_s,
            residual,
            tau_rise_fast: refined_trf,
            tau_decay_fast: refined_tdf,
            beta_fast: beta_f,
            fit_mode: candidate.fit_mode,
            count_shift: 0.0,
        };
    }
}

/// Slow-component decay upper bound (seconds). Shared by the cold-start grid
/// search and the golden-section refinement so the two stages cannot drift.
const TAU_D_HI: f64 = 5.0;

/// Slow-component rise upper bound (seconds). Same contract as [`TAU_D_HI`]:
/// the cold grid and the golden-section refinement share it so refinement
/// cannot wander outside the range the grid searched.
const TAU_R_HI: f64 = 0.5;

/// Fast-component grid bounds. Expressed as multipliers of `dt` (the sample
/// interval) except `TDF_REL_CAP`, which is relative to the slow `tau_d`.
///
/// These are the single source of truth for the fast (noise-artifact) template's
/// search range: [`cold_grid_search`] uses them to lay down the initial grid, and
/// [`golden_section_refine`] uses the same values to clamp its narrowing search.
/// Keeping them here prevents the two stages from drifting apart (an earlier
/// version let refinement explore `tau_r_fast` down to `0.1 × dt` while the grid
/// floored at `0.25 × dt`, so refinement searched a region the grid never saw).
const TRF_LO_FACTOR: f64 = 0.25; // tau_r_fast floor            = 0.25 × dt
const TRF_HI_FACTOR: f64 = 2.0; // tau_r_fast ceiling          = 2 × dt
const TDF_LO_FACTOR: f64 = 0.5; // tau_d_fast floor            = 0.5 × dt
const TDF_HI_FACTOR: f64 = 8.0; // tau_d_fast absolute ceiling = 8 × dt
const TDF_REL_CAP: f64 = 0.15; // tau_d_fast ≤ tau_d × 0.15 (relative ceiling)

/// Cold-start grid search. Returns (best_slow_only, best_two_component).
///
/// Same grid, order and result as [`Evaluator::eval`] at every point (the
/// reference, `cold_grid_reference`, is kept for the tests), but the sums that
/// do not depend on both templates are taken once: the slow template's
/// `<T_s,T_s>` and `<h,T_s>` once per slow point, the fast template's
/// `<T_f,T_f>` and `<h,T_f>` once per distinct fast point, and only
/// `<T_s,T_f>` per (slow, fast) pair. Each sum runs over the same samples in
/// the same order as in `eval`, so every residual is bit-identical.
fn cold_grid_search(
    h_free: &[f32],
    fs: f64,
    dt: f64,
    skip: usize,
    delay: f64,
) -> (BiexpResult, BiexpResult) {
    #[cfg(test)]
    if DIRECT_EVAL.with(|d| d.get()) {
        return cold_grid_reference(h_free, fs, dt, skip, delay);
    }
    let ev = Evaluator::new(h_free, dt, skip, delay);
    let on: Vec<bool> = (skip..h_free.len())
        .map(|i| i as f64 * dt - delay > 0.0)
        .collect();
    let h: Vec<f64> = (skip..h_free.len()).map(|i| h_free[i] as f64).collect();
    // A template (0 before the onset) with its two sums.
    let template = |tau_r: f64, tau_d: f64| -> (Vec<f64>, f64, f64) {
        let (ed, er) = (ev.exp_vec(tau_d), ev.exp_vec(tau_r));
        let t: Vec<f64> = (0..on.len())
            .map(|k| if on[k] { ed[k] - er[k] } else { 0.0 })
            .collect();
        let (mut tt, mut ht) = (0.0_f64, 0.0_f64);
        for k in 0..t.len() {
            tt += t[k] * t[k];
            ht += h[k] * t[k];
        }
        (t, tt, ht)
    };
    let mut fast_templates: std::collections::HashMap<(u64, u64), (Vec<f64>, f64, f64)> =
        Default::default();

    let tau_r_lo = (1.0 / fs).max(0.005_f64);
    let (log_tr_lo, log_tr_hi) = (tau_r_lo.ln(), TAU_R_HI.ln());
    let (log_td_lo, log_td_hi) = (0.05_f64.ln(), TAU_D_HI.ln());
    let (grid_n, trf_grid_n, tdf_grid_n) = (20, 5, 8);
    let (trf_lo, trf_hi) = (TRF_LO_FACTOR * dt, TRF_HI_FACTOR * dt);
    let (tdf_lo, tdf_abs_hi) = (TDF_LO_FACTOR * dt, TDF_HI_FACTOR * dt);

    let mut best_slow = BiexpResult::sentinel();
    let mut best_two = BiexpResult::sentinel();
    for i in 0..grid_n {
        let tau_r = (log_tr_lo + (log_tr_hi - log_tr_lo) * i as f64 / (grid_n - 1) as f64).exp();
        for j in 0..grid_n {
            let tau_d =
                (log_td_lo + (log_td_hi - log_td_lo) * j as f64 / (grid_n - 1) as f64).exp();
            if tau_d <= tau_r {
                continue;
            }
            let (ts, g_ss, rhs_s) = template(tau_r, tau_d);
            #[cfg(test)]
            EVAL_COUNT.with(|c| c.set(c.get() + 1));
            let (beta_s, _, residual) =
                solve_from_sums(g_ss, 0.0, 0.0, rhs_s, 0.0, ev.dot_hh, false);
            if residual < best_slow.residual {
                best_slow = BiexpResult {
                    tau_rise: tau_r,
                    tau_decay: tau_d,
                    beta: beta_s,
                    residual,
                    tau_rise_fast: 0.0,
                    tau_decay_fast: 0.0,
                    beta_fast: 0.0,
                    fit_mode: FitMode::SlowOnly,
                    count_shift: 0.0,
                };
            }
            let tdf_hi = tdf_abs_hi.min(tau_d * TDF_REL_CAP);
            if tdf_hi <= tdf_lo {
                continue;
            }
            let (log_tdf_lo, log_tdf_hi) = (tdf_lo.ln(), tdf_hi.ln());
            for ki in 0..trf_grid_n {
                let tau_r_fast = trf_lo + (trf_hi - trf_lo) * ki as f64 / (trf_grid_n - 1) as f64;
                for kj in 0..tdf_grid_n {
                    let tau_d_fast = (log_tdf_lo
                        + (log_tdf_hi - log_tdf_lo) * kj as f64 / (tdf_grid_n - 1) as f64)
                        .exp();
                    if tau_d_fast <= tau_r_fast {
                        continue;
                    }
                    let (tf, g_ff, rhs_f) = fast_templates
                        .entry((tau_r_fast.to_bits(), tau_d_fast.to_bits()))
                        .or_insert_with(|| template(tau_r_fast, tau_d_fast));
                    let mut g_sf = 0.0_f64;
                    for k in 0..ts.len() {
                        g_sf += ts[k] * tf[k];
                    }
                    #[cfg(test)]
                    EVAL_COUNT.with(|c| c.set(c.get() + 1));
                    let (beta_s, beta_f, residual) =
                        solve_from_sums(g_ss, *g_ff, g_sf, rhs_s, *rhs_f, ev.dot_hh, true);
                    if residual < best_two.residual {
                        best_two = BiexpResult {
                            tau_rise: tau_r,
                            tau_decay: tau_d,
                            beta: beta_s,
                            residual,
                            tau_rise_fast: tau_r_fast,
                            tau_decay_fast: tau_d_fast,
                            beta_fast: beta_f,
                            fit_mode: FitMode::TwoComponent,
                            count_shift: 0.0,
                        };
                    }
                }
            }
        }
    }
    (best_slow, best_two)
}

/// The cold grid evaluated point by point through [`Evaluator::eval`]: the
/// reference [`cold_grid_search`] is checked against.
#[cfg(test)]
fn cold_grid_reference(
    h_free: &[f32],
    fs: f64,
    dt: f64,
    skip: usize,
    delay: f64,
) -> (BiexpResult, BiexpResult) {
    let ev = Evaluator::new(h_free, dt, skip, delay);
    // Slow component grid ranges (in seconds).
    let tau_r_lo = (1.0 / fs).max(0.005_f64);
    let tau_r_hi = TAU_R_HI;
    let tau_d_lo = 0.05_f64;
    let tau_d_hi = TAU_D_HI;

    let grid_n = 20;
    let log_tr_lo = tau_r_lo.ln();
    let log_tr_hi = tau_r_hi.ln();
    let log_td_lo = tau_d_lo.ln();
    let log_td_hi = tau_d_hi.ln();

    // Fast component grid: independent (tau_r_fast, tau_d_fast)
    //
    // Concrete bounds at representative sampling rates:
    //
    //   fs=30Hz  (dt=33.3ms): tau_r_fast ∈ [8.3, 66.7] ms
    //                          tau_d_fast ∈ [16.7, min(267, tau_d×0.15)] ms
    //                          e.g. tau_d=348ms → tau_d_fast ∈ [16.7, 52.2] ms
    //
    //   fs=100Hz (dt=10ms):   tau_r_fast ∈ [2.5, 20] ms
    //                          tau_d_fast ∈ [5.0, min(80, tau_d×0.15)] ms
    //                          e.g. tau_d=500ms → tau_d_fast ∈ [5.0, 75] ms
    //
    // tau_r_fast: 5 points linearly spaced in [0.25×dt, 2×dt]
    // tau_d_fast: 8 points log-spaced in [0.5×dt, min(8×dt, tau_d × 0.15)]
    //   - sub-sample floors (0.25×dt, 0.5×dt) let the grid represent very
    //     narrow transients that occupy only 1-3 bins — critical at low
    //     sampling rates where the noise artifact is essentially a spike
    //   - tau_r_fast upper cap (2×dt) prevents the fast rise from approaching
    //     the slow tau_r, which would make the templates collinear
    //   - relative cap (tau_d × 0.15) prevents the fast template's decay
    //     from extending into the slow component's domain
    //
    // Design decision — bounds are dt-relative (not fixed ms).  One could argue
    // for fixed absolute limits (e.g. tau_r_fast ≤ 20ms) on the grounds that the
    // noise autocorrelation has a characteristic timescale independent of fs.
    // We keep dt-relative bounds because the artifact this template absorbs is a
    // *discretization* artifact: false-positive spikes imprint a feature onto
    // h_free that occupies a small, fixed number of discrete bins (1-3) around
    // the kernel's rising edge, so its extent in seconds scales with dt by
    // construction.  Fixed-ms bounds would, at high fs, span many bins (letting
    // the fast template poach real slow-kernel structure) and, at low fs, span
    // less than one bin (making it unrepresentable).  The shared factors above
    // (TRF_*/TDF_*) are the single knob if this ever needs revisiting.
    let trf_grid_n = 5;
    let tdf_grid_n = 8;
    let trf_lo = TRF_LO_FACTOR * dt;
    let trf_hi = TRF_HI_FACTOR * dt;
    let tdf_lo = TDF_LO_FACTOR * dt;
    let tdf_abs_hi = TDF_HI_FACTOR * dt;

    let mut best_slow = BiexpResult::sentinel();
    let mut best_two = BiexpResult::sentinel();

    for i in 0..grid_n {
        let log_tr = log_tr_lo + (log_tr_hi - log_tr_lo) * i as f64 / (grid_n - 1) as f64;
        let tau_r = log_tr.exp();

        for j in 0..grid_n {
            let log_td = log_td_lo + (log_td_hi - log_td_lo) * j as f64 / (grid_n - 1) as f64;
            let tau_d = log_td.exp();

            // Enforce tau_d > tau_r
            if tau_d <= tau_r {
                continue;
            }

            // Slow-only evaluation at this (tau_r, tau_d) grid point
            let (beta_s, _, residual) = ev.eval(tau_r, tau_d, 0.0, 0.0);
            if residual < best_slow.residual {
                best_slow = BiexpResult {
                    tau_rise: tau_r,
                    tau_decay: tau_d,
                    beta: beta_s,
                    residual,
                    tau_rise_fast: 0.0,
                    tau_decay_fast: 0.0,
                    beta_fast: 0.0,
                    fit_mode: FitMode::SlowOnly,
                    count_shift: 0.0,
                };
            }

            // Inner grid: scan independent (tau_r_fast, tau_d_fast)
            // Upper bound for tau_d_fast is the tighter of the absolute cap
            // (8×dt) and a relative cap (tau_d × 0.15) to prevent degeneracy.
            let tdf_hi = tdf_abs_hi.min(tau_d * TDF_REL_CAP);
            if tdf_hi <= tdf_lo {
                continue; // tau_d too small for a distinct fast component
            }
            let log_tdf_lo = tdf_lo.ln();
            let log_tdf_hi = tdf_hi.ln();

            for ki in 0..trf_grid_n {
                let tau_r_fast = trf_lo + (trf_hi - trf_lo) * ki as f64 / (trf_grid_n - 1) as f64;

                for kj in 0..tdf_grid_n {
                    let log_tdf = log_tdf_lo
                        + (log_tdf_hi - log_tdf_lo) * kj as f64 / (tdf_grid_n - 1) as f64;
                    let tau_d_fast = log_tdf.exp();

                    // Skip when tau_d_fast ≤ tau_r_fast
                    if tau_d_fast <= tau_r_fast {
                        continue;
                    }

                    let (beta_s, beta_f, residual) = ev.eval(tau_r, tau_d, tau_r_fast, tau_d_fast);
                    if residual < best_two.residual {
                        best_two = BiexpResult {
                            tau_rise: tau_r,
                            tau_decay: tau_d,
                            beta: beta_s,
                            residual,
                            tau_rise_fast: tau_r_fast,
                            tau_decay_fast: tau_d_fast,
                            beta_fast: beta_f,
                            fit_mode: FitMode::TwoComponent,
                            count_shift: 0.0,
                        };
                    }
                }
            }
        }
    }

    (best_slow, best_two)
}

#[cfg(test)]
thread_local! {
    // Tally of `eval_two_component` calls on the current thread. That function
    // is the fit's only O(n) inner loop, so its call count *is* the cost of a
    // fit. `cargo test` gives each test its own thread and the solver is
    // single-threaded, so a thread-local needs no synchronisation and cannot
    // be perturbed by tests running in parallel.
    static EVAL_COUNT: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
thread_local! {
    // Test switch: route every `Evaluator::eval` through `eval_two_component`
    // (the uncached reference), to compare whole fits bit for bit.
    static DIRECT_EVAL: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Run `f` and return how many times it evaluated the two-component model.
#[cfg(test)]
fn counting_evals<T>(f: impl FnOnce() -> T) -> (T, usize) {
    EVAL_COUNT.with(|c| c.set(0));
    let out = f();
    (out, EVAL_COUNT.with(|c| c.get()))
}

/// [`eval_two_component`] for one free kernel, sample step, skip and onset
/// delay, with each `exp(-u / tau)` vector computed once per distinct `tau`
/// and reused across every evaluation that needs it.
///
/// A fit evaluates the model at many (tau_r, tau_d, tau_r_fast, tau_d_fast)
/// points that share a few dozen distinct time constants (the cold grid's 20
/// rises, 20 decays and the fast grid; refinement moves one coordinate at a
/// time), and the exponentials were nearly all of the cost. Each vector is the
/// same expression on the same arguments as in [`eval_two_component`], and the
/// sums run over the samples in the same order, so every result is
/// bit-identical to it (checked by `evaluator_is_bit_identical`).
struct Evaluator<'a> {
    h_free: &'a [f32],
    dt: f64,
    skip: usize,
    delay: f64,
    dot_hh: f64,
    exps: std::cell::RefCell<std::collections::HashMap<u64, std::rc::Rc<[f64]>>>,
}

impl<'a> Evaluator<'a> {
    /// Cached vectors kept before the cache is cleared (bounds memory on long
    /// refinements; clearing only costs recomputation).
    const MAX_CACHED: usize = 4096;

    fn new(h_free: &'a [f32], dt: f64, skip: usize, delay: f64) -> Self {
        let mut dot_hh = 0.0_f64;
        for i in skip..h_free.len() {
            let hi = h_free[i] as f64;
            dot_hh += hi * hi;
        }
        Self {
            h_free,
            dt,
            skip,
            delay,
            dot_hh,
            exps: Default::default(),
        }
    }

    /// `exp(-u / tau)` at every sample from `skip` (0 where the model is not
    /// yet on, `u <= 0`).
    fn exp_vec(&self, tau: f64) -> std::rc::Rc<[f64]> {
        let key = tau.to_bits();
        if let Some(v) = self.exps.borrow().get(&key) {
            return v.clone();
        }
        let v: std::rc::Rc<[f64]> = (self.skip..self.h_free.len())
            .map(|i| {
                let u = i as f64 * self.dt - self.delay;
                if u > 0.0 {
                    (-u / tau).exp()
                } else {
                    0.0
                }
            })
            .collect();
        let mut map = self.exps.borrow_mut();
        if map.len() >= Self::MAX_CACHED {
            map.clear();
        }
        map.insert(key, v.clone());
        v
    }

    /// Same result as `eval_two_component(h_free, tau_r, tau_d, tau_r_fast,
    /// tau_d_fast, dt, skip, delay)`.
    fn eval(&self, tau_r: f64, tau_d: f64, tau_r_fast: f64, tau_d_fast: f64) -> (f64, f64, f64) {
        #[cfg(test)]
        if DIRECT_EVAL.with(|d| d.get()) {
            return eval_two_component(
                self.h_free,
                tau_r,
                tau_d,
                tau_r_fast,
                tau_d_fast,
                self.dt,
                self.skip,
                self.delay,
            );
        }
        #[cfg(test)]
        EVAL_COUNT.with(|c| c.set(c.get() + 1));

        let fast_active = tau_r_fast > 1e-10 && tau_d_fast > tau_r_fast;
        let (ed, er) = (self.exp_vec(tau_d), self.exp_vec(tau_r));
        let fast = if fast_active {
            Some((self.exp_vec(tau_d_fast), self.exp_vec(tau_r_fast)))
        } else {
            None
        };
        let mut g_ss = 0.0_f64;
        let mut g_ff = 0.0_f64;
        let mut g_sf = 0.0_f64;
        let mut rhs_s = 0.0_f64;
        let mut rhs_f = 0.0_f64;
        for i in self.skip..self.h_free.len() {
            let k = i - self.skip;
            let u = i as f64 * self.dt - self.delay;
            let ts = if u > 0.0 { ed[k] - er[k] } else { 0.0 };
            let tf = match &fast {
                Some((efd, efr)) if u > 0.0 => efd[k] - efr[k],
                _ => 0.0,
            };
            let hi = self.h_free[i] as f64;
            g_ss += ts * ts;
            g_ff += tf * tf;
            g_sf += ts * tf;
            rhs_s += hi * ts;
            rhs_f += hi * tf;
        }
        solve_from_sums(g_ss, g_ff, g_sf, rhs_s, rhs_f, self.dot_hh, fast_active)
    }
}

/// Evaluate two-component fit at fixed (tau_r, tau_d, tau_r_fast, tau_d_fast) with NNLS for (beta_s, beta_f).
///
/// Model: h(t) = beta_s * (exp(-t/tau_d) - exp(-t/tau_r))
///              + beta_f * (exp(-t/tau_d_fast) - exp(-t/tau_r_fast))
///
/// The fast component has independent time constants, decoupled from the slow component.
/// Both are 0 up to `t = delay` (the model's onset) by construction.
///
/// For fixed time constants, this is a 2-variable non-negative least squares problem.
/// We enumerate all 4 active sets and pick the one with minimum residual.
///
/// The sequential ceiling on beta_f (see module doc) is computed internally
/// from the same inner products — no external state required.
///
/// Returns (beta_s, beta_f, residual).
fn eval_two_component(
    h_free: &[f32],
    tau_r: f64,
    tau_d: f64,
    tau_r_fast: f64,
    tau_d_fast: f64,
    dt: f64,
    skip: usize,
    delay: f64,
) -> (f64, f64, f64) {
    #[cfg(test)]
    EVAL_COUNT.with(|c| c.set(c.get() + 1));

    let n = h_free.len();

    // Gram matrix G (2x2), rhs vector (2x1), and ||h||^2
    let mut g_ss = 0.0_f64; // <T_s, T_s>
    let mut g_ff = 0.0_f64; // <T_f, T_f>
    let mut g_sf = 0.0_f64; // <T_s, T_f>
    let mut rhs_s = 0.0_f64; // <h, T_s>
    let mut rhs_f = 0.0_f64; // <h, T_f>
    let mut dot_hh = 0.0_f64; // <h, h>

    let fast_active = tau_r_fast > 1e-10 && tau_d_fast > tau_r_fast;

    for i in skip..n {
        // Time since the (possibly delayed) onset; the model is 0 before it.
        let u = i as f64 * dt - delay;
        let ts = if u > 0.0 {
            (-u / tau_d).exp() - (-u / tau_r).exp()
        } else {
            0.0
        };
        let tf = if fast_active && u > 0.0 {
            (-u / tau_d_fast).exp() - (-u / tau_r_fast).exp()
        } else {
            0.0
        };
        let hi = h_free[i] as f64;

        g_ss += ts * ts;
        g_ff += tf * tf;
        g_sf += ts * tf;
        rhs_s += hi * ts;
        rhs_f += hi * tf;
        dot_hh += hi * hi;
    }

    solve_from_sums(g_ss, g_ff, g_sf, rhs_s, rhs_f, dot_hh, fast_active)
}

/// The 2-variable NNLS of [`eval_two_component`] from its inner products: the
/// part after the O(n) sums, shared with [`Evaluator::eval`] so both return
/// the same bits from the same sums.
fn solve_from_sums(
    g_ss: f64,
    g_ff: f64,
    g_sf: f64,
    rhs_s: f64,
    rhs_f: f64,
    dot_hh: f64,
    fast_active: bool,
) -> (f64, f64, f64) {
    // Sequential ceiling: fit slow alone first, then ask how much fast
    // component the slow residual warrants.
    //   beta_s_solo = <h, T_s> / <T_s, T_s>
    //   bf_seq = max(0, (<h, T_f> - beta_s_solo * <T_s, T_f>) / <T_f, T_f>)
    // This is what beta_f would be if it could only explain what the slow
    // template at this grid point leaves behind.  The joint NNLS is capped
    // at bf_seq × HEADROOM so it can redistribute some amplitude but cannot
    // steal unboundedly from the slow component.
    const BF_HEADROOM: f64 = 2.0;
    let bf_ceiling = if fast_active && g_ss > 1e-30 && g_ff > 1e-30 {
        let bs_solo = (rhs_s / g_ss).max(0.0);
        ((rhs_f - bs_solo * g_sf) / g_ff).max(0.0) * BF_HEADROOM
    } else {
        f64::INFINITY
    };

    // Compute residual: ||h - beta_s*T_s - beta_f*T_f||^2
    // = ||h||^2 - 2*beta_s*<h,T_s> - 2*beta_f*<h,T_f>
    //   + beta_s^2*<T_s,T_s> + 2*beta_s*beta_f*<T_s,T_f> + beta_f^2*<T_f,T_f>
    let residual_fn = |bs: f64, bf: f64| -> f64 {
        dot_hh - 2.0 * bs * rhs_s - 2.0 * bf * rhs_f
            + bs * bs * g_ss
            + 2.0 * bs * bf * g_sf
            + bf * bf * g_ff
    };

    let mut best_bs = 0.0;
    let mut best_bf = 0.0;
    let mut best_res = dot_hh; // residual when both are zero

    // Active set 1: both free — solve 2x2 system via Cramer's rule
    // Gates: bs >= 0, bf >= 0, bs >= bf (slow dominates), bf <= bf_ceiling
    // (residual-guided ceiling from previous slow response).
    let det = g_ss * g_ff - g_sf * g_sf;
    if det.abs() > 1e-30 {
        let bs = (rhs_s * g_ff - rhs_f * g_sf) / det;
        let bf = (rhs_f * g_ss - rhs_s * g_sf) / det;
        if bs >= 0.0 && bf >= 0.0 && bs >= bf && bf <= bf_ceiling {
            let r = residual_fn(bs, bf);
            if r < best_res {
                best_bs = bs;
                best_bf = bf;
                best_res = r;
            }
        }
    }

    // Active set 1b: if the unconstrained joint solve exceeded the ceiling,
    // try clamping bf to the ceiling and re-solving for bs.  This gives the
    // joint solve the best possible fit within the ceiling constraint rather
    // than falling all the way back to slow-only.
    if det.abs() > 1e-30 && bf_ceiling < f64::INFINITY {
        let bf_clamped = bf_ceiling;
        // bs that minimises residual with bf fixed at ceiling:
        // d/d(bs) [... ] = 0  →  bs = (rhs_s - bf_clamped * g_sf) / g_ss
        if g_ss > 1e-30 {
            let bs = ((rhs_s - bf_clamped * g_sf) / g_ss).max(0.0);
            if bs >= bf_clamped {
                let r = residual_fn(bs, bf_clamped);
                if r < best_res {
                    best_bs = bs;
                    best_bf = bf_clamped;
                    best_res = r;
                }
            }
        }
    }

    // Active set 2: beta_s only (beta_f = 0)
    if g_ss > 1e-30 {
        let bs = rhs_s / g_ss;
        if bs >= 0.0 {
            let r = residual_fn(bs, 0.0);
            if r < best_res {
                best_bs = bs;
                best_bf = 0.0;
                best_res = r;
            }
        }
    }

    // Active set 3 (beta_f only) is NOT tried: the fast component is a correction
    // for noise artifacts and should never appear without the slow component.

    // Active set 4: both zero — already covered by initial best_res = dot_hh

    (best_bs, best_bf, best_res)
}

/// Run one golden-section narrowing pass on a 1D interval [lo, hi], starting
/// from the current value `start`. `cost` takes a candidate value and returns
/// the residual.
///
/// Returns the best point it actually evaluated, and never one worse than
/// `start` (clamped into the interval, so the result always respects the
/// caller's bounds).
///
/// Both guarantees are load-bearing. Golden section only converges to a
/// minimum if the cost is unimodal on the interval, and the two-component
/// objective is not: `eval_two_component` switches between active sets
/// (fast-off, bs == bf, interior), and each switch kinks the curve. Returning
/// the narrowed interval's midpoint unconditionally — without comparing it to
/// where the search began — let a single step land far uphill. Coordinate
/// descent in `golden_section_refine` then drifted (measured: residual 6x
/// worse after 40 steps on real 20 Hz kernels, individual steps up to 27x
/// worse), `refine_candidate` discarded the refinement as not-an-improvement,
/// and the raw cold-grid node survived as the reported tau_decay — quantising
/// results to the 20 grid values and making them insensitive to input noise.
fn golden_bracket(start: f64, mut lo: f64, mut hi: f64, cost: impl Fn(f64) -> f64) -> f64 {
    const PHI: f64 = 0.6180339887498949; // (sqrt(5) - 1) / 2

    // Stop once the interval is this small relative to its own midpoint.
    //
    // This replaces a fixed 10 iterations, which only shrank [v/2, 2v] to ~1.2%
    // of v. Grid nodes are 27.4% apart, so whenever the true optimum sat closer
    // to a node than that (measured: 0.25% on real 20 Hz kernels) nothing the
    // search evaluated could beat the node, and the node was returned unchanged
    // — which is what kept the reported tau quantised to the grid.
    //
    // 1e-4 was tried as a cheaper setting and was worse on both counts: the
    // coarser per-iteration estimates made the outer spike/kernel loop need
    // more iterations, so it ran *longer* (SNR 4: 44s over 19 iterations vs
    // 25s over 11), and the recovered taus sat further from the synthetic
    // ground truth. The refinement cost is not where the runtime goes.
    const REL_TOL: f64 = 1e-5;

    // Backstop so a pathological interval cannot spin. PHI^50 is ~8e-11, well
    // past REL_TOL for any bracket this is called with.
    const MAX_ITERS: usize = 50;

    // Clamp so the returned value always honours the caller's bounds even when
    // the incoming value sits outside them.
    let mut best_x = start.clamp(lo, hi);
    let mut best_cost = cost(best_x);

    let narrow_enough = |lo: f64, hi: f64| hi - lo <= REL_TOL * (hi + lo).abs() * 0.5;

    if !narrow_enough(lo, hi) {
        // Golden section's defining property: each interior point sits at the
        // same golden ratio of the interval, so the one that survives a shrink
        // is *already* correctly placed in the narrower bracket. Only the newly
        // exposed side needs a fresh evaluation. Evaluating both every time —
        // as this loop used to — doubles the O(n) model evaluations for no
        // extra information.
        let mut x1 = hi - PHI * (hi - lo);
        let mut x2 = lo + PHI * (hi - lo);
        let mut c1 = cost(x1);
        let mut c2 = cost(x2);

        for _ in 0..MAX_ITERS {
            if c1 < best_cost {
                best_cost = c1;
                best_x = x1;
            }
            if c2 < best_cost {
                best_cost = c2;
                best_x = x2;
            }
            let keep_low = c1 < c2;
            if keep_low {
                hi = x2;
            } else {
                lo = x1;
            }
            if narrow_enough(lo, hi) {
                break;
            }
            if keep_low {
                // x1 becomes the upper interior point of [lo, x2].
                x2 = x1;
                c2 = c1;
                x1 = hi - PHI * (hi - lo);
                c1 = cost(x1);
            } else {
                // x2 becomes the lower interior point of [x1, hi].
                x1 = x2;
                c1 = c2;
                x2 = lo + PHI * (hi - lo);
                c2 = cost(x2);
            }
        }
    }

    let mid = (lo + hi) / 2.0;
    if cost(mid) < best_cost {
        mid
    } else {
        best_x
    }
}

/// Golden-section refinement around the best grid point.
/// Cycles through refining tau_r, tau_d, tau_r_fast, and tau_d_fast for `max_steps` total.
fn golden_section_refine(
    h_free: &[f32],
    best: &BiexpResult,
    dt: f64,
    max_steps: usize,
    skip: usize,
    delay: f64,
) -> (f64, f64, f64, f64) {
    let ev = Evaluator::new(h_free, dt, skip, delay);
    let mut tau_r = best.tau_rise;
    let mut tau_d = best.tau_decay;
    let mut tau_r_fast = best.tau_rise_fast;
    let mut tau_d_fast = best.tau_decay_fast;

    let has_fast = best.has_fast_component();
    let n_phases = if has_fast { 4 } else { 2 };

    let mut sweep_start = [tau_r, tau_d, tau_r_fast, tau_d_fast];

    for step in 0..max_steps {
        match step % n_phases {
            0 => {
                // Refine tau_r — cap to the grid-search upper bound, mirroring
                // the tau_d branch below. tau_d alone bounds tau_r here, and
                // tau_d reaches 5.0, so without this a warm-started tau_r can
                // walk past the 0.5 s ceiling the grid searched — and past the
                // community DB's valid_tau_rise CHECK.
                if tau_r > TAU_R_HI {
                    tau_r = TAU_R_HI;
                }
                let lo = (tau_r * 0.5).max(dt);
                let hi = (tau_r * 2.0).min(tau_d * 0.99).min(TAU_R_HI);
                if lo < hi {
                    tau_r = golden_bracket(tau_r, lo, hi, |x| {
                        ev.eval(x, tau_d, tau_r_fast, tau_d_fast).2
                    });
                }
            }
            1 => {
                // Refine tau_d — cap to the grid-search upper bound. Without this
                // cap, a warm-started tau_d > TAU_D_HI causes runaway behavior.
                if tau_d > TAU_D_HI {
                    tau_d = TAU_D_HI;
                }
                let lo = (tau_d * 0.5).max(tau_r * 1.01);
                let hi = (tau_d * 2.0).min(TAU_D_HI);
                if lo < hi {
                    tau_d = golden_bracket(tau_d, lo, hi, |x| {
                        ev.eval(tau_r, x, tau_r_fast, tau_d_fast).2
                    });
                }
            }
            2 => {
                // Refine tau_r_fast — clamped to the same grid bounds so
                // refinement cannot wander outside the range the grid searched.
                let lo = (tau_r_fast * 0.5).max(TRF_LO_FACTOR * dt);
                let hi = (tau_r_fast * 2.0).min((TRF_HI_FACTOR * dt).min(tau_d_fast * 0.99));
                if lo < hi {
                    tau_r_fast = golden_bracket(tau_r_fast, lo, hi, |x| {
                        ev.eval(tau_r, tau_d, x, tau_d_fast).2
                    });
                }
            }
            _ => {
                // Refine tau_d_fast — floor clamped to the grid floor and the
                // ordering constraint; ceiling to the shared absolute/relative caps.
                let lo = (tau_d_fast * 0.5)
                    .max(tau_r_fast * 1.01)
                    .max(TDF_LO_FACTOR * dt);
                let hi = (tau_d_fast * 2.0).min((TDF_HI_FACTOR * dt).min(tau_d * TDF_REL_CAP));
                if lo < hi {
                    tau_d_fast = golden_bracket(tau_d_fast, lo, hi, |x| {
                        ev.eval(tau_r, tau_d, tau_r_fast, x).2
                    });
                }
            }
        }

        // A sweep that leaves every coordinate bit-identical has reached a
        // fixed point. `golden_bracket` is deterministic and each coordinate's
        // bracket is a function of the others, so every later sweep would start
        // from this same state and reproduce the same no-op. Breaking here
        // returns exactly what running out `max_steps` returns, for less work.
        //
        // This is worth real money on two-component kernels, where the four
        // coordinates typically settle by sweep 3 and the remaining 17 sweeps
        // are pure repetition. Slow-only kernels are the opposite case — they
        // are still travelling down the (tau_r, tau_d) valley at sweep 20 — so
        // they keep the full budget and are unaffected.
        if step % n_phases == n_phases - 1 {
            let now = [tau_r, tau_d, tau_r_fast, tau_d_fast];
            if now == sweep_start {
                break;
            }
            sweep_start = now;
        }
    }

    (tau_r, tau_d, tau_r_fast, tau_d_fast)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs `f` with every evaluation going through the uncached reference.
    fn direct<T>(f: impl FnOnce() -> T) -> T {
        DIRECT_EVAL.with(|d| d.set(true));
        let out = f();
        DIRECT_EVAL.with(|d| d.set(false));
        out
    }

    /// A free kernel like the loop's: a slow bi-exponential with an onset
    /// delay, a little fast artifact and deterministic pseudo-noise.
    fn rough_kernel(n: usize, fs: f64, tr: f64, td: f64, onset: f64, seed: u64) -> Vec<f32> {
        let mut x = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (0..n)
            .map(|i| {
                x = x
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                let noise = ((x >> 33) as f64 / (1u64 << 31) as f64 - 0.5) * 0.04;
                let u = i as f64 / fs - onset;
                let slow = if u > 0.0 {
                    (-u / td).exp() - (-u / tr).exp()
                } else {
                    0.0
                };
                let fast = if u > 0.0 {
                    0.2 * ((-u / 0.04).exp() - (-u / 0.01).exp())
                } else {
                    0.0
                };
                (slow + fast + noise) as f32
            })
            .collect()
    }

    fn same(a: &BiexpResult, b: &BiexpResult) -> bool {
        let f = |x: f64, y: f64| x.to_bits() == y.to_bits();
        f(a.tau_rise, b.tau_rise)
            && f(a.tau_decay, b.tau_decay)
            && f(a.beta, b.beta)
            && f(a.residual, b.residual)
            && f(a.tau_rise_fast, b.tau_rise_fast)
            && f(a.tau_decay_fast, b.tau_decay_fast)
            && f(a.beta_fast, b.beta_fast)
            && f(a.count_shift, b.count_shift)
            && a.fit_mode == b.fit_mode
    }

    /// The cached evaluator returns the reference's exact bits, point by point
    /// and for whole fits (plain and realigned, cold and warm, with and
    /// without refinement and skip), across frame rates, kernel lengths and
    /// onset delays.
    #[test]
    fn evaluator_is_bit_identical() {
        let shapes = [
            (0.05, 0.4, 0.0),
            (0.1, 1.2, 0.3),
            (0.3, 3.5, 1.1),
            (0.02, 0.15, 0.05),
        ];
        let mut fits = 0;
        for (fi, &fs) in [7.5, 20.0, 30.0, 50.0].iter().enumerate() {
            for (k, &(tr, td, onset)) in shapes.iter().enumerate() {
                let n = ((5.0_f64 * td * fs).ceil() as usize).max(10);
                let h = rough_kernel(n, fs, tr, td, onset, (fi * 10 + k) as u64);
                let dt = 1.0 / fs;
                for &(skip, delay) in &[(0usize, 0.0), (1, 0.0), (0, 2.5 * dt), (2, -dt)] {
                    let ev = Evaluator::new(&h, dt, skip, delay);
                    let points = [
                        (tr, td, 0.0, 0.0),
                        (tr, td, 0.25 * dt, 2.0 * dt),
                        (0.4, 0.3, 0.01, 0.05),
                        (td, tr, 0.0, 0.0),
                    ];
                    for &(a, b, c, d) in &points {
                        let x = ev.eval(a, b, c, d);
                        let y = eval_two_component(&h, a, b, c, d, dt, skip, delay);
                        assert_eq!(
                            (x.0.to_bits(), x.1.to_bits(), x.2.to_bits()),
                            (y.0.to_bits(), y.1.to_bits(), y.2.to_bits())
                        );
                    }
                }
                for refine in [false, true] {
                    for skip in [0usize, 1] {
                        let cold = fit_biexponential(&h, fs, refine, skip, None);
                        let cold_ref = direct(|| fit_biexponential(&h, fs, refine, skip, None));
                        assert!(
                            same(&cold, &cold_ref),
                            "plain fit differs: fs {fs} kernel {k}"
                        );
                        let warm = fit_biexponential(&h, fs, refine, skip, Some(&cold));
                        let warm_ref =
                            direct(|| fit_biexponential(&h, fs, refine, skip, Some(&cold_ref)));
                        assert!(
                            same(&warm, &warm_ref),
                            "warm fit differs: fs {fs} kernel {k}"
                        );
                        let re = fit_biexponential_realigned(&h, fs, refine, skip, Some(&cold));
                        let re_ref = direct(|| {
                            fit_biexponential_realigned(&h, fs, refine, skip, Some(&cold_ref))
                        });
                        assert!(
                            same(&re, &re_ref),
                            "realigned fit differs: fs {fs} kernel {k}"
                        );
                        fits += 3;
                    }
                }
            }
        }
        assert_eq!(fits, 4 * 4 * 2 * 2 * 3);
    }

    /// Timing of the realigned and plain fits, cached vs reference (not a
    /// pass/fail test):
    /// `cargo test --release bench_realigned_fit -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn bench_realigned_fit() {
        let fs = 30.0;
        let shapes = [
            (0.05, 0.4, 0.0),
            (0.1, 1.2, 0.3),
            (0.3, 2.5, 1.0),
            (0.4, 4.4, 2.0),
        ];
        for &(tr, td, onset) in &shapes {
            let n = ((5.0_f64 * td * fs).ceil() as usize).max(10);
            let h = rough_kernel(n, fs, tr, td, onset, 7);
            let peak = h
                .iter()
                .enumerate()
                .fold((0, f32::MIN), |b, (i, &v)| if v > b.1 { (i, v) } else { b })
                .0;
            let warm = fit_biexponential(&h, fs, true, 0, None);
            let time = |f: &dyn Fn() -> BiexpResult| {
                let t = std::time::Instant::now();
                let r = f();
                (r, t.elapsed().as_secs_f64())
            };
            let pk = peak as i64;
            let t = std::time::Instant::now();
            let mut best = f64::INFINITY;
            for d in -pk..=pk {
                best = best.min(slow_grid_residual(&h, fs, 1.0 / fs, 0, d as f64 / fs));
            }
            let direct_coarse = t.elapsed().as_secs_f64();
            let t = std::time::Instant::now();
            let d0 = coarse_shift(&h, fs, 1.0 / fs, 0, pk);
            println!(
                "  coarse pass: direct {direct_coarse:.4} s, closed form + re-score {:.4} s ({} shifts, best {best:.3e}, shift {d0})",
                t.elapsed().as_secs_f64(),
                2 * pk + 1
            );
            let (a, fast) = time(&|| fit_biexponential_realigned(&h, fs, true, 0, Some(&warm)));
            let (b, slow) =
                time(&|| direct(|| fit_biexponential_realigned(&h, fs, true, 0, Some(&warm))));
            let (_, plain) = time(&|| fit_biexponential(&h, fs, true, 0, Some(&warm)));
            let (_, plain_ref) =
                time(&|| direct(|| fit_biexponential(&h, fs, true, 0, Some(&warm))));
            println!(
                "n {n:4} peak {peak:3}: realigned ref {slow:.4} s cached {fast:.4} s ({:.1}x) | \
                 plain ref {plain_ref:.4} s cached {plain:.4} s ({:.1}x) | identical {}",
                slow / fast,
                plain_ref / plain,
                same(&a, &b)
            );
        }
    }

    /// Free kernels for the coarse-pass checks: rough slow shapes at several
    /// frame rates, onsets (counts early) and negative onsets (counts late,
    /// rise cut), noise seeds and skips.
    fn coarse_cases() -> Vec<(Vec<f32>, f64, usize)> {
        let shapes = [
            (0.02, 0.15, 0.0),
            (0.05, 0.4, 0.1),
            (0.1, 0.6, 0.0),
            (0.1, 1.2, 0.3),
            (0.2, 1.8, -0.1),
            (0.3, 3.5, 1.1),
            (0.4, 4.4, 2.0),
            (0.08, 0.5, -0.05),
        ];
        let mut out = Vec::new();
        for (fi, &fs) in [7.5, 15.0, 20.0, 30.0, 50.0].iter().enumerate() {
            for (k, &(tr, td, onset)) in shapes.iter().enumerate() {
                for seed in 0..3u64 {
                    let n = ((5.0_f64 * td * fs).ceil() as usize).max(10);
                    let h =
                        rough_kernel(n, fs, tr, td, onset, 100 * fi as u64 + 10 * k as u64 + seed);
                    out.push((h, fs, (seed as usize) % 3));
                }
            }
        }
        out
    }

    /// The coarse bounds contain the direct loop's score at every shift, on the
    /// regular cases and on long, late, noisy and oscillating kernels; and the
    /// coarse pass picks the direct loop's shift.
    #[test]
    fn coarse_bounds_contain_the_direct_scores() {
        let mut cases = coarse_cases();
        for seed in 0..120u64 {
            let fs = [20.0, 30.0, 50.0][(seed % 3) as usize];
            let td: f64 = [0.3, 1.0, 2.5, 4.4, 5.0][((seed / 3) % 5) as usize];
            let tr: f64 = [0.02_f64, 0.1, 0.3, 0.5][((seed / 15) % 4) as usize].min(td * 0.9);
            let onset = [0.0, 0.5, 1.5, 3.0][((seed / 60) % 2 * 2 + seed % 2) as usize];
            let n = ((5.0 * td * fs).ceil() as usize).max(10);
            let mut h = rough_kernel(n, fs, tr, td, onset, seed);
            if seed % 2 == 0 {
                for (i, v) in h.iter_mut().enumerate() {
                    *v += 0.3 * (i as f32 * 0.37).sin();
                }
            }
            cases.push((h, fs, 0));
        }
        let (mut rescored, mut shifts) = (0usize, 0usize);
        for (idx, (h, fs, skip)) in cases.iter().enumerate() {
            let dt = 1.0 / fs;
            let peak = h
                .iter()
                .enumerate()
                .fold((0, f32::MIN), |b, (i, &v)| if v > b.1 { (i, v) } else { b })
                .0 as i64;
            if peak == 0 {
                continue;
            }
            let (lo, up) = coarse_bounds(h, *fs, dt, *skip, peak).unwrap();
            let ceiling = up.iter().cloned().fold(f64::INFINITY, f64::min);
            let mut best = (f64::INFINITY, 0i64);
            for d in -peak..=peak {
                let i = (d + peak) as usize;
                let exact = slow_grid_residual(h, *fs, dt, *skip, d as f64 * dt);
                assert!(
                    lo[i] <= exact && exact <= up[i],
                    "case {idx} shift {d}: {exact:e} outside [{:e}, {:e}]",
                    lo[i],
                    up[i]
                );
                if exact < best.0 {
                    best = (exact, d);
                }
                rescored += (lo[i] <= ceiling) as usize;
                shifts += 1;
            }
            assert_eq!(coarse_shift(h, *fs, dt, *skip, peak), best.1, "case {idx}");
        }
        println!("coarse pass re-scored {rescored} of {shifts} shifts");
    }

    /// The whole realigned fit, and the plain fit's cold grid, are
    /// bit-identical to the point-by-point reference on every case.
    #[test]
    fn realigned_fit_matches_reference_on_many_kernels() {
        let mut n_cases = 0;
        for (idx, (h, fs, skip)) in coarse_cases().into_iter().enumerate() {
            let refine = idx % 4 == 0;
            let warm = fit_biexponential(&h, fs, false, skip, None);
            let fast = fit_biexponential_realigned(&h, fs, refine, skip, Some(&warm));
            let reference =
                direct(|| fit_biexponential_realigned(&h, fs, refine, skip, Some(&warm)));
            assert!(same(&fast, &reference), "case {idx} (fs {fs}) differs");
            let plain = fit_biexponential(&h, fs, refine, skip, None);
            let plain_ref = direct(|| fit_biexponential(&h, fs, refine, skip, None));
            assert!(
                same(&plain, &plain_ref),
                "plain case {idx} (fs {fs}) differs"
            );
            n_cases += 1;
        }
        assert_eq!(n_cases, 5 * 8 * 3);
    }

    /// The search must resolve finely enough to leave a cold-grid node when the
    /// true optimum is close to one. A fixed 10 golden iterations on [v/2, 2v]
    /// only resolves ~1.2% of v; grid nodes are 27.4% apart, so an optimum a
    /// fraction of a percent from a node was unreachable and the node was
    /// reported verbatim.
    #[test]
    fn golden_bracket_resolves_an_optimum_close_to_its_start() {
        let target = 1.4919_f64; // 0.25% off the 1.488176 grid node
        let cost = |x: f64| (x - target).powi(2);
        let node = 1.4881757208156596_f64;
        let got = golden_bracket(node, node * 0.5, node * 2.0, cost);
        let err = (got - target).abs() / target;
        assert!(
            err < 1e-4,
            "golden_bracket resolved only to {:.3}% (returned {got}, target {target}) \
             — too coarse to leave a grid node",
            100.0 * err
        );
        assert!(
            (got - node).abs() > 1e-9,
            "golden_bracket returned the grid node unchanged"
        );
    }

    /// `golden_bracket` must never hand back a point worse than the one it
    /// started from. Golden section assumes one minimum on the interval; the
    /// two-component objective breaks that assumption via its active-set
    /// switches, and an unguarded search then returns the narrowed interval's
    /// midpoint — which can sit in a completely different basin.
    #[test]
    fn golden_bracket_never_returns_worse_than_its_start() {
        // Non-unimodal on purpose: a narrow deep well at x = 1, and a wide
        // shallow basin around x = 2.5 that the narrowing will walk into.
        let cost = |x: f64| {
            if (x - 1.0).abs() < 0.05 {
                0.001
            } else {
                1.0 + (x - 2.5).abs()
            }
        };
        let start = 1.0;
        let got = golden_bracket(start, 0.5, 4.0, cost);
        assert!(
            cost(got) <= cost(start),
            "golden_bracket moved uphill: returned x={got} (cost {}) from start \
             x={start} (cost {})",
            cost(got),
            cost(start)
        );
    }

    /// The result must stay inside the caller's bracket, which is what enforces
    /// the ordering constraints (tau_r < tau_d, the fast-component caps).
    #[test]
    fn golden_bracket_result_respects_the_interval() {
        let cost = |x: f64| (x - 100.0).abs(); // minimum far outside the bracket
        let got = golden_bracket(0.2, 1.0, 2.0, cost);
        assert!(
            (1.0..=2.0).contains(&got),
            "golden_bracket returned {got}, outside [1.0, 2.0]"
        );
    }

    /// Refinement must not drift uphill on a two-component kernel. This is the
    /// condition that produced grid-quantised tau_decay: golden_section_refine
    /// ended worse than the cold-grid point it was handed, so
    /// `refine_candidate` threw the refinement away and reported the raw node.
    #[test]
    fn golden_section_refine_does_not_end_worse_than_the_grid_point() {
        let fs = 20.0;
        let dt = 1.0 / fs;
        // Shaped like the real 20 Hz kernels: peak at sample 1, ~1.5 s decay,
        // and a fast component large enough to park the fit near the bs >= bf
        // gate, which is where the objective kinks.
        let h = make_two_component(0.05, 1.5, 1.0, 0.0125, 0.0873, 0.95, fs, 156);
        let (_, cold) = cold_grid_search(&h, fs, dt, 0, 0.0);
        assert!(
            cold.residual < f64::INFINITY,
            "no two-component candidate found"
        );

        let start = eval_two_component(
            &h,
            cold.tau_rise,
            cold.tau_decay,
            cold.tau_rise_fast,
            cold.tau_decay_fast,
            dt,
            0,
            0.0,
        )
        .2;
        let (tr, td, trf, tdf) = golden_section_refine(&h, &cold, dt, 40, 0, 0.0);
        let end = eval_two_component(&h, tr, td, trf, tdf, dt, 0, 0.0).2;

        assert!(
            end <= start * (1.0 + 1e-12),
            "refinement drifted uphill: residual {start:.6e} -> {end:.6e} \
             ({:.2}x worse) — refine_candidate will discard this and report the \
             raw grid node",
            end / start
        );
    }

    #[test]
    fn fit_mode_empty_on_empty_input() {
        let r = fit_biexponential(&[], 30.0, false, 0, None);
        assert_eq!(r.fit_mode, FitMode::Empty);
    }

    #[test]
    fn fit_mode_degenerate_on_flat_kernel() {
        // A flat (no-transient) kernel has no positive slow amplitude.
        let flat = vec![0.0_f32; 100];
        let r = fit_biexponential(&flat, 30.0, true, 0, None);
        assert_eq!(r.fit_mode, FitMode::Degenerate);
    }

    #[test]
    fn fit_mode_real_kernel_is_not_degenerate() {
        let kernel = make_biexp(0.02, 0.4, 1.0, 30.0, 200);
        let r = fit_biexponential(&kernel, 30.0, true, 0, None);
        assert!(
            matches!(r.fit_mode, FitMode::SlowOnly | FitMode::TwoComponent),
            "clean biexp kernel should fit to a usable mode, got {:?}",
            r.fit_mode
        );
        assert!(r.beta > 0.0);
    }

    /// Generate a bi-exponential kernel with known parameters.
    fn make_biexp(tau_r: f64, tau_d: f64, beta: f64, fs: f64, n: usize) -> Vec<f32> {
        let dt = 1.0 / fs;
        (0..n)
            .map(|i| {
                let t = i as f64 * dt;
                (beta * ((-t / tau_d).exp() - (-t / tau_r).exp())) as f32
            })
            .collect()
    }

    /// Generate a two-component kernel with known parameters.
    /// Fast component has independent time constants (tau_r_fast, tau_d_fast).
    fn make_two_component(
        tau_r: f64,
        tau_d: f64,
        beta_s: f64,
        tau_r_fast: f64,
        tau_d_fast: f64,
        beta_f: f64,
        fs: f64,
        n: usize,
    ) -> Vec<f32> {
        let dt = 1.0 / fs;
        (0..n)
            .map(|i| {
                let t = i as f64 * dt;
                let slow = beta_s * ((-t / tau_d).exp() - (-t / tau_r).exp());
                let fast = beta_f * ((-t / tau_d_fast).exp() - (-t / tau_r_fast).exp());
                (slow + fast) as f32
            })
            .collect()
    }

    #[test]
    fn recovers_known_taus() {
        let tau_r_true = 0.08;
        let tau_d_true = 0.5;
        let fs = 30.0;
        let n = 60; // 2 seconds
        let h = make_biexp(tau_r_true, tau_d_true, 2.0, fs, n);

        let result = fit_biexponential(&h, fs, true, 0, None);

        let tr_err = (result.tau_rise - tau_r_true).abs() / tau_r_true;
        let td_err = (result.tau_decay - tau_d_true).abs() / tau_d_true;

        // 2%, not 15%: cold-grid nodes are 27.4% apart, so the nearest node is
        // always within 12.88% of any true value — a 15% bound passes even if
        // refinement is deleted outright. Measured error on this fixture is
        // 0.5% pre-fix and 0.0% post-fix, so 2% leaves ample headroom while
        // still failing loudly if refinement ever dies again.
        assert!(
            tr_err < 0.02,
            "Tau rise error {:.1}% (got {:.4}, expected {:.4})",
            tr_err * 100.0,
            result.tau_rise,
            tau_r_true
        );
        assert!(
            td_err < 0.02,
            "Tau decay error {:.1}% (got {:.4}, expected {:.4})",
            td_err * 100.0,
            result.tau_decay,
            tau_d_true
        );
    }

    #[test]
    fn clean_biexp_has_near_zero_beta_fast() {
        let h = make_biexp(0.08, 0.5, 2.0, 30.0, 60);
        let result = fit_biexponential(&h, 30.0, true, 0, None);

        // For a clean biexponential input, beta_fast should be negligible
        assert!(
            result.beta_fast < 0.1 * result.beta,
            "beta_fast ({:.4}) should be much smaller than beta ({:.4}) for clean biexp input",
            result.beta_fast,
            result.beta
        );
    }

    #[test]
    fn tau_d_greater_than_tau_r() {
        let h = make_biexp(0.05, 0.8, 1.5, 30.0, 60);
        let result = fit_biexponential(&h, 30.0, true, 0, None);

        assert!(
            result.tau_decay > result.tau_rise,
            "tau_d ({}) should be > tau_r ({})",
            result.tau_decay,
            result.tau_rise
        );
    }

    #[test]
    fn refinement_improves_fit() {
        let h = make_biexp(0.04, 0.6, 2.0, 30.0, 60);

        let coarse = fit_biexponential(&h, 30.0, false, 0, None);
        let refined = fit_biexponential(&h, 30.0, true, 0, None);

        assert!(
            refined.residual <= coarse.residual + 1e-10,
            "Refinement should not worsen fit: refined {} vs coarse {}",
            refined.residual,
            coarse.residual
        );
    }

    #[test]
    fn empty_kernel() {
        let result = fit_biexponential(&[], 30.0, true, 0, None);
        assert_eq!(result.residual, f64::INFINITY);
    }

    #[test]
    fn positive_beta() {
        let h = make_biexp(0.02, 0.4, 3.0, 30.0, 40);
        let result = fit_biexponential(&h, 30.0, false, 0, None);

        assert!(
            result.beta > 0.0,
            "Beta should be positive for standard calcium kernel, got {}",
            result.beta
        );
    }

    #[test]
    fn various_parameter_ranges() {
        // Test with fast dynamics
        let h_fast = make_biexp(0.01, 0.1, 1.0, 100.0, 50);
        let r = fit_biexponential(&h_fast, 100.0, true, 0, None);
        assert!(r.tau_decay > r.tau_rise);
        assert!(r.residual < 1.0); // should fit well

        // Test with slow dynamics
        let h_slow = make_biexp(0.1, 2.0, 1.0, 10.0, 50);
        let r = fit_biexponential(&h_slow, 10.0, true, 0, None);
        assert!(r.tau_decay > r.tau_rise);
    }

    #[test]
    fn skip_ignores_early_samples() {
        let tau_r_true = 0.08;
        let tau_d_true = 0.5;
        let fs = 30.0;
        let n = 60;
        let mut h = make_biexp(tau_r_true, tau_d_true, 2.0, fs, n);

        // Corrupt first 3 samples with high-frequency noise
        h[0] = 10.0;
        h[1] = -5.0;
        h[2] = 8.0;

        // Without skip: noise biases the fit
        let no_skip = fit_biexponential(&h, fs, true, 0, None);

        // With skip=3: noise is excluded from fitting, tau estimates improve
        let with_skip = fit_biexponential(&h, fs, true, 3, None);

        let err_no_skip = (no_skip.tau_rise - tau_r_true).abs();
        let err_with_skip = (with_skip.tau_rise - tau_r_true).abs();

        assert!(
            err_with_skip < err_no_skip,
            "skip=3 should improve tau_rise fit: err_skip={:.4} vs err_noskip={:.4}",
            err_with_skip,
            err_no_skip
        );

        // The residual should be evaluated over the FULL kernel (including
        // corrupted bins), so it reflects the total mismatch. With corrupted
        // early bins, the full-kernel residual should be larger than the
        // residual from a clean kernel.
        let clean = make_biexp(tau_r_true, tau_d_true, 2.0, fs, n);
        let clean_result = fit_biexponential(&clean, fs, true, 3, None);
        assert!(
            with_skip.residual > clean_result.residual,
            "Corrupted kernel should have higher full-kernel residual: {:.6} vs {:.6}",
            with_skip.residual,
            clean_result.residual
        );
    }

    #[test]
    fn recovers_taus_with_fast_component() {
        // A typical calcium kernel with a small noise artifact: slow rise time
        // well above the fast template range, moderate artifact amplitude.
        // This mimics the real iterative deconvolution scenario where the artifact
        // is a minor correction, not a dominant signal.
        let tau_r_true = 0.08;
        let tau_d_true = 1.5; // large tau_d — the motivating case for independent fast params
        let fs = 100.0;
        let n = 500;
        let dt = 1.0 / fs;
        let tau_r_fast_true = dt;
        let tau_d_fast_true = 5.0 * dt;
        let h = make_two_component(
            tau_r_true,
            tau_d_true,
            2.0,
            tau_r_fast_true,
            tau_d_fast_true,
            0.8, // moderate artifact (40% of slow amplitude)
            fs,
            n,
        );

        let result = fit_biexponential(&h, fs, true, 0, None);

        // Slow tau_decay should be well-recovered (the primary benefit of this refactor)
        let td_err = (result.tau_decay - tau_d_true).abs() / tau_d_true;
        assert!(
            td_err < 0.30,
            "Tau decay error {:.1}% (got {:.4}, expected {:.4})",
            td_err * 100.0,
            result.tau_decay,
            tau_d_true
        );

        // tau_rise should be in the right ballpark
        assert!(
            result.tau_rise > 0.02 && result.tau_rise < 0.3,
            "tau_rise ({:.4}) should be in reasonable range for true={:.4}",
            result.tau_rise,
            tau_r_true
        );
    }

    #[test]
    fn fast_absorbs_noise_artifact() {
        // Simulate the actual deconvolution artifact: a fast biexponential
        // (compressed copy of the kernel from false-positive spikes) added
        // to the true slow kernel. The two-component fit should separate them.
        let tau_r_true = 0.08;
        let tau_d_true = 0.5;
        let fs = 100.0;
        let dt = 1.0 / fs;
        let n = 200;

        // Fast artifact: narrow biexponential at bins 1-3
        let tau_r_artifact = dt;
        let tau_d_artifact = 5.0 * dt;
        let h = make_two_component(
            tau_r_true,
            tau_d_true,
            2.0,
            tau_r_artifact,
            tau_d_artifact,
            1.5,
            fs,
            n,
        );

        let result = fit_biexponential(&h, fs, true, 0, None);

        // With two-component model, tau_rise should stay near true value
        let tr_err = (result.tau_rise - tau_r_true).abs() / tau_r_true;
        assert!(
            tr_err < 0.5,
            "tau_rise should stay near true value with artifact: got {:.4} (err {:.1}%), expected {:.4}",
            result.tau_rise,
            tr_err * 100.0,
            tau_r_true
        );

        // The fast component should have picked up the artifact
        assert!(
            result.beta_fast > 0.0,
            "beta_fast should be positive to absorb the artifact"
        );
    }

    #[test]
    fn fast_tau_in_valid_range() {
        // For various inputs, verify fast component time constants are in expected ranges
        let test_cases = [(0.08, 0.5, 30.0), (0.05, 0.3, 100.0), (0.1, 2.0, 10.0)];

        for (tau_r, tau_d, fs) in test_cases {
            let h = make_biexp(tau_r, tau_d, 2.0, fs, 60);
            let result = fit_biexponential(&h, fs, true, 0, None);
            let dt = 1.0 / fs;

            if result.tau_rise_fast > 0.0 {
                assert!(
                    result.tau_decay_fast > result.tau_rise_fast,
                    "tau_d_fast ({}) should be > tau_r_fast ({}) for (tau_r={}, tau_d={}, fs={})",
                    result.tau_decay_fast,
                    result.tau_rise_fast,
                    tau_r,
                    tau_d,
                    fs
                );
                let tdf_cap = (TDF_HI_FACTOR * dt).min(tau_d * TDF_REL_CAP);
                assert!(
                    result.tau_decay_fast <= tdf_cap * 1.05,
                    "tau_d_fast ({:.6}) should be ≤ cap ({:.6}) for (tau_r={}, tau_d={}, fs={})",
                    result.tau_decay_fast,
                    tdf_cap,
                    tau_r,
                    tau_d,
                    fs
                );
            }
        }
    }

    #[test]
    fn nnls_active_sets() {
        let fs = 100.0;
        let dt = 1.0 / fs;
        let n = 100;
        let tau_r_fast = 2.0 * dt;
        let tau_d_fast = 8.0 * dt;

        // Case 1: Pure slow component — should yield beta_s > 0, beta_f ≈ 0
        let h_slow = make_biexp(0.05, 0.5, 2.0, fs, n);
        let (bs, bf, _) =
            eval_two_component(&h_slow, 0.05, 0.5, tau_r_fast, tau_d_fast, dt, 0, 0.0);
        assert!(bs > 0.0, "beta_s should be positive for slow-only input");
        assert!(
            bf < 0.1 * bs,
            "beta_f ({:.4}) should be near zero for slow-only input (beta_s={:.4})",
            bf,
            bs
        );

        // Case 2: Pure fast component — the NNLS does NOT try
        // beta_f-only, so it falls back to beta_s-only (imperfect fit) or zero.
        // This is by design: the fast component is a correction, not a standalone signal.
        let h_fast: Vec<f32> = (0..n)
            .map(|i| {
                let t = i as f64 * dt;
                (3.0 * ((-t / tau_d_fast).exp() - (-t / tau_r_fast).exp())) as f32
            })
            .collect();
        let (bs, _bf, _) =
            eval_two_component(&h_fast, 0.05, 0.5, tau_r_fast, tau_d_fast, dt, 0, 0.0);
        // With no fast-only active set, the slow template absorbs what it can
        assert!(bs >= 0.0, "beta_s should be non-negative for any input");

        // Case 3: Both components present
        let h_both = make_two_component(0.05, 0.5, 2.0, tau_r_fast, tau_d_fast, 1.5, fs, n);
        let (bs, bf, _) =
            eval_two_component(&h_both, 0.05, 0.5, tau_r_fast, tau_d_fast, dt, 0, 0.0);
        assert!(bs > 0.0, "beta_s should be positive for mixed input");
        assert!(bf > 0.0, "beta_f should be positive for mixed input");

        // Case 4: Zero signal — both should be zero
        let h_zero = vec![0.0_f32; n];
        let (bs, bf, res) =
            eval_two_component(&h_zero, 0.05, 0.5, tau_r_fast, tau_d_fast, dt, 0, 0.0);
        assert_eq!(bs, 0.0, "beta_s should be zero for zero input");
        assert_eq!(bf, 0.0, "beta_f should be zero for zero input");
        assert!(res < 1e-20, "residual should be ~0 for zero input");
    }

    #[test]
    fn warm_start_comparable_to_cold() {
        let tau_r_true = 0.08;
        let tau_d_true = 0.5;
        let fs = 30.0;
        let n = 60;
        let h = make_biexp(tau_r_true, tau_d_true, 2.0, fs, n);

        let cold = fit_biexponential(&h, fs, true, 0, None);
        let warm = fit_biexponential(&h, fs, true, 0, Some(&cold));

        // Warm-started result should have residual within 5% of cold-start
        let ratio = warm.residual / (cold.residual + 1e-30);
        assert!(
            ratio < 1.05,
            "Warm-start residual ({:.6}) should be within 5% of cold-start ({:.6}), ratio={:.3}",
            warm.residual,
            cold.residual,
            ratio
        );
    }

    #[test]
    fn fast_confined_with_large_tau_d() {
        // Kernel with tau_d=1.5s at 30Hz — the motivating case for this refactor.
        // Verify tau_d_fast stays confined (≤ 15×dt) and doesn't absorb real signal.
        let tau_r_true = 0.05; // 50ms
        let tau_d_true = 1.5; // 1500ms
        let fs = 30.0;
        let dt = 1.0 / fs;
        let n = (5.0_f64 * tau_d_true * fs).ceil() as usize;
        let h = make_biexp(tau_r_true, tau_d_true, 2.0, fs, n);

        let result = fit_biexponential(&h, fs, true, 0, None);

        // Slow component should recover the true kernel shape
        let tr_err = (result.tau_rise - tau_r_true).abs() / tau_r_true;
        assert!(
            tr_err < 0.5,
            "tau_rise should be near true value: got {:.4} (err {:.1}%), expected {:.4}",
            result.tau_rise,
            tr_err * 100.0,
            tau_r_true
        );

        // If there's a fast component, it should be confined
        if result.tau_decay_fast > 0.0 {
            let tdf_cap = (TDF_HI_FACTOR * dt).min(tau_d_true * TDF_REL_CAP);
            assert!(
                result.tau_decay_fast <= tdf_cap * 1.05,
                "tau_d_fast ({:.6}s = {:.1} bins) should be ≤ cap ({:.6}s) for large tau_d",
                result.tau_decay_fast,
                result.tau_decay_fast / dt,
                tdf_cap
            );
        }
    }

    #[test]
    fn sequential_ceiling_limits_fast_on_clean_kernel() {
        // On a clean single-biexponential kernel (no artifact), the sequential
        // ceiling should prevent the fast component from claiming significant
        // amplitude.  The slow-only fit already explains the kernel well, so
        // its residual is small and bf_seq is near zero.
        let tau_r_true = 0.05;
        let tau_d_true = 0.5;
        let fs = 100.0;
        let n = 200;

        let h = make_biexp(tau_r_true, tau_d_true, 2.0, fs, n);
        let result = fit_biexponential(&h, fs, true, 0, None);

        assert!(
            result.beta_fast < 0.15 * result.beta,
            "Sequential ceiling should keep beta_fast ({:.4}) small relative to beta ({:.4}) \
             on a clean kernel with no artifact",
            result.beta_fast,
            result.beta
        );
    }

    /// The reported symptom, asserted directly: a `tau_decay` whose true value
    /// sits between two cold-grid nodes must be recovered *between* them.
    ///
    /// This is the detector the suite was missing. `recovers_known_taus` cannot
    /// catch quantisation — grid nodes are 27.4% apart, so the nearest node is
    /// always within 12.9% of any true value and its 15% tolerance passes even
    /// with refinement deleted outright. Its fixture is also too easy to provoke
    /// the failure at all.
    ///
    /// 1.68 s is the worst case on purpose: it is the log-space midpoint of
    /// nodes 14 (1.4882) and 15 (1.8963), so a fitter that can only return grid
    /// nodes is 12.88% wrong here by construction. Measured on the pre-fix
    /// solver this returned exactly 1.89635; with a working refinement it
    /// returns ~1.703.
    #[test]
    fn tau_decay_is_recovered_between_grid_nodes() {
        let fs = 20.0;
        let n = 156;
        let tau_d_true = 1.68;

        // The cold grid's tau_d nodes: 20 log-spaced points over [0.05, TAU_D_HI].
        let node_at =
            |i: usize| (0.05_f64.ln() + (TAU_D_HI.ln() - 0.05_f64.ln()) * i as f64 / 19.0).exp();

        // Shaped like the real 20 Hz kernels this failure was reported on.
        let h = make_two_component(0.05, tau_d_true, 1.0, 0.0125, 0.0873, 0.95, fs, n);
        let got = fit_biexponential(&h, fs, true, 0, None).tau_decay;

        let node_dist = (0..20)
            .map(|i| (got - node_at(i)).abs() / got)
            .fold(f64::INFINITY, f64::min);
        assert!(
            node_dist > 1e-3,
            "tau_decay {got:.6} is pinned to cold-grid node {:.6} — refinement is \
             being discarded and a preset is being reported as a measurement",
            (0..20)
                .map(node_at)
                .min_by(|a, b| (a - got).abs().partial_cmp(&(b - got).abs()).unwrap())
                .unwrap()
        );

        let err = (got - tau_d_true).abs() / tau_d_true;
        assert!(
            err < 0.05,
            "tau_decay error {:.2}% (got {got:.6}, expected {tau_d_true:.6}) — \
             grid quantisation alone accounts for 12.88% here",
            100.0 * err
        );
    }

    /// Golden section's defining property is that one of the two interior
    /// points is correctly placed for the *next*, narrower bracket. The loop
    /// used to re-evaluate both every iteration, doubling the O(n) model
    /// evaluations for no extra information.
    ///
    /// The budget below is the reusing loop's actual cost on a [v/2, 2v]
    /// bracket resolved to `REL_TOL`: one evaluation of `start`, two to open
    /// the bracket, one per shrink, and one final midpoint probe. The
    /// re-evaluating version needed roughly twice that.
    #[test]
    fn golden_bracket_reuses_its_interior_points() {
        let calls = std::cell::Cell::new(0_usize);
        let target = 1.234;
        let got = golden_bracket(1.0, 0.5, 2.0, |x| {
            calls.set(calls.get() + 1);
            (x - target).powi(2)
        });

        assert!(
            (got - target).abs() / target < 1e-4,
            "golden_bracket resolved to {got}, not {target} — the reuse rewrite \
             must not cost accuracy"
        );
        assert!(
            calls.get() <= 30,
            "golden_bracket spent {} evaluations on one bracket; the interior \
             point that survives each shrink is no longer being reused",
            calls.get()
        );
    }

    /// Coordinate descent that leaves every coordinate bit-identical over a
    /// full sweep has reached a fixed point, and every later sweep is a
    /// deterministic repeat of it. Stopping there must be observationally
    /// identical to running the whole budget out — same answer *and* same
    /// number of model evaluations — otherwise the exit is either changing
    /// reported time constants or not firing at all.
    ///
    /// This fixture reaches its fixed point inside the 40-step budget. Many do
    /// not (see the `max_steps` note in [`refine_candidate`]'s callers), which
    /// is why the exit is a pure saving rather than a replacement for the
    /// budget.
    #[test]
    fn refinement_stops_once_the_coordinates_stop_moving() {
        let fs = 20.0;
        let dt = 1.0 / fs;
        let h = make_two_component(0.05, 2.3, 1.0, 1e-9, 1e-9, 0.0, fs, 160);
        let (_, cold) = cold_grid_search(&h, fs, dt, 0, 0.0);
        assert!(cold.residual < f64::INFINITY, "no candidate found");

        let (short, short_evals) =
            counting_evals(|| golden_section_refine(&h, &cold, dt, 40, 0, 0.0));
        let (long, long_evals) =
            counting_evals(|| golden_section_refine(&h, &cold, dt, 4000, 0, 0.0));

        assert_eq!(
            short, long,
            "a 100x larger step budget changed the answer — the sweep was still \
             moving when it exited, so the exit is not a no-op"
        );
        assert_eq!(
            short_evals, long_evals,
            "the larger budget cost more evaluations ({long_evals} vs \
             {short_evals}) — the fixed-point exit did not fire"
        );
    }

    /// Guards the refinement's share of a whole fit. Refinement was ~4000 of
    /// the ~10300 evaluations here before interior-point reuse and the
    /// fixed-point exit; it is ~1300 after. The budget is loose enough not to
    /// fail on last-ulp bracket differences and tight enough that reverting
    /// either change trips it.
    #[test]
    fn refinement_stays_within_its_evaluation_budget() {
        let h = make_two_component(0.05, 1.68, 1.0, 0.0125, 0.0873, 0.95, 20.0, 156);
        let (_, with_refine) = counting_evals(|| fit_biexponential(&h, 20.0, true, 0, None));
        let (_, grid_only) = counting_evals(|| fit_biexponential(&h, 20.0, false, 0, None));
        let refine_evals = with_refine - grid_only;

        assert!(
            refine_evals < 2000,
            "refinement spent {refine_evals} model evaluations (grid alone \
             spends {grid_only}); before interior-point reuse and the \
             fixed-point sweep exit it spent ~4084"
        );
    }
    /// A free kernel of `n` frames that starts `late` frames late (its counts
    /// were placed early); negative = its counts were placed late.
    fn late_kernel(fs: f64, tr: f64, td: f64, late: f64, n: usize) -> Vec<f32> {
        (0..n)
            .map(|i| {
                let u = (i as f64 - late) / fs;
                if u > 0.0 {
                    ((-u / td).exp() - (-u / tr).exp()) as f32
                } else {
                    0.0
                }
            })
            .collect()
    }

    /// Counts placed early (3 frames), on time, a fraction of a frame early and
    /// late (kernel cut at lag 0): realigned, the true time constants and the
    /// shift to within a fraction of a frame (it is discarded; the shape is
    /// what counts); fitted as is, the early case is forced to a slow rise.
    #[test]
    fn realign_recovers_the_time_constants_and_the_shift() {
        let (fs, tr, td) = (30.0, 0.10, 0.60);
        for late in [3.0, 0.0, 0.4, -1.5] {
            let h = late_kernel(fs, tr, td, late, 120);
            let r = fit_biexponential_realigned(&h, fs, true, 0, None);
            assert!(
                (r.count_shift - late).abs() < 0.6,
                "late {late}: shift {}",
                r.count_shift
            );
            assert!(
                (r.tau_rise / tr - 1.0).abs() < 0.1,
                "late {late}: rise {}",
                r.tau_rise
            );
            assert!(
                (r.tau_decay / td - 1.0).abs() < 0.1,
                "late {late}: decay {}",
                r.tau_decay
            );
        }
        let forced = fit_biexponential(&late_kernel(fs, tr, td, 3.0, 120), fs, true, 0, None);
        assert!(forced.tau_rise > 1.5 * tr, "rise {}", forced.tau_rise);
        assert_eq!(forced.count_shift, 0.0);
    }

    /// A slow indicator placed on time: realigning leaves its rise alone.
    #[test]
    fn realign_leaves_a_slow_rise_alone() {
        let fs = 30.0;
        for (tr, td) in [(0.2, 1.8), (0.4, 2.5)] {
            let h = late_kernel(fs, tr, td, 0.0, 300);
            let r = fit_biexponential_realigned(&h, fs, true, 0, None);
            assert!(
                r.count_shift.abs() < 0.25,
                "{tr}/{td}: shift {}",
                r.count_shift
            );
            assert!(
                (r.tau_rise / tr - 1.0).abs() < 0.05,
                "{tr}/{td}: rise {}",
                r.tau_rise
            );
            assert!(
                (r.tau_decay / td - 1.0).abs() < 0.05,
                "{tr}/{td}: decay {}",
                r.tau_decay
            );
        }
    }
}

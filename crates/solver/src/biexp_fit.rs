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
    let mut coarse = (f64::INFINITY, 0i64);
    for d in -p..=p {
        let res = slow_grid_residual(h_free, fs, dt, sk, d as f64 * dt);
        if res < coarse.0 {
            coarse = (res, d);
        }
    }
    // Full fits at the best whole frame and its neighbours, then once more at
    // the vertex of the parabola through those three residuals: the shift is
    // continuous, with no step chosen by hand.
    let fit = |shift: f64| {
        let mut r = fit_at_delay(h_free, fs, refine, skip, warm_start, shift * dt);
        r.count_shift = shift;
        r
    };
    let d0 = coarse.1;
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
    let (lr_lo, lr_hi) = ((1.0 / fs).max(0.005_f64).ln(), TAU_R_HI.ln());
    let (ld_lo, ld_hi) = (0.05_f64.ln(), TAU_D_HI.ln());
    let mut best = f64::INFINITY;
    for a in 0..20 {
        let tau_r = (lr_lo + (lr_hi - lr_lo) * a as f64 / 19.0).exp();
        for b in 0..20 {
            let tau_d = (ld_lo + (ld_hi - ld_lo) * b as f64 / 19.0).exp();
            if tau_d > tau_r {
                best =
                    best.min(eval_two_component(h_free, tau_r, tau_d, 0.0, 0.0, dt, skip, delay).2);
            }
        }
    }
    best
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
        // Re-evaluate on the CURRENT h_free (warm residual was from previous h_free)
        let (bs, bf, res) = eval_two_component(
            h_free,
            warm_candidate.tau_rise,
            warm_candidate.tau_decay,
            warm_candidate.tau_rise_fast,
            warm_candidate.tau_decay_fast,
            dt,
            skip,
            delay,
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
    let (refined_tr, refined_td, refined_trf, refined_tdf) =
        golden_section_refine(h_free, candidate, dt, max_steps, skip, delay);
    let (beta_s, beta_f, residual) = eval_two_component(
        h_free,
        refined_tr,
        refined_td,
        refined_trf,
        refined_tdf,
        dt,
        skip,
        delay,
    );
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
fn cold_grid_search(
    h_free: &[f32],
    fs: f64,
    dt: f64,
    skip: usize,
    delay: f64,
) -> (BiexpResult, BiexpResult) {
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
            let (beta_s, _, residual) =
                eval_two_component(h_free, tau_r, tau_d, 0.0, 0.0, dt, skip, delay);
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

                    let (beta_s, beta_f, residual) = eval_two_component(
                        h_free, tau_r, tau_d, tau_r_fast, tau_d_fast, dt, skip, delay,
                    );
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

/// Run `f` and return how many times it evaluated the two-component model.
#[cfg(test)]
fn counting_evals<T>(f: impl FnOnce() -> T) -> (T, usize) {
    EVAL_COUNT.with(|c| c.set(0));
    let out = f();
    (out, EVAL_COUNT.with(|c| c.get()))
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
                        eval_two_component(
                            h_free, x, tau_d, tau_r_fast, tau_d_fast, dt, skip, delay,
                        )
                        .2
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
                        eval_two_component(
                            h_free, tau_r, x, tau_r_fast, tau_d_fast, dt, skip, delay,
                        )
                        .2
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
                        eval_two_component(h_free, tau_r, tau_d, x, tau_d_fast, dt, skip, delay).2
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
                        eval_two_component(h_free, tau_r, tau_d, tau_r_fast, x, dt, skip, delay).2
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

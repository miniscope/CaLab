//! Input validation shared by the WASM (`jsbindings`) and Python (`pybindings`)
//! FFI layers.
//!
//! Every check that guards a public entry point lives here, so the two
//! bindings reject exactly the same inputs with the same messages. The core
//! algorithms assume their inputs passed these checks; violating them used to
//! panic (a WASM trap that leaves the worker's module unusable) or silently
//! produce garbage.

use std::fmt;

use crate::biexp_fit::{BiexpResult, FitMode};

/// Upper bound on the number of kernel samples, `ceil(-ln(1e-6) · τ_decay · fs)`.
///
/// 2^20 samples is ~4 MiB of f32 kernel plus FFT buffers several times that,
/// and already corresponds to τ_decay ≈ 76 s at 1 kHz (or ≈ 2500 s at 30 Hz) —
/// orders of magnitude beyond any calcium indicator. Anything larger is a units
/// mistake (ms passed as s, Hz as kHz), and allocating it would abort the
/// process / trap the WASM module rather than fail cleanly.
pub const MAX_KERNEL_LEN: usize = 1 << 20;

/// Upper bound on the trace length of the InDeCa pipeline, and on the
/// simulator's high-resolution length.
///
/// 2^26 samples (~67 M) keeps the solver's ~10 working buffers under ~3 GiB,
/// i.e. inside wasm32's 4 GiB address space.
pub const MAX_SERIES_LEN: usize = 1 << 26;

/// `-ln(1e-6)`: the kernel is truncated where the decay envelope drops below 1e-6.
const KERNEL_TAIL_FACTOR: f64 = 13.815_510_557_964_274;

/// Error returned by the validated (FFI-facing) solver entry points.
#[derive(Debug, Clone, PartialEq)]
pub enum SolverError {
    /// A scalar parameter is out of range (e.g. `fs <= 0`, `tau_rise >= tau_decay`).
    InvalidParams(String),
    /// An input array is malformed (non-finite values, inconsistent lengths, ...).
    InvalidInput(String),
    /// A numerical failure during iteration (e.g. overflow to a non-finite value).
    Numerical(String),
}

impl fmt::Display for SolverError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SolverError::InvalidParams(m) => write!(f, "invalid parameter: {m}"),
            SolverError::InvalidInput(m) => write!(f, "invalid input: {m}"),
            SolverError::Numerical(m) => write!(f, "numerical error: {m}"),
        }
    }
}

impl std::error::Error for SolverError {}

fn param_err(msg: String) -> SolverError {
    SolverError::InvalidParams(msg)
}

fn input_err(msg: String) -> SolverError {
    SolverError::InvalidInput(msg)
}

/// `fs` must be finite and strictly positive.
pub fn validate_fs(fs: f64) -> Result<(), SolverError> {
    if !(fs.is_finite() && fs > 0.0) {
        return Err(param_err(format!(
            "fs must be a finite sampling rate > 0 Hz, got {fs}"
        )));
    }
    Ok(())
}

/// Validate solver parameters: `fs > 0`, `0 < tau_rise < tau_decay`,
/// `lambda >= 0`, all finite, and a kernel no longer than [`MAX_KERNEL_LEN`].
pub fn validate_params(
    tau_rise: f64,
    tau_decay: f64,
    lambda: f64,
    fs: f64,
) -> Result<(), SolverError> {
    validate_fs(fs)?;
    if !(tau_rise.is_finite() && tau_rise > 0.0) {
        return Err(param_err(format!(
            "tau_rise must be finite and > 0 s, got {tau_rise}"
        )));
    }
    if !(tau_decay.is_finite() && tau_decay > 0.0) {
        return Err(param_err(format!(
            "tau_decay must be finite and > 0 s, got {tau_decay}"
        )));
    }
    if tau_rise >= tau_decay {
        return Err(param_err(format!(
            "tau_rise ({tau_rise} s) must be smaller than tau_decay ({tau_decay} s)"
        )));
    }
    if !(lambda.is_finite() && lambda >= 0.0) {
        return Err(param_err(format!(
            "lambda must be finite and >= 0, got {lambda}"
        )));
    }
    let kernel_len = (KERNEL_TAIL_FACTOR * tau_decay * fs).ceil();
    if kernel_len > MAX_KERNEL_LEN as f64 {
        return Err(param_err(format!(
            "tau_decay * fs = {} s·Hz implies a {kernel_len:.0}-sample kernel, above the \
             {MAX_KERNEL_LEN}-sample limit; check the units of tau_decay (s) and fs (Hz)",
            tau_decay * fs
        )));
    }
    Ok(())
}

/// Largest accepted `max_firing_rate` (spikes/s): far above any neuron's
/// sustained rate, so a larger value is a units mistake. The same bound is
/// enforced by the `cadecon_submissions` table.
pub const MAX_FIRING_RATE_HZ: f64 = 10_000.0;

/// Validate InDeCa pipeline parameters. `max_firing_rate` (spikes/s) must be
/// finite and in `(0, MAX_FIRING_RATE_HZ]`. The pipeline runs at the
/// recorded rate `fs`, so the kernel-length bound applies there.
pub fn validate_indeca_params(
    trace_len: usize,
    tau_rise: f64,
    tau_decay: f64,
    fs: f64,
    max_firing_rate: f64,
    lambda: f64,
    tol: f64,
) -> Result<(), SolverError> {
    if !(max_firing_rate.is_finite()
        && max_firing_rate > 0.0
        && max_firing_rate <= MAX_FIRING_RATE_HZ)
    {
        return Err(param_err(format!(
            "max_firing_rate must be finite and in (0, {MAX_FIRING_RATE_HZ}] spikes/s, \
             got {max_firing_rate}"
        )));
    }
    validate_fs(fs)?;
    validate_params(tau_rise, tau_decay, lambda, fs)?;
    if !(tol.is_finite() && tol >= 0.0) {
        return Err(param_err(format!("tol must be finite and >= 0, got {tol}")));
    }
    if trace_len > MAX_SERIES_LEN {
        return Err(param_err(format!(
            "trace length {trace_len} exceeds the {MAX_SERIES_LEN}-sample limit"
        )));
    }
    Ok(())
}

/// Validate the inputs of `indeca::solve_trace_segments`: at least one
/// segment, every length at least 1 and the lengths summing to `trace_len`;
/// one frame rate and one gain per segment; each segment's parameters as
/// [`validate_indeca_params`] checks them; gains finite and > 0; and the same
/// per-frame cap `max(1, round(max_firing_rate / fs))` in every segment (one
/// spike size across segments assumes one most-spikes-per-frame). Trace
/// samples are not checked: a segment with a non-finite sample is skipped by
/// the solve.
#[allow(clippy::too_many_arguments)]
pub fn validate_segments(
    trace_len: usize,
    lengths: &[usize],
    fs: &[f64],
    gains: &[f64],
    tau_rise: f64,
    tau_decay: f64,
    max_firing_rate: f64,
    lambda: f64,
    tol: f64,
) -> Result<(), SolverError> {
    if lengths.is_empty() {
        return Err(input_err("at least one segment is required".into()));
    }
    if fs.len() != lengths.len() || gains.len() != lengths.len() {
        return Err(input_err(format!(
            "{} segment lengths need as many frame rates and gains, got {} and {}",
            lengths.len(),
            fs.len(),
            gains.len()
        )));
    }
    let mut sum = 0usize;
    for (k, &len) in lengths.iter().enumerate() {
        if len == 0 {
            return Err(input_err(format!("segment {k} has length 0")));
        }
        sum = sum.saturating_add(len);
    }
    if sum != trace_len {
        return Err(input_err(format!(
            "segment lengths sum to {sum}, but the trace has {trace_len} samples"
        )));
    }
    for (k, &f) in fs.iter().enumerate() {
        if !(f.is_finite() && f > 0.0) {
            return Err(param_err(format!(
                "fs of segment {k} must be a finite sampling rate > 0 Hz, got {f}"
            )));
        }
    }
    for (&len, &f) in lengths.iter().zip(fs) {
        validate_indeca_params(len, tau_rise, tau_decay, f, max_firing_rate, lambda, tol)?;
    }
    if let Some(k) = gains.iter().position(|&g| !(g.is_finite() && g > 0.0)) {
        return Err(param_err(format!(
            "gain of segment {k} must be finite and > 0, got {}",
            gains[k]
        )));
    }
    let cap0 = crate::indeca::spike_cap(max_firing_rate, fs[0]);
    if let Some(k) = fs
        .iter()
        .position(|&f| crate::indeca::spike_cap(max_firing_rate, f) != cap0)
    {
        return Err(param_err(format!(
            "segment {k} at {} Hz holds {} spikes per frame at max_firing_rate {max_firing_rate}, \
             segment 0 at {} Hz holds {cap0}; all segments must hold the same",
            fs[k],
            crate::indeca::spike_cap(max_firing_rate, fs[k]),
            fs[0]
        )));
    }
    Ok(())
}

/// Reject non-finite values in an f32 array; `name` labels the error.
pub fn validate_finite_f32(name: &str, data: &[f32]) -> Result<(), SolverError> {
    match crate::first_nonfinite(data) {
        Some(i) => Err(input_err(format!(
            "{name} contains a non-finite value (NaN or infinity) at index {i}"
        ))),
        None => Ok(()),
    }
}

/// Reject non-finite values in an f64 array; `name` labels the error.
pub fn validate_finite_f64(name: &str, data: &[f64]) -> Result<(), SolverError> {
    match data.iter().position(|v| !v.is_finite()) {
        Some(i) => Err(input_err(format!(
            "{name} contains a non-finite value (NaN or infinity) at index {i}"
        ))),
        None => Ok(()),
    }
}

/// A caller-supplied kernel (e.g. for `py_compute_lipschitz`) must be
/// non-empty and finite. `kernel::compute_lipschitz` returns a 1e-10 floor
/// for an empty or NaN kernel and `inf` for an infinite one, any of which
/// would silently become a nonsense FISTA step size.
pub fn validate_kernel(kernel: &[f32]) -> Result<(), SolverError> {
    if kernel.is_empty() {
        return Err(input_err("kernel must not be empty".into()));
    }
    validate_finite_f32("kernel", kernel)
}

/// Convert signed trace lengths (numpy int64) to `usize`, rejecting negatives
/// instead of wrapping them to `usize::MAX`.
pub fn lengths_from_i64(lengths: &[i64]) -> Result<Vec<usize>, SolverError> {
    lengths
        .iter()
        .enumerate()
        .map(|(i, &v)| {
            usize::try_from(v)
                .map_err(|_| input_err(format!("trace_lengths[{i}] must be >= 0, got {v}")))
        })
        .collect()
}

/// Sum of trace lengths, rejecting overflow (which on wasm32's 32-bit `usize`
/// is reachable with a handful of large `u32` lengths).
pub fn checked_total_len(lengths: &[usize]) -> Result<usize, SolverError> {
    lengths
        .iter()
        .try_fold(0_usize, |acc, &l| acc.checked_add(l))
        .ok_or_else(|| input_err("sum(trace_lengths) overflows".into()))
}

/// All checks for `estimate_free_kernel`'s inputs, shared by both bindings.
pub fn validate_kernel_estimate_inputs(
    traces_flat: &[f32],
    spikes_flat: &[f32],
    lengths: &[usize],
    alphas: &[f64],
    baselines: &[f64],
    kernel_length: usize,
    tol: f64,
    warm_kernel: Option<&[f32]>,
    smooth_lambda: f64,
) -> Result<(), SolverError> {
    let total_len = checked_total_len(lengths)?;
    if alphas.len() != lengths.len() || baselines.len() != lengths.len() {
        return Err(input_err(format!(
            "alphas ({}) and baselines ({}) must have one entry per trace ({})",
            alphas.len(),
            baselines.len(),
            lengths.len()
        )));
    }
    if traces_flat.len() != total_len || spikes_flat.len() != total_len {
        return Err(input_err(format!(
            "traces_flat ({}) and spikes_flat ({}) length must equal sum(trace_lengths) ({total_len})",
            traces_flat.len(),
            spikes_flat.len()
        )));
    }
    if kernel_length == 0 || kernel_length > MAX_KERNEL_LEN {
        return Err(param_err(format!(
            "kernel_length must be in 1..={MAX_KERNEL_LEN}, got {kernel_length}"
        )));
    }
    if !(tol.is_finite() && tol >= 0.0) {
        return Err(param_err(format!("tol must be finite and >= 0, got {tol}")));
    }
    if !(smooth_lambda.is_finite() && smooth_lambda >= 0.0) {
        return Err(param_err(format!(
            "smooth_lambda must be finite and >= 0, got {smooth_lambda}"
        )));
    }
    validate_finite_f32("traces_flat", traces_flat)?;
    validate_finite_f32("spikes_flat", spikes_flat)?;
    validate_finite_f64("alphas", alphas)?;
    validate_finite_f64("baselines", baselines)?;
    if let Some(w) = warm_kernel {
        validate_finite_f32("warm_kernel", w)?;
    }
    Ok(())
}

/// Validate the inputs of a kernel solve from normal equations: `gram` is
/// `kernel_length` x `kernel_length`, `rhs` has `kernel_length` entries, both
/// finite, with the tolerance and smoothness rules of
/// [`validate_kernel_estimate_inputs`].
pub fn validate_kernel_normal_inputs(
    gram: &[f64],
    rhs: &[f64],
    kernel_length: usize,
    tol: f64,
    smooth_lambda: f64,
) -> Result<(), SolverError> {
    if kernel_length == 0 || kernel_length > MAX_KERNEL_LEN {
        return Err(param_err(format!(
            "kernel_length must be in 1..={MAX_KERNEL_LEN}, got {kernel_length}"
        )));
    }
    if kernel_length.checked_mul(kernel_length) != Some(gram.len()) || rhs.len() != kernel_length {
        return Err(input_err(format!(
            "gram ({}) must hold kernel_length^2 and rhs ({}) kernel_length ({kernel_length}) entries",
            gram.len(),
            rhs.len()
        )));
    }
    if !(tol.is_finite() && tol >= 0.0) {
        return Err(param_err(format!("tol must be finite and >= 0, got {tol}")));
    }
    if !(smooth_lambda.is_finite() && smooth_lambda >= 0.0) {
        return Err(param_err(format!(
            "smooth_lambda must be finite and >= 0, got {smooth_lambda}"
        )));
    }
    validate_finite_f64("gram", gram)?;
    validate_finite_f64("rhs", rhs)
}

/// Validate `fit_biexponential` inputs and build the optional warm-start
/// candidate. `warm_residual` may be `+inf` (the "no previous fit" default);
/// every other warm field must be finite.
///
/// The warm taus must also be physical, else the call is rejected:
/// `0 < warm_tau_rise < warm_tau_decay`, and the fast pair is either absent
/// (`warm_tau_rise_fast == warm_tau_decay_fast == 0`, what a slow-only fit
/// returns) or `0 < warm_tau_rise_fast < warm_tau_decay_fast`. The warm
/// candidate competes with the cold grid as-is, so a non-physical pair (e.g.
/// negative taus against an all-negative kernel) could otherwise win and be
/// returned verbatim as the fit. `fit_biexponential` only ever returns
/// physical taus, so a warm start fed from a previous result always passes;
/// anything else is a caller bug, which is reported rather than silently
/// dropped (consistent with the non-finite check). The warm betas are not
/// constrained: they are recomputed by NNLS on the current kernel.
#[allow(clippy::too_many_arguments)]
pub fn biexp_fit_inputs(
    h_free: &[f32],
    fs: f64,
    use_warm: bool,
    warm_tau_rise: f64,
    warm_tau_decay: f64,
    warm_tau_rise_fast: f64,
    warm_tau_decay_fast: f64,
    warm_beta: f64,
    warm_beta_fast: f64,
    warm_residual: f64,
) -> Result<Option<BiexpResult>, SolverError> {
    validate_fs(fs)?;
    validate_finite_f32("h_free", h_free)?;
    if !use_warm {
        return Ok(None);
    }
    let named = [
        ("warm_tau_rise", warm_tau_rise),
        ("warm_tau_decay", warm_tau_decay),
        ("warm_tau_rise_fast", warm_tau_rise_fast),
        ("warm_tau_decay_fast", warm_tau_decay_fast),
        ("warm_beta", warm_beta),
        ("warm_beta_fast", warm_beta_fast),
    ];
    for (name, v) in named {
        if !v.is_finite() {
            return Err(param_err(format!("{name} must be finite, got {v}")));
        }
    }
    if warm_residual.is_nan() {
        return Err(param_err("warm_residual must not be NaN".into()));
    }
    if !(warm_tau_rise > 0.0 && warm_tau_decay > warm_tau_rise) {
        return Err(param_err(format!(
            "warm taus must satisfy 0 < warm_tau_rise < warm_tau_decay, \
             got warm_tau_rise={warm_tau_rise}, warm_tau_decay={warm_tau_decay}"
        )));
    }
    let no_fast = warm_tau_rise_fast == 0.0 && warm_tau_decay_fast == 0.0;
    if !no_fast && !(warm_tau_rise_fast > 0.0 && warm_tau_decay_fast > warm_tau_rise_fast) {
        return Err(param_err(format!(
            "warm fast taus must both be 0 (no fast component) or satisfy \
             0 < warm_tau_rise_fast < warm_tau_decay_fast, got \
             warm_tau_rise_fast={warm_tau_rise_fast}, warm_tau_decay_fast={warm_tau_decay_fast}"
        )));
    }
    Ok(Some(BiexpResult {
        tau_rise: warm_tau_rise,
        tau_decay: warm_tau_decay,
        beta: warm_beta,
        residual: warm_residual,
        tau_rise_fast: warm_tau_rise_fast,
        tau_decay_fast: warm_tau_decay_fast,
        beta_fast: warm_beta_fast,
        // Placeholder; fit_biexponential reclassifies the returned result.
        fit_mode: FitMode::default(),
    }))
}

/// Upper bound on `num_cells · num_timepoints` for `simulate_traces`.
///
/// The simulator returns three f32 arrays of this size (traces, spikes, clean
/// calcium) plus the copies the bindings make, so 2^26 samples is ~0.8 GiB of
/// output -- the most that is sensible inside wasm32's 4 GiB address space.
pub const MAX_SIM_SAMPLES: usize = 1 << 26;

/// Largest accepted per-cell log-normal CV. `exp(cv · N(0,1))` with larger
/// values over- or underflows f64 for realistic draws, which only produces
/// infinite or zero amplitudes.
pub const MAX_SIM_CV: f64 = 10.0;

/// Validate a `SimulationConfig` before `simulate` allocates anything.
///
/// The simulator sizes its buffers from the config: `num_cells ·
/// num_timepoints` output samples, `num_timepoints · round(spike_sim_hz /
/// fs_hz)` high-resolution bins per cell, and a kernel of
/// `ceil(-ln(1e-6) · tau_decay_s · spike_sim_hz)` samples. Unvalidated, a zero
/// `fs_hz` or a units mistake in `tau_decay_s` made those sizes overflow
/// (panic) or exhaust memory (abort -- which kills the Python interpreter or
/// traps the WASM module), and bad kernel taus silently produced NaN traces
/// or negative calcium. The same caps as the solver apply: kernel length
/// <= [`MAX_KERNEL_LEN`], high-resolution length <= [`MAX_SERIES_LEN`].
pub fn validate_simulation_config(
    c: &crate::simulate::SimulationConfig,
) -> Result<(), SolverError> {
    use crate::simulate::{DriftModel, SpikeModel};

    validate_fs(c.fs_hz)?;
    if !(c.spike_sim_hz.is_finite() && c.spike_sim_hz > 0.0) {
        return Err(param_err(format!(
            "spike_sim_hz must be finite and > 0 Hz, got {}",
            c.spike_sim_hz
        )));
    }
    // Kernel: same rules as the solver (0 < tau_rise < tau_decay, length cap),
    // at the rate the simulator builds it.
    validate_params(
        c.kernel.tau_rise_s,
        c.kernel.tau_decay_s,
        0.0,
        c.spike_sim_hz,
    )
    .map_err(|e| match e {
        SolverError::InvalidParams(m) => param_err(format!("kernel: {m}")),
        other => other,
    })?;

    match c.num_cells.checked_mul(c.num_timepoints) {
        Some(n) if n <= MAX_SIM_SAMPLES => {}
        _ => {
            return Err(param_err(format!(
                "num_cells ({}) x num_timepoints ({}) exceeds the {MAX_SIM_SAMPLES}-sample limit",
                c.num_cells, c.num_timepoints
            )))
        }
    }
    // Mirrors `bins_per_frame` in simulate().
    let bins_per_frame = (c.spike_sim_hz / c.fs_hz).round().max(1.0);
    if bins_per_frame * c.num_timepoints as f64 > MAX_SERIES_LEN as f64 {
        return Err(param_err(format!(
            "num_timepoints ({}) x spike_sim_hz / fs_hz ({bins_per_frame}) exceeds the \
             {MAX_SERIES_LEN}-sample limit",
            c.num_timepoints
        )));
    }

    let finite_ge0 = |name: &str, v: f64| -> Result<(), SolverError> {
        if v.is_finite() && v >= 0.0 {
            Ok(())
        } else {
            Err(param_err(format!(
                "{name} must be finite and >= 0, got {v}"
            )))
        }
    };
    let finite_gt0 = |name: &str, v: f64| -> Result<(), SolverError> {
        if v.is_finite() && v > 0.0 {
            Ok(())
        } else {
            Err(param_err(format!("{name} must be finite and > 0, got {v}")))
        }
    };
    let unit = |name: &str, v: f64| -> Result<(), SolverError> {
        if (0.0..=1.0).contains(&v) {
            Ok(())
        } else {
            Err(param_err(format!("{name} must be in [0, 1], got {v}")))
        }
    };
    let cv = |name: &str, v: f64| -> Result<(), SolverError> {
        if (0.0..=MAX_SIM_CV).contains(&v) {
            Ok(())
        } else {
            Err(param_err(format!(
                "{name} must be in [0, {MAX_SIM_CV}], got {v}"
            )))
        }
    };

    cv("kernel.tau_rise_cv", c.kernel.tau_rise_cv)?;
    cv("kernel.tau_decay_cv", c.kernel.tau_decay_cv)?;
    finite_gt0("alpha_mean", c.alpha_mean)?;
    cv("alpha_cv", c.alpha_cv)?;
    finite_gt0("noise.snr", c.noise.snr)?;
    unit("noise.shot_noise_fraction", c.noise.shot_noise_fraction)?;
    finite_ge0("noise.snr_spread", c.noise.snr_spread)?;
    match &c.spike_model {
        SpikeModel::Markov(m) => {
            unit("spike_model.p_silent_to_active", m.p_silent_to_active)?;
            unit("spike_model.p_active_to_silent", m.p_active_to_silent)?;
            unit("spike_model.p_spike_when_active", m.p_spike_when_active)?;
            unit("spike_model.p_spike_when_silent", m.p_spike_when_silent)?;
            cv("spike_model.p_silent_to_active_cv", m.p_silent_to_active_cv)?;
        }
        SpikeModel::Poisson(p) => finite_ge0("spike_model.rate_hz", p.rate_hz)?,
    }
    match &c.drift {
        DriftModel::Sinusoidal(d) => {
            finite_ge0("drift.amplitude_fraction", d.amplitude_fraction)?;
            finite_ge0("drift.cycles_min", d.cycles_min)?;
            finite_ge0("drift.cycles_max", d.cycles_max)?;
            cv("drift.amplitude_cv", d.amplitude_cv)?;
        }
        DriftModel::RandomWalk(d) => {
            finite_ge0("drift.step_std_fraction", d.step_std_fraction)?;
            unit("drift.mean_reversion", d.mean_reversion)?;
            cv("drift.step_std_cv", d.step_std_cv)?;
        }
    }
    finite_gt0(
        "photobleaching.decay_time_constant_s",
        c.photobleaching.decay_time_constant_s,
    )?;
    finite_ge0(
        "photobleaching.amplitude_fraction",
        c.photobleaching.amplitude_fraction,
    )?;
    cv("photobleaching.amplitude_cv", c.photobleaching.amplitude_cv)?;
    finite_gt0("saturation.hill_coefficient", c.saturation.hill_coefficient)?;
    finite_gt0("saturation.k_d", c.saturation.k_d)?;
    cv("saturation.k_d_cv", c.saturation.k_d_cv)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_typical_params() {
        assert!(validate_params(0.02, 0.4, 0.01, 30.0).is_ok());
        assert!(validate_params(0.001, 2.0, 0.0, 1000.0).is_ok());
    }

    #[test]
    fn rejects_bad_fs() {
        for fs in [0.0, -30.0, f64::NAN, f64::INFINITY] {
            assert!(
                matches!(
                    validate_params(0.02, 0.4, 0.01, fs),
                    Err(SolverError::InvalidParams(_))
                ),
                "fs={fs}"
            );
        }
    }

    #[test]
    fn rejects_reversed_or_equal_taus() {
        assert!(validate_params(0.4, 0.02, 0.01, 30.0).is_err());
        assert!(validate_params(0.4, 0.4, 0.01, 30.0).is_err());
        assert!(validate_params(0.0, 0.4, 0.01, 30.0).is_err());
        assert!(validate_params(-0.1, 0.4, 0.01, 30.0).is_err());
        assert!(validate_params(0.02, f64::NAN, 0.01, 30.0).is_err());
    }

    #[test]
    fn rejects_bad_lambda() {
        assert!(validate_params(0.02, 0.4, -1e-3, 30.0).is_err());
        assert!(validate_params(0.02, 0.4, f64::NAN, 30.0).is_err());
        assert!(validate_params(0.02, 0.4, f64::INFINITY, 30.0).is_err());
    }

    #[test]
    fn rejects_enormous_kernel() {
        let err = validate_params(0.02, 1e12, 0.01, 30.0).unwrap_err();
        assert!(err.to_string().contains("kernel"), "{err}");
    }

    #[test]
    fn indeca_rejects_bad_max_firing_rate_and_huge_traces() {
        let ok = |trace_len, mfr, tol| {
            validate_indeca_params(trace_len, 0.02, 0.4, 30.0, mfr, 0.0, tol).is_ok()
        };
        assert!(ok(100, 300.0, 1e-4));
        assert!(!ok(100, 0.0, 1e-4));
        assert!(!ok(100, -5.0, 1e-4));
        assert!(!ok(100, f64::NAN, 1e-4));
        assert!(!ok(100, 1e9, 1e-4));
        assert!(!ok(MAX_SERIES_LEN + 1, 300.0, 1e-4));
        assert!(!ok(100, 300.0, f64::NAN));
    }

    #[test]
    fn negative_lengths_rejected_not_wrapped() {
        assert_eq!(lengths_from_i64(&[3, 4]).unwrap(), vec![3, 4]);
        assert!(lengths_from_i64(&[5, -1]).is_err());
    }

    #[test]
    fn total_len_overflow_detected() {
        assert_eq!(checked_total_len(&[1, 2, 3]).unwrap(), 6);
        assert!(checked_total_len(&[usize::MAX, 1]).is_err());
    }

    #[test]
    fn kernel_estimate_inputs_checked() {
        let t = [0.0_f32; 4];
        let ok = validate_kernel_estimate_inputs(
            &t,
            &t,
            &[2, 2],
            &[1.0, 1.0],
            &[0.0, 0.0],
            3,
            1e-4,
            None,
            0.0,
        );
        assert!(ok.is_ok());
        let nan_alpha = validate_kernel_estimate_inputs(
            &t,
            &t,
            &[2, 2],
            &[1.0, f64::NAN],
            &[0.0, 0.0],
            3,
            1e-4,
            None,
            0.0,
        );
        assert!(nan_alpha.unwrap_err().to_string().contains("alphas"));
        let bad_len = validate_kernel_estimate_inputs(
            &t,
            &t,
            &[2, 3],
            &[1.0, 1.0],
            &[0.0, 0.0],
            3,
            1e-4,
            None,
            0.0,
        );
        assert!(bad_len.is_err());
        let zero_k = validate_kernel_estimate_inputs(
            &t,
            &t,
            &[2, 2],
            &[1.0, 1.0],
            &[0.0, 0.0],
            0,
            1e-4,
            None,
            0.0,
        );
        assert!(zero_k.is_err());
        let nan_warm = validate_kernel_estimate_inputs(
            &t,
            &t,
            &[2, 2],
            &[1.0, 1.0],
            &[0.0, 0.0],
            3,
            1e-4,
            Some(&[f32::NAN]),
            0.0,
        );
        assert!(nan_warm.is_err());
    }

    #[test]
    fn kernel_checked() {
        assert!(validate_kernel(&[1.0, -2.0, 0.5]).is_ok());
        for bad in [
            &[][..],
            &[f32::NAN, 1.0],
            &[1.0, f32::INFINITY],
            &[f32::NEG_INFINITY],
        ] {
            assert!(
                matches!(validate_kernel(bad), Err(SolverError::InvalidInput(_))),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn biexp_inputs_checked() {
        let h = [0.0_f32, 1.0, 0.5];
        let inf = f64::INFINITY;
        assert!(
            biexp_fit_inputs(&h, 30.0, false, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, inf)
                .unwrap()
                .is_none()
        );
        assert!(
            biexp_fit_inputs(&h, 30.0, true, 0.02, 0.4, 0.0, 0.0, 1.0, 0.0, inf)
                .unwrap()
                .is_some()
        );
        assert!(biexp_fit_inputs(&h, 0.0, false, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, inf).is_err());
        assert!(
            biexp_fit_inputs(&[f32::NAN], 30.0, false, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, inf).is_err()
        );
        assert!(biexp_fit_inputs(&h, 30.0, true, f64::NAN, 0.4, 0.0, 0.0, 1.0, 0.0, inf).is_err());
        // Non-physical warm taus: slow pair, then fast pair.
        for (tr, td) in [
            (-1.0, -2.0),
            (0.0, 0.0),
            (0.0, 0.4),
            (0.4, 0.02),
            (0.4, 0.4),
        ] {
            assert!(
                biexp_fit_inputs(&h, 30.0, true, tr, td, 0.0, 0.0, 1.0, 0.0, inf).is_err(),
                "({tr}, {td})"
            );
        }
        for (trf, tdf) in [(-0.01, 0.05), (0.05, 0.01), (0.0, 0.05), (0.01, 0.0)] {
            assert!(
                biexp_fit_inputs(&h, 30.0, true, 0.02, 0.4, trf, tdf, 1.0, 0.5, inf).is_err(),
                "fast ({trf}, {tdf})"
            );
        }
        assert!(biexp_fit_inputs(&h, 30.0, true, 0.02, 0.4, 0.005, 0.05, 1.0, 0.5, inf).is_ok());
    }

    #[test]
    fn segments_need_consistent_lengths_gains_and_caps() {
        let ok = |len, l: &[usize], fs: &[f64], g: &[f64]| {
            validate_segments(len, l, fs, g, 0.1, 0.6, 300.0, 0.0, 1e-4).is_ok()
        };
        assert!(ok(300, &[100, 200], &[30.0, 30.0], &[1.0, 1.0]));
        // Rates that round to the same cap (10 spikes per frame).
        assert!(ok(300, &[100, 200], &[29.786, 29.79], &[1.0, 2.5]));
        assert!(!ok(0, &[], &[], &[]));
        assert!(!ok(300, &[100, 100], &[30.0, 30.0], &[1.0, 1.0]));
        assert!(!ok(300, &[300, 0], &[30.0, 30.0], &[1.0, 1.0]));
        assert!(!ok(300, &[100, 200], &[30.0], &[1.0, 1.0]));
        assert!(!ok(300, &[100, 200], &[30.0, 30.0], &[1.0]));
        assert!(!ok(300, &[100, 200], &[30.0, -1.0], &[1.0, 1.0]));
        assert!(!ok(300, &[100, 200], &[30.0, 30.0], &[1.0, 0.0]));
        assert!(!ok(300, &[100, 200], &[30.0, 30.0], &[1.0, f64::NAN]));
        // 300 / 30 = 10 spikes per frame against 300 / 20 = 15.
        assert!(!ok(300, &[100, 200], &[30.0, 20.0], &[1.0, 1.0]));
    }
}

// Simulation presets shared by gen_sims.mjs and run_arms.mjs.
//
// A cell is named IND_REGIME_SNR, e.g. `slow_dense_6`: indicator kinetics, firing regime and the
// simulator's measured peak SNR. A sim is `<cell>_s<seed>` at one size.

/** Indicator kinetics (seconds): tau_rise, tau_decay of the simulated bi-exponential kernel. */
export const INDICATORS = {
  fast: { tauRise: 0.05, tauDecay: 0.5 },
  mid: { tauRise: 0.1, tauDecay: 1.0 },
  slow: { tauRise: 0.175, tauDecay: 1.75 },
};

/** Markov bursty firing (the simulator's `markov` spike model), probabilities per 300 Hz step. */
export const REGIMES = {
  sparse: {
    p_silent_to_active: 0.002,
    p_active_to_silent: 0.4,
    p_spike_when_active: 0.3,
    p_spike_when_silent: 0.001,
  },
  dense: {
    p_silent_to_active: 0.01,
    p_active_to_silent: 0.2,
    p_spike_when_active: 0.7,
    p_spike_when_silent: 0.005,
  },
};

/** Data sizes: rows (cells) x frames at `fs` Hz. */
export const SIZES = {
  S: { rows: 150, frames: 12000, fs: 30 },
  M: { rows: 380, frames: 18000, fs: 30 },
  L: { rows: 600, frames: 36000, fs: 30 },
};

/** Parses `IND_REGIME_SNR`; throws on an unknown indicator or regime. */
export function parseCell(cell) {
  const [ind, regime, snr] = cell.split('_');
  if (!INDICATORS[ind] || !REGIMES[regime] || !(Number(snr) > 0)) {
    throw new Error(`bad cell '${cell}': want IND_REGIME_SNR, IND in ${Object.keys(INDICATORS)}`);
  }
  return { ind, regime, snr: Number(snr), ...INDICATORS[ind] };
}

/** Parses `1-10`, `3` or `1,4,7` into a list of integers. */
export function parseSeeds(s) {
  return String(s)
    .split(',')
    .flatMap((part) => {
      const [a, b] = part.split('-').map(Number);
      return b === undefined ? [a] : Array.from({ length: b - a + 1 }, (_, i) => a + i);
    });
}

/**
 * The simulator config of one sim. `noiseReseed` > 0 needs a build with twin-noise.patch: the same
 * spikes, alpha and drift as `noiseReseed = 0`, with a fresh noise draw at the same measured SNR.
 */
export function simConfig({ cell, size, seed, noiseReseed = 0 }) {
  const c = parseCell(cell);
  const z = SIZES[size];
  if (!z) throw new Error(`bad size '${size}': want ${Object.keys(SIZES)}`);
  return {
    fs_hz: z.fs,
    num_timepoints: z.frames,
    num_cells: z.rows,
    kernel: { tau_rise_s: c.tauRise, tau_decay_s: c.tauDecay, tau_rise_cv: 0, tau_decay_cv: 0 },
    spike_model: { model_type: 'markov', ...REGIMES[c.regime], p_silent_to_active_cv: 0 },
    noise: {
      snr: c.snr,
      reference: 'measured_snr',
      shot_noise_enabled: false,
      shot_noise_fraction: 0,
      snr_spread: 0,
    },
    drift: {
      model_type: 'random_walk',
      step_std_fraction: 0.002,
      mean_reversion: 0.001,
      step_std_cv: 0,
    },
    photobleaching: {
      enabled: false,
      decay_time_constant_s: 600,
      amplitude_fraction: 0.15,
      amplitude_cv: 0,
    },
    saturation: { enabled: false, hill_coefficient: 1, k_d: 5, k_d_cv: 0 },
    alpha_mean: 1.0,
    alpha_cv: 0.3,
    seed,
    spike_sim_hz: 300,
    ...(noiseReseed ? { noise_reseed: noiseReseed } : {}),
  };
}

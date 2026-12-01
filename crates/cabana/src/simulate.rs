//! A planted-tuning simulator for tests and `tools/cabana-eval`: an animal
//! moving in a square arena, place cells with a set field width and gain,
//! untuned cells, and their activity under one of two firing regimes.
//!
//! * Trajectory: Ornstein-Uhlenbeck velocity in each axis, reflected at the
//!   walls, alternating with pauses (a two-state chain of mean run and pause
//!   durations). The reported speed is the velocity's norm, 0 while paused.
//! * Rate of cell `c` at position `p`: `r_c (1 + g_c exp(−|p − m_c|² / 2 s²))`,
//!   with `r_c` log-normal around the base rate, `m_c` uniform in the arena,
//!   `s` the field width and `g_c` the gain (0 for an untuned cell).
//! * Firing: `Poisson` draws spikes per frame from the rate. `MarkovBursts`
//!   runs a two-state chain per cell: a burst starts with probability
//!   `rate · dt / spikes per burst` per frame, lasts an exponential time of
//!   mean `burst_s`, and fires Poisson spikes at `burst_rate_hz` while it
//!   lasts, so the mean rate is the same and the spikes come in bursts.
//! * Activity: the spike counts (`Events`), or a calcium-like trace (`Calcium`):
//!   spikes convolved with an exponential decay plus Gaussian noise (a spike
//!   adds 1).
//!
//! Every draw comes from the [`StreamKind::Simulation`] stream of the spec's
//! seed: surrogate 0 is the trajectory, surrogate `1 + c` is cell `c`. A cell's
//! draws do not depend on the other cells, so adding cells leaves the first
//! ones unchanged. Transcendentals come from `libm`, so a simulation has the
//! same bits on every target.

use crate::kernels::grid::Arena;
use crate::params::preprocess::Speed;
use crate::preprocess::speed_mask;
use crate::rng::{stream, Rng, StreamKind};

/// How spikes are drawn from the rate.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Regime {
    /// Independent Poisson counts per frame.
    Poisson,
    /// Bursts: a two-state chain per cell.
    MarkovBursts {
        /// Mean burst duration, s.
        burst_s: f64,
        /// Spike rate within a burst, Hz.
        burst_rate_hz: f64,
    },
}

/// What the activity is.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ActivityKind {
    /// Spike counts per frame.
    Events,
    /// Spikes convolved with an exponential decay, plus Gaussian noise.
    Calcium {
        /// Decay time constant, s.
        decay_s: f64,
        /// Noise standard deviation, in units of one spike's amplitude.
        noise_sd: f64,
    },
}

/// A group of cells with the same gain.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CellGroup {
    /// Cells in the group.
    pub n: usize,
    /// Peak rate increase at the field centre, as a multiple of the base
    /// rate; 0 is an untuned cell.
    pub gain: f64,
}

/// A simulated session.
#[derive(Clone, Debug, PartialEq)]
pub struct SimSpec {
    /// Seed of every draw.
    pub seed: u64,
    /// Frame rate, Hz.
    pub fs_hz: f64,
    /// Session length, s.
    pub duration_s: f64,
    /// Side of the square arena, cm.
    pub arena_cm: f64,
    /// Standard deviation of each velocity component while running, cm/s.
    pub speed_sd_cm_s: f64,
    /// Time constant of the velocity, s.
    pub velocity_tau_s: f64,
    /// Mean duration of a run, s.
    pub run_s: f64,
    /// Mean duration of a pause, s.
    pub pause_s: f64,
    /// Median base rate, Hz.
    pub base_rate_hz: f64,
    /// Standard deviation of the log base rate.
    pub base_rate_log_sd: f64,
    /// Standard deviation of a place field's Gaussian, cm.
    pub field_sd_cm: f64,
    /// The cells, group by group.
    pub groups: Vec<CellGroup>,
    /// How spikes are drawn.
    pub regime: Regime,
    /// What the activity is.
    pub activity: ActivityKind,
}

impl Default for SimSpec {
    fn default() -> Self {
        Self {
            seed: 0,
            fs_hz: 30.0,
            duration_s: 600.0,
            arena_cm: 50.0,
            speed_sd_cm_s: 10.0,
            velocity_tau_s: 1.0,
            run_s: 10.0,
            pause_s: 2.0,
            base_rate_hz: 0.5,
            base_rate_log_sd: 0.5,
            field_sd_cm: 6.0,
            groups: vec![
                CellGroup { n: 20, gain: 0.0 },
                CellGroup { n: 20, gain: 4.0 },
            ],
            regime: Regime::MarkovBursts {
                burst_s: 0.3,
                burst_rate_hz: 20.0,
            },
            activity: ActivityKind::Events,
        }
    }
}

/// A simulated session and its ground truth.
#[derive(Clone, Debug, PartialEq)]
pub struct SimSession {
    /// Frame rate, Hz.
    pub fs_hz: f64,
    /// The arena, cm.
    pub arena: Arena,
    /// Position per frame, cm.
    pub x_cm: Vec<f64>,
    /// Position per frame, cm.
    pub y_cm: Vec<f64>,
    /// Speed per frame, cm/s.
    pub speed_cm_s: Vec<f64>,
    /// The preprocessing speed mask of `speed_cm_s` at the default minimum
    /// speed and no maximum: 1 where the frame is moving.
    pub moving: Vec<u8>,
    /// Activity, cells × frames, cell-major.
    pub activity: Vec<f64>,
    /// Cells.
    pub n_cells: usize,
    /// Planted gain per cell (0 = untuned).
    pub gain: Vec<f64>,
    /// Field centre per cell, cm.
    pub center_cm: Vec<(f64, f64)>,
    /// Base rate per cell, Hz.
    pub base_rate_hz: Vec<f64>,
}

/// A standard normal draw (Box-Muller, one of the pair).
pub(crate) fn normal(rng: &mut Rng) -> f64 {
    let u1 = 1.0 - rng.next_f64();
    let u2 = rng.next_f64();
    libm::sqrt(-2.0 * libm::log(u1)) * libm::cos(std::f64::consts::TAU * u2)
}

/// A Poisson draw of mean `lambda` (Knuth's product of uniforms; the means
/// here are at most a few per frame).
pub(crate) fn poisson(rng: &mut Rng, lambda: f64) -> u32 {
    if lambda.is_nan() || lambda <= 0.0 {
        return 0;
    }
    let limit = libm::exp(-lambda);
    let mut k = 0;
    let mut p = rng.next_f64();
    while p > limit {
        k += 1;
        p *= rng.next_f64();
    }
    k
}

/// Reflects `p` into `[0, side]` and flips `v` when it bounced.
fn reflect(p: &mut f64, v: &mut f64, side: f64) {
    if *p < 0.0 {
        *p = (-*p).min(side);
        *v = -*v;
    } else if *p > side {
        *p = (2.0 * side - *p).max(0.0);
        *v = -*v;
    }
}

/// Simulates `spec`.
pub fn simulate(spec: &SimSpec) -> SimSession {
    let n = (spec.duration_s * spec.fs_hz).round().max(0.0) as usize;
    let dt = 1.0 / spec.fs_hz;
    let side = spec.arena_cm;
    let st = stream(spec.seed, 0, StreamKind::Simulation);

    let mut traj = st.surrogate(0);
    let (mut x, mut y) = (vec![0.0; n], vec![0.0; n]);
    let mut speed = vec![0.0; n];
    let (mut px, mut py) = (side * traj.next_f64(), side * traj.next_f64());
    let (mut vx, mut vy) = (0.0, 0.0);
    let mut paused = false;
    let decay = libm::exp(-dt / spec.velocity_tau_s);
    let kick = spec.speed_sd_cm_s * libm::sqrt(1.0 - decay * decay);
    let p_stop = dt / spec.run_s;
    let p_go = dt / spec.pause_s;
    for t in 0..n {
        let u = traj.next_f64();
        paused = if paused { u >= p_go } else { u < p_stop };
        let (kx, ky) = (normal(&mut traj), normal(&mut traj));
        if paused {
            vx = 0.0;
            vy = 0.0;
        } else {
            vx = decay * vx + kick * kx;
            vy = decay * vy + kick * ky;
            px += vx * dt;
            py += vy * dt;
            reflect(&mut px, &mut vx, side);
            reflect(&mut py, &mut vy, side);
        }
        x[t] = px;
        y[t] = py;
        speed[t] = libm::sqrt(vx * vx + vy * vy);
    }

    let gains: Vec<f64> = spec
        .groups
        .iter()
        .flat_map(|g| std::iter::repeat_n(g.gain, g.n))
        .collect();
    let n_cells = gains.len();
    let mut activity = vec![0.0; n_cells * n];
    let mut center_cm = Vec::with_capacity(n_cells);
    let mut base = Vec::with_capacity(n_cells);
    let two_var = 2.0 * spec.field_sd_cm * spec.field_sd_cm;
    for (c, &gain) in gains.iter().enumerate() {
        let mut rng = st.surrogate(1 + c as u32);
        let r0 = spec.base_rate_hz * libm::exp(spec.base_rate_log_sd * normal(&mut rng));
        let (mx, my) = (side * rng.next_f64(), side * rng.next_f64());
        center_cm.push((mx, my));
        base.push(r0);
        let row = &mut activity[c * n..(c + 1) * n];
        let mut bursting = false;
        let mut calcium = 0.0;
        let ca_decay = match spec.activity {
            ActivityKind::Calcium { decay_s, .. } => libm::exp(-dt / decay_s),
            ActivityKind::Events => 0.0,
        };
        for t in 0..n {
            let d2 = (x[t] - mx) * (x[t] - mx) + (y[t] - my) * (y[t] - my);
            let rate = r0 * (1.0 + gain * libm::exp(-d2 / two_var));
            let spikes = match spec.regime {
                Regime::Poisson => poisson(&mut rng, rate * dt),
                Regime::MarkovBursts {
                    burst_s,
                    burst_rate_hz,
                } => {
                    let per_burst = burst_rate_hz * burst_s;
                    let u = rng.next_f64();
                    bursting = if bursting {
                        u >= dt / burst_s
                    } else {
                        u < rate * dt / per_burst
                    };
                    if bursting {
                        poisson(&mut rng, burst_rate_hz * dt)
                    } else {
                        0
                    }
                }
            };
            row[t] = match spec.activity {
                ActivityKind::Events => f64::from(spikes),
                ActivityKind::Calcium { noise_sd, .. } => {
                    calcium = calcium * ca_decay + f64::from(spikes);
                    calcium + noise_sd * normal(&mut rng)
                }
            };
        }
    }
    SimSession {
        fs_hz: spec.fs_hz,
        arena: Arena {
            x_min_cm: 0.0,
            x_max_cm: side,
            y_min_cm: 0.0,
            y_max_cm: side,
        },
        x_cm: x,
        y_cm: y,
        moving: speed_mask(&speed, Speed::default().min_cm_s, None),
        speed_cm_s: speed,
        activity,
        n_cells,
        gain: gains,
        center_cm,
        base_rate_hz: base,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(regime: Regime, activity: ActivityKind) -> SimSpec {
        SimSpec {
            duration_s: 1200.0,
            groups: vec![CellGroup { n: 30, gain: 0.0 }],
            base_rate_log_sd: 0.0,
            regime,
            activity,
            ..SimSpec::default()
        }
    }

    #[test]
    fn the_trajectory_stays_in_the_arena_and_pauses() {
        let s = simulate(&SimSpec::default());
        assert_eq!(s.x_cm.len(), 18000);
        assert!(s
            .x_cm
            .iter()
            .chain(&s.y_cm)
            .all(|&v| (0.0..=50.0).contains(&v)));
        let still = s.speed_cm_s.iter().filter(|&&v| v == 0.0).count() as f64 / 18000.0;
        // Pauses take pause / (run + pause) = 1/6 of the time on average.
        assert!((0.08..0.3).contains(&still), "{still}");
    }

    #[test]
    fn both_regimes_fire_at_the_base_rate() {
        for regime in [Regime::Poisson, SimSpec::default().regime] {
            let s = simulate(&spec(regime, ActivityKind::Events));
            let rate = s.activity.iter().sum::<f64>() / (30.0 * 1200.0);
            assert!((rate - 0.5).abs() < 0.06, "{regime:?}: {rate}");
        }
    }

    #[test]
    fn bursts_cluster_the_spikes() {
        // The Fano factor of 1 s counts: about 1 for Poisson, well above for bursts.
        let fano = |regime| {
            let s = simulate(&spec(regime, ActivityKind::Events));
            let counts: Vec<f64> = s.activity.chunks(30).map(|w| w.iter().sum()).collect();
            let m = counts.iter().sum::<f64>() / counts.len() as f64;
            let v = counts.iter().map(|c| (c - m) * (c - m)).sum::<f64>() / counts.len() as f64;
            v / m
        };
        assert!((fano(Regime::Poisson) - 1.0).abs() < 0.15);
        assert!(fano(SimSpec::default().regime) > 3.0);
    }

    #[test]
    fn place_cells_fire_more_in_their_field() {
        let s = simulate(&SimSpec {
            duration_s: 1200.0,
            groups: vec![CellGroup { n: 10, gain: 8.0 }],
            regime: Regime::Poisson,
            ..SimSpec::default()
        });
        let n = s.x_cm.len();
        for c in 0..s.n_cells {
            let (mx, my) = s.center_cm[c];
            let (mut inside, mut t_in, mut outside, mut t_out) = (0.0, 0.0, 0.0, 0.0);
            for t in 0..n {
                let d = ((s.x_cm[t] - mx).powi(2) + (s.y_cm[t] - my).powi(2)).sqrt();
                let a = s.activity[c * n + t];
                if d < 3.0 {
                    inside += a;
                    t_in += 1.0;
                } else if d > 20.0 {
                    outside += a;
                    t_out += 1.0;
                }
            }
            if t_in > 300.0 {
                assert!(inside / t_in > 3.0 * outside / t_out, "cell {c}");
            }
        }
    }

    #[test]
    fn calcium_decays_and_is_noisy() {
        let s = simulate(&spec(
            Regime::Poisson,
            ActivityKind::Calcium {
                decay_s: 1.0,
                noise_sd: 0.2,
            },
        ));
        // The mean of the trace is rate × decay time (0.5 × 1), plus noise.
        let m = s.activity.iter().sum::<f64>() / s.activity.len() as f64;
        assert!((m - 0.5).abs() < 0.06, "{m}");
        assert!(s.activity.iter().any(|&v| v < 0.0));
    }

    #[test]
    fn cells_do_not_depend_on_later_cells() {
        let a = SimSpec {
            groups: vec![CellGroup { n: 3, gain: 2.0 }],
            ..SimSpec::default()
        };
        let mut b = a.clone();
        b.groups.push(CellGroup { n: 5, gain: 0.0 });
        let (sa, sb) = (simulate(&a), simulate(&b));
        assert_eq!(sa.activity[..], sb.activity[..sa.activity.len()]);
        assert_eq!(sa.x_cm, sb.x_cm);
    }
}

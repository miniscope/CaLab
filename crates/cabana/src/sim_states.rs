//! A planted-state simulator for the auROC tests and `tools/cabana-eval`:
//! exclusive behaviour states in bouts, a speed that depends on the state,
//! and cells whose rate follows the state, the speed, both or neither.
//!
//! * States: a chain over `n_states` exclusive states; each frame the current
//!   bout ends with probability `dt / bout_s` and the next state is drawn
//!   uniformly from the others, so bouts last an exponential time of mean
//!   `bout_s`.
//! * Speed: `max(0, μ_s + z)`, with `μ_s` the mean speed of the current
//!   state and `z` an Ornstein-Uhlenbeck process of standard deviation
//!   `speed_sd_cm_s` and time constant `speed_tau_s`. States with different
//!   means confound speed with state.
//! * Rate of cell `c`: `r_c (1 + a_c [s = s_c]) (1 + b_c v / v̄) / (1 + b_c)`,
//!   with `r_c` log-normal around the base rate, `a_c` the state gain for
//!   its state `s_c` (−1 silences it there), `b_c` the speed gain and `v̄`
//!   the session's mean speed (so the speed factor averages about 1).
//! * Firing and activity: the regimes and activity kinds of
//!   [`crate::simulate`], drawn the same way.
//!
//! Every draw comes from the [`StreamKind::Simulation`] stream of the seed
//! under the analysis id [`AUROC_ANALYSIS_ID`]: surrogate 0 is the
//! behaviour, surrogate `1 + c` is cell `c`, so adding cells leaves the
//! first ones unchanged.

use crate::auroc::AUROC_ANALYSIS_ID;
use crate::rng::{stream, StreamKind};
use crate::simulate::{normal, poisson, ActivityKind, Regime};
use crate::states::States;

/// A group of cells with the same tuning.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StateCellGroup {
    /// Cells in the group.
    pub n: usize,
    /// The state the cell is tuned to.
    pub state: usize,
    /// Rate change in that state, a multiple of the base rate (0 = none).
    pub state_gain: f64,
    /// Rate slope on speed, relative to the session's mean speed (0 = none).
    pub speed_gain: f64,
}

/// A simulated session of states, speed and cells.
#[derive(Clone, Debug, PartialEq)]
pub struct StateSimSpec {
    /// Seed of every draw.
    pub seed: u64,
    /// Frame rate, Hz.
    pub fs_hz: f64,
    /// Session length, s.
    pub duration_s: f64,
    /// Mean bout duration, s.
    pub bout_s: f64,
    /// Mean speed in each state, cm/s; its length is the number of states.
    pub speed_mean_cm_s: Vec<f64>,
    /// Standard deviation of the speed around its state's mean, cm/s.
    pub speed_sd_cm_s: f64,
    /// Time constant of the speed's fluctuations, s.
    pub speed_tau_s: f64,
    /// Median base rate, Hz.
    pub base_rate_hz: f64,
    /// Standard deviation of the log base rate.
    pub base_rate_log_sd: f64,
    /// The cells, group by group.
    pub groups: Vec<StateCellGroup>,
    /// How spikes are drawn.
    pub regime: Regime,
    /// What the activity is.
    pub activity: ActivityKind,
}

impl Default for StateSimSpec {
    fn default() -> Self {
        Self {
            seed: 0,
            fs_hz: 30.0,
            duration_s: 600.0,
            bout_s: 10.0,
            speed_mean_cm_s: vec![5.0, 5.0],
            speed_sd_cm_s: 4.0,
            speed_tau_s: 1.0,
            base_rate_hz: 0.5,
            base_rate_log_sd: 0.5,
            groups: vec![StateCellGroup {
                n: 20,
                state: 1,
                state_gain: 0.0,
                speed_gain: 0.0,
            }],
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
pub struct StateSession {
    /// Frame rate, Hz.
    pub fs_hz: f64,
    /// The state of each frame.
    pub state: Vec<usize>,
    /// The states as an analysis reads them (every frame scored).
    pub states: States,
    /// Speed per frame, cm/s.
    pub speed_cm_s: Vec<f64>,
    /// Activity, cells × frames, cell-major.
    pub activity: Vec<f64>,
    /// Cells.
    pub n_cells: usize,
    /// The planted tuning of each cell.
    pub tuning: Vec<StateCellGroup>,
}

/// Simulates `spec`.
pub fn simulate_states(spec: &StateSimSpec) -> StateSession {
    let n = (spec.duration_s * spec.fs_hz).round().max(0.0) as usize;
    let dt = 1.0 / spec.fs_hz;
    let k = spec.speed_mean_cm_s.len().max(1);
    let st = stream(spec.seed, AUROC_ANALYSIS_ID, StreamKind::Simulation);

    let mut beh = st.surrogate(0);
    let mut state = vec![0usize; n];
    let mut speed = vec![0.0; n];
    let mut s = (beh.next_f64() * k as f64) as usize % k;
    let decay = libm::exp(-dt / spec.speed_tau_s);
    let kick = spec.speed_sd_cm_s * libm::sqrt(1.0 - decay * decay);
    let mut z = spec.speed_sd_cm_s * normal(&mut beh);
    let p_leave = dt / spec.bout_s;
    for t in 0..n {
        if k > 1 && beh.next_f64() < p_leave {
            let step = 1 + (beh.next_f64() * (k - 1) as f64) as usize % (k - 1);
            s = (s + step) % k;
        }
        z = decay * z + kick * normal(&mut beh);
        state[t] = s;
        speed[t] = (spec.speed_mean_cm_s.get(s).copied().unwrap_or(0.0) + z).max(0.0);
    }
    let mean_speed = speed.iter().fold(0.0, |a, &v| a + v) / n.max(1) as f64;

    let tuning: Vec<StateCellGroup> = spec
        .groups
        .iter()
        .flat_map(|g| std::iter::repeat_n(*g, g.n))
        .collect();
    let n_cells = tuning.len();
    let mut activity = vec![0.0; n_cells * n];
    for (c, g) in tuning.iter().enumerate() {
        let mut rng = st.surrogate(1 + c as u32);
        let r0 = spec.base_rate_hz * libm::exp(spec.base_rate_log_sd * normal(&mut rng));
        let row = &mut activity[c * n..(c + 1) * n];
        let mut bursting = false;
        let mut calcium = 0.0;
        let ca_decay = match spec.activity {
            ActivityKind::Calcium { decay_s, .. } => libm::exp(-dt / decay_s),
            ActivityKind::Events => 0.0,
        };
        for t in 0..n {
            let in_state = if state[t] == g.state {
                g.state_gain
            } else {
                0.0
            };
            let v = if mean_speed > 0.0 {
                speed[t] / mean_speed
            } else {
                1.0
            };
            let rate =
                (r0 * (1.0 + in_state) * (1.0 + g.speed_gain * v) / (1.0 + g.speed_gain)).max(0.0);
            // The burst chain of `crate::simulate::Regime::MarkovBursts`.
            let spikes = match spec.regime {
                Regime::Poisson => poisson(&mut rng, rate * dt),
                Regime::MarkovBursts {
                    burst_s,
                    burst_rate_hz,
                } => {
                    let u = rng.next_f64();
                    bursting = if bursting {
                        u >= dt / burst_s
                    } else {
                        u < rate * dt / (burst_rate_hz * burst_s)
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
    let mut member = vec![0u8; k * n];
    for (t, &s) in state.iter().enumerate() {
        member[s * n + t] = 1;
    }
    StateSession {
        fs_hz: spec.fs_hz,
        states: States {
            n_frames: n,
            n_states: k,
            member,
            scored: vec![1; n],
        },
        state,
        speed_cm_s: speed,
        activity,
        n_cells,
        tuning,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(groups: Vec<StateCellGroup>) -> StateSimSpec {
        StateSimSpec {
            duration_s: 1800.0,
            base_rate_log_sd: 0.0,
            groups,
            regime: Regime::Poisson,
            ..StateSimSpec::default()
        }
    }

    fn group(state_gain: f64, speed_gain: f64) -> StateCellGroup {
        StateCellGroup {
            n: 10,
            state: 1,
            state_gain,
            speed_gain,
        }
    }

    #[test]
    fn bouts_have_their_mean_length_and_states_share_time() {
        let s = simulate_states(&spec(vec![group(0.0, 0.0)]));
        let switches = s.state.windows(2).filter(|w| w[0] != w[1]).count() as f64;
        let mean_bout = 1800.0 / (switches + 1.0);
        assert!((mean_bout - 10.0).abs() < 2.0, "{mean_bout}");
        let in1 = s.state.iter().filter(|&&v| v == 1).count() as f64 / s.state.len() as f64;
        assert!((in1 - 0.5).abs() < 0.12, "{in1}");
    }

    #[test]
    fn speed_follows_the_state_mean() {
        let mut sp = spec(vec![group(0.0, 0.0)]);
        sp.speed_mean_cm_s = vec![3.0, 9.0];
        let s = simulate_states(&sp);
        let mean_in = |k| {
            let v: Vec<f64> = (0..s.state.len())
                .filter(|&t| s.state[t] == k)
                .map(|t| s.speed_cm_s[t])
                .collect();
            v.iter().sum::<f64>() / v.len() as f64
        };
        assert!(mean_in(1) > mean_in(0) + 4.0);
        assert!(s.speed_cm_s.iter().all(|&v| v >= 0.0));
    }

    #[test]
    fn state_and_speed_cells_fire_as_planted() {
        let mut sp = spec(vec![group(3.0, 0.0), group(0.0, 4.0), group(0.0, 0.0)]);
        sp.speed_mean_cm_s = vec![3.0, 9.0];
        let s = simulate_states(&sp);
        let n = s.state.len();
        let rate = |c: usize, keep: &dyn Fn(usize) -> bool| {
            let f: Vec<usize> = (0..n).filter(|&t| keep(t)).collect();
            f.iter().map(|&t| s.activity[c * n + t]).sum::<f64>() / f.len() as f64 * 30.0
        };
        for c in 0..10 {
            let ratio = rate(c, &|t| s.state[t] == 1) / rate(c, &|t| s.state[t] == 0);
            assert!((ratio - 4.0).abs() < 1.0, "state cell {c}: {ratio}");
        }
        let fast = |t: usize| s.speed_cm_s[t] > 8.0;
        for c in 10..20 {
            assert!(
                rate(c, &fast) > 1.5 * rate(c, &|t| !fast(t)),
                "speed cell {c}"
            );
        }
        for c in 20..30 {
            let all = rate(c, &|_| true);
            assert!((all - 0.5).abs() < 0.1, "untuned cell {c}: {all}");
        }
    }

    #[test]
    fn cells_do_not_depend_on_later_cells() {
        let a = spec(vec![group(1.0, 1.0)]);
        let mut b = a.clone();
        b.groups.push(group(0.0, 0.0));
        let (sa, sb) = (simulate_states(&a), simulate_states(&b));
        assert_eq!(sa.activity[..], sb.activity[..sa.activity.len()]);
        assert_eq!(sa.speed_cm_s, sb.speed_cm_s);
    }
}

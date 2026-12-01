//! A planted event-response simulator for the PETH tests and
//! `tools/cabana-eval`: event times, cells whose rate changes after each
//! event (excited or inhibited, with a latency), untuned cells, an optional
//! slow drift shared by every cell's rate and by the event rate, and the
//! activity under the firing regimes of [`crate::simulate`].
//!
//! * Events: `Random` events follow a dead time of `min_iti_s` after each
//!   event and then a hazard of `1 / (mean_iti_s − min_iti_s)` per second,
//!   times `exp(coupling · d(t))` under a drift; `Periodic` events come every
//!   `iti_s` with a uniform jitter of ± `jitter_s` (TTL-like trains).
//! * Drift: `d(t) = sin(2π t / period_s + φ)`, `φ` uniform. Every cell's rate
//!   is multiplied by `exp(depth · d(t))`; with a positive `coupling` events
//!   come more often while the activity is high, without any response.
//! * Rate of a cell of group `g` at frame `t`: `r_c · drift(t) · (1 + gain_g)`
//!   while `t` lies in `[e + latency_g, e + latency_g + duration_g)` for some
//!   event `e`, else `r_c · drift(t)`; `r_c` log-normal around the base rate.
//!   `gain > 0` is an excited cell, `−1 ≤ gain < 0` an inhibited one.
//! * Firing and activity: [`Regime`] and [`ActivityKind`] as in
//!   [`crate::simulate`].
//!
//! Every draw comes from the [`StreamKind::Simulation`] stream of the spec's
//! seed and [`EVENT_SIM_ANALYSIS`]: surrogate 0 is the events and the drift
//! phase, surrogate `1 + c` is cell `c`, so adding cells leaves the first
//! ones unchanged. Transcendentals come from `libm`.

use crate::rng::{stream, StreamKind};
use crate::simulate::{normal, poisson, ActivityKind, Regime};

/// The analysis coordinate of the simulator's stream, distinct from the place
/// simulator's (0).
pub const EVENT_SIM_ANALYSIS: u32 = 1;

/// When events happen.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum EventTiming {
    /// A dead time, then a constant hazard (times the drift's coupling).
    Random {
        /// Mean interval between events without drift, s.
        mean_iti_s: f64,
        /// Shortest interval between events, s.
        min_iti_s: f64,
    },
    /// Every `iti_s`, each moved by a uniform jitter in `[−jitter_s, jitter_s]`.
    Periodic {
        /// Interval, s.
        iti_s: f64,
        /// Largest jitter, s.
        jitter_s: f64,
    },
}

/// A slow modulation shared by every cell's rate and the event rate.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Drift {
    /// Period of the sine, s.
    pub period_s: f64,
    /// Log-rate amplitude of the cells' modulation.
    pub depth: f64,
    /// Log-hazard amplitude of the events' modulation.
    pub coupling: f64,
}

/// A group of cells with the same response.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ResponseGroup {
    /// Cells in the group.
    pub n: usize,
    /// Rate change during the response, as a multiple of the rate: `> 0`
    /// excited, in `[−1, 0)` inhibited, 0 untuned.
    pub gain: f64,
    /// Delay of the response after the event, s.
    pub latency_s: f64,
    /// Length of the response, s.
    pub duration_s: f64,
}

/// A simulated session with events.
#[derive(Clone, Debug, PartialEq)]
pub struct EventSimSpec {
    /// Seed of every draw.
    pub seed: u64,
    /// Frame rate, Hz.
    pub fs_hz: f64,
    /// Session length, s.
    pub duration_s: f64,
    /// When events happen.
    pub timing: EventTiming,
    /// The slow drift, if any.
    pub drift: Option<Drift>,
    /// Median base rate, Hz.
    pub base_rate_hz: f64,
    /// Standard deviation of the log base rate.
    pub base_rate_log_sd: f64,
    /// The cells, group by group.
    pub groups: Vec<ResponseGroup>,
    /// How spikes are drawn.
    pub regime: Regime,
    /// What the activity is.
    pub activity: ActivityKind,
}

impl Default for EventSimSpec {
    fn default() -> Self {
        Self {
            seed: 0,
            fs_hz: 30.0,
            duration_s: 600.0,
            timing: EventTiming::Random {
                mean_iti_s: 20.0,
                min_iti_s: 10.0,
            },
            drift: None,
            base_rate_hz: 0.5,
            base_rate_log_sd: 0.5,
            groups: vec![
                ResponseGroup {
                    n: 20,
                    gain: 0.0,
                    latency_s: 0.0,
                    duration_s: 0.0,
                },
                ResponseGroup {
                    n: 20,
                    gain: 4.0,
                    latency_s: 0.3,
                    duration_s: 1.0,
                },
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
pub struct EventSimSession {
    /// Frame rate, Hz.
    pub fs_hz: f64,
    /// Neural frame times, s (`t / fs`).
    pub neural_t: Vec<f64>,
    /// Event times, s, ascending.
    pub events_s: Vec<f64>,
    /// Activity, cells × frames, cell-major.
    pub activity: Vec<f64>,
    /// Cells.
    pub n_cells: usize,
    /// Planted gain per cell (0 = untuned).
    pub gain: Vec<f64>,
    /// Planted latency per cell, s.
    pub latency_s: Vec<f64>,
}

/// Simulates `spec`.
pub fn simulate_events(spec: &EventSimSpec) -> EventSimSession {
    let n = (spec.duration_s * spec.fs_hz).round().max(0.0) as usize;
    let dt = 1.0 / spec.fs_hz;
    let st = stream(spec.seed, EVENT_SIM_ANALYSIS, StreamKind::Simulation);
    let mut ev_rng = st.surrogate(0);
    let phase = std::f64::consts::TAU * ev_rng.next_f64();
    let d: Vec<f64> = match spec.drift {
        Some(dr) => (0..n)
            .map(|t| libm::sin(std::f64::consts::TAU * t as f64 * dt / dr.period_s + phase))
            .collect(),
        None => vec![0.0; n],
    };
    let mut events = Vec::new();
    match spec.timing {
        EventTiming::Random {
            mean_iti_s,
            min_iti_s,
        } => {
            let hazard = 1.0 / (mean_iti_s - min_iti_s).max(dt);
            let coupling = spec.drift.map_or(0.0, |dr| dr.coupling);
            let mut ready_at = min_iti_s;
            for (t, &drift_t) in d.iter().enumerate() {
                let time = t as f64 * dt;
                let u = ev_rng.next_f64();
                if time < ready_at {
                    continue;
                }
                if u < hazard * dt * libm::exp(coupling * drift_t) {
                    events.push(time);
                    ready_at = time + min_iti_s;
                }
            }
        }
        EventTiming::Periodic { iti_s, jitter_s } => {
            let mut k = 1.0;
            while k * iti_s < spec.duration_s {
                let jitter = (2.0 * ev_rng.next_f64() - 1.0) * jitter_s;
                events.push(k * iti_s + jitter);
                k += 1.0;
            }
        }
    }
    let event_frames: Vec<usize> = events
        .iter()
        .map(|&e| (e * spec.fs_hz).round() as usize)
        .collect();

    let mut gains = Vec::new();
    let mut lats = Vec::new();
    let mut windows: Vec<Vec<bool>> = Vec::new();
    for g in &spec.groups {
        let mut w = vec![false; n];
        if g.gain != 0.0 {
            let lo = (g.latency_s * spec.fs_hz).round() as usize;
            let len = (g.duration_s * spec.fs_hz).round() as usize;
            for &e in &event_frames {
                let (a, b) = ((e + lo).min(n), (e + lo + len).min(n));
                w[a..b].fill(true);
            }
        }
        for _ in 0..g.n {
            gains.push(g.gain);
            lats.push(g.latency_s);
            windows.push(w.clone());
        }
    }
    let n_cells = gains.len();
    let depth = spec.drift.map_or(0.0, |dr| dr.depth);
    let drift_mult: Vec<f64> = d.iter().map(|&x| libm::exp(depth * x)).collect();
    let ca_decay = match spec.activity {
        ActivityKind::Calcium { decay_s, .. } => libm::exp(-dt / decay_s),
        ActivityKind::Events => 0.0,
    };
    let mut activity = vec![0.0; n_cells * n];
    for c in 0..n_cells {
        let mut rng = st.surrogate(1 + c as u32);
        let r0 = spec.base_rate_hz * libm::exp(spec.base_rate_log_sd * normal(&mut rng));
        let row = &mut activity[c * n..(c + 1) * n];
        let mut bursting = false;
        let mut calcium = 0.0;
        for t in 0..n {
            let resp = if windows[c][t] { 1.0 + gains[c] } else { 1.0 };
            let rate = r0 * drift_mult[t] * resp.max(0.0);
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
    EventSimSession {
        fs_hz: spec.fs_hz,
        neural_t: (0..n).map(|t| t as f64 * dt).collect(),
        events_s: events,
        activity,
        n_cells,
        gain: gains,
        latency_s: lats,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rate(s: &EventSimSession, c: usize, frames: impl Iterator<Item = usize>) -> f64 {
        let n = s.neural_t.len();
        let (mut sum, mut k) = (0.0, 0.0);
        for t in frames {
            sum += s.activity[c * n + t];
            k += 1.0;
        }
        sum / k * s.fs_hz
    }

    #[test]
    fn random_events_keep_their_dead_time_and_mean_interval() {
        let s = simulate_events(&EventSimSpec {
            duration_s: 3000.0,
            ..EventSimSpec::default()
        });
        let iti: Vec<f64> = s.events_s.windows(2).map(|w| w[1] - w[0]).collect();
        assert!(iti.iter().all(|&d| d >= 10.0 - 1e-9));
        let mean = iti.iter().sum::<f64>() / iti.len() as f64;
        assert!((mean - 20.0).abs() < 2.0, "{mean}");
    }

    #[test]
    fn periodic_events_are_jittered_around_the_grid() {
        let s = simulate_events(&EventSimSpec {
            timing: EventTiming::Periodic {
                iti_s: 30.0,
                jitter_s: 2.0,
            },
            ..EventSimSpec::default()
        });
        assert_eq!(s.events_s.len(), 19);
        for (i, &e) in s.events_s.iter().enumerate() {
            assert!((e - 30.0 * (i + 1) as f64).abs() <= 2.0);
        }
    }

    #[test]
    fn excited_and_inhibited_cells_change_rate_after_events() {
        let mk = |gain| ResponseGroup {
            n: 10,
            gain,
            latency_s: 0.5,
            duration_s: 2.0,
        };
        let s = simulate_events(&EventSimSpec {
            duration_s: 3000.0,
            base_rate_hz: 2.0,
            base_rate_log_sd: 0.0,
            regime: Regime::Poisson,
            groups: vec![mk(3.0), mk(-0.9)],
            ..EventSimSpec::default()
        });
        let n = s.neural_t.len();
        let fs = s.fs_hz;
        let inside = |c| {
            let frames: Vec<usize> = s
                .events_s
                .iter()
                .flat_map(|&e| {
                    let a = ((e + 0.5) * fs).round() as usize;
                    a..(a + 60).min(n)
                })
                .collect();
            rate(&s, c, frames.into_iter())
        };
        let all = |c| rate(&s, c, 0..n);
        for c in 0..10 {
            assert!(inside(c) > 3.0 * all(c), "excited {c}");
        }
        for c in 10..20 {
            assert!(inside(c) < 0.4 * all(c), "inhibited {c}");
        }
    }

    #[test]
    fn coupled_drift_puts_events_where_activity_is_high() {
        let s = simulate_events(&EventSimSpec {
            duration_s: 6000.0,
            drift: Some(Drift {
                period_s: 120.0,
                depth: 1.0,
                coupling: 2.0,
            }),
            timing: EventTiming::Random {
                mean_iti_s: 10.0,
                min_iti_s: 2.0,
            },
            regime: Regime::Poisson,
            groups: vec![ResponseGroup {
                n: 20,
                gain: 0.0,
                latency_s: 0.0,
                duration_s: 0.0,
            }],
            ..EventSimSpec::default()
        });
        let n = s.neural_t.len();
        let near: Vec<usize> = s
            .events_s
            .iter()
            .flat_map(|&e| {
                let a = (e * s.fs_hz) as usize;
                a.saturating_sub(30)..(a + 30).min(n)
            })
            .collect();
        let (mut r_near, mut r_all) = (0.0, 0.0);
        for c in 0..20 {
            r_near += rate(&s, c, near.iter().copied());
            r_all += rate(&s, c, 0..n);
        }
        assert!(r_near > 1.3 * r_all, "{r_near} {r_all}");
    }

    #[test]
    fn cells_do_not_depend_on_later_cells() {
        let a = EventSimSpec::default();
        let mut b = a.clone();
        b.groups.push(ResponseGroup {
            n: 3,
            gain: -0.5,
            latency_s: 0.0,
            duration_s: 1.0,
        });
        let (sa, sb) = (simulate_events(&a), simulate_events(&b));
        assert_eq!(sa.events_s, sb.events_s);
        assert_eq!(sa.activity[..], sb.activity[..sa.activity.len()]);
    }
}

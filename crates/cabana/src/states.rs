//! Behaviour states on the neural frames, and the frame groups of the
//! comparisons an analysis makes between them.
//!
//! A [`States`] value holds, per neural frame, which states hold and whether
//! the frame is scored at all. It is built from bouts (labelled stretches of
//! time, the `epochs` of a `calab-behavior` artifact) or from labels per
//! frame (its `frame_labels`), on either clock: camera times go through the
//! session's [`Clock`] here, so every caller converts them the same way.
//!
//! A [`Comparison`] turns states into two groups of frames ([`rank::POS`],
//! [`rank::NEG`]) under an [`Overlap`] policy for frames in more than one
//! state. Unscored frames are in no group.

use std::fmt;

use crate::kernels::rank::{NEG, OUT, POS};
use crate::preprocess::clock::check_increasing;
use crate::preprocess::{resample_labels, Clock, NO_LABEL};

/// Why states or groups cannot be made.
#[derive(Clone, Debug, PartialEq)]
pub enum StatesError {
    /// Inputs that do not fit together.
    Input(String),
    /// A frame is in two states under [`Overlap::Error`].
    Overlap {
        /// The first such frame.
        frame: usize,
    },
}

impl fmt::Display for StatesError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Input(m) => f.write_str(m),
            Self::Overlap { frame } => write!(
                f,
                "frame {frame} is in more than one state; choose an overlap policy \
                 that allows or excludes overlapping frames"
            ),
        }
    }
}

impl std::error::Error for StatesError {}

/// The clock of a series' times.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TimeBase {
    /// The behaviour camera's clock: converted with the session's [`Clock`].
    Camera,
    /// The neural (miniscope) clock.
    Neural,
}

/// One labelled stretch of time, `[start_s, stop_s)`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bout {
    /// Index of the state the bout belongs to.
    pub state: usize,
    /// Start, s.
    pub start_s: f64,
    /// Stop, s; at or after `start_s`.
    pub stop_s: f64,
}

/// Which states hold at each neural frame.
#[derive(Clone, Debug, PartialEq)]
pub struct States {
    /// Frames.
    pub n_frames: usize,
    /// States.
    pub n_states: usize,
    /// `member[s · n_frames + t]` is 1 when state `s` holds at frame `t`.
    pub member: Vec<u8>,
    /// 1 where the frame is scored; an unscored frame is in no group.
    pub scored: Vec<u8>,
}

impl States {
    /// Checks the lengths of `member` and `scored`.
    pub fn new(n_states: usize, member: Vec<u8>, scored: Vec<u8>) -> Result<Self, StatesError> {
        let n_frames = scored.len();
        if member.len() != n_states * n_frames {
            return Err(StatesError::Input(format!(
                "{} membership values are not {n_states} behaviors of {n_frames} frames",
                member.len()
            )));
        }
        Ok(Self {
            n_frames,
            n_states,
            member,
            scored,
        })
    }

    /// Whether state `s` holds at frame `t`.
    pub fn holds(&self, s: usize, t: usize) -> bool {
        self.member[s * self.n_frames + t] != 0
    }

    /// States that hold at frame `t`.
    pub fn count_at(&self, t: usize) -> usize {
        (0..self.n_states).filter(|&s| self.holds(s, t)).count()
    }

    /// States from bouts. A frame at time `t` (s, neural clock) is in a bout
    /// when `start_s ≤ t < stop_s` after conversion to the neural clock: a
    /// bout of zero length covers no frame, a bout partly outside the session
    /// covers the frames inside it. Every frame is scored.
    pub fn from_bouts(
        frame_t: &[f64],
        n_states: usize,
        bouts: &[Bout],
        base: TimeBase,
        clock: Clock,
    ) -> Result<Self, StatesError> {
        check_increasing("frame times", frame_t).map_err(|e| StatesError::Input(e.to_string()))?;
        let n = frame_t.len();
        let mut member = vec![0u8; n_states * n];
        for (i, b) in bouts.iter().enumerate() {
            if b.state >= n_states {
                return Err(StatesError::Input(format!(
                    "bout {i} is in behavior {} of {n_states}",
                    b.state
                )));
            }
            let (start, stop) = match base {
                TimeBase::Neural => (b.start_s, b.stop_s),
                TimeBase::Camera => (clock.to_neural(b.start_s), clock.to_neural(b.stop_s)),
            };
            if !(start.is_finite() && stop.is_finite() && stop >= start) {
                return Err(StatesError::Input(format!(
                    "bout {i} is not a finite stretch with its stop at or after its start"
                )));
            }
            let lo = frame_t.partition_point(|&t| t < start);
            let hi = frame_t.partition_point(|&t| t < stop);
            member[b.state * n + lo..b.state * n + hi].fill(1);
        }
        Self::new(n_states, member, vec![1; n])
    }

    /// States from one label per sample, the sample times on `base`'s clock:
    /// label `s` in `0..n_states` puts the frame in state `s`;
    /// [`NO_LABEL`] (or no sample within `max_gap_s` before the frame) leaves
    /// it unscored. Each frame takes the last sample at or before it
    /// ([`resample_labels`]), so the states are exclusive.
    pub fn from_labels(
        frame_t: &[f64],
        n_states: usize,
        sample_t: &[f64],
        labels: &[i32],
        base: TimeBase,
        clock: Clock,
        max_gap_s: f64,
    ) -> Result<Self, StatesError> {
        if let Some(&bad) = labels
            .iter()
            .find(|&&l| l != NO_LABEL && !(0..n_states as i64).contains(&i64::from(l)))
        {
            return Err(StatesError::Input(format!(
                "label {bad} is not a behavior of {n_states}"
            )));
        }
        let t: Vec<f64> = match base {
            TimeBase::Neural => sample_t.to_vec(),
            TimeBase::Camera => sample_t.iter().map(|&t| clock.to_neural(t)).collect(),
        };
        let per_frame = resample_labels(&t, labels, frame_t, max_gap_s)
            .map_err(|e| StatesError::Input(e.to_string()))?;
        let n = frame_t.len();
        let mut member = vec![0u8; n_states * n];
        let mut scored = vec![0u8; n];
        for (f, &l) in per_frame.iter().enumerate() {
            if l != NO_LABEL {
                member[l as usize * n + f] = 1;
                scored[f] = 1;
            }
        }
        Self::new(n_states, member, scored)
    }
}

/// What a comparison sets against what.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Comparison {
    /// The frames of the state against every other scored frame (other
    /// states' frames and frames in no state).
    VsRest(usize),
    /// The frames of state `a` against the frames of state `b`.
    Pair(usize, usize),
}

/// What happens to a frame in more than one state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Overlap {
    /// States keep their frames: a frame in A and B counts as A in "A vs
    /// rest" and as B in "B vs rest"; "A vs B" leaves it out, since a frame
    /// cannot be in both groups.
    Allow,
    /// Frames in more than one state are left out of every comparison.
    Exclude,
    /// A frame in more than one state is an error.
    Error,
}

/// The group code of each frame for `comparison` ([`POS`], [`NEG`],
/// [`OUT`]) under `overlap`, and the sizes of the two groups.
pub fn groups(
    states: &States,
    comparison: Comparison,
    overlap: Overlap,
) -> Result<(Vec<u8>, u32, u32), StatesError> {
    let n = states.n_frames;
    let check = |s: usize| {
        if s >= states.n_states {
            Err(StatesError::Input(format!(
                "behavior {s} is not one of {}",
                states.n_states
            )))
        } else {
            Ok(())
        }
    };
    match comparison {
        Comparison::VsRest(a) => check(a)?,
        Comparison::Pair(a, b) => {
            check(a)?;
            check(b)?;
            if a == b {
                return Err(StatesError::Input(format!(
                    "behavior {a} cannot be compared with itself"
                )));
            }
        }
    }
    let mut g = vec![OUT; n];
    let (mut n_pos, mut n_neg) = (0u32, 0u32);
    for (t, code) in g.iter_mut().enumerate() {
        if states.scored[t] == 0 {
            continue;
        }
        let multi = states.count_at(t) > 1;
        if multi {
            match overlap {
                Overlap::Error => return Err(StatesError::Overlap { frame: t }),
                Overlap::Exclude => continue,
                Overlap::Allow => {}
            }
        }
        *code = match comparison {
            Comparison::VsRest(a) => {
                if states.holds(a, t) {
                    POS
                } else {
                    NEG
                }
            }
            Comparison::Pair(a, b) => match (states.holds(a, t), states.holds(b, t)) {
                (true, false) => POS,
                (false, true) => NEG,
                _ => OUT,
            },
        };
        match *code {
            POS => n_pos += 1,
            NEG => n_neg += 1,
            _ => {}
        }
    }
    Ok((g, n_pos, n_neg))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: Clock = Clock {
        offset_s: 0.0,
        scale: 1.0,
    };

    fn t(n: usize) -> Vec<f64> {
        (0..n).map(|i| i as f64 * 0.5).collect()
    }

    #[test]
    fn bouts_are_half_open_and_clipped_to_the_session() {
        // Frames at 0, 0.5, ..., 3.5 s.
        let bouts = [
            Bout {
                state: 0,
                start_s: 0.5,
                stop_s: 1.5,
            },
            // Zero length: no frame.
            Bout {
                state: 1,
                start_s: 2.0,
                stop_s: 2.0,
            },
            // Starts before the session.
            Bout {
                state: 1,
                start_s: -5.0,
                stop_s: 0.6,
            },
            // Ends after it.
            Bout {
                state: 0,
                start_s: 3.2,
                stop_s: 99.0,
            },
        ];
        let s = States::from_bouts(&t(8), 2, &bouts, TimeBase::Neural, ID).unwrap();
        assert_eq!(&s.member[..8], &[0, 1, 1, 0, 0, 0, 0, 1]);
        assert_eq!(&s.member[8..], &[1, 1, 0, 0, 0, 0, 0, 0]);
        assert!(s.scored.iter().all(|&v| v == 1));
    }

    #[test]
    fn camera_times_go_through_the_clock() {
        // Neural = 2 × (camera − 1): camera [1.25, 1.75) is neural [0.5, 1.5).
        let clock = Clock {
            offset_s: 1.0,
            scale: 2.0,
        };
        let b = [Bout {
            state: 0,
            start_s: 1.25,
            stop_s: 1.75,
        }];
        let s = States::from_bouts(&t(4), 1, &b, TimeBase::Camera, clock).unwrap();
        assert_eq!(s.member, vec![0, 1, 1, 0]);
    }

    #[test]
    fn bad_bouts_are_errors() {
        let b = [Bout {
            state: 0,
            start_s: 2.0,
            stop_s: 1.0,
        }];
        assert!(States::from_bouts(&t(4), 1, &b, TimeBase::Neural, ID).is_err());
        let b = [Bout {
            state: 3,
            start_s: 0.0,
            stop_s: 1.0,
        }];
        assert!(States::from_bouts(&t(4), 1, &b, TimeBase::Neural, ID).is_err());
    }

    #[test]
    fn labels_step_and_leave_gaps_unscored() {
        // Samples at 0, 1, 3 s (labels 0, 1, NO_LABEL); frames every 0.5 s.
        let s = States::from_labels(
            &t(8),
            2,
            &[0.0, 1.0, 3.0],
            &[0, 1, NO_LABEL],
            TimeBase::Neural,
            ID,
            1.0,
        )
        .unwrap();
        // Frames 0..1: label 0; 1..=2 s: label 1; 2.5 s: more than 1 s after
        // the sample at 1 s; 3 s and later: NO_LABEL.
        assert_eq!(s.scored, vec![1, 1, 1, 1, 1, 0, 0, 0]);
        assert_eq!(&s.member[..8], &[1, 1, 0, 0, 0, 0, 0, 0]);
        assert_eq!(&s.member[8..], &[0, 0, 1, 1, 1, 0, 0, 0]);
        assert!(States::from_labels(&t(2), 2, &[0.0], &[2], TimeBase::Neural, ID, 1.0).is_err());
    }

    fn overlapping() -> States {
        // Frame: 0 none, 1 A, 2 A+B, 3 B, 4 unscored A.
        States::new(2, vec![0, 1, 1, 0, 1, 0, 0, 1, 1, 0], vec![1, 1, 1, 1, 0]).unwrap()
    }

    #[test]
    fn overlap_policies() {
        let s = overlapping();
        let (g, p, q) = groups(&s, Comparison::VsRest(0), Overlap::Allow).unwrap();
        assert_eq!((g, p, q), (vec![NEG, POS, POS, NEG, OUT], 2, 2));
        let (g, ..) = groups(&s, Comparison::Pair(0, 1), Overlap::Allow).unwrap();
        assert_eq!(g, vec![OUT, POS, OUT, NEG, OUT]);
        let (g, p, q) = groups(&s, Comparison::VsRest(1), Overlap::Exclude).unwrap();
        assert_eq!((g, p, q), (vec![NEG, NEG, OUT, POS, OUT], 1, 2));
        assert_eq!(
            groups(&s, Comparison::VsRest(0), Overlap::Error),
            Err(StatesError::Overlap { frame: 2 })
        );
        assert!(groups(&s, Comparison::Pair(1, 1), Overlap::Allow).is_err());
        assert!(groups(&s, Comparison::VsRest(2), Overlap::Allow).is_err());
    }
}

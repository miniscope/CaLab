//! The bout-shuffle plan: every bout of every behavior re-placed at a random
//! onset, the neural data untouched (the CaBaNA framework's `bout_shuffle`).
//!
//! A bout is a maximal run of frames in one state. A bout with at least half
//! of its frames scored is moved; the others stay where they are. Moved
//! bouts are placed longest first (ties in state order, then by onset), each
//! at a random onset where it fits entirely in scored frames that no placed
//! bout occupies, at least `gap` frames from them. If there is no such onset
//! the gap is dropped; if there is still none the bout goes at a random onset
//! inside the span of scored frames, overlapping others. When no frame is in
//! two states, the surrogate keeps that: all states share one occupancy, and
//! a forced overlap overwrites the earlier bout's frames. Otherwise each
//! state has its own occupancy.
//!
//! The plan is the onset of every moved bout in every surrogate, drawn from
//! the [`StreamKind::BoutPlacement`] stream; surrogate `i` draws from
//! `stream.surrogate(i)`.
//!
//! Differences from the framework: the random onsets come from the port's
//! counter-based stream, so surrogates differ draw for draw; the set of
//! onsets each draw chooses from is the framework's (`_free_starts` of
//! `_dilate`, checked against it). The framework warns once when a bout had
//! to overlap; the plan counts the surrogates where one did.
//!
//! [`StreamKind::BoutPlacement`]: crate::rng::StreamKind::BoutPlacement

use crate::rng::{Rng, Stream};
use crate::states::States;

/// One bout: its state, first frame and length.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BoutRun {
    /// The state.
    pub state: usize,
    /// First frame.
    pub start: usize,
    /// Frames.
    pub len: usize,
}

/// A bout-shuffle plan.
#[derive(Clone, Debug, PartialEq)]
pub struct BoutPlan {
    /// Frames.
    pub n_frames: usize,
    /// States.
    pub n_states: usize,
    /// Whether one occupancy is shared by all states: no two states overlap
    /// in a scored frame.
    pub exclusive: bool,
    /// Bouts that stay where they are.
    pub fixed: Vec<BoutRun>,
    /// Bouts that move, in placement order (their `start` is the observed one).
    pub moved: Vec<BoutRun>,
    /// Onsets, `[surrogate][moved bout]`.
    pub onsets: Vec<u32>,
    /// Surrogates in which some bout had to overlap another.
    pub n_overlapped: u32,
}

/// Maximal runs of `true` in `x`, as `(start, len)`.
fn runs(x: impl Iterator<Item = bool>) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut open: Option<usize> = None;
    let mut n = 0;
    for (t, v) in x.enumerate() {
        match (v, open) {
            (true, None) => open = Some(t),
            (false, Some(s)) => {
                out.push((s, t - s));
                open = None;
            }
            _ => {}
        }
        n = t + 1;
    }
    if let Some(s) = open {
        out.push((s, n - s));
    }
    out
}

/// `occupied` grown by `gap` frames on each side (the framework's `_dilate`):
/// frame `t` is set when some frame in `[t − gap, t + gap]` is occupied.
pub fn dilate(occupied: &[bool], gap: usize, out: &mut Vec<bool>) {
    let n = occupied.len();
    out.clear();
    if gap == 0 {
        out.extend_from_slice(occupied);
        return;
    }
    let mut cs = Vec::with_capacity(n + 1);
    cs.push(0u32);
    for &v in occupied {
        cs.push(cs[cs.len() - 1] + u32::from(v));
    }
    out.extend((0..n).map(|t| cs[(t + gap + 1).min(n)] > cs[t.saturating_sub(gap)]));
}

/// Every onset `s` with `free[s..s + len]` all true (the framework's
/// `_free_starts`).
pub fn free_starts(free: &[bool], len: usize, out: &mut Vec<u32>) {
    out.clear();
    if len == 0 || len > free.len() {
        return;
    }
    let mut run = 0usize;
    for (t, &f) in free.iter().enumerate() {
        run = if f { run + 1 } else { 0 };
        if run >= len {
            out.push((t + 1 - len) as u32);
        }
    }
}

/// Working buffers of one placement.
#[derive(Default)]
struct Buffers {
    grown: Vec<bool>,
    free: Vec<bool>,
    starts: Vec<u32>,
}

/// A random onset for a bout of `len` frames; and whether it overlaps.
fn place(
    len: usize,
    occupied: &[bool],
    scored: &[bool],
    span: (usize, usize),
    gap: usize,
    rng: &mut Rng,
    b: &mut Buffers,
) -> (usize, bool) {
    let n = occupied.len();
    if len <= n {
        for g in [gap, 0] {
            dilate(occupied, g, &mut b.grown);
            b.free.clear();
            b.free
                .extend(b.grown.iter().zip(scored).map(|(&o, &m)| !o && m));
            free_starts(&b.free, len, &mut b.starts);
            if !b.starts.is_empty() {
                let i = rng.below(b.starts.len() as u64) as usize;
                return (b.starts[i] as usize, false);
            }
        }
    }
    let (lo, hi) = span;
    if hi - lo <= len {
        return (lo.min(n.saturating_sub(len)), true);
    }
    (lo + rng.below((hi - len + 1 - lo) as u64) as usize, true)
}

impl BoutPlan {
    /// The plan of `n_shuffles` surrogates of `states` with bouts kept `gap`
    /// frames apart where there is room.
    pub fn new(stream: &Stream, states: &States, gap: usize, n_shuffles: u32) -> Self {
        let n = states.n_frames;
        let scored: Vec<bool> = states.scored.iter().map(|&v| v != 0).collect();
        let first = scored.iter().position(|&v| v);
        let span = match first {
            Some(lo) => (lo, scored.iter().rposition(|&v| v).unwrap_or(lo) + 1),
            None => (0, n),
        };
        // Only scored frames count, as for the overlap policy: states that
        // overlap only where nothing is scored must not overlap in surrogates.
        let exclusive = (0..n).all(|t| !scored[t] || states.count_at(t) <= 1);
        let (mut fixed, mut moved) = (Vec::new(), Vec::new());
        for s in 0..states.n_states {
            for (start, len) in runs((0..n).map(|t| states.holds(s, t))) {
                let inside = scored[start..start + len].iter().filter(|&&v| v).count();
                let bout = BoutRun {
                    state: s,
                    start,
                    len,
                };
                if 2 * inside >= len {
                    moved.push(bout);
                } else {
                    fixed.push(bout);
                }
            }
        }
        // Longest first; the sort is stable, so ties keep state and onset order.
        moved.sort_by_key(|b| std::cmp::Reverse(b.len));

        let n_occ = if exclusive { 1 } else { states.n_states };
        let mut base = vec![false; n_occ * n];
        for b in &fixed {
            let o = if exclusive { 0 } else { b.state };
            base[o * n + b.start..o * n + b.start + b.len].fill(true);
        }
        let mut onsets = Vec::with_capacity(n_shuffles as usize * moved.len());
        let mut n_overlapped = 0;
        let mut occ = base.clone();
        let mut buf = Buffers::default();
        for i in 0..n_shuffles {
            occ.copy_from_slice(&base);
            let mut rng = stream.surrogate(i);
            let mut over = false;
            for b in &moved {
                let o = if exclusive { 0 } else { b.state };
                let row = &mut occ[o * n..(o + 1) * n];
                let (start, ov) = place(b.len, row, &scored, span, gap, &mut rng, &mut buf);
                over |= ov;
                let end = (start + b.len).min(n);
                row[start..end].fill(true);
                onsets.push(start as u32);
            }
            n_overlapped += u32::from(over);
        }
        Self {
            n_frames: n,
            n_states: states.n_states,
            exclusive,
            fixed,
            moved,
            onsets,
            n_overlapped,
        }
    }

    /// Surrogates in the plan.
    pub fn n_shuffles(&self) -> usize {
        self.onsets.len().checked_div(self.moved.len()).unwrap_or(0)
    }

    /// The states of surrogate `i`, scored as `template`; with exclusive
    /// states a later bout overwrites the frames of an earlier one.
    pub fn states_of(&self, i: usize, template: &States) -> States {
        let n = self.n_frames;
        let mut member = vec![0u8; self.n_states * n];
        let mut put = |b: BoutRun| {
            let end = (b.start + b.len).min(n);
            if self.exclusive {
                for s in 0..self.n_states {
                    member[s * n + b.start..s * n + end].fill(0);
                }
            }
            member[b.state * n + b.start..b.state * n + end].fill(1);
        };
        for &b in &self.fixed {
            put(b);
        }
        let k = self.moved.len();
        for (j, &b) in self.moved.iter().enumerate() {
            put(BoutRun {
                start: self.onsets[i * k + j] as usize,
                ..b
            });
        }
        States {
            n_frames: n,
            n_states: self.n_states,
            member,
            scored: template.scored.clone(),
        }
    }

    /// FNV-1a hash of the onsets ([`super::plan_hash`]).
    pub fn hash(&self) -> u64 {
        super::plan_hash(&self.onsets)
    }
}

#[cfg(test)]
mod tests;

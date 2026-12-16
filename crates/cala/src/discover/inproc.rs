//! Discover on the frame-indexed schedule in one process: the app's slow worker and its visit
//! workers, with each visit run as it is handed out and its answer held until due, as
//! [`DiscoverSchedule`] says. `qc_eval` drives Discover this way, so its batch ends are the app's.
//!
//! The batch end (apply what is due, housekeep, hand out) and the stream's end (everything out,
//! then the drain: rounds of visits applied in slot order once all are back) follow the app's
//! `SlowRunner` (`frameSteps`, `barrierEnd`, `drainRound`), and a library is solved with from the
//! stream frame the app's fast loop adopts it at ([`ADOPT_LAG_FRAMES`]). The Rust half of the
//! app's determinism test checks the two give the same library.
//!
//! Look-back is not on this path: a host with look-back keeps its own (`qc_eval`'s runs per frame).

use std::collections::VecDeque;
use std::sync::Arc;

use super::schedule::{BatchHost, DiscoverSchedule, DueError, PACE_BATCH};
use super::{SlowLoop, VisitJob, VisitResult, VisitRunner};
use crate::trace::{Library, TraceError};

/// Forward buffers of the app's fast loop: batches in flight to the slow worker.
pub const FORWARD_BUFFERS: u32 = 2;

/// Frames from a library's batch end to the first stream frame solved with it: one batch more than
/// the forward buffers hold, so a library is never late (the app's `FastLoop.adoptFrame`).
pub const ADOPT_LAG_FRAMES: u32 = (FORWARD_BUFFERS + 1) * PACE_BATCH;

/// A slow loop's side of the visit protocol: the core loop, or the app's WASM wrapper.
pub trait JobLoop {
    /// The next tile visit as bytes, if one is due.
    fn take_job(&mut self) -> Option<Vec<u8>>;
    /// Apply a visit's result (bytes).
    fn apply_job(&mut self, result: &[u8]) -> Result<(), TraceError>;
    /// Trimming decisions, and a library when edits are due to be published.
    fn housekeep(&mut self) -> Result<Option<Arc<Library>>, TraceError>;
    /// The Discover visit cap is on: the stream's end drains the visits it allows.
    fn visit_cap_on(&self) -> bool;
}

/// Runs a visit job (bytes) and returns its result (bytes).
pub trait JobRunner {
    /// The result of one visit job.
    fn run(&mut self, job: &[u8]) -> Result<Vec<u8>, TraceError>;
}

impl JobLoop for SlowLoop {
    fn take_job(&mut self) -> Option<Vec<u8>> {
        self.take_job_bytes()
    }
    fn apply_job(&mut self, result: &[u8]) -> Result<(), TraceError> {
        SlowLoop::apply_job(self, VisitResult::from_bytes(result)?)
    }
    fn housekeep(&mut self) -> Result<Option<Arc<Library>>, TraceError> {
        SlowLoop::housekeep(self)
    }
    fn visit_cap_on(&self) -> bool {
        self.visit_rate_stats().rate > 0.0
    }
}

impl JobRunner for VisitRunner {
    fn run(&mut self, job: &[u8]) -> Result<Vec<u8>, TraceError> {
        Ok(VisitRunner::run(self, VisitJob::from_bytes(job)?)?.to_bytes())
    }
}

/// The visit answers of one process and the fast loop's libraries waiting for their frame.
#[derive(Default)]
pub struct InProcess {
    /// Per slot: the answer of the visit out on it.
    answers: Vec<Option<Vec<u8>>>,
    /// The workers of the visits posted and not yet answered, in post order.
    posted: Vec<u32>,
    /// Published libraries and the stream frame each is solved with from, oldest first.
    stamped: VecDeque<(f64, Arc<Library>)>,
}

/// [`BatchHost`] over a loop and the runner: a visit runs when it is posted.
struct Host<'a, L, R> {
    sl: &'a mut L,
    runner: &'a mut R,
    answers: &'a mut Vec<Option<Vec<u8>>>,
    posted: &'a mut Vec<u32>,
}

impl<L: JobLoop, R: JobRunner> BatchHost for Host<'_, L, R> {
    type Error = TraceError;

    fn apply_visit(&mut self, slot: u32, _seq: u64) -> Result<(), TraceError> {
        let r = take_answer(self.answers, slot)?;
        self.sl.apply_job(&r)
    }

    fn post_visit(&mut self, slot: u32, worker: u32) -> Result<bool, TraceError> {
        let Some(job) = self.sl.take_job() else {
            return Ok(false);
        };
        let i = slot as usize;
        if self.answers.len() <= i {
            self.answers.resize(i + 1, None);
        }
        self.answers[i] = Some(self.runner.run(&job)?);
        self.posted.push(worker);
        Ok(true)
    }
}

fn take_answer(answers: &mut [Option<Vec<u8>>], slot: u32) -> Result<Vec<u8>, TraceError> {
    answers
        .get_mut(slot as usize)
        .and_then(Option::take)
        .ok_or_else(|| TraceError::Incompatible(format!("no answer for visit slot {slot}")))
}

fn due_err(e: DueError<TraceError>) -> TraceError {
    match e {
        DueError::NotBack(m) => TraceError::Incompatible(m.into()),
        DueError::Host(e) => e,
    }
}

impl InProcess {
    /// No visit out, no library waiting.
    pub fn new() -> Self {
        Self::default()
    }

    /// The batch of `count` frames from stream frame `start` is observed: its batch end. What is
    /// due by it is applied in hand-out order, then housekeeping (a library published here is
    /// returned, and [`Self::library_for`] gives it from [`ADOPT_LAG_FRAMES`] later), then visits
    /// go out on the free slots. Batches are contiguous: a gap ends the schedule's holding, and
    /// answers then apply as they come back.
    pub fn batch_end<L: JobLoop, R: JobRunner>(
        &mut self,
        sched: &mut DiscoverSchedule,
        sl: &mut L,
        runner: &mut R,
        start: f64,
        count: f64,
    ) -> Result<Option<Arc<Library>>, TraceError> {
        sched.batch(start, count, true);
        let end = sched.batch_end();
        if !sched.ledger().is_empty() {
            self.apply_due(sched, sl, runner, end)?;
        }
        let lib = sl.housekeep()?;
        if let Some(l) = &lib {
            self.stamped
                .push_back((end + f64::from(ADOPT_LAG_FRAMES), l.clone()));
        }
        self.hand_out(sched, sl, runner, true)?;
        Ok(lib)
    }

    /// The newest library due by the batch at stream frame `start`, if one is.
    pub fn library_for(&mut self, start: f64) -> Option<Arc<Library>> {
        let mut out = None;
        while self.stamped.front().is_some_and(|(at, _)| *at <= start) {
            out = self.stamped.pop_front().map(|(_, l)| l);
        }
        out
    }

    /// The stream ended: everything out is applied in hand-out order, then the drain hands out
    /// rounds of visits (while the visit cap allows any) and applies each round in slot order once
    /// all of it is back. The caller then finalizes the loop.
    pub fn end<L: JobLoop, R: JobRunner>(
        &mut self,
        sched: &mut DiscoverSchedule,
        sl: &mut L,
        runner: &mut R,
    ) -> Result<(), TraceError> {
        if !sched.ledger().is_empty() {
            self.apply_due(sched, sl, runner, f64::INFINITY)?;
            sl.housekeep()?;
        }
        while sl.visit_cap_on() && self.hand_out(sched, sl, runner, false)? > 0 {
            let mut slots: Vec<u32> = std::mem::take(&mut self.posted)
                .into_iter()
                .map(|w| sched.visit_back(w).slot)
                .collect();
            for &s in &slots {
                sched.release(s);
            }
            slots.sort_unstable();
            for s in slots {
                let r = take_answer(&mut self.answers, s)?;
                sl.apply_job(&r)?;
            }
            sl.housekeep()?;
        }
        Ok(())
    }

    fn host<'a, L, R>(&'a mut self, sl: &'a mut L, runner: &'a mut R) -> Host<'a, L, R> {
        Host {
            sl,
            runner,
            answers: &mut self.answers,
            posted: &mut self.posted,
        }
    }

    fn apply_due<L: JobLoop, R: JobRunner>(
        &mut self,
        sched: &mut DiscoverSchedule,
        sl: &mut L,
        runner: &mut R,
        frame: f64,
    ) -> Result<(), TraceError> {
        match sched.apply_due(&mut self.host(sl, runner), frame) {
            Ok(None) => Ok(()),
            Ok(Some(_)) => Err(TraceError::Incompatible(
                "a look-back answer on the in-process schedule".into(),
            )),
            Err(e) => Err(due_err(e)),
        }
    }

    /// Visits out on every free slot; on the live schedule their answers are held until due. Off
    /// it (the drain) the answers wait in [`Self::posted`] for the caller.
    fn hand_out<L: JobLoop, R: JobRunner>(
        &mut self,
        sched: &mut DiscoverSchedule,
        sl: &mut L,
        runner: &mut R,
        live: bool,
    ) -> Result<usize, TraceError> {
        let n = sched.hand_out(&mut self.host(sl, runner), live, usize::MAX)?;
        if live {
            for w in std::mem::take(&mut self.posted) {
                let back = sched.visit_back(w);
                if back.held.is_none() {
                    // Not held (a lost batch): applied as it arrives, as the app does.
                    sched.release(back.slot);
                    let r = take_answer(&mut self.answers, back.slot)?;
                    sl.apply_job(&r)?;
                }
            }
        }
        Ok(n)
    }
}

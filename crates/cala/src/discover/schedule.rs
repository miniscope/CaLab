//! The frame-indexed schedule of Discover and the Final settle: what goes out at a batch end (a
//! visit, a look-back request) is applied at a fixed later point of the run's frame clock, in the
//! order it went out, whatever order the answers arrive in. [`ApplyLedger`] keeps what is out,
//! holds what came back early, and says when a batch end has to wait for something late.
//!
//! The clock is the caller's: stream frames in Discover, settle frames fed in the Final settle.
//! Frames are `f64` so a caller can ask about everything out (`f64::INFINITY`).
//!
//! The arrival path (a live stream, or a recording that lost a batch) is the same driver with
//! nothing issued on the ledger: an answer that is not out on it is applied as it arrives.
//!
//! No workers, no clocks: a host ([`BatchHost`]) holds the answers, applies them and posts the
//! visits, in the order [`DiscoverSchedule`] gives. The app's slow worker and `qc_eval` are two
//! such hosts. The caller owns the waiting.

/// Batch size of the frame loop in Discover, in frames.
pub const PACE_BATCH: u32 = 8;

/// Frames between a visit's hand-out and the apply of its result: whole batches.
///
/// About the visit rate times this many visits are out at once, so at full speed the frame loop
/// waits at the barrier whenever a visit takes longer than this many frames of the loop. Longer is
/// not free: no visit is handed out on a zone that overlaps one out, and the engine banks at most
/// [`super::VISIT_BANK_FRAMES`] of credit, so with too many out a 600 x 600 field makes fewer
/// visits than the target. Counted in frames, not seconds: a visit's cost does not depend on the
/// frame rate. See tools/cala-eval/results/2026-12-09-visit-apply-lag.md.
pub const VISIT_APPLY_LAG_FRAMES: u32 = 4 * PACE_BATCH;

/// Batches between a look-back request's hand-out and the apply of its answer. A look-back worker
/// gets a request at every batch end, so this many are out on it at once.
pub const LOOKBACK_APPLY_LAG_BATCHES: u32 = 2;

/// The look-back apply lag in stream frames (counted in frames, so a dropped batch does not move
/// it).
pub const LOOKBACK_APPLY_LAG_FRAMES: u32 = LOOKBACK_APPLY_LAG_BATCHES * PACE_BATCH;

/// Visit slots of the frame-indexed schedule: fixed, so which visits are out together never
/// depends on the machine. Slot `i` posts to visit worker `i % workers`. A slot makes at most one
/// visit per [`VISIT_APPLY_LAG_FRAMES`], so the slots allow 0.5 visits per frame, above any visit
/// target.
pub const VISIT_SLOTS: u32 = VISIT_APPLY_LAG_FRAMES / 2;

/// What went out: a visit or a look-back request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OutKind {
    Visit,
    Lookback,
}

/// One thing out, in hand-out order.
#[derive(Clone, Debug)]
pub struct OutItem<T> {
    /// Hand-out order across both kinds: what is due at one batch end applies in this order.
    pub seq: u64,
    /// Applied at the first batch end whose last frame is at or after this.
    pub due: f64,
    pub kind: OutKind,
    /// The visit slot or worker, or the look-back worker.
    pub key: u32,
    /// A look-back request's id, or the caller's tag of a visit (0 when unused).
    pub id: u32,
    /// The answer, once it came.
    pub result: Option<T>,
}

impl<T> OutItem<T> {
    /// The answer came.
    pub fn arrived(&self) -> bool {
        self.result.is_some()
    }
}

/// The ledger of what is out and what came back, applied in hand-out order.
///
/// Invariants: items stay in hand-out order; an item is matched to an answer by kind and key (and
/// id when given), oldest first, because each worker answers in the order it was posted.
#[derive(Clone, Debug)]
pub struct ApplyLedger<T> {
    items: Vec<OutItem<T>>,
    seq: u64,
    visit_lag: f64,
    lookback_lag: f64,
    aborted: bool,
}

impl<T> ApplyLedger<T> {
    /// `visit_lag` and `lookback_lag`: frames from a hand-out to its apply, by kind.
    pub fn new(visit_lag: f64, lookback_lag: f64) -> Self {
        ApplyLedger {
            items: Vec::new(),
            seq: 0,
            visit_lag,
            lookback_lag,
            aborted: false,
        }
    }

    /// Things out or held.
    pub fn len(&self) -> usize {
        self.items.len()
    }

    /// Nothing out or held.
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    /// Set by [`Self::abort`]: nothing more is waited for.
    pub fn aborted(&self) -> bool {
        self.aborted
    }

    /// Hand-out at the batch end whose last frame is `frame`; returns the item's `seq`.
    pub fn issue(&mut self, kind: OutKind, key: u32, frame: f64, id: u32) -> u64 {
        self.seq += 1;
        let lag = match kind {
            OutKind::Visit => self.visit_lag,
            OutKind::Lookback => self.lookback_lag,
        };
        self.items.push(OutItem {
            seq: self.seq,
            due: frame + lag,
            kind,
            key,
            id,
            result: None,
        });
        self.seq
    }

    fn find(&self, kind: OutKind, key: u32, id: Option<u32>) -> Option<usize> {
        self.items.iter().position(|it| {
            !it.arrived() && it.kind == kind && it.key == key && id.is_none_or(|i| it.id == i)
        })
    }

    /// Something is out on `kind`/`key` (and `id`) and not yet back.
    pub fn holds(&self, kind: OutKind, key: u32, id: Option<u32>) -> bool {
        self.find(kind, key, id).is_some()
    }

    /// An answer came for `kind`/`key` (and `id`): held until its batch end. Returns the `seq` of
    /// the item it answers, or `None` when nothing of that is out here (the caller applies it as
    /// it arrives).
    pub fn arrive(&mut self, kind: OutKind, key: u32, id: Option<u32>, result: T) -> Option<u64> {
        let i = self.find(kind, key, id)?;
        self.items[i].result = Some(result);
        Some(self.items[i].seq)
    }

    /// The earliest `due` of what is out or held (`f64::INFINITY`: nothing).
    pub fn next_due(&self) -> f64 {
        self.items
            .iter()
            .map(|it| it.due)
            .fold(f64::INFINITY, f64::min)
    }

    /// Everything due by `frame` is back (always, once aborted).
    pub fn ready(&self, frame: f64) -> bool {
        self.aborted || self.items.iter().all(|it| it.arrived() || it.due > frame)
    }

    /// What is due by `frame`, in hand-out order, removed from the ledger. Errors, leaving the
    /// ledger as it was, when one of them is not back.
    pub fn take_due(&mut self, frame: f64) -> Result<Vec<OutItem<T>>, &'static str> {
        if self.items.iter().any(|it| it.due <= frame && !it.arrived()) {
            return Err("apply barrier: taking an answer not back");
        }
        let (due, keep) = std::mem::take(&mut self.items)
            .into_iter()
            .partition(|it| it.due <= frame);
        self.items = keep;
        Ok(due)
    }

    /// Remove every item of `kind`, back or not (the caller drops them); returns them.
    pub fn remove_kind(&mut self, kind: OutKind) -> Vec<OutItem<T>> {
        let (out, keep) = std::mem::take(&mut self.items)
            .into_iter()
            .partition(|it| it.kind == kind);
        self.items = keep;
        out
    }

    /// Forget the first item on `kind`/`key` (and `id`), back or not; returns it.
    pub fn cancel(&mut self, kind: OutKind, key: u32, id: Option<u32>) -> Option<OutItem<T>> {
        let i = self
            .items
            .iter()
            .position(|it| it.kind == kind && it.key == key && id.is_none_or(|x| it.id == x))?;
        Some(self.items.remove(i))
    }

    /// Stop waiting (a reset, a new run or a failure): [`Self::ready`] is true from now on.
    pub fn abort(&mut self) {
        self.aborted = true;
    }
}

/// The visit slots: which have a visit out, and which slots each visit worker owes answers for.
///
/// Slot `i` posts to worker `i % workers`. A worker answers its jobs in the order they were posted,
/// so an answer from a worker belongs to the oldest slot it owes. The frame-indexed schedule has
/// [`VISIT_SLOTS`] slots whatever the worker count; a live stream has one per worker.
#[derive(Clone, Debug, Default)]
pub struct VisitSlots {
    busy: Vec<bool>,
    owed: Vec<std::collections::VecDeque<u32>>,
    workers: u32,
}

impl VisitSlots {
    /// `slots` free slots over `workers` visit workers (no slots: visits run in place).
    pub fn new(slots: u32, workers: u32) -> Self {
        VisitSlots {
            busy: vec![false; slots as usize],
            owed: vec![std::collections::VecDeque::new(); workers as usize],
            workers,
        }
    }

    /// Per slot: a visit is out.
    pub fn busy(&self) -> &[bool] {
        &self.busy
    }

    /// Slots with a visit out.
    pub fn busy_count(&self) -> usize {
        self.busy.iter().filter(|&&b| b).count()
    }

    /// Whether `slot` can take a visit: it exists, is free, and the slots have a worker.
    pub fn can_occupy(&self, slot: u32) -> bool {
        self.workers > 0 && self.busy.get(slot as usize) == Some(&false)
    }

    /// The first free slot at or after `from`, in slot order.
    pub fn next_free(&self, from: u32) -> Option<u32> {
        (from as usize..self.busy.len())
            .find(|&i| !self.busy[i])
            .map(|i| i as u32)
    }

    /// The worker `slot` posts to (needs a worker).
    pub fn worker_of(&self, slot: u32) -> u32 {
        slot % self.workers
    }

    /// A visit goes out on `slot`: returns the worker it posts to. Needs [`Self::can_occupy`].
    pub fn occupy(&mut self, slot: u32) -> u32 {
        debug_assert!(self.can_occupy(slot));
        self.busy[slot as usize] = true;
        let w = self.worker_of(slot);
        self.owed[w as usize].push_back(slot);
        w
    }

    /// Worker `worker` answered: the slot of its oldest job out (`worker` itself when it owes
    /// none). The slot stays busy until [`Self::release`].
    pub fn answered(&mut self, worker: u32) -> u32 {
        self.owed
            .get_mut(worker as usize)
            .and_then(|q| q.pop_front())
            .unwrap_or(worker)
    }

    /// The visit on `slot` is applied (or dropped): the slot is free.
    pub fn release(&mut self, slot: u32) {
        if let Some(b) = self.busy.get_mut(slot as usize) {
            *b = false;
        }
    }
}

/// Discover's visit and look-back schedule on one slow loop: the visit slots, the ledger of what is
/// out, and the mode.
///
/// On the frame-indexed schedule (a recording) a live Discover batch end hands visits and
/// look-back requests out on the ledger and applies their answers at fixed later frames, in
/// hand-out order. On the arrival path (a live stream; a recording that lost a batch, from the
/// batch end before the gap on; and outside live Discover) nothing is issued and an answer is
/// applied as it arrives. `live` is the caller's word that Discover is running its own edit scope
/// (not ending, draining or settling).
#[derive(Clone, Debug)]
pub struct DiscoverSchedule {
    frame_indexed: bool,
    ledger: ApplyLedger<()>,
    slots: VisitSlots,
    batch_end: f64,
    lost_at: Option<f64>,
    /// Taken due by [`Self::apply_due`] and not yet applied (a look-back item stopped it).
    due: std::collections::VecDeque<OutItem<()>>,
}

/// The host side of a batch end: it holds the answers and talks to the visit workers.
pub trait BatchHost {
    type Error;
    /// Apply the answer held for the visit on `slot` (ledger item `seq`).
    fn apply_visit(&mut self, slot: u32, seq: u64) -> Result<(), Self::Error>;
    /// Take the next tile visit, if one is due, and post it to visit worker `worker` for `slot`;
    /// `false`: none is due (nothing was posted).
    fn post_visit(&mut self, slot: u32, worker: u32) -> Result<bool, Self::Error>;
}

/// What a visit worker's answer is for, and whether the schedule holds it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VisitBack {
    /// The slot the answer belongs to.
    pub slot: u32,
    /// The ledger item it answers (held until due); `None`: apply it as it arrives.
    pub held: Option<u64>,
}

impl DiscoverSchedule {
    /// No slots yet ([`Self::set_slots`]); `frame_indexed`: a recording's schedule.
    pub fn new(frame_indexed: bool) -> Self {
        DiscoverSchedule {
            frame_indexed,
            ledger: ApplyLedger::new(
                VISIT_APPLY_LAG_FRAMES as f64,
                LOOKBACK_APPLY_LAG_FRAMES as f64,
            ),
            slots: VisitSlots::default(),
            batch_end: 0.0,
            lost_at: None,
            due: std::collections::VecDeque::new(),
        }
    }

    /// The slots of a run on `workers` visit workers: none without workers, [`VISIT_SLOTS`] on the
    /// frame-indexed schedule, one per worker otherwise. Errors with a visit out.
    pub fn set_slots(&mut self, workers: u32) -> Result<(), &'static str> {
        if self.slots.busy_count() > 0 {
            return Err("visit slots changed with a visit out");
        }
        let n = match (workers, self.frame_indexed) {
            (0, _) => 0,
            (_, true) => VISIT_SLOTS,
            (w, false) => w,
        };
        self.slots = VisitSlots::new(n, workers);
        Ok(())
    }

    /// One slot per worker (a run's end, a reset), whatever the schedule.
    pub fn set_worker_slots(&mut self, workers: u32) {
        self.slots = VisitSlots::new(workers, workers);
    }

    /// The visit slots.
    pub fn slots(&self) -> &VisitSlots {
        &self.slots
    }

    /// The ledger.
    pub fn ledger(&self) -> &ApplyLedger<()> {
        &self.ledger
    }

    /// The last frame of the last batch, plus one (0: none yet).
    pub fn batch_end(&self) -> f64 {
        self.batch_end
    }

    /// The batch end before the first gap of a frame-indexed run (`None`: no gap).
    pub fn lost_at(&self) -> Option<f64> {
        self.lost_at
    }

    /// Answers are held on the ledger until due.
    pub fn holding(&self, live: bool) -> bool {
        self.frame_indexed && self.lost_at.is_none() && live
    }

    /// A batch of `count` frames from `start` came in. A gap before it ends holding for the run.
    pub fn batch(&mut self, start: f64, count: f64, live: bool) {
        if self.batch_end > 0.0 && start > self.batch_end && self.holding(live) {
            self.lost_at = Some(self.batch_end);
        }
        self.batch_end = start + count;
    }

    /// A visit goes out on the free slot `slot` (see [`VisitSlots::next_free`]): returns the
    /// worker it posts to. Held answers are due [`VISIT_APPLY_LAG_FRAMES`] after this batch end.
    pub fn visit_sent(&mut self, slot: u32, live: bool) -> Result<u32, &'static str> {
        if !self.slots.can_occupy(slot) {
            return Err("visit slot busy or missing");
        }
        let w = self.slots.occupy(slot);
        if self.holding(live) {
            self.ledger.issue(OutKind::Visit, slot, self.batch_end, 0);
        }
        Ok(w)
    }

    /// Worker `worker` answered a visit. A held answer keeps its slot busy until it is taken due.
    pub fn visit_back(&mut self, worker: u32) -> VisitBack {
        let slot = self.slots.answered(worker);
        let held = self.ledger.arrive(OutKind::Visit, slot, None, ());
        VisitBack { slot, held }
    }

    /// The visit on `slot` was applied or dropped outside the ledger.
    pub fn release(&mut self, slot: u32) {
        self.slots.release(slot);
    }

    /// Look-back request `id` went out on worker `port` under the ledger, due
    /// [`LOOKBACK_APPLY_LAG_FRAMES`] after this batch end; returns its `seq`.
    pub fn lookback_sent(&mut self, port: u32, id: u32) -> u64 {
        self.ledger
            .issue(OutKind::Lookback, port, self.batch_end, id)
    }

    /// Worker `port` answered look-back request `id`: the `seq` it answers when held.
    pub fn lookback_back(&mut self, port: u32, id: u32) -> Option<u64> {
        self.ledger.arrive(OutKind::Lookback, port, Some(id), ())
    }

    /// Everything due by `frame` is back.
    pub fn ready(&self, frame: f64) -> bool {
        self.ledger.ready(frame)
    }

    /// What is due by `frame`, in hand-out order, to apply in that order; the slots of its visits
    /// are free again. Errors when one of them is not back.
    pub fn take_due(&mut self, frame: f64) -> Result<Vec<OutItem<()>>, &'static str> {
        let due = self.ledger.take_due(frame)?;
        for it in &due {
            if it.kind == OutKind::Visit {
                self.slots.release(it.key);
            }
        }
        Ok(due)
    }

    /// Apply what is due by `frame` in hand-out order: each visit through `host`, up to the first
    /// look-back request, which is returned for the host to apply before it calls again (`None`:
    /// all of it is applied). The slots of the visits taken are free again. Errors when something
    /// due is not back ([`Self::ready`] first).
    pub fn apply_due<H: BatchHost>(
        &mut self,
        host: &mut H,
        frame: f64,
    ) -> Result<Option<OutItem<()>>, DueError<H::Error>> {
        if self.due.is_empty() {
            self.due = self.take_due(frame).map_err(DueError::NotBack)?.into();
        }
        while let Some(it) = self.due.pop_front() {
            match it.kind {
                OutKind::Visit => host.apply_visit(it.key, it.seq).map_err(DueError::Host)?,
                OutKind::Lookback => return Ok(Some(it)),
            }
        }
        Ok(None)
    }

    /// Hand out visits on the free slots in slot order, while one is due (at most `limit`);
    /// returns how many went out.
    pub fn hand_out<H: BatchHost>(
        &mut self,
        host: &mut H,
        live: bool,
        limit: usize,
    ) -> Result<usize, H::Error> {
        let mut handed = 0;
        let mut from = 0;
        while handed < limit {
            let Some(slot) = self.slots.next_free(from) else {
                break;
            };
            if !self.slots.can_occupy(slot) || !host.post_visit(slot, self.slots.worker_of(slot))? {
                break;
            }
            self.visit_sent(slot, live)
                .expect("a free slot with a worker takes a visit");
            handed += 1;
            from = slot + 1;
        }
        Ok(handed)
    }

    /// The look-back requests out stop being waited for.
    pub fn drop_lookbacks(&mut self) -> Vec<OutItem<()>> {
        self.ledger.remove_kind(OutKind::Lookback)
    }

    /// Stop waiting: a reset, a new run or a failure.
    pub fn abort(&mut self) {
        self.ledger.abort();
    }

    /// The run's schedule: `true` for a recording's (set before [`Self::set_slots`]).
    pub fn set_frame_indexed(&mut self, frame_indexed: bool) {
        self.frame_indexed = frame_indexed;
    }

    /// The slow worker drops its run: an empty ledger, no batch, no gap. The slots and the schedule
    /// stay as they are.
    pub fn reset(&mut self) {
        self.ledger = ApplyLedger::new(
            VISIT_APPLY_LAG_FRAMES as f64,
            LOOKBACK_APPLY_LAG_FRAMES as f64,
        );
        self.batch_end = 0.0;
        self.lost_at = None;
        self.due.clear();
    }
}

/// Why [`DiscoverSchedule::apply_due`] stopped.
#[derive(Debug)]
pub enum DueError<E> {
    /// Something due is not back.
    NotBack(&'static str),
    /// The host failed to apply a visit.
    Host(E),
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn applies_in_hand_out_order_at_the_due_frame() {
        let mut l = ApplyLedger::<&str>::new(32.0, 16.0);
        l.issue(OutKind::Visit, 0, 8.0, 0);
        l.issue(OutKind::Lookback, 0, 8.0, 7);
        l.issue(OutKind::Visit, 1, 16.0, 0);
        assert_eq!(l.next_due(), 24.0);
        assert!(l.ready(23.0));
        assert!(!l.ready(24.0));
        // Answers arrive out of order and are held.
        assert_eq!(l.arrive(OutKind::Visit, 1, None, "v1"), Some(3));
        assert_eq!(l.arrive(OutKind::Lookback, 0, Some(7), "lb"), Some(2));
        assert_eq!(l.arrive(OutKind::Lookback, 0, Some(7), "again"), None);
        assert!(l.ready(24.0));
        assert!(l.take_due(40.0).is_err());
        assert_eq!(l.len(), 3);
        assert_eq!(l.arrive(OutKind::Visit, 0, None, "v0"), Some(1));
        let due: Vec<_> = l
            .take_due(40.0)
            .unwrap()
            .into_iter()
            .map(|it| it.seq)
            .collect();
        assert_eq!(due, vec![1, 2]);
        assert_eq!(l.len(), 1);
        assert_eq!(l.take_due(48.0).unwrap()[0].result, Some("v1"));
        assert!(l.is_empty());
        assert_eq!(l.next_due(), f64::INFINITY);
    }

    #[test]
    fn matches_the_oldest_item_on_a_key() {
        let mut l = ApplyLedger::<u8>::new(32.0, 16.0);
        l.issue(OutKind::Visit, 2, 0.0, 0);
        l.issue(OutKind::Visit, 2, 8.0, 0);
        assert_eq!(l.arrive(OutKind::Visit, 2, None, 1), Some(1));
        assert!(l.holds(OutKind::Visit, 2, None));
        assert_eq!(l.arrive(OutKind::Visit, 2, None, 2), Some(2));
        assert!(!l.holds(OutKind::Visit, 2, None));
    }

    #[test]
    fn remove_cancel_and_abort() {
        let mut l = ApplyLedger::<u8>::new(32.0, 16.0);
        l.issue(OutKind::Lookback, 0, 0.0, 1);
        l.issue(OutKind::Visit, 0, 0.0, 0);
        l.issue(OutKind::Lookback, 0, 8.0, 2);
        assert_eq!(l.remove_kind(OutKind::Lookback).len(), 2);
        assert_eq!(l.cancel(OutKind::Visit, 0, None).map(|it| it.seq), Some(2));
        assert!(l.cancel(OutKind::Visit, 0, None).is_none());
        l.issue(OutKind::Visit, 0, 0.0, 0);
        assert!(!l.ready(f64::INFINITY));
        l.abort();
        assert!(l.aborted());
        assert!(l.ready(f64::INFINITY));
    }

    #[test]
    fn slots_post_round_robin_and_answer_in_order() {
        let mut s = VisitSlots::new(4, 2);
        assert_eq!(s.next_free(0), Some(0));
        assert_eq!(s.occupy(0), 0);
        assert_eq!(s.occupy(2), 0);
        assert_eq!(s.occupy(1), 1);
        assert_eq!(s.next_free(0), Some(3));
        assert_eq!(s.next_free(4), None);
        assert_eq!(s.answered(0), 0);
        assert_eq!(s.answered(0), 2);
        assert_eq!(s.answered(0), 0);
        assert_eq!(s.busy(), &[true, true, true, false]);
        s.release(2);
        assert_eq!(s.next_free(0), Some(2));
    }

    #[test]
    fn a_recording_holds_answers_until_due_and_frees_slots_there() {
        let mut d = DiscoverSchedule::new(true);
        d.set_slots(2).unwrap();
        assert_eq!(d.slots().busy().len(), VISIT_SLOTS as usize);
        d.batch(0.0, 8.0, true);
        assert_eq!(d.visit_sent(0, true), Ok(0));
        assert_eq!(d.visit_sent(1, true), Ok(1));
        assert_eq!(d.lookback_sent(0, 9), 3);
        assert!(d.visit_sent(1, true).is_err());
        assert_eq!(
            d.visit_back(1),
            VisitBack {
                slot: 1,
                held: Some(2)
            }
        );
        assert!(!d.ready(40.0));
        assert_eq!(
            d.visit_back(0),
            VisitBack {
                slot: 0,
                held: Some(1)
            }
        );
        assert_eq!(d.lookback_back(0, 9), Some(3));
        assert_eq!(d.slots().busy_count(), 2);
        let due: Vec<_> = d.take_due(24.0).unwrap().iter().map(|it| it.seq).collect();
        assert_eq!(due, vec![3]);
        let due: Vec<_> = d.take_due(40.0).unwrap().iter().map(|it| it.seq).collect();
        assert_eq!(due, vec![1, 2]);
        assert_eq!(d.slots().busy_count(), 0);
    }

    #[test]
    fn a_gap_switches_a_recording_to_arrival() {
        let mut d = DiscoverSchedule::new(true);
        d.set_slots(1).unwrap();
        d.batch(0.0, 8.0, true);
        d.batch(16.0, 8.0, true);
        assert_eq!(d.lost_at(), Some(8.0));
        assert!(!d.holding(true));
        d.visit_sent(0, true).unwrap();
        assert_eq!(
            d.visit_back(0),
            VisitBack {
                slot: 0,
                held: None
            }
        );
        assert_eq!(d.slots().busy_count(), 1);
        d.release(0);
        d.reset();
        assert_eq!(d.lost_at(), None);
    }

    #[test]
    fn a_stream_has_a_slot_per_worker_and_holds_nothing() {
        let mut d = DiscoverSchedule::new(false);
        d.set_slots(3).unwrap();
        assert_eq!(d.slots().busy().len(), 3);
        d.batch(0.0, 8.0, true);
        d.batch(24.0, 8.0, true);
        assert_eq!(d.lost_at(), None);
        d.visit_sent(2, true).unwrap();
        assert_eq!(d.visit_back(2).held, None);
        assert!(d.ledger().is_empty());
    }

    /// A host that records what it is asked to do; `due` jobs are left to hand out.
    struct Log {
        due: usize,
        out: Vec<String>,
    }

    impl BatchHost for Log {
        type Error = ();
        fn apply_visit(&mut self, slot: u32, seq: u64) -> Result<(), ()> {
            self.out.push(format!("apply {slot} #{seq}"));
            Ok(())
        }
        fn post_visit(&mut self, slot: u32, worker: u32) -> Result<bool, ()> {
            if self.due == 0 {
                return Ok(false);
            }
            self.due -= 1;
            self.out.push(format!("post {slot} to {worker}"));
            Ok(true)
        }
    }

    #[test]
    fn a_batch_end_applies_in_hand_out_order_and_stops_at_look_back() {
        let mut d = DiscoverSchedule::new(true);
        d.set_slots(2).unwrap();
        let mut h = Log {
            due: 3,
            out: Vec::new(),
        };
        // Two visits at batch end 8 (due 40), a look-back at 24 (due 40), a visit at 32 (due 64).
        d.batch(0.0, 8.0, true);
        assert_eq!(d.hand_out(&mut h, true, 2).unwrap(), 2);
        d.batch(8.0, 8.0, true);
        d.batch(16.0, 8.0, true);
        let lb = d.lookback_sent(0, 9);
        d.batch(24.0, 8.0, true);
        assert_eq!(d.hand_out(&mut h, true, usize::MAX).unwrap(), 1);
        assert_eq!(h.out, ["post 0 to 0", "post 1 to 1", "post 2 to 0"]);
        assert_eq!(d.slots().busy_count(), 3);
        // Worker 0 answers slots 0 and 2 in order, worker 1 slot 1; the look-back last.
        for w in [1, 0, 0] {
            assert!(d.visit_back(w).held.is_some());
        }
        assert_eq!(d.lookback_back(0, 9), Some(lb));
        assert!(matches!(d.apply_due(&mut h, 39.0), Ok(None)));
        h.out.clear();
        let it = d.apply_due(&mut h, 40.0).unwrap().unwrap();
        assert_eq!((it.kind, it.seq), (OutKind::Lookback, lb));
        assert_eq!(h.out, ["apply 0 #1", "apply 1 #2"]);
        assert!(d.apply_due(&mut h, 40.0).unwrap().is_none());
        assert_eq!(d.slots().busy_count(), 1);
        assert!(d.apply_due(&mut h, 64.0).unwrap().is_none());
        assert_eq!(h.out, ["apply 0 #1", "apply 1 #2", "apply 2 #4"]);
        assert_eq!(d.slots().busy_count(), 0);
    }

    #[test]
    fn a_batch_end_waits_for_what_is_late() {
        let mut d = DiscoverSchedule::new(true);
        d.set_slots(1).unwrap();
        let mut h = Log {
            due: 1,
            out: Vec::new(),
        };
        d.batch(0.0, 8.0, true);
        d.hand_out(&mut h, true, 1).unwrap();
        assert!(!d.ready(40.0));
        assert!(matches!(
            d.apply_due(&mut h, 40.0),
            Err(DueError::NotBack(_))
        ));
    }
}

# Run stages: Discover, Extract

A cala run is made of named stages. The names are the same in the UI, the export
metadata (`meta_json.stages`), the run's event log and these docs.

There is no Refine stage that replays the recording from frame 0. Discover for a
recording can run with **look-back** (re-reads earlier frames for each new cell; off by
default for a recording, see the Look-back level below) and ends
with the **Final settle** (Thorough by default), which lets the footprints converge
with the cell set frozen. That gives better footprints (fewer bites and less
crosstalk, fewer false cells, the same true cells) than Discover followed by a replay:
`tools/cala-eval/results/2026-11-22-beta-gate.md` and
`tools/cala-eval/results/2026-11-22-settle-size.md`. Run records that list `refine`
stage runs load, and those runs show as "Refine (removed stage)".

| Stage        | What it does                                                                                                                                                                                                                                   | Streaming | Recording                                                     |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------- |
| **Discover** | Finds cells and builds their footprints from an empty library, with live traces. Every edit is allowed: adds, absorbs, splits, merges, keep tests and deletions. It runs with look-back at its Look-back level and ends with the Final settle. | yes       | yes (first)                                                   |
| **Extract**  | Solves the final traces of every frame with the footprints frozen.                                                                                                                                                                             | no        | after Discover; once at the end, again if the library changed |

**How a cell leaves the library.** Only evidence against a cell removes it: its keep
tests fail (on held-out frames where it fired, a smooth local background explains the
light about as well as its footprint does), or a merge test folds it into a neighbour.
Silence never does: a cell that shows no event for minutes or hours, or through a whole
session of a Joint run, stays with its footprint and id. The spot of a deleted or
merged-away cell is marked, so a cell added there again needs new evidence from after
the removal.

## Discover's visit rate

Discover's slow loop refines the model tile by tile ("visits"). How many visits it
makes per frame sets how many cells it finds and, at high rates, how many false
cells it adds; footprint and trace quality do not move
(`tools/cala-eval/results/2026-11-24-visit-budget-sweep.md`). The rate used to be
whatever time was spare: about 0.2 visits per frame at Max (the cell-model worker
saturated) and about 4.7 paced at 30 fps, so the result depended on the machine and
the Speed setting. Discover now sets it from the data (`src/lib/visit-rate.ts`, the
schedule in `crates/cala/src/discover/visitrate.rs`, `VisitSchedule`; the fixed values
from constant-rate runs on full-length sims and Samara data, see the results note and
PR #500; recall levels off near 0.2 while false cells keep growing, and visits are most of
the cell-model worker's time, so the target sits low, at 0.15, for speed; only the first
~2000 frames find cells a little later than at 0.25).

### The target: fixed (the default) or Auto (opt-in)

The default is the **fixed** rate: the target stays at 0.15 visits per frame all run,
as before Auto existed. A fixed rate spends as many visits per frame at the end of a 3 h
recording, when the field is mapped, as at its start. **Auto** (opt-in, `?debug&visitrate=auto`
or `qc_eval --visit-rate auto`; not the default, because it finds a few fewer cells) keeps the target at 0.15 visits per frame
while visits find new cells and moves it down a ladder of steps of 1/√2 (0.15, 0.106,
0.075, 0.053, 0.0375) as new cells stop turning up, and back up when they appear again
(`tools/cala-eval/results/2026-11-26-visit-rate-auto.md`):

- The signal is the **yield**: new cells (adds the add classification calls new; re-adds
  where a cell was just removed do not count) per completed ordinary visit. Per visit,
  not per frame or per second: nothing in it depends on how fast the machine is, and a
  lower rate does not itself lower it.
- The target is 0.15 × yield / 0.2 (one new cell per five visits holds the top), rounded
  up to a rung. It goes down when the yield over the last ~64 visits (exponentially
  weighted) asks for the rung below, and up when that or the yield over the last ~24
  visits asks for at least the rung above. The first 2 visits per tile hold the top, so a
  quiet start does not drop it.
- It is fed where each visit's result lands, with or without visit workers, so the app
  and `qc_eval --visit-rate auto` follow the same rule.

`?debug&visitrate=fixed` (the default) keeps the target at 0.15. The cap
and the floor follow the target in force (the values below are the fixed rate's):

| Bound  |                                        Visits per frame (top) | Where                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------ | ------------------------------------------------------------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| cap    | 0.2 (4/3 of target; the target on the frame-indexed schedule) | in the slow loop (`crates/cala/src/discover/visitrate.rs`): ordinary visits are handed out against a credit that grows by the cap per observed Discover frame (banked at most 16 frames' worth, not banked while nothing is due). It covers every ordinary visit, whatever made its tile due (live frames, look-back frames, edits nearby); settle visits, the Final settle and Refine-scope visits are not held. Recordings and live streams.                                                                                                                                             |
| target |                                                          0.15 | the governor (`VisitRateGovernor`): every second of run time (longer while a window would hold fewer than 8 visits at the target) it compares the visits per frame **read** with the target; when they fall behind while tiles are due and the cap is not what limits them, it holds the frame loop to the speed at which the measured visit throughput meets the target (down at once, up by at most 25 % per window, released once the hold no longer binds). Recordings on the on-arrival path only (`?debug&repeatable=0`); on the frame-indexed schedule it measures and never holds. |
| floor  |                                           0.1 (2/3 of target) | below it the hold is cut a further 25 % so the run catches up (where the target holds). A live stream cannot slow down, so it keeps the cap only (which follows the same schedule).                                                                                                                                                                                                                                                                                                                                                                                                        |

The hold combines with the Speed setting: the frame loop gets the lower of the two
(Max, Fixed, Curve and Auto keep their own target; the hold only lowers it). The Speed
block shows the rate in force during Discover as a **Visit rate** gauge (0 to 0.5 visits per frame,
the target ticked and its 2/3 to 4/3 band shaded; its tooltip names the schedule, for example
"Visit rate 0.075 visits/frame (Auto: fewer new cells lately, …)") and says when the hold binds
(the gauge turns amber, with "Held at N fps to keep refinement up"); the run log gets an entry
each time the hold or the target moves.

The Speed block's "max" mark is what the run can actually reach: the fast loop's own
top speed, lowered to what the visits allow once they have held the run back
(throughput / target in force, the median throughput of the last 5 windows where they
fell behind, raised when a later window reads faster and keeps up). The floor's Max clamp, curves,
Auto and the run record's `max_fps_median` use the same figure; `fast_max_fps_median`
keeps the fast loop's own. A paced run whose visits the cap limits has no such
reading, so its Max stays the fast loop's. With `?debug&visitrate=off`, on a live
stream and on the frame-indexed schedule, Max is the fast loop's.

The floor and target count visits per frame **read** (dropped batches included), the
cap per frame observed. At Max the fast loop drops batches for the slow loop (about
25 % of the frames on the 3k sim); counted per observed frame, dropping frames would
itself meet the rate, and a run that drops more would visit less over the same
recording, which is the speed dependence this removes. Because the cap (4/3) is close
to the target, a run that drops many frames can stay under the target per frame read
while the cap binds per observed frame; the governor then still slows it, since fewer
drops is what raises the rate. The run record keeps the
schedule, its parameters, the target's curve and what the run achieved
(`work.visit_rate`, [run-record.md](run-record.md)). `?debug&visitrate=off` restores the
behaviour before the fixed rate (no cap, no hold); qc_eval's `--visit-rate auto|fixed`
runs the same schedule (with the cap at the target, as a held Max run sits, unless
`--visit-cap-ratio` says otherwise) and `--visit-rate R` a bare cap of R.

**Discover's end.** The governor acts on windows of run time, so a recording read in less
than a window or two (a few hundred frames at Max) ends before it can hold the frame loop,
and its visits may still be out or not handed out at all. Its end therefore drains the
visits first (`SlowRunner.end`): it waits for every visit out, applies each round in slot
order once the whole round is back, and hands out the visits the cap still allows (the
credit its frames banked, at most 16 frames' worth) until none is due or allowed. Only then
does it freeze the cell set for the Final settle, wait for factors, or publish the final
library. The drain waits on visit results, never on a timer. With the cap off
(`?debug&visitrate=off`) or a frozen cell set (Apply, a seeded run without Find new cells)
it only waits for the visits out. `qc_eval` makes its visits in place, so it never has one
out at Discover's end. How many visits a short recording gets before its end still depends
on how fast the visit workers answer, as do the batches the fast loop drops.

## The frame-indexed schedule

Every recording runs on the frame-indexed schedule (`RunCells.repeatable`, at any speed, Max
included); a live stream never does (`?debug&repeatable=0` runs a recording without it, for
measurement only). Each Discover frame gets a fixed amount of work, handed out in a fixed
order, and the run takes as long as the machine needs to do it: two runs of a recording with
the same settings give identical results however fast the machine is, and a slow machine
takes longer instead of doing less. The fixed amounts are recorded in `work.per_frame` of the
run record ([run-record.md](run-record.md)).

- **No dropped batches.** The fast loop waits before each batch until one of its forward
  buffers is free (`ForwardPool.room`), so the slow loop observes every frame. The frame loop
  runs at the pace of its slowest consumer; the Speed control still caps it from above.
- **Visits per frame.** The visit cap is the target (`visit_cap_ratio` 1, 0.15 visits per
  frame): each observed frame earns exactly its share, so a paced or a fast run makes the same
  visits. The visit-rate governor never holds the frame loop here: slowing down adds no visits
  per frame. Where visits fall short of the target (a small field, whose few zones are busy
  with the visits out), the run still reads at full speed, and the run record shows the
  shortfall (`work.visit_rate.achieved_visits_per_frame`). Visits go out on 16 fixed logical slots (`VISIT_SLOTS`), whatever the machine's
  visit-worker count; slot `i` runs on worker `i % workers`, and a machine with fewer workers
  queues the rest (each worker answers in order).
- **Look-back per frame.** At a non-Off Look-back level every Discover frame earns the level's
  rate in look-back frames, handed out on one look-back worker; none is dropped, so a run
  delivers its rate exactly (`work.realised.lookback_delivered`).
- **Fixed apply points.** The slow worker hands out tile visits and look-back requests only at
  batch ends and applies what comes back a fixed number of frames later, in the order it went
  out (`ApplyBarrier`, `src/lib/apply-barrier.ts`): a visit 32 frames later
  (`VISIT_APPLY_LAG_FRAMES`), a look-back answer 16 (`APPLY_LAG_FRAMES`). It waits there for
  anything late, with no timeout. About 0.15 x 32 visits are out at once, so a longer visit lag
  waits less at Max, but no visit goes out on a zone that overlaps one out and the engine banks
  little credit, so too long a lag makes fewer visits than the target. Libraries are published at batch ends only and stamped with that batch's last
  frame; the fast loop adopts each one forward-buffer-count + 1 batches after it
  (`FastLoop.adoptFrame`). The fast loop cannot start that batch before the ack of the batch
  that published the library, which the slow worker sends after the library on the same
  port, so a library is never late. At Discover's end the visits and look-back requests out
  are waited for and applied in order.
- **Requests name their inputs.** Each look-back worker gets a request at every batch end (so
  two are out on it at once); a request names the library version it is solved with, so one
  waiting behind another is not solved with a newer library that came meanwhile.

A wait is never turned into a drop. What can still end the guarantee is a failure, recorded
with the frame it applies from in `settings.repeatable_result`: a worker that crashes or
answers with an error (`worker-failed`; look-back, or that settle worker, is off for the rest
of the run), a lost flat-field schedule (`flat-field`: the estimator failed), or, if one ever
happens, a dropped batch (`barrier`) or a late library (`late-libraries`). The slow worker's
status reports the batch ends that waited and their time (`SlowStatus.repeatable`); the run
record has them, with the fast loop's waits for a forward buffer, in `work.realised.waits`.
Choosing a route still has timeouts (factors that are not ready, a stalled GPU compressor):
each picks a route recorded in the run record, and both routes are deterministic.

The Final settle of a frame-indexed run whose Discover kept its barrier to the end is
repeatable too (`FinalSettleDriver`). Its look-back reads run on worker 0 only: the settle pool
is not started for it. Its answers are observed in request order: a
look-back worker's trace solve warm-starts from the frame it solved last, so with answers
in arrival order the next request went to whichever worker answered first, and the same
request came back with different traces; on one worker in request order, each request
follows the same one. Its visits go out between pieces of 4 settle frames and are applied in
hand-out order a fixed number of settle frames later, waiting there for a late one. It uses
Discover's 16 logical visit slots: with 4 visit workers each has four, so its next visit waits
in its queue and it starts work as soon as the first is done instead of when the first is
applied. The lag (`settleVisitLag`) is whole pieces, as many as let the slots make 1.25 x the
settle's visit rate (32 frames with 16 slots at 0.4 visits per settle frame). When too many visits are owed, the oldest out
is applied before the next piece instead of the first back. The pay-at-end, the last round
and a Stop apply a round once all of it is back. The waits are counted in the settle's
`visits.holds` / `heldMs`.

The live inputs of look-back are pinned too. Stage A feeds every batch to the flat-field
estimator (no batch is dropped for a full queue) and puts each map in force at a frame set by
the batch whose push made it, `FLAT_APPLY_LAG` (128) frames after that batch's end, waiting
there for the estimator if it is late, with no timeout. An estimator that fails ends the
schedule (`flat-field` in `repeatable_result`; maps apply as they arrive from then on). Stage C stamps each batch with the map in force and the newest back-state snapshot,
and the look-back requests issued at that batch end name both (`LookbackPins`): the look-back
worker preprocesses them with exactly that snapshot and map, waiting for them, whatever newer
one came meanwhile.

## Spatial binning

`input.spatial_binning` (1 or 2) bins the raw frames K × K as they are read
(`binnedReader` in `src/lib/spatial-binning.ts`, the engine's
`preprocess::binning`): the front stage (Discover, Extract on the file, a live
stream), look-back (Background and Final settle) and the factors inspector's Raw
view all read through it, so every stage, factors included, sees the same
binned frames. Params resolve against the recording as saved: µm per pixel × K,
and every pixel-valued field (tile, margin, pixel diameter, pixel σ) counts
pixels of the recording, so it is divided by K. The resolve refuses binned
scales below the engine's floors (footprint 4 px, point-spread σ 0.6 px) and
names `/input/spatial_binning` when the unbinned scales would pass; the setup
page offers 2 × 2 only then. A Joint run's sessions share one binning, a
seed's footprints must be on the run's grid, and flat-field maps are cached
per processed frame size.

## Keep region

Registration moves the sensor's FOV mask over the tissue, so near its edge a registered pixel
holds data in some frames and not in others. **Keep** is the set of registered pixels that held
data in every frame so far, and every stage in tissue coordinates reads only keep: outside it the
frame is 0, as it is outside the FOV mask, so no stage meets a missing sample.

- **Stage C owns it.** `BackStage` (trace worker) holds the engine's `KeepRegion` and extends it
  with each batch's shifts before the back half sees the batch. Keep only shrinks (it starts as
  the unmoved mask and the first shift replaces it). The back half (`Preprocessor.setKeep`)
  zeroes the frame outside keep before the noise map and the floor see it.
- **The fast loop** crops its library to keep (`TraceLibrary.cropped`; every worker gives a
  published library under a keep the same version, `(v & 0xFFFFFFFF) | (k << 32)`), QC takes
  it, and a `keep` message goes to the slow worker ahead of the batch solved under it.
- **The slow loop** takes keep between visits (`SlowLoop.setKeep`): footprints are cropped, and a
  cell whose rounded centre leaves keep is dropped (no tomb; counted as `cells_dropped`). Visit
  workers and look-back readers get keep too; each look-back request names the keep version it
  is for, and the reader crops its library to it before solving.
- **Joint runs**: a session start intersects keep with the new session's first shift (the run's
  keep only shrinks); the run record lists keep at each session start. Every session's export
  carries the run's final keep.
- **Seeded runs and Apply**: the seed's cells are placed first, then cropped to keep like any
  other; a seed cell whose centre is outside keep is dropped.
- **Extract** solves every frame under Discover's final keep (`RunRecord.keep`), from frame 0.
- **Factors** are compressed from the back half's output, so each frame is already 0 outside the
  keep in force at that frame; the footprints a live stream's Extract on factors solves with are
  0 outside the final keep.
- **Seen in**: the run record's `keep` block (run-record.md), the export's `keep_mask` and
  `meta_json.keep`, the outline on the registered views of the field of view, and over the
  factors inspector's frame views, whose Raw shows the whole frame.

## Order

- Extract runs only after Discover has finished and the slow loop has
  published its final library, which comes after the Final settle
  (`stageAvailability` in `src/lib/run-stages.ts`).
- One replay runs at a time: no Discover restart while Extract runs.
- **Look-back and the Final settle** are on by default (`lookback.enabled`,
  and the **Final settle** level, Thorough, on the setup page), for a
  recording (one session, or a Joint run of several) and for a live stream on
  factors (the default; with `?factors=0` a stream has neither). The
  **Look-back** level's default depends on the source kind: **Off** for a
  recording and **Standard** for a live stream. After the Final settle a
  recording's results at Standard equal those at Off, for about 10 % more
  Discover time; a live stream's footprints are used before any Final settle,
  and Standard gives sharper ones and cleaner separation of neighbours there
  (tools/cala-eval/results/2026-12-09-lookback-on-off.md). The default is
  resolved at each Discover start from the open source (`lookbackLevelDefault`);
  a rate set by the picker, a config file, a project, step or stream layer or
  an applied run record wins (`lookback.rate` in any of them counts as set,
  even at the engine's default 1). Unset, the rate is not asked for: Save
  config, project defaults and the run's `params.requested` leave it out, and
  the run record's `settings.lookback_level` and `lookback_rate` give the level
  that ran. The Look-back level Off stops only Discover's look-back reads: the
  slow loop's options and the Final settle are those of every other level.
  `lookback.enabled` off (a config file, or `?lookback=0`, which holds it)
  is Off on either source kind: the engine runs it as rate 0 whatever
  `lookback.rate` says, so a recording's default Off and `lookback.enabled`
  off run the same path.
  Only a run that cannot have look-back (an Apply run, a seeded run without
  Find new cells, a source that cannot be re-read) runs without its workers
  and the Final settle; it is sent `lookback.enabled` off with the cluster
  replay and merge guard off (`runParamsLayer`).
- **Look-back reads the factors** on the factor route (a recording's default,
  and every live stream's).
  Look-back is need-driven: a rate of re-read frames per Discover frame
  (`lookback.rate`, 0 to 64), within the last 150 s (`lookback.horizon_s`).
  The **Look-back** level sets it (`src/lib/lookback-level.ts`), always with
  `lookback.enabled` on: **Off** 0 (the scheduler then hands out no frame),
  **Light** 0.5, **Standard** 1, **Thorough** 2. A config file
  or project layer may give another rate; the run uses it and the level reads
  Custom. Standard's rate (the engine's default `lookback.rate`, which
  `qc_eval` runs with) is the one chosen in
  tools/cala-eval/results/2026-12-09-lookback-on-factors.md.
  A request carries the stream frames the slow loop had seen when it was taken
  (`at`); each frame comes from the factors if its window had closed by then,
  else from the compressor's quantized frames of the open window, which the
  compress worker taps to look-back worker 0 and keeps until the window is
  written (`src/lib/factor-tap.ts`). A window closed but not yet written is
  waited for. The source depends only on frame indices, so a repeatable run
  stays repeatable. The open buffer holds about one window plus the slow
  loop's lag, 2 bytes per pixel per frame. If the factors are given up (a
  compress backlog, the GPU lost), look-back reads the recording from that
  request on and the run record says why (`work.realised.lookback_source`).
  The open buffer is bounded at `TAP_MAX_WINDOWS` (3) windows of frames: past
  it (look-back stuck behind a window the compressor does not write, or the
  slow loop no longer pruning), the tap gives the factors up for look-back
  with that reason and holds no more frames.
  A live stream has no file: a request the factors cannot serve fails, and
  look-back stops for the rest of its Discover (its Final settle still reads
  the factors, through a server of its own). On a stream look-back runs behind
  like the rest of the slow loop: a request waits for the compressor in the
  look-back worker, never in the fast loop, so frame intake is not held. See
  `tools/cala-eval/results/2026-12-09-lookback-on-factors.md`.
- **Extract after Discover** (`stages.extract`, on by default for recordings)
  starts Extract when Discover finishes (its Final settle included). Off, the
  run is **Discover only**: it writes the footprints with the traces Discover
  solved as it read (as a live stream does, `live-export.ts`) and no Extract,
  for when only the footprints are wanted. It is a params field, so config
  files, the project's defaults and a session's own values carry it, and the
  run file records it (`config.resolved.stages.extract: false`, a stage row
  `{"stage": "extract", "outcome": "skipped"}`, `record.settings.extract_after_discover:
false`); the export says so in `meta_json.notes`. A stream's Extract is
  decided by its source and ignores the field.
- A new Discover run (Restart) starts the stage log over.
- **A live stream settles and extracts on its factors.** A live source has no
  file to replay, so the stream's Discover frames are compressed into factors
  (offset grids) as they come in. When the stream ends, the Final settle
  waits for the last factor window and then settles on frames rebuilt from
  the factors (cell set frozen). With look-back (the default) Discover runs
  as on a recording, with look-back on the factors as they are compressed,
  and look-back worker 0 swaps to the factors for the settle. With look-back
  off, Discover runs without it and the settle turns the cluster replay on. Extract follows on the factors themselves: each window is
  solved from them without rebuilding a frame (the factor extractor), on
  several helper workers at once; a window where a pixel without data lies
  under a cell is solved on rebuilt frames instead. The export keeps the live traces (`traces_live`) beside Extract's when they
  are for the same cells; otherwise it leaves them out and says so in
  `meta_json.notes`. If the
  factors cannot be read (a compression error, a failed OPFS write, a gap, or
  no progress from the compressor for 120 s), the stream ends at Discover's
  library.
- **`?factors=0` runs a stream on Discover only**:
  no compression, no settle, no Extract (save the stream and load it as a
  recording to Extract it). With `?compress` it compresses plain tiles.
- **A recording settles on factors compressed on the GPU** by
  default (WebGPU; `src/lib/factor-run.ts`): its Final settle reads
  the factors when they are complete, and re-reads the file, saying
  why, when the GPU route cannot start or gives up. `?factors=0` turns this
  off.
- **A recording's Extract always reads the file**, on every factor route and
  whatever state the factors are in. Solved on the factors, a cell's weak events in
  windows where that cell has no large event come out scaled down (many below
  detection), while total trace error stays the same:
  `tools/cala-eval/results/2026-12-04-factor-trace-error.md` and
  `tools/cala-eval/results/2026-12-05-factor-footprint-retention.md`. Its stage
  record says so (`source: "file"`, `source_reason`: `EXTRACT_FILE_REASON` in
  `src/lib/factor-run.ts`). The factors stay on disk until the next compressing
  run, for the factors inspector (Result, Advanced, Show factors). Only a live
  stream, which has no file, extracts on factors.
- **A recording with `?factors=file` (experimental).** Discover compresses
  its frames on the CPU instead. At its last frame the Final settle reads frames
  rebuilt from the factors if the compressor is at most as many windows
  behind as it has workers after Discover's end (one on a machine without
  helpers: the last window only), and waits for those; otherwise it re-reads
  the file as without the switch. Extract replays the file. The Run tab and
  the export say which source each stage read and why.
- **The storage check.** A recording's factor run (either route) first
  compares the factors' expected size (frames × pixels ×
  `FACTOR_BYTES_PER_PIXEL_FRAME`) with half of what the browser says the
  origin may still store (`navigator.storage.estimate()`). If they would not
  fit, the run compresses nothing and its Final settle reads the
  file from the start; Discover's stage record (`settle_source_reason`) says
  why. A browser that does not say runs the factor route.
- **A Joint run on factors.** A Joint run of several sessions takes the factor
  route as a recording does (the GPU route by default, `?factors=file` the CPU
  one; `?factors=0` reads the files for its Final settle): Discover compresses every session, each window ends at a session start
  (`windowCuts`), and the settle reads the factors. Every session's Extract
  replays its file, as a recording's does. The route is
  taken or given up for the whole run, never per session: a run whose sessions
  cannot be cut into windows (a session of one frame) reads the files from its
  start, and factors that become unusable at any point (the storage check, a
  GPU give-up, a failed write, a window across a session start) send every
  session's settle to the files, with the reason in each session's
  export. The settle on factors uses the slow loop's one noise map for the
  frames of every session, as the settle on the files does. Its crop
  (`SettleCrop`) leaves out every pixel without data in some window of the
  run, so a rim strip that only a later session's re-registration brings into
  view is left out of the settle's solve (not of the footprints) for the whole
  run.
- **The window settle engine (the default; internal param).** A Final
  settle on factors (a live stream's, or a recording's on either factor route)
  steps one factor window at a time (`settle.on_factors.engine` `window`);
  `frame` (set it in a config file) feeds the slow loop frame by frame
  instead, each frame rebuilt and solved. The window engine: look-back worker 0 solves every frame of a window, as
  a live stream's Extract on factors solves a window (by projection from the factors, or on
  frames rebuilt from them where a pixel without data lies under the
  library). The settle's solve first leaves out every pixel without data in
  some factor window of the run (`SettleCrop`: rim pixels of the field of view
  that registration had not yet sampled), so every window goes by projection;
  the footprints and statistics keep every pixel. The slow loop takes the
  window whole into its footprint statistics and cluster stores
  (`SlowLoop.observeWindow`, no frame rebuilt on the slow worker), hands out
  the window's visits (below), and publishes the library once they are all
  back. The windows are
  pipelined: as one window is taken up, the next goes out to worker 0, so its
  solve runs while this one is observed and visited. That next window is
  solved with the library published after the window before this one (the
  settle's first library for the first two windows): one window older than if
  each waited for the one before, and fixed by the plan, never by timing. A
  window's visits go out in sweeps: a sweep makes every tile due and hands
  each tile out once, to every free visit slot, so a tile that a visit's edits
  make due again waits for the next sweep. The window engine's budget is
  `settle.on_factors.window_refines`, refining visits per tile per window
  (default 1): a tile refines on every second visit and the others are passed
  over at hand-out, so a window makes twice that many sweeps
  (`on_factors_window_sweeps` in the resolved params), the next one starting
  once the one before reached every tile, without waiting for the visits out
  (in a repeatable run the visits go out in rounds). The settle visit rate is
  the frame engine's budget and plays no part here: the window engine spreads
  its visits evenly over the tiles, the frame engine makes the rate's visits
  where frames made tiles due. Without visit workers a window is stepped with
  the frame engine's work budget per frame instead. A window's request may take `LOOKBACK.windowFrameMs` per frame (at
  least the request timeout) before look-back is given up. It feeds whole
  windows under the same `settle.final.max_s` cap and level as the frame
  engine: every window when they fit, else `floor(cap / window)` windows spread
  over the recording. A settle that reads the file (or the recording, with factors off) feeds
  frames whatever the param says. The run record names the engine that ran
  (`final_settle.engine`) and how many windows went by projection and on
  rebuilt frames.

## What carries over from Discover to Extract

- **Library.** The fast loop solves with Discover's final library from frame 0.
- **Motion.** Replayed from Discover's record (`RunRecord`). There is no
  re-registration.
- **Flicker.** Replayed from the record.
- **Flat field.** Discover's newest map is applied from frame 0. It gets no
  more updates.
- **Keep region.** Discover's final keep, from frame 0 (see Keep region).
- **Noise map and preprocessor state.** Rebuilt by the replay from the
  calibrated state.
- **Not carried over.** The fast loop's trace-solver warm start: the replay
  builds a new engine. QC is not run during Extract; the QC columns of the
  export come from Discover's last snapshot, then are recomputed from the
  extracted traces.

**Where Extract on the file runs.** The frame and motion workers replay the
front half and the warp as in Discover. The front half of Extract carries
nothing from frame to frame (the flicker is the recorded one, the flat field
Discover's last map), so a front helper worker of its own, with its own reader of
the recording, takes every other batch: it starts from the frame worker's
calibrated state after calibration and runs the same code, and the frame worker
keeps the cursor and the per-batch bookkeeping and sends every batch on to the
motion worker in frame order. The trace worker runs the back half (background,
noise map) and the FOV images; a solve worker of its own solves the traces,
batch after batch in frame order with one engine, so the warm start carries from
batch to batch. The traces are bit for bit those of a single worker. Extract
makes no preview images (it shows no frames). The solve worker and the front
helper start with the first Extract and end at the next Discover start.

## Per-stage readout

The stage log (`createStageLog`) records each run: stage, index, start and end
time, outcome, frames, cells and library version. The stages add their own
counts:

- **Discover:** adds, merges, deletes, splits and refines (the slow loop's
  counters).
- **Extract:** frames and cells.

The export's `meta_json.stages` holds the same records. A reader shows a `refine` stage run as "Refine (removed stage)" and ignores its footprint-change fields (`footprints_refined`, `median_footprint_change`, `change_p90`, `refined_share`, `series`).

## Correlation vs distance

The Correlation tab (`components/CorrDistancePanel.tsx`, math in
`lib/corr-distance.ts`) plots the median Pearson r of cell-trace pairs against their
centre distance, a ground-truth-free check for incomplete demixing. Traces are
high-passed with a 15 s centred moving average; D is the median equivalent diameter at
half maximum of the footprints; bins are <0.5, 0.5-0.75, 0.75-1, 1-1.25, 1.25-1.5, 1.5-2, 2-3 and 3-6 D, each shown as median and IQR at its median pair distance, and the dotted line is the median over the 1.5-3 D pairs. Beside them is a canvas scatter of the individual pairs (continuous x, 0-6 D; points outside the fixed y range are counted, not drawn). Pairs: every pair within 6 D, the plotted range, for the stats and the scatter alike; only above 400,000 pairs is each kept with the same probability at every distance, so the density stays continuous (the note under the plot says so). Pairs beyond 6 D are not used. It runs on demand in a worker (`workers/corr-distance-worker.ts`), once, and returns the per-pair distance and r as typed arrays; the per-frame loop never sees it. Measured on 650 cells x 18,000 frames (random layout, uniform noise): 0.2 s with about 11,600 pairs within 6 D (D = 14 px), 1 s with about 73,000 (D = 40 px), in Node; one 47 MB f32 copy of the traces in the worker plus the same on the main thread while it is gathered. Real recordings may also share signal between
neighbours (neuropil, motion), so read the excess against a population null or a
before/after contrast, not as absolute leak. The plot data is not in the export.

## Sessions: library-flow modes

A run can hold several recording sessions of one animal (`src/lib/sessions.ts`,
`src/lib/session-run.ts`). The **library-flow mode** says how the stages above
compose with the sessions. It is the kind of a plan step, chosen in the project table.

| Mode         | Discover                                        | Extract                          | Cell ids              |
| ------------ | ----------------------------------------------- | -------------------------------- | --------------------- |
| **Separate** | per session, one after another (look-back on)   | per session                      | per session           |
| **Joint**    | once, through all sessions in order (look-back) | every session, the final library | same in every session |
| **Apply**    | none: a fixed library                           | per session                      | the library's         |

- **Joint** opens the sessions as one recording (`FrameSource.openSessions`):
  frames follow one another and `info.sessions` says where each session
  starts. Extract runs once over all of them with the final library, and the
  export is cut per session, so each session gets its own file with the same
  cell ids. The engine runs straight across a boundary, as it did when sessions
  were concatenated by hand.
- **Look-back in a Joint run.** While Discover runs, look-back (need-driven
  only) re-reads frames of the current session only:
  from a session's first frame on, the slow loop never hands out an earlier
  frame (`SlowLoop.setLookbackFloor`), so a frame is never preprocessed across
  a boundary. The Final settle after the last frame samples the whole run (the
  same plan and cap as one recording of that length; the footprints are shared
  by every session) and preprocesses each frame as its own session's, as
  Extract's replay does: the recorded flicker, the session's recorded
  re-registration before the rigid shift, and the back half from that
  session's own state (stage C snapshots each session's first and last batch;
  the source mask follows the session warp). See `lib/lookback-reader.ts`.
- **Separate** opens one session at a time and runs Discover (with look-back
  and the Final settle) and Extract on it before the next.
- **Apply** traces the cells of a past run unchanged (see "Seeded runs and Apply" below); a plan step of kind `apply` runs as a Separate step
  with `seed.apply` on.
- Every run is the run of a plan step and is automatic. After Discover (and its
  Final settle) it runs Extract, then writes the results into its run folder
  ([projects.md](projects.md)); a Discover-only run (Extract after Discover
  off) writes Discover's traces instead and never Extracts. In Separate mode it then opens the next session.
  A failed or cancelled stage stops the automatic run; the run file says
  `stopped` with the stage's error message. An error of the slow worker (a throw
  it caught or a crash, before its first status too) fails Discover until the
  final library is in, since Discover cannot finish without it: the run stops
  with "Cell discovery failed: …" and a History error line. A flat-field
  estimator error does not stop the run: it goes on without new maps, with a
  History warning. A session where Discover finds no cells is skipped and
  marked so in the run file.
- A single recording is a project of one session: its run is a Separate step
  of one, automatic like any other. A live stream is the same with a live
  stream as its one session; when it has no Extract (no factors) its run writes
  the traces solved as the frames came in.

### Boundaries

The frame source knows each frame's session (`sessionOfFrame`) and the
boundary frames (`sessionBoundaries`). The pipeline plan cuts the batch before
a boundary short, so every session starts a batch. Both pipeline engines call
`sessionHooks.onSessionBoundary(index, frame)` (`src/lib/session-boundary.ts`)
before that batch.

With the params' `motion.session_fix` on (the default), the stages carry the run
into the new session (measured in
`tools/cala-eval/results/2026-11-13-session-boundary-fix.md`). Within a session
nothing changes, and a one-session run is byte-identical to before.

- **Re-registration (stage B).** The mean of the new session's first batch is
  registered onto the mean of the previous session's last 100 registered frames:
  a translation search of ±40 px and rotations of ±3° (a similarity transform,
  `SessionAligner`). The transform is applied to every frame of the session
  before the per-frame corrector, which then works as within a session.
  - A rotation is applied when it is at least 0.1° and removes at least 10 % of
    the unrotated fit's decorrelation.
  - Without one, a translation beyond 10 px is applied as a whole-pixel shift;
    a smaller one is left to the corrector (its ±15 px search catches it).
  - The reference is the previous session's registered frames, not the
    corrector's template, because the template covers only the registration
    region (at most 384 px), too small for a ±40 px search.
  - Pixels the warp brings in from outside the FOV leave keep, as for the
    per-frame shifts (see Keep region). The flat-field estimator gets the session's
    translation added to each shift, and no frames of a rotated session.
- **Flicker (stage A).** The flicker reference is re-seated on the new session,
  as at the start of a recording, so a brightness step is not read as flicker
  and released over a second.
- **Background floor and noise map (stage C).** A gain and offset fitted
  between the first batch and the floor's boxcar of the previous session's
  last frames (trimmed least squares, corrected for the boxcar's noise) map
  the floor into the new session's brightness. The noise map is scaled by the
  new session's noise (the median of its frame differences in units of the old
  map). Fast-loop warm starts and slow-loop statistics are not reset: the
  measurement showed no benefit.
- **Extract** replays it: A and C redo their steps on the replayed
  frames (the flicker comes from the record), and B applies the transform
  recorded in the run record (`RunRecord.noteSession`). A run recorded before
  this has no transforms and replays without re-registration.
- The batch's step result carries what was done (`session`), and the run's
  event log gets a `setting` event ("session boundary") with the transform,
  floor gain and noise factor.

The run's event log gets a `session` event at each boundary as Discover
reaches it; the History plots and the cell trace draw a line there. The
session metadata and the run manifest list the boundary frames.

### Boundary flags

Discover of a Joint run judges each boundary: **ok**, **warning** or
**failed**, with a plain-language reason (`src/lib/boundary-flags.ts`,
`BoundaryMonitor`, fed by the pipeline store). The flags are observers: they
never change processing, and a one-session run computes none. Each threshold
compares a statistic of the boundary with a null built from the same
recording; the few fixed choices are in `BOUNDARY_FLAG_RULES` (one place).

| group                       | check          | what it reads                                                                                                                                                                                                                                                 | warning                                                                    | failed                                                                        |
| --------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| alignment (at the boundary) | `match`        | the re-registration's `ncc` against the same correlation within the sessions before: a block of 100 registered frames and the next batch, without rotation (`SessionAligner.nullSample`, one sample per ~108 frames), on the log decorrelation `−ln(1 − ncc)` | outside the null                                                           | nearer the chance level than a within-session match (keeps < ½ of its margin) |
|                             | `search_edge`  | the best rotation at the edge of the ±3° grid, or the best shift within 1 px of the ±40 px search                                                                                                                                                             | pinned, match ok                                                           | pinned, match not ok                                                          |
| change (after the window)   | `floor_fit`    | `floorKept`: the share of pixels the floor's gain/offset fit follows                                                                                                                                                                                          |                                                                            | under ½ (the fit describes a minority: a change it cannot model)              |
|                             | `noise_drift`  | ln(noise σ at the window's end / at its start) after the rescale, against the same over windows within the sessions before                                                                                                                                    | outside the null, and larger than the rescale's own step (ln `noiseRatio`) |                                                                               |
|                             | `floor_drift`  | the floor's move over the window in noise σ, against the same                                                                                                                                                                                                 | outside the null, and larger than the floor's step at the boundary         |                                                                               |
| outcome (after the window)  | `new_cells`    | slow-loop adds in the window, against the adds per window within the sessions before                                                                                                                                                                          | outside the null                                                           | and the excess is more than ½ the library at the boundary                     |
|                             | `silent_cells` | cells active in the window before the boundary (peak SNR ≥ 5, QC's pass rule, noise from the trace's first differences) that are silent or gone in the window after, against the same share between consecutive windows within the sessions before            | outside the null                                                           | and the excess is more than ½ of the active cells                             |

- **Chance level.** `SessionAligner.beginSession` also scores the moving image
  mirrored (rows, columns, both) over the same translation search: unrelated
  content with the same texture. Its best correlation is what the search finds
  by chance (`chanceNcc`). Within a session the match sits near 1; a field of
  view that is not the previous one sits near chance.
- **Outside the null** means 3.5 robust standard deviations (median and MAD),
  the Iglewicz & Hoaglin (1993) outlier cut for the modified z score. Counts
  use the same cut on the Anscombe scale (2√(x + 3/8)), divided by the null's
  overdispersion (variance over mean, at least 1); the silent share uses a
  quasi-binomial z with the null's dispersion.
- **Drift after a rescale.** The trackers settle a little after any boundary
  (the floor relaxes upward with τ = 120 s), while within a session they sit
  still, so the within-session null alone flags normal boundaries. A drift
  warns only when it is also larger than the step the rescale applied: the
  correction captured under half of the change (the majority rule).
- **Failed** is the majority rule: under half of a match's margin over
  chance, a fit that follows under half the pixels (the breakdown point of
  its median-based trimming), an excess of more than half the library or of
  the active cells.
- **The window** is `BOUNDARY_FLAG_RULES.windowS` = 30 s of stream after the
  boundary, in frames at the recording's fps (Miniscope recordings run
  10–60 fps). The within-session windows are the same length, aligned to each
  session's start; the first two of every session are left out (a run's
  discovery warm-up, and the window after a boundary). The null comes only
  from the sessions before the boundary. With fewer than 3 null samples a
  check says it is not judged.
- **When.** Alignment is judged at the boundary; change and outcome once the
  window has played in the fast and the slow loop (until then the flag is
  "ok so far", `pending`). A run that ends first leaves them not judged.
- **Where it shows.** A History event ("boundary check": a `warning` for a
  warning or failed boundary, a `setting` for ok) each time a verdict changes;
  the boundary line on the cell trace (orange for a warning, vermillion with a
  "!" for failed); a badge in the run's session list; the export
  (`meta_json.session.boundary`), the run file (`calab-run.json`,
  `results[].boundary`) and the project index (`runs[].streams[].boundary`), so the
  session table and View results show it.
- **What to do.** A failed boundary suggests running those sessions Separate.
  The session table's **Re-plan as Separate** puts the chain's sessions into
  the run plan as Separate runs; nothing switches by itself.
- Calibration (stitched sims and Samara's real Joint data):
  `tools/cala-eval/results/2026-11-13-boundary-flags.md`;
  `tools/cala-eval/boundary_flags_eval.ts` runs the same monitor on a
  `qc_eval --sessions … --session-fix all --boundary-log --churn-log` run
  (which writes the null samples to `boundary_null.tsv`).

### Results

One library per run: a Joint chain is one run, and each Separate session is a run of its own.
Each run gets its own folder in the project ([projects.md](projects.md)), and its run file
(`calab-run.json`) is written there before the run's first frame. Each session's results are
written when they are final: after its Extract (Separate), or for all sessions after the final
Extract (Joint). They go to a tree parallel to the data, never into a data folder:

```
<animal>/calab-project/
  calab-project.json, calab-index.json
  runs/2026-11-28_09-14-03_cala/              one run
    calab-run.json                            config, inputs, stages, results, record
    2026_11_10/14_02_33/My_V4_Miniscope/      the stream ref as a path
      cala-export.npz                         export format 8; meta_json.run is the run file
```

`readwrite` is asked for when the run starts. Without the File System Access API each run
downloads as `calab-project_<run id>.zip` when it ends (each file is built in memory first),
with the project file and the index as they were then. A manual Extract after the run writes
nothing automatically; use Export.

## Seeded runs and Apply

A run can start from the cells of a past run's export instead of an empty library (the params'
`seed` block; the setup page's **Start from footprints of a past run**):

- **Seeded** (`seed.apply` off): Discover starts with the chosen cells and works as usual: it
  refines them, may prune or merge them, and finds new cells, whose ids are above the largest
  seed id. A merge keeps the lower id, so a seed id still in the result is the same cell; those
  pairs are the lineage match file `identity/m-NNNN.json`.
- **Apply** (`seed.apply` on, or a plan step of kind `apply`): the cells are traced unchanged
  (the slow worker makes no visits and the cell set is frozen), with the source's ids, and the
  run's results share the source's id space. Look-back is off. At the end the library is rebuilt
  against the run's newest noise map; Extract then solves with it.

The slow worker places the cells with the run's first batch (`SlowLoop.seedFrom`,
`crates/cala/src/discover/seed.rs`): the mean of the run's registered frames before the
background floor, from its first frame to that batch (the fast loop sends it with the batch), is
registered onto the source's `fov_mean` (the same domain: the anatomy and vessels) by the session
aligner (Joint boundaries), with every translation kept and rounded to whole
pixels, and a rotation applied only when the data ask for one (then footprints are resampled and
their skirts dropped). A fit less than 0.1 above the chance level (`ALIGN_MARGIN`) places
the cells without a transform and says so (`alignment.method` `session-align:failed`). The cells are moved, not the frames, so the run keeps its own
coordinates. The run file's `alignment` is that session transform, the correction that
registers the new session onto the source: without rotation the cells move by `(−dy, −dx)`, so
tissue that moved down 7 and left 11 px is stored as `dy −7, dx 11`. The run page shows how the
tissue moved, the negated transform (`shift 7, −11 px`; a rotation as the negated angle). A cell whose centre leaves the frame or the FOV is dropped and counted
(`cells_offered` vs `cells_kept` in the run file's link). A source without `fov_mean` places the
cells without a transform (`alignment.method` `none`). A live stream's Extract reads the
factors and replays no frames, so its export's `fov_mean` and `fov_max` are taken over
Discover's frames (`fov_images.pass` `discover`, the flat field in force at each frame).

An export carries the footprints' skirts from format version 9. A rebuild from the footprints
gives back the supports, values and skirts exactly; the filtered columns and moats agree within
a tolerance, not bit for bit: the library filters many footprints per pass, Discover packs them
differently, and the flattener's low-pass tail reaches a little across a pass. The tolerance is
rounding plus that tail summed over every cell that could share a pass (`seed::check_rebuild`,
`qc_eval --apply-self-check`; `tools/cala-eval/results/2026-11-28-seeding.md`).

## Deferred

- **Repeated Discover** ("Discover again") is not offered. It would replay the
  same frames, so its add test would count the same evidence twice; a separate
  measurement will decide. (The slow worker's `replay` message, which Refine
  used and which could carry `all`, was removed with Refine.)
- **Merge-only and split-only runs** have no UI. The engine's `EditScope` stays
  general (`refine-prune`, `refine-merge`; `qc_eval --later-passes`), and
  `SlowLoop.setEditScope` accepts every name (the Final settle uses `refine`).

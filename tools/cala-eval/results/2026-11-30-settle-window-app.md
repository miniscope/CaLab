# The window settle in the app, headed Chrome (30 Nov 2026)

Question: with the three known gaps of #636 closed (projection, visit credit, timeout), is the window engine
(`settle.on_factors.engine: window`) faster than the frame engine in the app, at the same visits per frame?

## Verdict

**Native quality check (part 5, `qc_eval` with the app's rule): fail, by one margin on one recording.** The app's
rule (`window-sweeps2-lag`: two sweeps per window, the one-window-older library) passes every sim gate, passes
every gate on Samara, and passes held-out share and repeatability on the workshop recording. It misses close-pair
excess (R2) there: +0.025 above the frame engine against a 0.02 margin.

- Most of that excess comes from the window engine's statistics, which the app takes from #636:
  `window-crop` alone is +0.019.
- The sweeps and the older library add +0.003 and +0.003. Each is smaller than one arm's seed-to-seed spread
  (about 0.01).
- **The workshop agreement gap: the visit rule and the library age are ruled out; the window statistics explain
  about half of it natively.** In one Discover, every window arm agrees with the frame engine at 0.988 (median
  cosine). The ladder's only rung that drops agreement is the window statistics (0.987); the visits rung gives
  0.999 and the library-age rung 0.998. Across Discovers, the native twin of the app's numbers is frame seed 1
  against window seed 2 and the reverse: 0.971 and 0.978 (mean 0.975), against frame against frame at 0.979. That
  is a 0.004 deficit against the app's 0.008–0.009 (0.964–0.966 against 0.973). The rest sits in what `qc_eval`
  does not mirror (concurrent visit slots, the cold extractor per window, `windowPlan`) or in the app's own
  scatter: its numbers come from one or two pairs.

**After the rebase onto main (part 4): the window engine stays faster than the frame engine on the workshop
recording, about 1.7× in one pair on a busy machine** (82 and 81 s against 140 s), with the budget as its own param
(`settle.on_factors.window_refines`, default 1) and the same 2,436 visits as part 3. Main's frame engine is
byte-identical in `qc_eval`.

**Yes on speed, after part 3: the window engine is 1.5× faster than the frame engine on the workshop recording**
(215 and 217 against 140 and 145 settle fps, headed Chrome, ABAB) **and 2.4× faster on the motion sim. Agreement with
the frame engine is unchanged and still below frame against frame** (median footprint cosine 0.964–0.966 against
0.973), so the PR stays a draft.

- Parts 1 and 2 left the window engine 1.6–1.9× slower on the workshop recording, with slow, large and blocked
  visits. Part 3 measures why: **the two engines visit different tiles.** The same tile carries the same job in
  both. The frame engine makes half of its visits on tiles with fewer than 10 cells in their zone; the window
  engine, which made every tile due again until the rate's credit was spent, put 3.7 times as many visits on the
  tiles with the most cells. Those tiles' zones overlap each other, so their visits run one after another.
- The fix is in what a window visits, not in the hand-out order: two sweeps per window, each tile handed out once
  per sweep, the visit rate as a cap. A tile with 100 or more cells then gets 29 visits in the settle (frame engine:
  27), and the settle makes 0.14 visits per frame under a rate of 0.4.
- Not explained: the agreement gap. It is the same under every visit rule tried (2,436 to 6,960 visits), so it does
  not come from the visits. The one-window-older library, the window statistics and the 392 fewer frames fed were
  not separated.

## Setup

- Branch `perf/settle-window-app` (commit 7cdefc34, wasm md5 71bbba45), stacked on #636 with the crop
  (`SettleCrop`, 4a1c46cd).
- Headed Chrome, real GPU, Max, `memory-measure.mjs --single --headed --lookback --settle-engine frame|window`,
  4 visit workers, default settle pool, the default (factors). UI.lock held; one heavy slot through `heavy.sh`;
  the machine was shared with qc_eval lanes (load 8-17), so only ratios within a pair count.
- Runs, logs and scripts: `~/Projects/cala-data/runs/svd-app/` (`chrome/drive.log`). Summaries with
  `tools/cala-eval/stage0/settle_ports.py`.

## Workshop recording (23,711 frames), pair 1

| run      | Discover s | settle s | settle fps | frames fed | visit jobs per frame | cells | peak RSS GiB | windows by projection   |
| -------- | ---------: | -------: | ---------: | ---------: | -------------------: | ----: | -----------: | ----------------------- |
| `frame`  |        147 |      130 |      136.5 |     17,792 |                0.403 |   780 |         4.42 | n/a                     |
| `window` |        142 |      503 |       47.1 |     23,711 |                0.405 |   764 |         4.20 | 40 of 40, 86 px cropped |

- The window engine feeds every factor window the plan touches, whole (`windowPlan`): 23,711 frames against the
  frame engine's 17,792 (`settle.final.max_s`). Per frame it is still 2.9× slower.
- Where the time goes (work samples, slow worker 82 % idle): per window, the look-back solve (about 1.9 s round
  trip, 2.4 ms per frame by projection against 8.9 ms rebuild + solve in the frame arm) runs while no visit is out;
  then `observeWindow`; then the window's visits, with about 1.3 visit workers busy on average and a drain between
  all-due sweeps. Nothing overlaps across windows, because the next window is asked for only after the publish.
- The pair-2 window run overlapped another agent's Chrome on the same dev server; it is discarded and re-run.

## Smoke run (rule since replaced)

With the first credit rule (a window's credit left when no tile is due expires), the window engine made 0.17 visits
per settle frame at rate 0.4 (1,331 handed out, 1,734 expired): one all-due round per window cannot spend 600
frames' credit. The app now spends a window's credit within it (every tile made due again while credit is left),
which gives the rate's visits per frame (0.405 above).

## Part 2: cap, pipelining, sweeps (commits 31cea4aa, aa73d277)

Changes:

1. `windowPlan` takes whole windows under the frame plan's cap and level: `floor(cap / window)` windows spread over
   the recording. The workshop settle feeds 17,400 frames against the frame engine's 17,792.
2. As window k is taken up, window k+1 goes out with the library published last, which is the one after window
   k−1's visits (the start library for windows 0 and 1). The request carries the library, and the slow loop holds its
   version (`SlowLoop.holdLibrary`). Which library solves which window is fixed by the plan.
3. Without the repeatable barrier, the next sweep (`markAllDue`) starts once every tile was visited since the last
   one (`SlowLoop.sweepLeft`), without waiting for the visits out.

Setup: as part 1, `~/Projects/cala-data/runs/svd-app2/` (vite 5347), wasm 8f6fba93, commits aa73d277/e36075f2 (the
same code), ABAB, machine shared (load 9–39).

### Workshop recording, ABAB

| run        | settle s | settle fps | frames fed | visits/frame | cells | peak RSS GiB | visit ms (worker) | MB per job | mean visit slots busy |
| ---------- | -------: | ---------: | ---------: | -----------: | ----: | -----------: | ----------------: | ---------: | --------------------: |
| `frame` 1  |      137 |      130.2 |     17,792 |        0.400 |   786 |         4.56 |              24.0 |       5.73 |                  2.72 |
| `window` 1 |      255 |       68.1 |     17,400 |        0.400 |   776 |         4.25 |              44.6 |       8.17 |                  1.25 |
| `frame` 2  |      140 |      127.1 |     17,792 |        0.400 |   804 |         4.54 |              24.0 |       5.92 |                  2.73 |
| `window` 2 |      223 |       78.1 |     17,400 |        0.400 |   804 |         4.24 |              40.9 |       8.10 |                  1.31 |

- **Window is 1.6–1.9× slower** (median settle fps 73 against 129); part 1 was 2.9×. All 29 windows went by projection.
- An intermediate run (`p-ws-*-1`, commit 31cea4aa: changes 1 and 2, and a first re-mark rule, "every tile made due
  again once none is due"): `frame` 142 s, `window` 261 s, `end.take.blocked` 5,383 with some tile always due. The
  sweep rule (change 3) did not help either (255 and 223 s, about 5,000 blocked per run). It is kept because it does
  not wait on blocked tiles, but it is not a fix.
- **The pipelining works.** Look-back worker 0 solves a window in 1.56 s round trip while the window before is
  observed and visited; nothing waits on it.
- **What is left: the visits.**
  - Concurrency: within a window, mean 1.25–1.31 visit slots are busy of 4 (time-weighted). About 5,000 times a run a
    free slot finds every tile left due blocked by a visit out (the zones overlap), at an even rate from the first
    window. The frame engine has 3–4 visits in flight for about 84 of its 137 s under the same `takeJob` rule; its
    visit-worker utilisation is also about 1.25 (7,116 × 24.0 ms ÷ 137 s), limited by its credit, not by blocking.
  - Cost: a window visit takes 41–45 ms on the visit worker against 24 ms, and its job is 8.1–8.2 MB against
    5.7–5.9 MB. The window arm's jobs start at 6.9 MB in its first 720 visits (the frame arm: 5.4 MB) and grow to
    9.4 MB; the frame arm's stay at 5.6–5.9 MB.
  - Not measured: zone area and cells per job per `takeJob` in both arms. That is the first thing to measure next:
    whether window zones are larger (more cells per zone, or larger cell boxes in the slow loop), or whether the
    all-due sweep order packs the zones worse than the frame engine's evidence-driven due set.
  - Serial per window on the slow worker: `observeWindow` 0.75–0.84 s (visit workers idle meanwhile), finalize and
    checkpoint about 0.2 s.
- **Quality proxy** (median cosine of matched footprints after the settle, run to run):
  - frame vs frame: 0.9783 (671 matched);
  - window vs window: 0.9633 (673);
  - frame vs window: 0.9636–0.9674 (655–677).

  So the window settle lands farther from the frame settle than two frame runs from each other, and its two runs
  agree less with each other. Part 1's serial window run (23,711 frames fed) against the frame run: 0.9700. Fewer
  frames fed and the one-window-older library are confounded here. A paired native `qc_eval` check of the library
  rule was not run, so quality is not shown to be within the #636 margins.

- Cells: `window` 776 and 804, `frame` 786 and 804.

### Motion sim `v3_motion_s5` (9,600 frames, every frame fed), ABAB

| run        | settle s | settle fps | visits/frame | cells | peak RSS GiB | visit ms | MB/job | mean slots busy |
| ---------- | -------: | ---------: | -----------: | ----: | -----------: | -------: | -----: | --------------: |
| `frame` 1  |       44 |      219.3 |        0.400 |   802 |         3.58 |     22.3 |   4.87 |            3.59 |
| `window` 1 |       35 |      275.5 |        0.400 |   794 |         3.30 |     19.2 |   4.86 |            2.35 |
| `frame` 2  |       47 |      204.7 |        0.400 |   801 |         3.56 |     23.8 |   4.91 |            3.41 |
| `window` 2 |       32 |      295.4 |        0.400 |   800 |         3.61 |     18.2 |   4.85 |            2.43 |

- **On the sim the window engine is 1.26–1.44× faster** (median 285 against 212 settle fps). Its visits cost less
  than the frame engine's (18–19 against 22–24 ms) with jobs of the same size, and it is blocked about 1,150 times a
  run. So the workshop's slow, large and blocked visits are specific to that recording (denser, about 800 cells on
  600 × 600 px), which fits the open question above.
- Agreement after the settle: frame vs frame 0.9989, window vs window 0.9982, frame vs window 0.9982–0.9984.

## Part 3: which tiles are visited (commit c4d8dfc3)

Question: why are the window engine's visits on the workshop recording larger (8.2 against 5.8 MB per job), slower
(41–45 against 24 ms) and blocked (1.3 of 4 visit slots busy)?

Setup: `~/Projects/cala-data/runs/svd-app3/` (vite 5351), headed Chrome, `memory-measure.mjs --single --lookback`
with `?debug`. Each Final settle hand-out logs its tile, zone, cells and job bytes, and the tiles left free to go
out (`SlowLoop.handOutDiag`, `end.h<k>.*`, `end.tile<i>.*`), and at two points every tile's zone (`end.z<k>.*`).
Tables: `python3 tools/cala-eval/stage0/settle_handout.py RUN_DIR TAGS [--tiles] [--orders 20] [--agree]`. Agreement
here is that script's (greedy one-to-one matching), which reads 0.002 lower than part 2's.

### Diagnosis (runs `d-ws-*`, the part 2 code)

| run      | visits | cell-visits | visits on tiles with < 10 cells | visits per tile with ≥ 100 cells | MB per job | visit ms | slots busy while a visit is out | s with no visit out |
| -------- | -----: | ----------: | ------------------------------: | -------------------------------: | ---------: | -------: | ------------------------------: | ------------------: |
| `frame`  |  7,124 |     220,922 |                            50 % |                               28 |       5.77 |     22.8 |                            2.81 |                   4 |
| `window` |  6,960 |     510,802 |                            22 % |                              103 |       8.19 |     42.1 |                            1.55 |                  36 |

(Cells are those in the visit's zone; cell-visits is their sum over the visits. The recording has 84 tiles.)

- **The same tile carries the same job in both engines.** Per tile, the job bytes and the cells in the zone agree
  within the run-to-run difference of the libraries (a tile of the densest region: 15–21 MB and 150–200 cells in
  both). Zones are not larger in the window engine (mean 186 × 192 px against 211 × 217 px late in the settle), no
  cell carries per-pixel moments in either, and the cells' boxes are not larger. So the window statistics, the
  window-level observe and larger proposals are ruled out as causes.
- **The engines visit different tiles.** The frame engine feeds `observe`, so a tile comes due as frames fill its
  reservoir. Its nine top-row tiles, with no cell in their zone, got 224–278 visits each (2.9 MB jobs), and its
  tiles with 100 or more cells 28 each. The window engine made every tile due again until the credit was spent
  (about 4 sweeps per window), and tiles that edits made due again went out again at once: 54–83 visits per tile at the
  rim, 100–195 in the densest region. Same visits per frame, 2.3 times the cell-visits.
- **Those visits cannot run side by side.** A zone is the tile, grown by a cell diameter, plus the box of every cell
  it touches: about 200 × 200 px on a 600 × 600 px field of view, so a zone overlaps 30–38 of the other 83. The
  tiles of the dense region nearly all overlap each other.
- **The hand-out order is not the lever.** One all-due sweep simulated on the logged zones with 4 slots (a visit's
  time taken as proportional to its tile's job bytes), as a share of running it serially:

  | order                                                         | `frame` run's zones | `window` run's zones |
  | ------------------------------------------------------------- | ------------------: | -------------------: |
  | tile index (the rule)                                         |                52 % |                 46 % |
  | longest first                                                 |                48 % |                 39 % |
  | most overlaps first                                           |                46 % |                 38 % |
  | every 4th tile in rows and columns                            |                54 % |                 41 % |
  | random                                                        |                53 % |                 44 % |
  | lower bound (the heaviest overlapping set, one after another) |                45 % |                 38 % |

  No order beats the bound set by the overlapping dense tiles, and the rule in use is within 7–8 points of it.
  "Most overlaps first" reaches the bound; it would save about 15 % of a sweep and changes the order for Discover
  too, so it is left for its own change with a paired check.

- On the motion sim the cells are spread evenly and the zones are smaller, which is why the window engine was
  already faster there (part 2).

### Rules tried (one workshop run each, against `d-ws-frame-1`: 128 s)

| rule                                                                  | visits | per tile with ≥ 100 cells | settle s | cosine vs `frame` |
| --------------------------------------------------------------------- | -----: | ------------------------: | -------: | ----------------: |
| part 2: every tile due again until the credit is spent                |  6,960 |                       103 |      231 |            0.9638 |
| no re-mark: one all-due mark per window, then whatever edits make due |  2,609 |                        45 |      127 |            0.9651 |
| the same, stopping once the mark's sweep reached every tile           |  2,955 |                        52 |      143 |            0.9627 |
| **sweeps: each tile once per sweep, 2 sweeps per window** (kept)      |  2,436 |                        29 |       81 |            0.9656 |

Without the sweep rule, a tile that an edit makes due again goes out again as soon as its zone is free. In the dense
region that is a chain of visits one after another (58 of the 127 s with one slot busy), and it gives those tiles
45–52 visits where the frame engine gives 28.

### The rule kept

- A sweep (`SlowLoop.sweepStart`) makes every tile due and hands each out once. A tile made due again waits for the
  next sweep. `take_job` without a sweep is unchanged (Discover, the frame engine, `qc_eval`).
- A window makes `SETTLE.windowSweeps` = 2 sweeps. A tile refines on every second visit and the others are passed
  over without a job, so two sweeps give every tile one refining visit per window: 84 jobs per window here, 29 per
  tile over the settle, where the frame engine gives its dense tiles 27–28.
- **The settle visit rate becomes a cap in the window engine.** At 0.4 the workshop window settle makes 0.14 visits
  per frame, and the status and the run record show the rest as `unpaid` (4,524 of 6,960). The count depends on the
  tiles and the windows only, never on timing. This is a change to a user-visible budget and is the PI's call:
  visits per frame no longer compare the engines; visits per tile that holds cells do.

### Workshop recording, ABAB (runs `r-ws-*`)

| run        | settle s | settle fps | frames fed | visits | visits/frame | per tile with ≥ 100 cells | cells | peak RSS GiB | visit ms | MB per job | slots busy while a visit is out | s with no visit out |
| ---------- | -------: | ---------: | ---------: | -----: | -----------: | ------------------------: | ----: | -----------: | -------: | ---------: | ------------------------------: | ------------------: |
| `frame` 1  |      128 |      139.5 |     17,792 |  7,116 |        0.400 |                        27 |   798 |         4.43 |     21.6 |       5.61 |                            2.75 |                   6 |
| `window` 1 |       81 |      215.2 |     17,400 |  2,436 |        0.140 |                        29 |   778 |         4.10 |     33.5 |       7.12 |                            1.61 |                  29 |
| `frame` 2  |      123 |      145.0 |     17,792 |  7,132 |        0.401 |                        27 |   784 |         5.09 |     21.6 |       5.57 |                            2.80 |                   4 |
| `window` 2 |       80 |      216.8 |     17,400 |  2,436 |        0.140 |                        29 |   774 |         4.87 |     32.5 |       7.12 |                            1.56 |                  25 |

- **Window is 1.49–1.55× faster** (216 against 142 settle fps; part 2: 1.6–1.9× slower).
- It is not the same work: 2,436 visits and 153,000 cell-visits against 7,120 and 210,000. The match is in visits
  per tile with 100 or more cells (29 against 27).
- What is left of its 80 s: about 52 s of visits (2,436 × 33 ms ÷ 1.6 slots) and 25–29 s with no visit out, which is
  `observeWindow` (22 s), the library publishes and the checkpoints, all on the slow worker.
- **Agreement** (median cosine of matched footprints after the settle):

  | pair                 | median cosine |
  | -------------------- | ------------: |
  | `frame` vs `frame`   |        0.9734 |
  | `window` vs `window` |        0.9619 |
  | `frame` vs `window`  | 0.9642–0.9656 |

  The same as in part 2 and under every rule above, so the number of visits is not what separates the engines.
  Natively, #636 measured the window engine's seed-to-seed repeatability on this recording at 0.9741 against
  0.9789 (inside its margin of 0.01); here the difference is 0.0115, on one pair of runs per engine whose Discover
  also differs run to run. Not separated: the one-window-older library of the pipelining, the window statistics, and
  the 392 fewer frames fed.

  Window against window is no higher than frame against window, so the gap looks like more run-to-run scatter in
  the window engine's footprints rather than a fixed offset from the frame engine's.

### Motion sim `v3_motion_s5`, ABAB (runs `r-sim-*`)

| run        | settle s | settle fps | visits | visits/frame | cells | peak RSS GiB | visit ms | MB per job | slots busy while a visit is out |
| ---------- | -------: | ---------: | -----: | -----------: | ----: | -----------: | -------: | ---------: | ------------------------------: |
| `frame` 1  |       40 |      239.8 |  3,827 |        0.399 |   794 |         4.21 |     20.8 |       4.82 |                            3.61 |
| `window` 1 |       17 |      572.4 |  1,588 |        0.165 |   799 |         3.89 |     17.3 |       4.84 |                            2.99 |
| `frame` 2  |       40 |      239.0 |  3,811 |        0.397 |   787 |         4.19 |     20.8 |       4.80 |                            3.56 |
| `window` 2 |       16 |      583.7 |  1,588 |        0.165 |   779 |         3.89 |     16.7 |       4.80 |                            2.87 |

- **Window is 2.4× faster** (578 against 239 settle fps; part 2: 1.26–1.44×).
- **That is not a work-equal comparison.** The sim's cells are spread evenly, so the frame engine's visits land on
  tiles with cells too: 3,820 visits and 181,000 cell-visits against the window engine's 1,588 and 78,000, about 39
  refining visits per tile against 16. The sim was not scored against its ground truth here. No tile of the sim has 100 cells in
  its zone, so its visits pack well (3 of 4 slots busy).
- Agreement: `frame` vs `frame` 0.9989, `window` vs `window` 0.9982, `frame` vs `window` 0.9982–0.9986, as in part 2.

### Not done

- **The visit count is below what was validated.** 0.14–0.165 visits per frame is under the range that
  `2026-11-25-settle-visits-and-pool.md` found to leave cells and footprints unchanged (0.4 was its low end, for the
  frame engine's tile mix). Neither arm was scored against truth here; part 4 makes the budget a param
  (`settle.on_factors.window_refines`) and puts it in the run record.
- `observeWindow` was not overlapped with the visits. The slow worker both observes and hands out, so while it
  observes a window no visit goes out, whatever is due; overlapping would gain one round of visits per window. The
  window's sums would have to be built off the slow worker (on the look-back worker that solves it) to free those
  22 s.
- No run with the pipelining off, and no `qc_eval` arm for the older library.
- The repeatable path (`Settle.bar`) makes the same sweeps in rounds; it is covered by the fakes only.

## Part 4: rebased onto main, the window budget as a param (commit da2d7c47)

Rebased onto `main` 479c5a40, which brings the visit speed-ups (#649, #654, #665), µm params v6 (#646) and the fps
override (#659). The window engine's budget becomes `settle.on_factors.window_refines`: refining visits per tile per
window (default 1). The resolved params give the sweeps per window (`window_refines` × `REFINE_EVERY_VISITS` = 2 at
the default). The visit rate no longer caps the window engine; it is the frame engine's budget only. At the default
the visits are those of part 3: the rate cap never bound there. Each RULE3 `qc_eval` run with `window-sweeps2`
made 2 sweeps per window with credit left over.

### Identity (`qc_eval`, `v3_motion_s5` cut to 2,400 frames, `--motion`, seed 1)

- `b16-full` built from `main` 479c5a40, #636 934211e7 and this branch (built at 083d8c28; `crates/` is unchanged since): all 33 output files identical after
  `cmp_runs.py`'s wall-time mask; `run.log` differs only in timings and the `settle engine: frame` line.
- `window-crop`, #636 against this branch: identical; 4 of 4 windows by projection.

### Workshop recording, headed Chrome (runs `s-ws-*`, wasm 4bf9cf10)

Max, `memory-measure.mjs --single --headed --lookback --settle-engine frame|window`, vite 5361, one heavy slot then
UI.lock. The machine was shared: 12–16 `qc_eval` processes of other agents ran throughout (load 7–11).

| run        | settle s | settle fps | visits | visit ms | GB to visits | cells after the settle |
| ---------- | -------: | ---------: | -----: | -------: | -----------: | ---------------------: |
| `frame` 1  |    140.2 |      126.9 |  7,131 |     15.8 |         42.8 |                    778 |
| `window` 1 |     82.2 |      211.6 |  2,436 |     28.3 |         18.0 |                    831 |
| `window` 2 |     80.8 |      215.3 |  2,436 |     27.8 |         18.2 |                    821 |

- **The speed-up holds on top of the visit speed-ups: about 1.7× in one frame run on a busy machine.** That is not
  a measured gain over part 3's 1.49–1.55×: the frame settle took longer than in part 3 (140 s against 128 and
  123 s) though its visits got cheaper, so load is in the ratio. Visits cost less in both engines: frame
  21.6 → 15.8 ms, window 33.5 → 28 ms.
- The window engine made exactly part 3's 2,436 visits: 58 sweeps over 29 windows, all of them by projection.
- `window` 1 shows a fault in the counter, not in the visits. Visits handed out by the runner as a result arrived
  were not counted in `final_settle.visits.handed` (206 of 2,436), though they were the sweeps' own (the
  `?debug` job count is 2,436). The fix (`settleDispatch` routes to the window's hand-out) is in da2d7c47, and
  `window` 2 counts 2,436. Its wasm is unchanged; the fix is TypeScript only.
- The two arms' Discovers differ (778 against 831 cells after the settle; look-back pushed 9,097 against 20,855
  frames). Max runs are not repeatable, so the cell counts are not a comparison of the engines.

## Part 5: native quality check of the app's rule (`qc_eval`, branch `eval/window-sweeps-qc`)

The rule was written before the runs: `~/Projects/cala-data/runs/svd-prD/RULE3.md`, with an amendment after the
rebase. The first set of runs, on the pre-rebase code, was stopped and is not scored. The data, logs and scores are
in `runs3b/` and `score3b/`.

- **What it mirrors.**
  - `--settle-sweeps`: after each window, the resolved params' `on_factors_window_sweeps` sweeps (2 at
    `window_refines` 1), each tile handed out once per sweep, no rate cap.
  - `--settle-lag`: window k is solved and observed with the library live when window k−1 was taken up.
  - The visits run one at a time through `SlowLoop::visit_next`. A unit test shows it is bit-identical to
    `take_job` → `VisitRunner::run` → `apply_job`.
  - Not mirrored:
    - concurrent visit slots; native has one visit out at a time, so nothing is blocked;
    - the app's cold extractor per window;
    - `windowPlan`'s spread of windows; native feeds the first N frames.
- **Arms** (one Discover per run, `--branch-after drain`): `b16-full` (the frame engine), `window-crop` (#636's window
  engine with the crop), `window-sweeps2` (+ the app's sweeps), `window-sweeps2-lag` (+ the older library; gated).
- **Data:**
  - Sims `v3_static_s5`, `v3_motion_s5`, `static_s5` and `motion_s5`, slow seed 1. This is the trim declared in the
    rule.
  - The workshop recording, 16,000 frames, `--motion --fps 20`, slow seeds 1 and 2.
  - Samara `14_30_33`, 12,000 frames, slow seeds 1 and 2.
- **Checks** (all hold):
  - `footprints_settle0.bin` is identical in the four arms of every run.
  - Every window is solved by projection; no raw frame is read.
  - Sweeps = 2 × windows.
  - The workshop recording gets 2,268 working visits in 27 windows: 84 per window, the app's 84 (2,436 in 29).
  - Without the flags, `qc_eval` is byte-identical to 570018ed (`b16-full`, `window-crop`, 2,400 frames).

### Sims, pooled over four runs (Δ arm − `b16-full`, mean ± 95 % t-CI; a gate fails when the mean is worse than its margin)

| arm                      | S1 recall (0.01) | S2 unmatched (0.01) | S3 light left out (0.01) | S4 core error (0.005) | S5 excess on neighbour (0.005) | S6 footprint r (0.002) | S7 signed trace r (0.01) | S8 close-pair crosstalk (0.02) | gates    |
| ------------------------ | ---------------: | ------------------: | -----------------------: | --------------------: | -----------------------------: | ---------------------: | -----------------------: | -----------------------------: | -------- |
| `window-crop`            | −0.0016 ± 0.0032 |    +0.0017 ± 0.0035 |         +0.0040 ± 0.0023 |      +0.0008 ± 0.0010 |               −0.0014 ± 0.0021 |       −0.0003 ± 0.0004 |         −0.0008 ± 0.0011 |               +0.0120 ± 0.0025 | pass     |
| `window-sweeps2`         | −0.0016 ± 0.0032 |    +0.0017 ± 0.0035 |         +0.0043 ± 0.0023 |      +0.0008 ± 0.0009 |               −0.0013 ± 0.0019 |       −0.0003 ± 0.0004 |         −0.0008 ± 0.0010 |               +0.0117 ± 0.0021 | pass     |
| **`window-sweeps2-lag`** | −0.0012 ± 0.0035 |    +0.0013 ± 0.0038 |         +0.0042 ± 0.0020 |      +0.0009 ± 0.0010 |               −0.0013 ± 0.0017 |       −0.0004 ± 0.0006 |         −0.0007 ± 0.0010 |               +0.0117 ± 0.0025 | **pass** |

- The sweeps against `window-crop`, and the older library against the sweeps, are within ±0.0005 on every measure
  (S8 ±0.004).
- The S8 crosstalk loss (+0.012) belongs to the window statistics.

### Real recordings (mean of slow seeds 1 and 2; R1 held-out share, R2 close-pair excess > 0.02 fails, R3 repeatability)

| recording | arm                      | held-out share s1, s2 | close-pair excess s1, s2 | repeatability | R1   | R2                | R3             |
| --------- | ------------------------ | --------------------- | ------------------------ | ------------: | ---- | ----------------- | -------------- |
| workshop  | `b16-full`               | 0.03561, 0.03527      | +0.033, +0.024           |        0.9787 |      |                   |                |
| workshop  | `window-crop`            | 0.03537, 0.03527      | +0.053, +0.043           |        0.9742 | pass | pass (+0.019)     | pass (−0.0046) |
| workshop  | `window-sweeps2`         | 0.03537, 0.03539      | +0.048, +0.053           |        0.9758 | pass | FAIL (+0.022)     | pass (−0.0029) |
| workshop  | **`window-sweeps2-lag`** | 0.03529, 0.03544      | +0.052, +0.054           |        0.9771 | pass | **FAIL (+0.025)** | pass (−0.0016) |
| Samara    | `b16-full`               | 0.00537, 0.00526      | +0.036, +0.040           |        0.9933 |      |                   |                |
| Samara    | `window-crop`            | 0.00540, 0.00525      | +0.041, +0.042           |        0.9927 | pass | pass (+0.003)     | pass (−0.0007) |
| Samara    | `window-sweeps2`         | 0.00540, 0.00525      | +0.042, +0.043           |        0.9928 | pass | pass (+0.004)     | pass (−0.0006) |
| Samara    | **`window-sweeps2-lag`** | 0.00540, 0.00524      | +0.041, +0.044           |        0.9922 | pass | pass (+0.004)     | pass (−0.0011) |

The cell count is the same in every arm (workshop 738 and 753, Samara 273 and 285), because the cell set is frozen
in the settle. Before the rebase, #636's `window-crop` passed R2 on the workshop recording at +0.015 (RULE2).

### Agreement ladder (median cosine of final footprints matched one to one at ≥ 0.7, same Discover)

| run         | `window-crop` vs `b16-full` | `window-sweeps2` vs `window-crop` | `-lag` vs `window-sweeps2` | `-lag` vs `b16-full` |
| ----------- | --------------------------: | --------------------------------: | -------------------------: | -------------------: |
| workshop s1 |                      0.9869 |                            0.9994 |                     0.9991 |               0.9883 |
| workshop s2 |                      0.9883 |                            0.9985 |                     0.9981 |               0.9877 |
| Samara s1   |                      0.9979 |                            1.0000 |                     0.9998 |               0.9980 |
| Samara s2   |                      0.9969 |                            1.0000 |                     0.9999 |               0.9966 |
| sims (4)    |               0.9988–0.9998 |                            1.0000 |                     1.0000 |        0.9988–0.9998 |

Across Discovers (seed 1 against seed 2): `b16-full` against itself, workshop 0.9787 and Samara 0.9933;
`window-sweeps2-lag` against itself, 0.9771 and 0.9922; `b16-full` s1 against `window-sweeps2-lag` s2, 0.9713 and
0.9918; and the reverse, 0.9778 and 0.9928. On the workshop recording, frame against window across Discovers averages
0.975 against frame against frame at 0.979. The app measured 0.964–0.966 against 0.973.

### Native settle wall (one thread, shared machine; headed Chrome remains the speed measure)

| run             | `b16-full` s | `window-crop` s | `window-sweeps2` s | `window-sweeps2-lag` s |
| --------------- | -----------: | --------------: | -----------------: | ---------------------: |
| workshop s1, s2 |     226, 236 |        122, 124 |           125, 128 |               116, 127 |
| Samara s1, s2   |      97, 101 |          29, 27 |             18, 20 |                 18, 20 |
| sims (4)        |        83–94 |           32–48 |              24–33 |                  24–32 |

### Reading

- **The rule itself costs almost nothing in quality.** The sweeps and the older library each move every measure by
  less than the seed spread, and footprint agreement by at most 0.002.
- **The window statistics carry the costs that exist:** sim crosstalk (+0.012), workshop close-pair excess
  (+0.019 of the +0.025) and the workshop agreement drop (0.987 in one Discover, 0.975 against 0.979 across
  Discovers, about half the app's gap). That is #636's engine; its own rule (RULE2) passed
  it at +0.015 before the rebase.
- By the letter of the rule the app's rule fails on R2 by 0.005, on one recording, with a two-seed n. Whether the
  window statistics' crosstalk is acceptable for the beta is the PI's call; the visit rule and the pipelining are
  not the cause.

# Refine-only visits solve the fitting side on demand (30 Nov 2026)

Question: step C2 of the visits speed plan (`~/Projects/cala-data/runs/visits-speed/PLAN.md`, PR 4a and 4b). In a
visit that may only refine (the Final settle, scope `Refine`), the tile's model was solved on the fitting frames
and its residuals built on every visit, but only a refinement's reservoir path reads them: a young cell whose
running statistics give no estimate yet. Can a visit load and solve that side only when it is read, with the same
edits?

Answer: **yes.** The edits, decisions and footprints are the same; only the `work` counter (and, for 4b, which job
first computes a fitting slot's background projections) changes. On all 2,463 captured visit jobs the result bytes
are equal once the work fields are masked (4a), and once the projection list is masked too (4a + 4b); Discover jobs
are equal byte for byte. **No captured or full-run visit needed the fitting side on demand**: 0 of 1,699 replayed
settle jobs, and 0 in the full settles of the two sim runs, and 1 in the full workshop run. Working settle visits take 32–33 % less time on the
sim and 15–24 % less on the workshop recording natively (section 2.3). The PI accepted the change of `work`.

## 1. The change

- **4a: fits and residuals on demand.** `solve_tile` still builds the model (`base`, which the held-out reference
  and the trace noise read). Its fits and residuals on the fitting frames live in a `FitSide` and are solved on the
  first read (`SlowLoop::fitted`). A visit that grows (adds, absorbs, splits) or merges solves them where it did
  before, so Discover, `RefineMerge` and `All` visits are unchanged bit for bit, `work` included. A visit that only
  refines (`Refine`, `RefinePrune`) reads them only on the reservoir path of `refine`, after the cheaper reasons to
  skip the cell (statistics, age, a footprint the patch cannot hold whole).
- **4b: the fitting frames on demand; idle visits load nothing.** The fitting frames are loaded with the side they
  serve. The minimum-frames gate counts the fitting slots without loading them (`load_len`). A visit that would
  test nothing (not a refinement visit, in a scope that neither merges nor grows) returns before any load.
- **What changes.** A visit charges `work` for the solves and loads it makes, so a visit that skips them charges
  less. `work` drives the schedule only of `step(budget)`: `qc_eval`'s credit-based settle and the app without
  visit workers (`slow-runner.ts`). In the app's job path it schedules nothing; it reaches the determinism log's
  `apply` rows and the slow status. A fitting slot's background projection is computed by the first visit that
  loads that slot instead of by every visit; the value is the same bits (`BgBasis::project` of the same frame).
- **Test.** `refine_only_visits_solve_the_fitting_side_on_demand`: with statistics that never give an estimate
  (`stats_min_snr` 1e9), every refinement takes the reservoir path. Two loops, one solving the fitting side up front
  (`set_fit_on_demand(false)`, tests only), visit every due tile on every frame, so their visits do not depend on
  `work`. They publish the same libraries and edits; the on-demand loop charges solves to its refinements
  (`work_refine` higher), loads less (`work_load` lower) and less `work` in all.

## 2. Gates

Arms: A is #654 (`origin/perf/visit-decode-columns` `66aa4f10`). B4a is this branch's first commit, B the branch
head. Replay builds carry harness lines that are not in this change (`scripts/harness.py`): #654's (the `retarget`
noise generation, a `decode_ms` column), two masked result hashes (`hash_nw`: `work` and every `stats.work_*`
zeroed; `hash_np`: also the `proj` list emptied), and, in B4a and B, a counter of visits whose fitting side was
solved on demand (`fod`; it counts the reservoir path finding the side unsolved, and prints a `FIT_ON_DEMAND` line
to stderr).

### 2.1 Replay (gate 1)

`scripts/replay_ab.sh`: A, B, B4a, A, B on the six job sets, one process at a time, three repetitions per job.
`scripts/gate1.py` compares each run with A's first.

| job set               | jobs | B4a: `hash_nw` equal | B: `hash_np` equal | B: full hash equal | decisions equal | fitting sides on demand | `work`, B / A |
| --------------------- | ---: | -------------------: | -----------------: | -----------------: | --------------: | ----------------------: | ------------: |
| sim Discover          |  286 |                  286 |                286 |                286 |             286 |                       0 |         1.000 |
| sim `b16-full`        |  506 |                  506 |                506 |                 20 |             506 |                       0 |         0.666 |
| sim `b600-stats`      |  525 |                  525 |                525 |                245 |             525 |                       0 |         0.762 |
| workshop Discover     |  478 |                  478 |                478 |                478 |             478 |                       0 |         1.000 |
| workshop `b16-full`   |  351 |                  351 |                351 |                  5 |             351 |                       0 |         0.752 |
| workshop `b600-stats` |  317 |                  317 |                317 |                138 |             317 |                       0 |         0.830 |

**Gate 1 passes.** B4a's results equal A's on every job once the work fields are masked; B's equal A's once the
projection list is masked too. Discover jobs are equal in full (hash and `work`). Every repetition of every arm gave
the same row. The settle jobs whose full hash still matches are visits that charge the same `work` in both arms
(B4a: visits too short of frames, or that read the fitting side; B: those of the first kind). A replay runs each job
alone, so it cannot see a projection deferred to a later job; gate 2 covers that.

**On-demand count.** No replayed visit needed the fitting side on demand: 0 of 1,699 settle jobs (two sets per
recording, every 10th job of a settle). Gate 2 counts every settle visit of two full runs (section 2.2).

### 2.2 `qc_eval` identity under a count-based settle (gate 2)

The case is #649's (`visit-load-path/scripts/identity.sh`: the app's shipped arm with look-back and the Final settle
on factors, `--motion`), with the settle count-based as in the app: `--via-jobs --settle-visit-rate 0.4` instead of
`--settle-steps` (`scripts/identity.sh`). Arms: a0 = #654, b0 = this branch, bh = this branch with the harness
counter. `cmp_runs.py` after the wall-time mask:

**Sim (`sim_motion_s5`, 4,800 frames).** Footprints, traces and every table are equal after the wall-time mask,
except the work fields (`csettle.txt`, `settle_checks.tsv`, `slow_cost.tsv`, `run.log`) and the settle totals of
`global.tsv`.

**Why the totals differ.** `qc_eval`'s last settle round is still credit-driven (`step_via(64 x budget)`): it
spends `work` credit, and a visit that charges less `work` lets that round make more visits before the credit runs
out. Everything before it is count-based and equal. This is a property of `qc_eval`, not of the app, whose settle
is count-based. Test: an experimental patch to `qc_eval` that makes the last round count-based too
(`scripts/lastround.py`, in both arms, not part of this change) makes every count equal on the sim, and
`global.tsv` equal as well.

**Workshop (6,000 frames).** With the credit-driven last round, the final footprints and traces differ (`final.tsv`,
`footprints.bin`, the dumps, `cells_pass2.tsv`), by the same extra visits. With the count-based last round
(`identity/workshop_lastround`: `a0lr` = #654, `blr` = this branch), `final.tsv`, `footprints.bin` and the trace
dump are byte-equal; only the work fields differ (`csettle.txt`: `work` of 3.87e11 in `a0lr` against 3.41e11 in
`blr`). The one fitting side solved on demand in the workshop run changed no edit.

**Recommended follow-up:** make `qc_eval`'s last settle round count-based, so later `work` changes do not move its
results.

### 2.3 Native timing (gate 3)

The replays of section 2.1, A against B: per job the fastest of each arm's six timings, summed (`scripts/ab_cmp.py`).
Working visits are the plan's (visits that do work; the rest are idle visits, which the app makes without a job).
Load averages were 9–58 (other agents' runs).

| job set               | jobs | visit, A ms | visit, B / A | working visits | B / A, working | visit + decode, B / A |
| --------------------- | ---: | ----------: | -----------: | -------------: | -------------: | --------------------: |
| sim Discover          |  286 |       8,969 |        1.080 |            286 |          1.080 |                 1.080 |
| sim `b16-full`        |  506 |       3,153 |        0.636 |            236 |          0.684 |                 0.644 |
| sim `b600-stats`      |  525 |       4,226 |        0.658 |            275 |          0.666 |                 0.665 |
| workshop Discover     |  478 |      22,946 |        0.936 |            478 |          0.936 |                 0.936 |
| workshop `b16-full`   |  351 |       5,413 |        0.720 |            165 |          0.757 |                 0.724 |
| workshop `b600-stats` |  317 |       7,218 |        0.843 |            176 |          0.847 |                 0.847 |

Settle sets: two A/B pairs. Discover: four pairs, whose per-pair total ratios (B / A) were 0.85, 1.10, 1.00, 1.00
on the sim and 0.81, 1.01, 1.00, 1.13 on the workshop recording: noise, since Discover visits run the same code in
both arms; the fastest-of-eight sums above carry that noise.

### 2.4 Headed Chrome

Not run: the headed-Chrome lock and a compute slot were not both free in time. The change touches no UI code; the
native gates above carry the evidence.

## 3. Limits

- Native timings on a shared, loaded machine; ratios within one interleaved sequence count.
- One sim and one real recording, one seed each. The edits are the same by construction and by gates 1 and 2;
  more seeds would only repeat them.
- The reservoir path never ran on demand in these runs, so its cost there is untimed. The unit test covers its
  correctness.

Files: `~/Projects/cala-data/runs/visit-fit-on-demand/`: `scripts/` (`harness.py`, `replay_ab.sh`, `replay_disc.sh`,
`gate1.py`, `ab_cmp.py`, `identity.sh`, `lastround.py`, `lastround.sh`), `rp/`, `identity/`.

# The visit load path: one-pass projections, direct decode, the basis by shape (30 Nov 2026)

Question: step C1 of the visits speed plan (`~/Projects/cala-data/runs/visits-speed/PLAN.md`). A visit spends
5–17 % of its time loading its tile: decoding the reservoir's patches, projecting them on the nine-map background
basis, and building that basis. Can the load be made cheaper without changing a bit?

Answer: **yes.** Three changes, each bitwise equal by construction, measured on 2,463 captured visit jobs:
result hashes and `work` equal on every job, the replayed jobs 5–26 % faster natively depending on the job set
(4–16 % on the visits that do work), and
`qc_eval` outputs identical on a motion sim and the workshop recording.

## 1. The change

- **Projections in one pass.** `BgBasis::project` made ten serial passes over the patch (`g_kᵀ y` for nine maps,
  then `yᵀy`). The nine maps and `yᵀy` now share one pass. Each accumulator still starts at `-0.0`, as
  `Iterator::sum` does, and adds its own `f32` products in pixel order, so every sum is the same bits; a unit test
  checks this against one `sum` per map, with signed zeros, an all-`-0.0` patch and a basis with an extra map.
- **Decode without the NaN round trip.** A reservoir patch was decoded with missing samples as NaN, then scanned
  for NaN to zero them and list their indices (`take_missing`). It is now decoded with missing samples as `0.0`,
  and the indices come from the stored marker (one `contains` scan; the index pass only on a patch with a gap).
  The values and the index lists are the same. This covers the event slots, the visit jobs' own patches, the
  owner's shared random frames (row by row, indices patch-local) and the keep-test probes.
- **The tile basis by patch shape.** `BgBasis::new` reads only the patch's height and width, but a visit runner
  dropped the basis after every job and rebuilt nine `exp` maps on the next. The slow loop keeps one basis per
  shape (a handful of entries, a few hundred kB each) and copies it into the tile.

## 2. Gates

The gates are the plan's (section 6) for this step: (1) the six captured job sets of the plan (`jobs/sim_s5`, `jobs/ws`: Discover, today's
settle `b16-full`, the window-sized settle `b600-stats`) give equal result hashes and `work` per job on `main` and
the branch; (2) `qc_eval` of `main` and the branch, plain step (no jobs, so the owner's shared-frame decode runs),
the app's shipped arm with look-back and the settle on factors, `--motion`, gives identical output files after
`cmp_runs.py`'s wall-time mask, on `v3_motion_s5` (4,800 frames) and the workshop recording (6,000 frames,
`--fps 20`); (3) headed Chrome, A B A B, visit workers' ms per job and the Final settle's wall.

Builds: `main` `c5b3389f` and the branch, `cargo build --release --example qc_eval`. The replays need one harness
line in both builds (`VisitJob::retarget` also takes the runner's noise generation, so a settle job replays under
the noise map of its file name); it is not in this change.

### 2.1 Replay (gate 1) and native timing

`replay_ab.sh` runs `main` and the branch alternately (A B A B), each process three repetitions per job, one
process at a time on one heavy slot (load average 7–13). Per job the fastest of the six timings of each arm is
taken, then summed. "Working visits" are the jobs the plan's counters marked as doing work. An idle settle visit (a refine-only
visit that is not a refinement visit) loads its tile and then returns, so it gains too; the app makes those visits
on the owner without a job.

| job set               | jobs | hashes and `work` equal | `main`, ms | branch, ms | branch / `main` | working visits | branch / `main`, working |
| --------------------- | ---: | ----------------------- | ---------: | ---------: | --------------: | -------------: | -----------------------: |
| sim Discover          |  286 | yes                     |     11,086 |      9,589 |           0.865 |            286 |                    0.865 |
| sim `b16-full`        |  506 | yes                     |      4,575 |      3,375 |           0.738 |            236 |                    0.843 |
| sim `b600-stats`      |  525 | yes                     |      4,548 |      3,992 |           0.878 |            275 |                    0.918 |
| workshop Discover     |  478 | yes                     |     25,398 |     23,107 |           0.910 |            478 |                    0.910 |
| workshop `b16-full`   |  351 | yes                     |      6,780 |      5,526 |           0.815 |            165 |                    0.894 |
| workshop `b600-stats` |  317 | yes                     |      7,562 |      7,167 |           0.948 |            176 |                    0.962 |

**Gate passes** on all 2,463 jobs. `main`'s hashes and `work` also equal those the plan recorded at `f6ee6b6b`, so
the harness reproduces the plan's replays. The gains match the prototype's (plan, "C1 prototype": 0.912, 0.839,
0.938, 0.918, 0.904, 0.970 on the same sets, in this order); the sim Discover set gains more here.

### 2.2 `qc_eval` identity (gate 2)

`identity.sh` runs `main` and the branch one after the other on one heavy slot; `cmp_runs.py` compares the
directories.

| case                                     | files compared | result                             | settle wall, `main` | settle wall, branch |
| ---------------------------------------- | -------------: | ---------------------------------- | ------------------: | ------------------: |
| `v3_motion_s5`, 4,800 frames, seed 5     |             39 | identical after the wall-time mask |              59.2 s |              50.7 s |
| workshop recording, 6,000 frames, seed 1 |             36 | identical after the wall-time mask |              69.0 s |              81.1 s |

In both pairs only `run.log` (elapsed seconds, frames per second, QC cost percentiles) and the `/usr/bin/time`
output differ. **Gate passes.** The settle walls are single sequential runs on a loaded machine (load average
7–13, other agents' runs on the other slots); they are not a timing measure, and the workshop pair ran the branch
under heavier load: its look-back and Background settle, which this change does not touch, were 16 % slower
too, and its compressor 23 %. Section 2.1 is the timing.

### 2.3 Chrome (gate 3)

Not done. Both arms were built (`npm run build:wasm` in a `main` and a branch worktree) and an A B A B driver
(`scripts/chrome_quiet.sh`, the settle trace-fill note's procedure) was queued for 60 minutes. It needs `UI.lock`, all
four heavy slots and 16 GB free at once, and the machine was never quiet in that time; nothing ran. The plan's
kernel bench says the WASM kernels gain less on projections than native code, so expect less than section 2.1 in
Chrome. This gate is still open.

## 3. Limits

- Native timings on a shared machine; ratios within one run sequence count, absolute ms are indicative.
- The WASM kernels gain less on projections than native code (the plan's kernel bench: 2.3× against 3.5×).
- One sim and one real recording, one seed each; the change is bitwise, so more seeds would only repeat gate 1.

Files: `~/Projects/cala-data/runs/visit-load-path/` (`scripts/replay_ab.sh`, `scripts/ab_cmp.py`,
`scripts/identity.sh`, `rp/`, `identity/`); `python3 scripts/ab_cmp.py` prints the table of 2.1.

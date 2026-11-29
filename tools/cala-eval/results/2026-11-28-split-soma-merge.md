# Split somas and duplicates: merges in the Final settle (28 Nov 2026)

Branch `feat/cala-split-soma-merge` (#596). Not merged: no default change was supported and the experiment is parked; the `settle.final.scope` switch and its tools exist only on that branch. PI report: after Extract on a Joint run of the first three Samara sessions,
neighbouring footprints with nearly the same dynamics remained, one possibly a soma split in two; merging should
perhaps also happen in the Final settle. Evidence: `~/Projects/cala-data/runs/split-soma/` (MEASURE.md, runs/,
png/, scripts/).

## Decision rule (written before any arm was scored)

Arms: the shipped-app qc_eval arm (the gate-3 flags of `2026-11-28-mean-field-clusters.md`), forked after Discover
(`--branch-after discover`) into one branch per Final settle scope: `refine` (today), `refine-merge`,
`refine-prune`, `all`. Sims: v3 static s5-s9, v3 motion s5-s9, pairs s5-s8; paired per sim, mean d and 95 % t-CI
(`split_soma_summary.py`). A scope becomes the default only if (1) matched cells (Hungarian, r >= 0.7): CI lower
bound of the relative change >= -1 %, pooled and on motion alone; (2) duplicates of a matched unit fall (mean d < 0)
and false cells do not rise; (3) blends (cells at r >= 0.5 to 2+ units that are not a resolved close pair) do not
rise significantly; (4) Final settle wall time and work reported. Rules read off the s5 merge log are a screen and
were not scored as defaults.

## Where the duplicates are (main 5eb74ae3, end of Final settle, Extract traces)

`split_soma_pairs.py` on the `refine` branches of the scope arms (identical to main 088adf06): 10 v3 sims plus
pairs s5-s6 (`--all-det`). Pairs = supports touch and centres < 2 D apart (D = configured 10 px; GT half-max diameter
10.1 px). Each pair is labelled by each cell's best GT unit (r >= 0.5).

| rule over pairs                                  | same unit (198) | two units < 1 D (2,166) |
| ------------------------------------------------ | --------------: | ----------------------: |
| Extract r > 0.6                                  |              27 |                       8 |
| Extract r > 0.8                                  |               4 |                       0 |
| r > 0.6 and single-peaked union (saddle >= 0.95) |              24 |                       8 |
| r > 0.6 and centres < 0.5 D                      |              22 |                       4 |
| r > 0.4 and centres < 0.5 D                      |              69 |                      15 |
| single-peaked union and centres < 0.5 D          |             160 |                     294 |
| filtered overlap >= 0.5                          |             136 |                     396 |

- Surviving duplicates and fragments are almost all on the motion sims: 188 motion, 9 static, 1 pairs. 150 of the
  198 are a matched cell plus a partial copy of it.
- Their Extract traces mostly do not correlate highly (median r 0.34): the joint solve splits one cell's signal
  between two overlapping columns.
- The union of two footprints is single-peaked for 98.2 % of real close pairs under 1 D as well, as
  `2026-11-19-merge-close-pairs.md` found: a saddle test adds nothing to "r is high".
- 133 of the 198 same-unit pairs overlap >= 0.5 with centres < 0.6 D, where the shape gate does not apply at all.

## Real data: Samara, three sessions, Joint (export 2026-11-27_08-42-25, v2.23.1, Max speed, Quick settle)

708 candidate pairs; Extract r > 0.6: 6, > 0.8: 0. PNGs in `runs/split-soma/png/samara3/`.

| pair    | r    | overlap | centres | late partner born      | read                   |
| ------- | ---- | ------- | ------- | ---------------------- | ---------------------- |
| 18/423  | 0.69 | 0.94    | 2.2 px  | frame 31,902 of 53,632 | duplicate              |
| 105/453 | 0.68 | 0.73    | 5.2 px  | 45,261                 | likely split soma      |
| 167/446 | 0.68 | 0.49    | 6.2 px  | 39,237                 | fragment at one end    |
| 7/432   | 0.67 | 0.67    | 5.8 px  | 36,253                 | 432 has events 7 lacks |

All four have a partner born late in Discover. Three of them are outside the shape gate by configuration
(overlap >= 0.5, centres < 6 px), so the gate is not what kept them apart. Minian agreement is not reported: the defaults
are unchanged, so real-data output is unchanged. The diameter of the Samara run is assumed to be the default 10 px
(the run record does not store it).

## Final settle scope arms (10 v3 sims; pairs s5-s6)

Paired d = arm - refine over the 10 v3 sims (static and motion s5-s9), mean [95 % CI]; the refine means are
in the header. Settle time is qc_eval's native Final settle wall time (refine 120.8 s); the settle runs on a fixed
work budget, so its work moves little.

| arm          | matched (725.2)        | matched, motion        | false (20.4)        | dup of matched (14.4) | blends (50.2)       | settle s           | settle work |
| ------------ | ---------------------- | ---------------------- | ------------------- | --------------------- | ------------------- | ------------------ | ----------- |
| refine-merge | -3.39 % [-3.78, -3.00] | -3.18 % [-3.85, -2.51] | -10.0 [-16.1, -3.9] | -9.5 [-15.6, -3.4]    | +13.3 [+9.4, +17.2] | -1.1 [-5.3, +3.1]  | -1.5 %      |
| refine-prune | -0.15 % [-0.26, -0.04] | -0.14 % [-0.31, +0.04] | -0.5 [-1.1, +0.1]   | -0.1 [-0.7, +0.5]     | -0.2 [-1.0, +0.6]   | +4.9 [+1.6, +8.1]  | -0.2 %      |
| all          | +0.52 % [+0.06, +0.97] | +0.38 % [-0.59, +1.35] | +4.1 [+2.3, +5.9]   | -2.0 [-4.4, +0.4]     | -4.2 [-7.8, -0.6]   | -9.3 [-15.3, -3.3] | -7.4 %      |

Against the rule:

- `refine-merge` fails rule 1: matched -3.4 %, i.e. 25 matched cells lost per sim. It removes duplicates (-9.5),
  and blends rise (+13.3).
- `refine-prune` passes rules 1 and 3. Its effect on duplicates is nil (-0.1), so under the rule it stays off by
  default.
- `all` (adds and splits too) gains matched cells (+0.5 %) and blends fall, but false cells rise (+4.1), so rule 2
  fails. It is worth a follow-up: its extra cells need sorting into re-found real cells and new false ones. The app
  path for `all` has not been exercised.
- Per-sim tables (also by kind) are in `runs/split-soma/summary-12.md`. Pairs sims: s5 and s6 ran. The change in
  matched cells vs refine was -1.0 for `refine-merge`, -0.5 for `refine-prune` and +2.0 for `all`, with no blend
  change except -2.5 for `all`. s7 and s8 were not run because the shared heavy-job lock was busy.

## Why merges in the Final settle hurt (merge log, refine-merge, v3 static_s5 + motion_s5)

The diagnostics build's merge log read the mean-field footprint statistics unmaterialised and panicked; fixed here
(diagnostics only). Accepted merge tests, labelled at test time:

| phase        | same unit | two units |
| ------------ | --------: | --------: |
| Discover     |        27 |        40 |
| Final settle |        18 |        42 |

- 24 of the 42 two-unit merges in the settle had been tested and rejected in Discover; 18 had never been tested.
  Test frames are alike in both phases (median 39 vs 40 held-out frames). Each new test is one more chance to
  accept by noise. In Discover a wrongly merged cell can be added again; in the settle it cannot.
- All 16 settle accepts with z < -2 come from the `one` shortcut (overlap >= 0.5, held-out r >= 0.6), down to
  z = -377.
- Fix (b) needs the shape gate to be what keeps split halves apart. Gate vetoes, counted as distinct pairs (tests:
  Discover 0 / 30, settle 6 / 51): Discover 0 same-unit / 27 two-unit, settle 3 / 39. Relaxing the gate would let
  through about 13 real pairs per duplicate.
- No logged statistic separates same-unit from two-unit accepted merges: z, overlap, held-out r (0.33 vs 0.22
  median), the shape statistic and the union saddle all fail. Centre distance separates partly:

  | S (D)       | Discover same / two kept | settle same / two kept |
  | ----------- | ------------------------ | ---------------------- |
  | 0.6 (today) | 27/27, 40/40             | 18/18, 42/42           |
  | 0.4         | 16/27, 11/40             | 16/18, 17/42           |
  | 0.35        | 8/27, 5/40               | 11/18, 8/42            |
  | 0.3         | 5/27, 2/40               | 5/18, 3/42             |

  "Kept" here means accepted and (centres < S D or shape <= 0). Two sims make this a screen, not a rule.

## What ships

- `settle.final.scope` (params, `x-level` internal; qc_eval `--final-settle-scope`, also a branch tail flag).
  Values `refine` (default), `refine_merge`, `refine_prune`, `all`. The app's Final settle reads it, and qc_eval's
  `--settle-frames` settle does too.
- Default off. Byte-identical (checked at 8b2bfa64, on v3_static_s5 only): main 088adf06 unbranched, the branch unbranched and the branch's `refine` branch give
  identical result files on v3_static_s5 (adds, cells, final, footprints, removals, dumps, traces_gt). Only
  wall-clock fields differ.
- The merge-log fix. `split_soma_pairs.py` and `split_soma_summary.py`. `multi_gt_split.py` finds the v3 sims.

## Follow-ups

- The merge test itself: repeated held-out tests on the same pair accept by chance, and the `one` shortcut overrides
  large held-out losses. Merges that cannot be undone (Final settle, Extract) need a stricter test first. Options:
  a pair-level evidence ledger (accumulated z over tests instead of one test), or the shortcut bounded by z. After
  that, re-run `refine-merge`.
- The 0.6 D guard separation was read off the v2 sims. On v3, harmful merges sit at 3.5-5.6 px, under it. Re-tune it
  on v3 (the 19 Nov note's own follow-up).
- All four Samara candidates have a partner born late in a Max-speed run. That suggests checking whether Discover
  visit time for late-born cells closes such pairs; four birth frames are a hint, not a measurement.

## How the switch is decided and removed

`settle.final.scope` stays `refine` until a merge test fit for irreversible merges passes this rule with
`refine_merge`, or `all` passes once its false cells are explained. If neither does, the field and the qc_eval flag
are removed in their own PR.

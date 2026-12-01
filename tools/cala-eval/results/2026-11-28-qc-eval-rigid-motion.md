# qc_eval `--motion` registers rigidly, like the app

28 Nov 2026. Branch `eval/qc-eval-rigid-motion` on main `089f3803`. Raw runs, scripts and logs:
`~/Projects/cala-data/runs/qc-rigid/`.

## Verdict

**Up to now, qc_eval's motion arms measured non-rigid registration, which the app does not run.** Since #573
(`a1f791b3`) both build the motion corrector from the same resolved params (`Engine::build` → `engine().motion`,
non-rigid off by default). qc_eval's `--motion` still mapped to `/motion/nonrigid/enabled = true`. Before #573,
qc_eval hard-coded `NonRigidConfig::default()`. Now bare `--motion` runs the corrector with the params as they are
(the app's rigid registration) and sets no field. `--motion nonrigid` is the old behaviour, `--motion rigid` forces
rigid over a params file, and `presets/qc-eval-legacy.json` still sets non-rigid.

On the v3 motion sims, with the shipped-app arm, **rigid registration lowers P8 by .022 ± .011 (5/5 seeds; .954 →
.932). R8 does not move (−.004 ± .007).** The loss is extra duplicate (+9.8 ± 5.7) and adjacent (+7.2 ± 6.0)
false cells. That is consistent with the sims' non-rigid field (4 × 4 grid, up to 6 µm) being left uncorrected,
so that some cells get a second footprint or a neighbour; it was not tested directly. The runs are **22 % faster** (wall ratio .777 ± .049). Runs without `--motion` are byte
for byte unchanged.

## Gates

| gate                                                           | result                                                                                                                                                                            |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--dump-params`, no `--motion`: main vs branch                 | identical output (params, fingerprint, engine view)                                                                                                                               |
| `--dump-params`: branch `--motion` vs app defaults (no flags)  | identical: `engine.motion.nonrigid` is `null`, same fingerprint                                                                                                                   |
| `--dump-params`: main `--motion` vs branch `--motion nonrigid` | identical (non-rigid grid 4 × 4, max patch shift 3 px)                                                                                                                            |
| v3_static s5–9, main vs branch (identity)                      | every output file identical after `cmp_runs.py`'s wall-time mask; `stdout.log` of s9 differs only in timing figures (frames/s, ms/frame)                                          |
| v3_motion s5–9, main `--motion` vs branch `--motion nonrigid`  | identical after the same mask; `stdout.log` of s8/s9 differs only in timing figures. So the "before" arm below is exactly what the old `--motion` ran                             |
| unit tests (`eval_params`)                                     | `motion_is_rigid_unless_asked` (bare and `rigid` are rigid, `nonrigid` is not, legacy preset plus bare stays non-rigid, unknown value panics); `each_flag_sets_its_params_fields` |

## Paired measurement: v3_motion, seeds 5–9

Binaries: `qc_eval` from main `089f3803` (base, `--motion` = non-rigid) and this branch (new, `--motion` = rigid).
Shipped-app arm of Gate 3 in `2026-11-28-mean-field-clusters.md`, 9,600 frames:
`--visit-rate fixed --batch 8 --passes 1 --joint-update all --joint-sign all --lookback 2 --merge-guard-sep 0.6
--csettle 0.667 --csettle-mode frames --lookback-drain 0 --settle-frames 9600 --settle-batch 16 --settle-steps 0.0625
--no-signed --no-heldout --slow-seed 1 --budget 249600000`, with `--motion` added by `run_arms.py`. Sims:
`~/Projects/cala-data/sims-v3`. `summarize.py --primary P8 --claim-arms v3_motion` (P8 declared primary before the
runs). d = new − base, mean ± 95 % t-CI, n = 5.

| metric                      | non-rigid → rigid | d            | signs +/−/0 |
| --------------------------- | ----------------- | ------------ | ----------- |
| **P8** (primary)            | .954 → .932       | −.022 ± .011 | 0/5/0       |
| R8                          | .920 → .917       | −.004 ± .007 | 1/4/0       |
| P2                          | .976 → .958       | −.018 ± .007 | 0/5/0       |
| R2                          | .732 → .728       | −.005 ± .021 | 2/3/0       |
| AUC_P                       | .964 → .944       | −.020 ± .009 | 0/5/0       |
| AUC_R                       | .833 → .830       | −.004 ± .006 | 2/3/0       |
| cells                       | 763.2 → 778.0     | +14.8 ± 9.9  | 5/0/0       |
| false: duplicate            | 17.0 → 26.8       | +9.8 ± 5.7   | 5/0/0       |
| false: adjacent             | 12.2 → 19.4       | +7.2 ± 6.0   | 5/0/0       |
| false: partial              | 5.0 → 5.6         | +0.6 ± 4.8   | 2/3/0       |
| false: noise                | 0.2 → 0.2         | 0            | 0/0/5       |
| false: edge (10 px)         | 7.2 → 8.2         | +1.0 ± 2.0   | 3/1/1       |
| footprint r (matched, mean) | .991 → .990       | −.000 ± .000 | 1/4/0       |
| trace r (matched, mean)     | .974 → .972       | −.002 ± .001 | 0/5/0       |
| adds / min                  | 18.2 → 20.0       | +1.8 ± 2.1   | 4/1/0       |
| conv_big4                   | .110 → .131       | +.020 ± .012 | 5/0/0       |
| wall s (ratio rigid / nr)   | 720 → 560         | .777 ± .049  |             |
| max RSS GB                  | 1.54 → 1.57       |              |             |

v3_static s5–9 (no `--motion`): every metric d = 0 on 5/5 seeds; wall 413 s both (ratio .999 ± .001).

Wall times: four runs at once on the lab Mac, from a queue of three labels (main, branch and the `--motion nonrigid`
identity arm), so a seed's base and new mostly but not always ran at the same time; the ratio is per seed, not
strictly load-matched. The saving is the non-rigid step (per-patch registration and the spline warp).

## Workshop recording

`qc_eval real --motion` on `prerecorded/raw` (600 × 600, 23,711 frames at 20 fps, input read-only), the same
app arm with `--settle-frames 23711`, seed 1, main and branch side by side. There is no truth, so this is
descriptive only (n = 1, no CI).

| (end of run)               | non-rigid (main) | rigid (branch) |
| -------------------------- | ---------------: | -------------: |
| cells                      |              844 |            848 |
| QC pass share              |              .84 |            .83 |
| adds / merges (cumulative) |        923 / 102 |      942 / 118 |
| splits / deletes           |           32 / 9 |        34 / 10 |
| look-back births           |              953 |            971 |
| wall s                     |            2,068 |   1,685 (.815) |
| max RSS GB                 |             1.57 |           1.58 |

- The cell count barely moves (+4). Rigid makes more adds and merges (+19 and +16), the same direction as the
  duplicate false cells on the sims: more spare footprints are proposed and merged away.
- The rigid shifts are almost the same in both runs (RMS difference 0.0006 px, max 0.017 px; sims 0.0001 px).
  The non-rigid stage refines on top of the rigid estimate, and its warped frames only reach the rigid
  estimator through the running template.

## What this means for earlier notes

- Every qc_eval number on a motion arm before this change is **non-rigid**. That covers motion, halo, oof, fpn,
  v3_motion, size6/size16_motion and `qc_eval real --motion` on the workshop recording, in notes from
  `2026-11-baseline.md` through `2026-11-28-*`: qc_eval hard-coded non-rigid until #573, and `--motion` set it
  after. The v3_motion P8 levels quoted there (about .95 with the app arm) are about .02 above what the app's
  rigid registration gets, and the app's duplicate and adjacent false cells are about 1.6x what those notes show.
  This size is measured on v3_motion with the app arm only; the other motion arms and the budget-bound
  `--batch 8 --budget 3e7` arm were non-rigid too, but the size of the effect there is not measured.
- **Paired deltas** in those notes (both arms non-rigid) still hold as comparisons. They may not carry over
  exactly to rigid where a change interacts with registration (e.g. dedup, merge or footprint-shape rules, which
  touch the false-cell classes rigid registration inflates).
- Not affected: `motion_eval` rigid-only arms (`2026-11-26-motion-xcorr-bias.md`, `2026-11-27-ff-motion-gain.md`
  §1–3; their registration tables are rigid), headed-Chrome and other app measurements, and static arms.
- To reproduce an earlier motion run, add `nonrigid`: `--motion nonrigid` (byte-identical, see Gates).
- `discover_eval` and `pixnoise_eval` still build their own non-rigid `MotionConfig` (`CALA_NR=off` turns it
  off in `discover_eval`); they are not part of this change.

## Reproduce

```
source ~/Projects/cala-data/sims.env
python tools/cala-eval/run_arms.py --bin main=<qc_eval main 089f3803> --bin branch=<qc_eval this branch> \
    [--bin branchnr=<this branch> --extra 'branchnr=--motion nonrigid'] \
    --sims $CALA_DATA/sims-v3 --arms v3_static,v3_motion --seeds 5-9 --out <runs> --parallel 4 -- <app arm above>
python tools/cala-eval/summarize.py --base <runs>/main --new <runs>/branch --primary P8 \
    --arms v3_static,v3_motion --claim-arms v3_motion
python tools/cala-eval/cmp_runs.py <runs>/main/<sim> <runs>/branch/<sim>      # identity gates
```

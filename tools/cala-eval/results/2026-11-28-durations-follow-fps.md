# Durations follow the recording's frame rate

28 Nov 2026. Branch `feat/cala-durations-fps` (non-rigid motion arm measured on main `e7484b5f`; rigid motion arm on main `0393c191` against the branch at `688f18e0`; shipped config with the event-slot hold measured against main `98ba9582`; final config, seconds for tissue time, against main `e39b0bcf`). Design: params-audit `DESIGN.md` §4.3 and §8
row 10. Raw data, scripts and logs: `~/Projects/cala-data/runs/params-audit/pr10/`.

## Question

`time.legacy_frame_fps` (20) converted every duration of the slow loop, look-back, settle, motion and warm-up to
frames at 20 fps whatever the recording's rate, and the engine's per-frame tracker rates were tuned at 20 fps. On a
30 fps recording main therefore ran every one of those durations 1/3 short in seconds. The branch converts every
duration at the recording's frame rate and turns the per-frame rates into time constants. Is the branch no worse
than main at 30 fps, and identical at 20 fps?

## Decision rule (written before scoring)

- **Identity (20 fps).** `qc_eval` with the app's shipped settings on `v3_static_s5` and `v3_motion_s5` (4800
  frames, the gate arm of PR 2) gives byte-identical output files on main and the branch, apart from the wall-time
  fields. Any other difference fails the PR.
- **Paired (30 fps).** Sims `v3fps30_static` and `v3fps30_motion`, seeds 5–9 (10 recordings, 480 s = 14400
  frames each), `qc_eval` with the app arm on main and on the branch, both with `--fps 30`. Per recording: final
  GT recall, GT precision and cell count, plus wall time. Paired differences branch − main, mean and 95 % t CI
  over the 10 recordings (t = 2.262), and per arm (n = 5, t = 2.776).
  - **Pass:** the lower CI bound of the mean recall difference and of the mean precision difference are both
    ≥ −0.01 (no worse than one point), and neither arm's mean recall or precision difference is below −0.01.
  - **Better:** a lower CI bound above 0 for recall or precision.
  - Cell count and wall time are reported, not gated; a wall time more than 25 % longer is flagged.
  - If the branch fails, the PR is not opened as ready and the note says which part of the change did it.

## Results

### Identity at 20 fps: pass

`qc_eval` (app arm, 4800 frames, `--slow-seed 1`) on `v3_static_s5` and `v3_motion_s5`, main `e7484b5f` against the
branch: 14 and 19 output files compared, **none differ** (wall-time fields removed, `pr10/scripts/compare.sh`). The
fps-20 golden engine view differs from main only by the removed `legacy_frame_fps` and the added per-frame rates,
each bit-equal to the constant it replaced (`rates_at_20_fps_are_the_engines_constants`).

### Paired at 30 fps (non-rigid motion arm): fails the precision clause

New sims `v3fps30_static` / `v3fps30_motion`, seeds 5–9 (the v3 spec with `fps` 30, 480 s, 14400 frames; minisim's
burst gate steps per frame, so its bouts are 2/3 as long in seconds as at 20 fps). App arm, `--fps 30`, both
binaries, the whole recording. Branch − main:

|                | recall                         | precision                      | cells               | wall s         |
| -------------- | ------------------------------ | ------------------------------ | ------------------- | -------------- |
| all (n = 10)   | **+0.0120** [+0.0091, +0.0148] | −0.0052 [−0.0136, +0.0032]     | +14.4 [+7.0, +21.8] | −9 [−36, +18]  |
| static (n = 5) | **+0.0130** [+0.0082, +0.0179] | +0.0039 [−0.0016, +0.0094]     | +7.2 [+2.8, +11.6]  | +2 [−2, +5]    |
| motion (n = 5) | **+0.0109** [+0.0057, +0.0162] | **−0.0144** [−0.0257, −0.0031] | +21.6 [+9.5, +33.7] | −20 [−86, +46] |

Per recording (main → branch): recall rises on all 10 (+0.006 to +0.018); precision rises on 4 of 5 static
recordings and falls on 4 of 5 motion recordings (−0.012 to −0.019). Raw table: `pr10/score.txt`.

Against the rule: recall is **better** (lower bound > 0, both arms). Precision fails the clause as written: the overall
lower bound −0.0136 and the motion arm's mean −0.0144 are below −0.01. Static alone would pass and be better.

**Where the motion precision goes.** The extra false positives are established cells (≥ 3 transients after birth),
not cells still on probation: unmatched established cells per motion recording rise by 1, 22, 14, 10 and 18; unmatched
probation cells do not rise. So the longer probation in frames (240 s = 7200 frames, main 4800) is not the cause.

### Ablation (non-rigid motion arm): the motion template held at main's frame counts

The branch with `motion.template_tau_s`, `template_refresh_s` and `warmup_s` set back to main's 30 fps frame counts
(400, 20 and 200 frames: 13.33 s, 0.667 s, 6.67 s at 30 fps; `pr10/abl-motion-frames.json`), on the five motion
recordings, scored as above (`pr10/scripts/score_abl.py`). Its motion trace follows main's (frame 0 offset
(0.637, −1.600) px, main (0.645, −1.608), branch (0.556, −1.775)), so the file was applied. Motion arm, n = 5:

|                   | recall                         | precision                  | cells                |
| ----------------- | ------------------------------ | -------------------------- | -------------------- |
| ablation − main   | **+0.0109** [+0.0065, +0.0153] | −0.0099 [−0.0126, −0.0071] | +17.8 [+11.3, +24.3] |
| ablation − branch | −0.0000 [−0.0041, +0.0041]     | +0.0045 [−0.0073, +0.0163] | −3.8 [−13.2, +5.6]   |

With the static arm unchanged (no motion correction runs there), the rule as written on all 10 (branch static +
ablation motion − main): recall **+0.0120** [+0.0093, +0.0146], precision −0.0030 [−0.0087, +0.0027], cells +12.5
[+7.5, +17.5]; motion arm mean precision −0.00988. Both lower bounds are ≥ −0.01 and no arm's mean is below −0.01:
**pass**, and recall is still better on both arms.

Read with care. The pass is at the edge: the motion arm's mean clears −0.01 by 0.0001, and its precision is still
below main's on all 5 recordings. The three durations account for about a third of the drop (−0.0144 → −0.0099), and
the ablation-vs-branch difference is not significant on its own. The rest of the motion precision loss is not
attributed; the motion-specific rate conversions (statistics and static-fraction rates, non-rigid smoothing and
shrinkage) were not ablated.

**The shipped code reproduces the ablation.** After the change below (and the rebase onto main `0b613d76`), `qc_eval`
with no `--params` on `v3fps30_motion_s5` gives output byte-identical to the ablation run there (wall-time fields
removed, `compare.sh`'s rule; 19 files), so the ablation's scores were this PR's non-rigid motion scores. The other four motion
recordings were not re-run. The 20 fps identity gate was re-run on the rebased branch against main `0b613d76`: 14 and
19 files, none differ. The 30 fps main baseline is still main `e7484b5f`'s; it was not re-run after the rebase (the
branch side's byte-identity across the rebase suggests the merged PRs did not move these runs).

### Motion arm with rigid registration, as the app runs: fails the precision clause

Every motion-arm run above used `qc_eval --motion` as it was before main `0393c191`, which also turned on non-rigid
patch registration; the app registers rigidly (`tools/cala-eval/results/2026-11-28-qc-eval-rigid-motion.md`). The
motion arm was re-run with bare `--motion` (rigid; `--dump-params` gives `nonrigid: null` for all three arms), app
arm, `--fps 30`, the whole recording, seeds 5–9, three arms: main `0393c191`; the branch `688f18e0` with no
`--params` (template held at 400, 20 and 200 frames); and the branch with `pr10/rigid/realrate-v3.json` (template at
600, 30 and 300 frames, the same 20 s, 1 s and 10 s as main's seconds at the recording's 30 fps). The static arm is
pooled from the runs above: `v3fps30_static_s5` gives byte-identical output with the `0393c191`-era binaries (main
and branch), since no motion correction runs there. Scores: `pr10/rigid/score-*.txt`.

|                                  | recall                         | precision                      | cells                |
| -------------------------------- | ------------------------------ | ------------------------------ | -------------------- |
| held − main, all (n = 10)        | **+0.0088** [+0.0040, +0.0137] | −0.0100 [−0.0215, +0.0016]     | +17.0 [+6.9, +27.1]  |
| held − main, motion (n = 5)      | +0.0046 [−0.0037, +0.0130]     | **−0.0239** [−0.0354, −0.0124] | +26.8 [+9.6, +44.0]  |
| real rate − main, all (n = 10)   | **+0.0082** [+0.0032, +0.0133] | −0.0086 [−0.0195, +0.0022]     | +14.9 [+8.4, +21.4]  |
| real rate − main, motion (n = 5) | +0.0034 [−0.0045, +0.0114]     | **−0.0212** [−0.0337, −0.0086] | +22.6 [+16.4, +28.8] |
| held − real rate, motion (n = 5) | +0.0012 [−0.0107, +0.0131]     | −0.0027 [−0.0109, +0.0055]     | +4.2 [−13.9, +22.3]  |

Against the rule, **both arms fail**: the overall precision lower bound (−0.0215 held, −0.0195 real rate) and the
motion arm's mean precision difference (−0.0239, −0.0212) are below −0.01. Precision falls on all 5 motion recordings
in both arms. Recall is still better overall (lower bounds +0.0040 and +0.0032), carried by the static arm; on the
motion arm alone it is no longer significant. No wall time is more than 25 % longer.

Under rigid registration the motion precision loss is larger than under non-rigid (−0.0144), so the two non-rigid
conversions (temporal smoothing and patch-shift shrinkage) are not its cause: they do not run on the rigid path.
Holding the template at frame counts buys nothing measurable here (held − real rate, −0.0027, CI spans 0). The
ablation below locates the loss.

After the rebase onto main `6102f22f`, `qc_eval` at the branch HEAD with no `--params` on `v3fps30_motion_s5` (rigid)
gives output byte-identical to the `688f18e0` held arm there (wall-time fields removed; 18 files), so these scores
are the rebased branch's; the other four were not re-run. The 30 fps main baseline is `0393c191`'s, not re-run on
`6102f22f`. The 20 fps identity gate was re-run against main `6102f22f`: 14 and 19 files, none differ.

### Ablation of the rigid motion loss: the event-slot half-life carries it

One `qc_eval` build of the branch (`2523a0dd`) with a switch that holds chosen groups of converted durations at
main's frame counts (20 fps), everything else as the branch; patch and scripts in `pr10/abl2/`
(`ablation.patch`, `run.sh`, `score.sh`). `--dump-params` checks each arm: with nothing held the engine view is
the branch's, with everything held it is main's. Motion arm only (rigid, app arm, `--fps 30`, seeds 5–9, the
whole recording); each arm is paired against the existing main (`0393c191`) and branch runs. Mean [95 % CI] of
motion precision:

| durations held at main's frame counts                                              | arm − main                 | arm − branch                   |
| ---------------------------------------------------------------------------------- | -------------------------- | ------------------------------ |
| everything (control, s5 only)                                                      | byte-identical to main     |                                |
| motion statistics / static-fraction rates (`STATS_TAU_S`, `WEIGHT_TAU_S`; s5 only) |                            | byte-identical to the branch   |
| preprocessing: warm-up, background boxcar, noise tracker η                         | −0.0108 [−0.0287, +0.0071] | +0.0131 [+0.0022, +0.0240]     |
| slow loop, look-back, settle, factors, QC                                          | +0.0038 [−0.0079, +0.0155] | **+0.0277** [+0.0117, +0.0436] |
| discover durations only                                                            | −0.0005 [−0.0112, +0.0102] | **+0.0234** [+0.0036, +0.0432] |
| event timescales (`event_half_life_s`, `event_s`, `stats_half_life_s`)             | −0.0043 [−0.0142, +0.0055] | **+0.0195** [+0.0133, +0.0258] |
| cell life cycle (cooldown, probation, probe gap, reservoir refine, churn)          | −0.0113 [−0.0232, +0.0007] | +0.0126 [+0.0008, +0.0245]     |
| `event_s` only                                                                     | −0.0174 [−0.0355, +0.0007] | +0.0065 [−0.0034, +0.0164]     |
| `stats_half_life_s` only                                                           | −0.0191 [−0.0418, +0.0037] | +0.0048 [−0.0065, +0.0162]     |
| **`event_half_life_s` only** (2000 frames, branch 3000)                            | −0.0039 [−0.0090, +0.0012] | **+0.0200** [+0.0130, +0.0269] |
| preprocessing warm-up only (200 frames, branch 300)                                | −0.0257 [−0.0433, −0.0082] | −0.0019 [−0.0192, +0.0154]     |
| noise tracker η only (0.002 per frame, branch 0.00133)                             | −0.0206 [−0.0352, −0.0060] | +0.0033 [−0.0065, +0.0131]     |
| background boxcar only (5 frames, branch 8)                                        | −0.0107 [−0.0201, −0.0012] | +0.0132 [+0.0056, +0.0208]     |

- The motion statistics and static-fraction rates change nothing: on the rigid path the statistics only feed the
  anomaly flags, which do not fire here, and the static-fraction weights are not used by the app arm.
- Holding the event-slot half-life alone at 2000 frames recovers main's motion precision (precision above the
  branch on all 5 recordings). The recoveries of the groups over-sum (the effects interact), so only this single
  duration is named as the cause: its arm − branch interval excludes 0 and its arm − main interval includes 0.
- Of the preprocessing durations, only the background boxcar recovers part of the loss on its own (about half; its
  interval against main still excludes 0); the warm-up and the noise tracker step recover none.
- The loss is not in registration: the warm-up alone restores main's motion shifts and flat field byte for byte
  (`motion.tsv`, `flat_field*.f32` on s5 and s6) and keeps the whole loss, while the slow-loop hold keeps the
  branch's shifts and recovers it.
- **Against the rule, the event-slot hold passes.** With the static arm re-run under the same hold (static runs
  pass no `--motion`, but the half-life acts there too), the hold − main pooled over 10 recordings: recall
  **+0.0054** [+0.0034, +0.0074], precision −0.0007 [−0.0041, +0.0026]; static recall **+0.0069**
  [+0.0047, +0.0091], precision +0.0025 [−0.0007, +0.0056]; motion recall **+0.0039** [+0.0001, +0.0077], precision
  −0.0039 [−0.0090, +0.0012]. Every lower bound is ≥ −0.01 and no arm mean is below −0.01; recall is better overall
  and in both arms, though the static recall gain is about half the branch's (+0.0130). Scores:
  `pr10/abl2/score-all-motion.txt`, `score-ehl-pooled-vs-main.txt`.
- Arm wall times are not comparable: the arms ran while other evaluations loaded the machine.

### The shipped config at main `98ba9582`: fails the precision clause

Following the ablation, the event-slot half-life became a frame count like the motion template
(`discover.event_half_life_frames`, 2000; params version 5, a version 4 file's `event_half_life_s` migrates to
`max(1, round(s × 20))` frames). The branch, rebased onto main `98ba9582` (#615, #616), was built at `8c4e6928` and
main at `98ba9582`; `--dump-params` gives both `fps` 30, `nonrigid: null` on the motion sims and 2000 event-slot
frames. All 20 runs are fresh (both arms, seeds 5–9, app arm, `--fps 30`, rigid `--motion`, the whole recording;
`pr10/v5/run.sh`, labels `v5-main` / `v5-branch`); nothing is pooled from older runs. Scores:
`pr10/v5/score.txt`. Branch − main:

|                | recall                         | precision                      | cells               | wall s         |
| -------------- | ------------------------------ | ------------------------------ | ------------------- | -------------- |
| all (n = 10)   | **+0.0052** [+0.0001, +0.0104] | −0.0074 [−0.0161, +0.0013]     | +11.0 [+4.9, +17.1] | +18 [+7, +30]  |
| static (n = 5) | +0.0074 [−0.0007, +0.0155]     | +0.0004 [−0.0021, +0.0029]     | +5.4 [−1.4, +12.2]  | +17 [+12, +23] |
| motion (n = 5) | +0.0031 [−0.0068, +0.0129]     | **−0.0152** [−0.0318, +0.0014] | +16.6 [+7.4, +25.8] | +20 [−10, +49] |

Against the rule, **fail**: the overall precision lower bound (−0.0161) and the motion arm's mean precision
difference (−0.0152) are below −0.01. Motion precision falls on 4 of 5 recordings (s7 rises). Recall is better
overall (lower bound +0.0001, at the edge). No wall time is more than 25 % longer (about +2.5 %).

The ablation build passed the rule against main `0393c191`; the shipped config fails it against main `98ba9582`.
Both moves are within noise on their own: main `98ba9582` − main `0393c191`, motion precision +0.0072
[−0.0069, +0.0212]; shipped branch − ablation hold (different bases), motion precision −0.0041 [−0.0101, +0.0019]
(`pr10/v5/score-mainbase-moved.txt`, `score-ehl-vs-v5branch.txt`). Together they take the motion arm from −0.0039 to
−0.0152 (both intervals include 0). The pass on the ablation build did not survive the move to main `98ba9582`;
the hold's own effect (hold − unheld branch) was not re-measured at that base.

The 20 fps identity gate at `8c4e6928` against main `98ba9582`: 14 and 19 files, none differ.

### Final config: seconds for tissue time, frames for sample counts (main `e39b0bcf`)

The PI's rule replaces the precision clause: durations are seconds at the recording's real frame rate, and frames
only where the frame count is itself the quantity (estimator sample counts, compute blocks, per-frame sensor
effects). Both frame-count holds above are gone: `motion.template_tau_s` and `discover.event_half_life_s` are
seconds again. Five settings are frame counts: `preprocess.warmup_frames` (calibration sample count, 200),
`preprocess.background.boxcar_frames` (per-frame noise boxcar, 5), `motion.template_refresh_frames` (cadence, 20),
`motion.warmup_frames` (first-template sample count, 200) and `factors.window_frames` (compute block, 600). The
paired runs are reported, not gated.

Branch `54e945a1` against main `e39b0bcf`, both arms, seeds 5–9, app arm, `--fps 30`, rigid `--motion`, the whole
recording, 20 fresh runs (`pr10/v6/run.sh`, labels `v6-main` / `v6-branch`; scores `pr10/v6/score.txt`).
`--dump-params` shows only the seconds-valued settings differ. Branch − main:

|                | recall                     | precision                  | cells               | wall s         |
| -------------- | -------------------------- | -------------------------- | ------------------- | -------------- |
| all (n = 10)   | +0.0031 [−0.0024, +0.0085] | −0.0053 [−0.0124, +0.0018] | +7.3 [+0.4, +14.2]  | −7 [−23, +9]   |
| static (n = 5) | +0.0049 [−0.0068, +0.0166] | +0.0011 [−0.0019, +0.0042] | +3.0 [−5.9, +11.9]  | −2 [−6, +1]    |
| motion (n = 5) | +0.0012 [−0.0059, +0.0083] | −0.0118 [−0.0248, +0.0012] | +11.6 [−1.6, +24.8] | −11 [−51, +29] |

Motion precision is lower on all 5 recordings (−0.003 to −0.025), about one point on average; static is unchanged.
Under the pre-declared rule the motion arm's mean (−0.0118) would fail by 0.002; that rule no longer decides the PR.
Not measured on this config: which setting carries the remaining loss. The rigid ablation above (earlier base)
put the motion loss on the event-slot half-life, 3000 frames at 30 fps against main's 2000; if the motion loss is
to be recovered, a shorter `discover.event_half_life_s` (around 67 s, main's frame count at 30 fps) is the setting
to measure; it is not retuned here.

The 20 fps identity gate at `54e945a1` against main `e39b0bcf`: 14 and 19 files, none differ.

## What the PR does

Every duration that is tissue or activity time is in seconds and converts at the recording's frame rate (a live
stream's is the rate frames arrive at); the five frame-count settings above stay frames, and params version 5
migrates a version 4 file's seconds for them to `max(1, round(s × 20))` frames, which is what version 4 ran.

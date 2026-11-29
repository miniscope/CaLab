# Durations follow the recording's frame rate

28 Nov 2026. Branch `feat/cala-durations-fps` (measured on main `e7484b5f`, rebased onto `0b613d76`). Design: params-audit `DESIGN.md` §4.3 and §8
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

### Paired at 30 fps: fails the precision clause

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

### Ablation: the motion template held at main's frame counts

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
removed, `compare.sh`'s rule; 19 files), so the ablation's scores are this PR's motion scores. The other four motion
recordings were not re-run. The 20 fps identity gate was re-run on the rebased branch against main `0b613d76`: 14 and
19 files, none differ. The 30 fps main baseline is still main `e7484b5f`'s; it was not re-run after the rebase (the
branch side's byte-identity across the rebase suggests the merged PRs did not move these runs).

**Not yet measured as the app runs.** Every motion-arm run in this note (main, the branch, the ablation) used
`qc_eval --motion` as it was before main `0393c191`, which also turned on non-rigid patch registration; the app
registers rigidly (`tools/cala-eval/results/2026-11-28-qc-eval-rigid-motion.md`). Two of the branch's motion
conversions (non-rigid temporal smoothing and patch-shift shrinkage) act only on the non-rigid path, so part of the
unattributed motion precision loss may not reach the app at all, and the rigid numbers are unknown. The motion arm
needs re-running with rigid registration (bare `--motion` from `0393c191` on), main against the branch, before the
paired verdict covers the app. The 20 fps identity gate is unaffected: it compares main and the branch with the same
`qc_eval` behaviour.

## What the PR does about it

The motion template's time constant, refresh and warm-up are held at the frame counts they always had: params
version 3 renames them `motion.template_tau_frames` (400), `template_refresh_frames` (20) and `warmup_frames` (200),
and a version 2 file's seconds migrate to `max(1, round(s × 20))` frames, which is what version 2 ran. Every other
duration follows the recording's frame rate. This is a fix for the measured result, not a claim that frames are the
right unit for the template: the cause is only partly pinned down, and whether these go back to seconds (with
whatever else on the motion side is costing precision found and fixed) is for the PI.

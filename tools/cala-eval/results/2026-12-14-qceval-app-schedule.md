# qc_eval runs Discover on the app's schedule (14 Dec 2026)

`qc_eval` used to step the slow loop on every frame: a visit's result was applied at once and a published library
was solved with from the next frame. It now runs the app's frame-indexed schedule (`discover::inproc`): visits go
out at batch ends (8 frames) on 16 slots, their results apply 32 frames later, and a library is solved with from 24
frames after its batch end. This is a baseline reset: results from here on are comparable with each other, not with
notes measured on the per-frame path. How far does the reset move the numbers?

## Answers

- **No shift detected over two slow seeds.** Paired schedule − per-frame per sim, each sim's value the mean of slow
  seeds 1 and 2, mean ± 95 % t-CI over 5 sims:

  | group     | false cells | cells      | recall           | median trace r (common units) |
  | --------- | ----------- | ---------- | ---------------- | ----------------------------- |
  | v3_static | −0.3 ± 1.3  | −2.6 ± 2.3 | −0.0032 ± 0.0030 | −0.0001 ± 0.0003              |
  | v3_motion | +2.3 ± 5.5  | +4.7 ± 8.2 | +0.0029 ± 0.0049 | −0.0006 ± 0.0008              |

  Runs have about 705–800 cells; v3_motion runs have 22–63 false cells, nearly all duplicates. Every run made 1431 or
  1432 visits. The static recall interval only just excludes 0 (−0.3 pp, about 2.5 fewer matched units per run);
  with eight intervals and no correction, it is not claimed.

- **Slow seed 1 alone showed more false cells on v3_motion; seed 2 did not.** On seed 1 the schedule made more false
  cells on all five motion sims (+5 to +12, mean +7.8 ± 4.2, mostly duplicates). On seed 2 it made −3.2 ± 9.6.
  Changing only the slow seed on the per-frame path moves motion's false cells by +14.2 ± 9.1, so seed 1's excess is
  within the run-to-run spread on these sims.
- **The job path changes nothing.** The per-frame path with every visit run as a job (`--via-jobs`) gives byte-identical
  files to the per-frame path on v3_motion_s5.
- **The lags are not shown to matter.** The schedule with both lags at 0 (results applied at the next batch end, a
  library solved with from the next batch) against the per-frame path on v3_motion, slow seed 1: false cells
  +5.6 ± 4.6; the full schedule against that twin: +2.2 ± 5.5.

## Setup

- Binaries: `qc_eval` from the portable-math branch (cdcc5052; per-frame) and from this branch (its parent 251b0f6d;
  the head gives byte-identical files on `static_s5` with the defaults). Both have the engine's math from `libm`
  (`2026-12-14-portable-math.md`). The zero-lag twin is this branch with `VISIT_APPLY_LAG_FRAMES = 0`, `VISIT_SLOTS =
16` and `ADOPT_LAG_FRAMES = 0`, built for this note only.
- Sims: v3_static and v3_motion seeds 5–9 (`$CALA_SIMS_V3`), 9600 frames, slow seeds 1 and 2 (the zero-lag twin and
  `--via-jobs`: slow seed 1). Flags: `--scope miniscope-v4 [--motion] --budget 249600000 --visit-rate 0.15 --batch 8
--passes 1 --joint-update all --joint-sign all --merge-guard-sep 0.6 --lookback-drain 0 --settle-frames 9600
--settle-batch 16 --settle-steps 0.0625 --no-heldout --dump --slow-seed S --lookback 0` (Look-back Off, a
  recording's default; `qc_eval`'s look-back stays per frame on both paths).
- Scores: `binning_score.py score` and `paired`. Recall = detectable units matched. False cells = unmatched final
  cells, with duplicates = a second cell on a matched unit. Trace r = median Pearson r of the signed Extract trace with
  the true calcium, over the units matched in both arms.

## Limits

- Five sims per recording, two slow seeds, no gate declared before the runs.
- Time is not measured: the runs shared the machine with app runs and builds. The slow loop's deterministic work count
  (`slow_cost.tsv`) is 0.3–1.8 % lower on the schedule in all 10 slow-seed-1 pairs.
- The schedule's equivalence with the app is checked on the determinism test's movie (no motion, no look-back), not
  on these sims.

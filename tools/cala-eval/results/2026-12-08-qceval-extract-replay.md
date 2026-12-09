# qc_eval's Extract replays Discover (8 Dec 2026)

qc_eval's `--dump` pass is the eval's Extract on the recording: `binning_score.py` and the Joint scoring read its
`dump_signed.f32`. It did not run the app's pipeline. It built a fresh motion corrector that estimated every shift
again, re-estimated the flicker correction, ran the plain back half with no validity, and at `--sessions` starts
applied no session warp, no moved source mask and no session back-half fit. The app's Extract replays Discover's
recorded flicker, rigid shifts and session transforms, takes validity from the FOV mask as the session warp moves it,
and refits the floor and noise map on each session's first batch of replayed frames. The `--dump` pass now does the
same from pass 1's records. Discover (pass 1) is unchanged.

## Answers

- **Discover is bit-identical.** On all six runs below, every pass-1 output file is the same bytes on main and on the
  branch, apart from wall-time fields (`cmp_runs.py`; `run.log` the same up to the pass-2 lines after masking
  times). Only the pass-2 outputs differ (`dump_*.f32`, `cells_pass2.tsv`, `traces_signed_gt.tsv`).
- **Single-session motion sims: the scores barely move.** Paired over seeds 5–9 (branch − main, mean ± 95 % t-CI,
  n = 5): Δ median trace r on common units +0.0003 ± 0.0003, noise / amplitude −0.1 % ± 0.1 %, detected events per
  size bin within ± 0.001, small-event amplitude ratio 0.996 ± 0.002, false cells passing QC +0.6 ± 1.1. Recall and
  false cells cannot change (same library). Per cell, 95 % of |Δr| are below 0.004; 6–10 cells per seed move by more
  than 0.01 (largest +0.08, −0.04).
- **Joint run with a rotated second session: the old Extract was wrong there, the new one is not.** `rot1_s5`
  (sessions at frame 5000, `--session-fix all`): median trace r with truth over session B rises from 0.878 to 0.961,
  against 0.963 in session A (704 matched cells). Over the whole run the median signed-trace r goes 0.892 → 0.956.
  Earlier Joint comparisons of Extract on the file at a re-registered boundary used the old pass as their baseline;
  their session-B trace numbers understate the file route.
- `dump_post.f32` (the footprint projection after the floor, a diagnostic) now holds NaN where a footprint covers a
  pixel that had no valid sample yet (2–7 thousand of about 5 million values per run), as the app's back half
  outputs there. No scoring script reads it.
- Extract's solve time is unchanged (pass-2 solve 9.9–11.8 s per 9600 frames on both).

## Setup

- Base: main `14fd03dc`; arm: the branch. Same binary build settings (`cargo build --release --example qc_eval`).
- Single session: gt110 `motion_s5`–`motion_s9` (600 px, 9600 frames), slow seed 1, the shipped app arm:
  `--scope miniscope-v4 --motion --budget 249600000 --visit-rate fixed --batch 8 --passes 1 --joint-update all
--joint-sign all --lookback 2 --merge-guard-sep 0.6 --csettle 0.667 --csettle-mode frames --lookback-drain 0
--settle-batch 16 --settle-steps 0.0625 --no-heldout --dump --frames 9600 --settle-frames 9600`.
- Joint: the stitched `rot1_s5` sim (`stitch_sessions.py`), the file-route arm of `joint_factors.sh` (`--settle-libs
--motion --session-fix all --settle-observe full --settle-batch 16 --sessions 5000`, no factors).
- Scoring: `binning_score.py score` and `paired --pair base:new`; per-session r: Pearson of each matched cell's
  `dump_signed` trace with its unit's true calcium over frames 0–4999 and 5000–9599 (best cell per unit).

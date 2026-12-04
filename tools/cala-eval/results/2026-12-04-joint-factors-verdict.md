# Joint runs on factors: the measurement and its verdict (4 Dec 2026)

Question: should a cala Joint run take the factor route (Final settle on the window engine over Discover's
factors, Extract on factors) by default? The plan, its gates and its decision rule are
`2026-12-03-joint-factors-plan.md`, committed before any scored run. This note follows it; everything decided
after a score was read is marked **(post hoc)**.

## Verdict: option

By the plan's rule the verdict is **option**: the whole run is much shorter (T1 passes), but one quality gate,
B1 (trace r with truth over the first window of session B), fails beyond noise on two of the three stitched sim
arms. Joint runs stay on the file by default; the factor route becomes a visible setting, and the user guide names
the failed gate. The verdict does not depend on the post hoc exclusion of two app runs (below): with or without
them T1 passes and B1 fails. The real-data gates R1–R3 on Samara's Joint of 4 pass.

Two findings that matter as much as the verdict (both post hoc):

- **B1 is not a boundary effect.** Extract on factors is about 0.02 lower in trace r than Extract on the file in
  _every_ 600-frame window of the sims (within-window r), while it is higher over the whole run (S6). Session B's
  first window is no worse than the others (section 3.3). The gate caught a property of Extract on factors that
  single recordings already ship by default, not a Joint-specific cold start.
- **`qc_eval`'s Extract on the file skips the boundary fixes.** Its `--dump` pass builds a fresh pipeline that
  re-estimates motion frame by frame with no session warp and no floor or noise rescale, so the `R` traces of a
  re-registered session are misaligned (rotation) or unrescaled (gain). The `rot1` trace gates (and to a lesser
  degree those of `shift15gain1.25`) compare `F` with a baseline the app does not have: the app's replay applies
  the recorded session transforms. Only `ctl` is a clean trace arm. The footprint gates are unaffected.

## 1. What ran

Code: main `ecfc1166` (#724, #726, #728, #729), `qc_eval` built from it (release). App: the Vite dev server of a
worktree at that commit, WASM from `wasm-pack build --release`. Machine: Apple M5 Max (18 cores), 36 GB,
Chrome 156, Metal WebGPU. Raw outputs in `~/Projects/cala-data/runs/joint-factors-measure/` (not in the repo).

- **Sims.** `sims-v3` `v3_motion`, sim seeds 5–9, stitched at frame 5,000 with `stitch_sessions.py`: `ctl`,
  `shift15gain1.25` (`--shift 9,12 --gain 1.25`), `rot1` (`--rotate 1`). `joint_factors.sh pair` (new, this PR)
  ran both arms per sim with slow seed 1, one run at a time: the plan's base arm with
  `--motion --sessions 5000 --session-fix all`; `R` = `--settle-observe full --settle-batch 16`; `F` = the window
  engine on factors with its crop, `--factors-out` on offset tiling and `--extract-factors`. 15 pairs, 18–21 min
  each.
- **Samara.** The Joint of 4 (sessions `10_31_33`, `10_43_21`, `10_55_21`, `11_07_13`, 71,508 frames) from APFS
  clones through `join_sessions.py join` (`--sessions 17878,35757,53632`), `--frames 65632`, slow seeds 1 and 2,
  then each final library fixed over all 71,508 frames (`joint_factors.sh hold`). Two pairs of 1.9 h and 3.9 h
  (the second under other agents' load), holds of 20 min each; peak `qc_eval` RSS 1.7 GB. Fidelity as for the
  sims: same Discover in both seeds; the `F` settle says
  `settle engine: window (110 windows by projection, 0 on rebuilt frames)`; Extract on factors projected 108
  windows and rebuilt 2 with 0 raw frames read; the 110 windows equal the app's
  `windowCuts([17878, 35757, 53632], 65632, 600)`.
- **App.** `memory-measure.mjs --project --mode joint --lookback --tap --every 1 --headed`, defaults at Max,
  look-back on, Final settle Standard; `F` = `?factors=gpu`, `R` = `?factors=0`. One browser job at a time under
  `UI.lock` and a heavy slot, starting only when no `qc_eval` ran. The app runs were done between the sim pairs
  (after `rot1_s5`), before the sims and Samara were scored; the order of the plan's section 7 was changed for
  that reason only.
- **Scoring.** `joint_factors_score.py` (new): the plan's gates over `factors_default_score.py`'s matching, plus
  session B, B1, B2 and a per-window diagnostic; `joint_factors_app.py` (new): the app's times, routes and
  per-session QC. The scorer was debugged on the `ctl_s5` pair before the other pairs finished (its numbers were
  read; no gate, margin or scope changed afterwards).

### Fidelity checks (all passed before scoring)

- All 15 pairs: `footprints_settle0.bin` byte-identical between `F` and `R`; every `F` log says
  `settle engine: window (17 windows by projection, 0 on rebuilt frames)` and Extract on factors read 0 raw frames;
  `R` logs say `settle engine: frame`; both write `session_boundaries.tsv`.
- Window list: every `F` dump holds the same 17 windows, 0, 600, ..., 4,200, 4,800 (200 frames), 5,000, 5,600,
  ..., 9,200 (400 frames). The app's `windowCuts([5000], 9600, 600)` gives the same starts, and the app's run
  record of the split sim says 17 windows.
- One-frame tail (unscored): `ctl_s5 --frames 9201` dumps `w0008600` then `w0009199` (599 + 2 frames), as the
  rule requires.
- App: every `F` run record says `settle_source: factors` and Extract `source: factors` (the record's field names;
  there is no `final_settle.source`); no `F` run fell back. `R` records carry no source field; their logs say
  Extract `source: replay` and the Final settle's engine `frame`.

## 2. Time (T1, T2) and memory, app, Samara's Joint of 4

| run   | arm | load at start | T1: Run plan to Extract done, s | Discover (tap), s | Final settle, s | Extract, s | cells | peak renderer footprint, MB |
| ----- | --- | ------------- | ------------------------------: | ----------------: | --------------: | ---------: | ----: | --------------------------: |
| `R1b` | R   | 1.9           |                           603.8 |             234.1 |           150.3 |      217.0 |   414 |                        3673 |
| `F2`  | F   | 2.9           |                           322.8 |             258.4 |            55.4 |        8.8 |   410 |                        3957 |
| `R2`  | R   | 5.0           |                           606.2 |             235.4 |           150.7 |      217.6 |   415 |                        3647 |
| `F3`  | F   | 1.7           |                           313.7 |             252.0 |            53.6 |        8.6 |   409 |                        3934 |
| `R3`  | R   | 5.4           |                           588.2 |             234.6 |           145.3 |      205.0 |   400 |                        3627 |
| `F1`  | F   | 5.5           |                           377.0 |             312.2 |            55.9 |        9.3 |   412 |                        3915 |
| `R1x` | R   | 9.5           |                           696.8 |             278.5 |           173.6 |      242.1 |   409 |                        3620 |

Load = 1-minute load average at the run's start. Discover is the first to last Discover batch of the `--tap` rows;
the settle is from the first sample with every frame read to the first with Extract running (1 s samples);
Extract is the stage record's start to end.

**Exclusions (post hoc).** Another agent's headed Playwright job (CaDecon screenshots on the same Samara data)
ran during `F1` (its files are written 00:02:43–00:08:33; `F1` ran 00:02–00:09) and during the last 45 s of `R1`
(renamed `R1x`); a third run started under it was stopped. Neither job took `UI.lock`. `R1x` was rerun as `R1b`,
and `F3` and `R3` were added so that two clean runs per arm remain, still alternating (`R1b F2 R2 F3 R3`).

| gate | clean runs (`F2 F3` against `R2 R3`)        | as first run (`F1 F2` against `R1b R2`)     | verdict                            |
| ---- | ------------------------------------------- | ------------------------------------------- | ---------------------------------- |
| T1   | 318.2 s against 597.2 s: **46.7 % shorter** | 349.9 s against 605.0 s: **42.2 % shorter** | pass either way (needs ≥ 25 %)     |
| T2   | 255.2 s against 235.0 s: **+8.6 %**         | 285.3 s against 234.7 s: **+21.6 %**        | pass on clean runs; fail with `F1` |

- Where Discover's extra time goes (tap busy ms per frame, clean runs): the trace stage C 3.43–3.51 on `F`
  against 3.17–3.19 on `R`, almost all in the fused solve call (3.01–3.09 against 2.79–2.81), which now holds the
  FOV-image folds; stages A and B within 0.15. Wall 3.52–3.61 against 3.27–3.29 ms per frame. This is the per-frame
  cost of factors on the trace stage measured on single recordings in `2026-12-03-discover-factor-overhead.md`.
- The Final settle: `F` the window engine over 44 windows (26,400 frames, crop 112 px, 0 windows on rebuilt frames);
  `R` the frame engine over 26,816 frames. Extract on factors: 118 windows projected, 2 rebuilt (1.7 %), 6 workers.
- **M1.** Peak renderer footprint 3.9–4.0 GB on `F`, 3.6–3.7 GB on `R` (cap 6 GB): pass. Factor bytes (peak size
  of the browser profile, which holds the OPFS factor files): 2.9–3.2 GB on `F`, 0.3 GB on `R`.
- The sim app check (`shift15gain1.25_s5` split into a Joint of two): `F` 58.5 s (Discover 39.1, settle 15.9,
  Extract 2.0; crop 0 px: the stitch fills the strip with session A's mean tissue, so no pixel lacks data), `R`
  130.4 s (36.9, 57.2, 33.1).

## 3. Quality

Δ is the paired mean over the five sims, F − R for footprints and FF − RR for traces, ± its 95 % t-CI; "fail" =
worse than the margin and the CI excludes 0. FR − RR (settle only) and RF − RR (Extract only) are reported.

### 3.1 Gates on the stitched sims

| gate | scope     | `ctl`                     | `shift15gain1.25`         | `rot1`                  |
| ---- | --------- | ------------------------- | ------------------------- | ----------------------- |
| S1   | whole     | −0.0000 ± 0.0011 pass     | −0.0001 ± 0.0047 pass     | −0.0005 ± 0.0030 pass   |
| S2   | whole     | −0.0000 ± 0.0011 pass     | +0.0000 ± 0.0047 pass     | +0.0005 ± 0.0031 pass   |
| S3   | whole     | +0.0055 ± 0.0013 pass     | +0.0046 ± 0.0013 pass     | +0.0048 ± 0.0018 pass   |
| S4   | whole     | +0.0003 ± 0.0001 pass     | +0.0002 ± 0.0000 pass     | +0.0003 ± 0.0001 pass   |
| S5   | whole     | −0.0018 ± 0.0008 pass     | −0.0022 ± 0.0010 pass     | −0.0016 ± 0.0010 pass   |
| S6   | whole     | +0.0033 ± 0.0009 pass     | +0.0061 ± 0.0012 pass\*   | +0.0594 ± 0.0061 pass\* |
| S6   | session B | +0.0035 ± 0.0006 pass     | +0.0063 ± 0.0016 pass\*   | +0.0965 ± 0.0183 pass\* |
| S7   | whole     | +0.0106 ± 0.0062 pass     | +0.0053 ± 0.0064 pass\*   | −0.0245 ± 0.0225 pass\* |
| S7   | session B | +0.0077 ± 0.0035 pass     | +0.0058 ± 0.0083 pass\*   | −0.0747 ± 0.0476 pass\* |
| D1   | whole     | +0.0049 ± 0.0021 pass     | +0.0099 ± 0.0049 pass\*   | +0.1191 ± 0.0190 pass\* |
| D1   | session B | +0.0008 ± 0.0054 pass     | +0.0056 ± 0.0050 pass\*   | +0.2349 ± 0.0309 pass\* |
| D2   | whole     | +0.0087 ± 0.0025 pass     | +0.0073 ± 0.0029 pass     | +0.0068 ± 0.0035 pass   |
| B1   | B, w1     | **−0.0212 ± 0.0117 fail** | **−0.0140 ± 0.0111 fail** | +0.1786 ± 0.0257 pass\* |

Margins: S1–S3 0.01, S4 and S5 0.005, S6 0.01, S7 0.02, D1 0.03, D2 0.02, B1 0.01. \* The `R` baseline of these
trace gates lacks the boundary fixes in `qc_eval` (section 3.4): not a valid comparison with the app.
`same Discover` held in all 15 pairs; cells per sim 731–814, matched in both 691–753.

- **B1 fails on `ctl` and `shift15gain1.25`**, every sim the same sign (0/5), and almost all of it is Extract's
  source: RF − RR −0.0188 ± 0.0124 (`ctl`), −0.0140 ± 0.0115 (`shift15gain1.25`); the settle part is 0.
- The footprint gates pass with room: light left out +0.005 (half the margin), excess on a neighbour's core
  −0.002 (better), recall and false cells unchanged.
- Whole-run trace r is higher on factors on `ctl` (+0.003, all from Extract), as on single recordings.

### 3.2 B2 (caveat, not a gate): rim units of session B

True centre within 20 px of the frame edge, 375 detectable units per arm. Recall Δ: `ctl` −0.005 ± 0.014,
`shift15gain1.25` +0.008 ± 0.018, `rot1` +0.009 ± 0.035; session-B trace r Δ: +0.016 ± 0.004, +0.015 ± 0.035,
+0.34 ± 0.08 (\* as above). Not worse beyond noise at 0.02 on any arm, so the user guide needs no B2 line. In the
sim app check the settle's crop was 0 px, so the crop's strip effect (`stages.md`) was not exercised by the sims;
on Samara the crop was 112 px.

### 3.3 Per-window trace r (post hoc diagnostic)

`joint_factors_score.py windows`: median trace r with truth per factor window, mean over the five sims.

| window (frames)       |  `ctl` RR | `ctl` FF − RR (min, max)    | `shift15gain1.25` FF − RR |
| --------------------- | --------: | --------------------------- | ------------------------- |
| 0 (600)               |    0.8677 | −0.030 (−0.042, −0.018)     | −0.030                    |
| 600–4,200 (7 × 600)   | 0.92–0.93 | −0.019 to −0.031            | −0.019 to −0.028          |
| 4,800 (200)           |    0.7496 | −0.088 (−0.108, −0.060)     | −0.090                    |
| **5,000 (600), B1**   |    0.9279 | **−0.021** (−0.036, −0.013) | **−0.014**                |
| 5,600–8,600 (6 × 600) | 0.92–0.93 | −0.020 to −0.028            | −0.023 to −0.031          |
| 9,200 (400)           |    0.8863 | −0.060 (−0.075, −0.041)     | −0.073                    |

Within a window, traces from factors are about 0.02 lower in r than traces from the file everywhere, and more in
short windows; session B's first window is as good as any other. Over the whole run the same traces are 0.003
higher (S6), so the factors lose small within-window structure (the rank cut drops weak events, as the SVD design
probe found) while keeping what dominates whole-run r. The one Joint-specific effect is the short window the
session cut creates at the end of session A (200 frames here; −0.088), which no gate measures.

### 3.4 The `qc_eval` gap in Extract on the file (post hoc)

`qc_eval`'s session fixes (re-registration, flicker re-seat, floor and noise rescale) run in pass 0 only. Its
`--dump` pass (Extract on the file: RR and FR) builds a new `Pipeline` whose `frame_split` re-estimates rigid motion
with no session warp and no rescale. On `rot1` that leaves session B rotated by 1° (RR trace r 0.93 in session A,
0.72–0.76 in session B; FF 0.90–0.91 throughout); on `shift15gain1.25` the rigid estimator absorbs the 15 px shift
but the 1.25 gain is not rescaled. The app's replay applies the recorded session transforms
(`pipeline-stages.ts`, `sessionTransforms`), so the `rot1` trace gates say nothing about the app; they are listed
for completeness. Footprints come from pass 0 and the settle, which do apply the fixes. The held-out runs on Samara
read the same `--dump` pass for both arms (section 4).

## 4. Samara (R1–R3)

`joint_factors_score.py real` on the held-out frames 65,632–71,507 (the last 5,876 frames of session 4), each
final library fixed over all 71,508 frames; repeatability between slow seeds 1 and 2.

| gate | `R` (seed 1, 2)                    | `F` (seed 1, 2)                  | margin                        | verdict |
| ---- | ---------------------------------- | -------------------------------- | ----------------------------- | ------- |
| R1   | held-out share 0.000501, 0.000497  | 0.000479, 0.000525 (mean +0.6 %) | 0.000100 (20 % of `R`'s mean) | pass    |
| R2   | close-pair excess −0.0019, +0.0131 | −0.0395, −0.0366 (better)        | 0.02                          | pass    |
| R3   | median cosine 0.9915 (372 shared)  | 0.9799 (369 shared): −0.0116     | 0.02                          | pass    |

- R1 rests on very small numbers: the held-out score is 0.05 % of the signal for both arms (cells 413–414
  per run, the same count in `F` and `R` of a seed).
- R3 passes inside its margin, but `F` is the less repeatable arm by about half the margin, as on `wl24` in
  `2026-11-24-settle-factors.md`.
- Reported: same Discover, `F` against `R` footprints, median cosine 0.986 and 0.983; traces `FF` against `RR`
  median r 0.858 (`sd(x − y) / sd(y)` 0.52), almost all from Extract's source (RF against RR 0.876; FR against RR
  0.991).
- The boundary re-registration found no transform worth applying on Samara (`session_boundaries.tsv`: fitted
  shifts up to 1.7 px and 0.07°, applied transform 0), so the `--dump` gap of 3.4 is only the missing floor and
  noise rescales here, for both arms alike.

## 5. Q1: per-session QC of the app exports

| pair      | session 1 QC fail, F / R | session 2 | session 3 | session 4 | boundary flags F / R              |
| --------- | -----------------------: | --------: | --------: | --------: | --------------------------------- |
| `F2`/`R2` |                   0 / 22 |    0 / 18 |    0 / 22 |    2 / 87 | ok, warning, ok / ok, warning, ok |
| `F3`/`R3` |                   0 / 17 |    0 / 11 |    0 / 11 |    2 / 72 | ok, warning, ok / ok, ok, ok      |

Q1 passes: `F` never flags more cells, and the boundary flags differ in one pair only (session 3's warning). But
the comparison is lopsided for a reason that is not quality (post hoc): the QC's peak SNR of a trace from factors
is about 3× that of the same cell's trace from the file (median 44–53 against 14–17 in sessions 1–3, 23 against 7
in session 4), because the rank cut removes most of the noise the QC measures. So on factors the `min_snr 5` QC rule
passes nearly every cell. This holds for single recordings too, which run on factors by default; the QC thresholds
were not calibrated on factor traces.

## 6. Verdict by the rule

| gate                   | result                                                                 |
| ---------------------- | ---------------------------------------------------------------------- |
| S1–S7, D1, D2 (3 arms) | pass (the `rot1` and `shift15gain1.25` trace gates are not valid, 3.4) |
| B1                     | **fail** on `ctl` and `shift15gain1.25`                                |
| R1–R3                  | pass (R3 inside its margin: −0.012 of 0.02)                            |
| Q1                     | pass (QC lopsided, section 5)                                          |
| T1                     | pass: 46.7 % shorter (42.2 % with `F1`)                                |
| T2                     | pass on clean runs (+8.6 %); fail with `F1` (+21.6 %)                  |
| M1                     | pass (peak 4.0 GB)                                                     |

**Option.** T1 passes and a quality gate (B1) fails. By the plan: Joint runs stay on the file by default; the
factor route becomes a visible setting (not a URL flag), and the user guide names the failed gate. The verdict
waits for no other measurement: T2 cannot make it "default on" or "drop".

For the decision that follows, not part of the rule: B1 measures a within-window loss that every recording on
factors already has (3.3), and on the one clean trace arm the whole-run, session-B and dim-cell trace gates favour
factors. Whether B1 measured what it was meant to (a cold start at a boundary) is a question for the PI before the
setting is built; changing the rule after reading its result is not this note's call.

## 7. Modelling gaps and caveats

- The plan's `qc_eval` gaps: the CPU compressor's factors (the GPU's agree to rounding); the window engine steps the
  slow loop every 600 settle frames, which with ragged windows do not fall on window ends; `--settle-frames N`
  reads every window in order where the app's `windowPlan` spreads whole windows under the settle cap (the app
  settled 44 windows of 120 on Samara); the settle's noise map is Discover's last (the last session's level), as in
  the app (#729 checked this by reading the code).
- New: `qc_eval`'s Extract on the file lacks the boundary fixes (3.4).
- B2: the sims' strip is filled with session A's mean tissue, so the settle's crop was 0 px and the strip effect
  went unmeasured on sims.
- Load: app runs started at load averages 1.7–5.4 (other agents' work); the two runs that overlapped a heavy job
  are excluded and reported. `qc_eval` wall times were not used.
- App served from a dev server (as in the 3 Dec measurements), both arms alike.
- Frame rate: `join_sessions.py` reads 29.41 fps from Samara's timestamps (the plan says 29.79); both arms used
  the recording's own rate.

## 8. Files

`tools/cala-eval/joint_factors.sh` (the paired runs), `joint_factors_score.py` (`sims`, `windows`, `real`),
`joint_factors_app.py` (app runs).

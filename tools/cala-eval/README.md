# cala-eval: paired multi-seed evaluation

Runs two (or more) `qc_eval` binaries over the same minisim recordings, one per
seed, and reports paired per-seed differences with t confidence intervals.
Design: sections 3.2 to 3.5 of the cala overhaul plan (not in the repo).

- `arms.py`: the sim arms. A new arm is a new entry in `ARMS` (spec file and
  flags). `halo`, `oof` and `fpn` use `ca1_workshop_v2_{halo,oof,fpn}.spec.json`
  in `tools/minisim-calibration/`; an arm whose spec file is missing is skipped.
  `v3_{static,motion}`, `size6_*` and `size16_*` use the `ca1_workshop_v3*.spec.json` specs
  (cells of 10, 6 and 16 px at the real recording's edge blur; `make_v3_specs.py`).
- `gt_scales.py`: half-max diameter and edge sigma (gradient and ring statistics) of the ground-truth
  footprints in `oracle.bin`. `arms.py` `GT_SCALES` holds the per-arm values and `SCALE_ARMS` the S2.4
  M0 one-at-a-time scale flags (`qc_eval --cell-diameter`, `--psf-sigma`, `--flatten-sigma`,
  `--tile-px`, `--margin-px`; `--bin K` bins a recording, and a sim's ground truth must be binned with it).
- `fp_scales.py`: the S2.4 estimators D1 (median half-max diameter, order-statistic CI) and P1
  (radial-profile edge sigma per cell, population bound) on a run's `footprints.bin`; with
  `--final` and `--gt`, per matched cell against its ground-truth unit. Needs numpy.
- `probe_scale.py`: offline prototype of the S2.4 scale probe D0 (scale-normalised LoG on the
  first 400 frames of a recording). Needs numpy, scipy, OpenCV (the minisim venv has them).
- `recovery_vs_snr.py SIM RUN OUT.tsv`: per GT unit, minisim's matched-filter detection SNR (minisim >= 1.1) and whether a qc_eval run recovered it; the calibration data behind minisim's `DETECT_SNR_THRESHOLD` (`results/2026-11-12-matched-filter-detectable.md`).
- `export_gt_motion.py SIM...`: writes `<sim>/shifts.npy`, the sim's true rigid motion
  (`make_trace_sim.py` writes it for new recordings). `qc_eval sim|oracle --motion` needs it: cala
  registers to its warm-up template, which sits 1 to 3 px from the sim's tissue frame on the motion
  arms, so qc_eval measures that offset (cala's rigid records against the true shifts, frames
  `0..=--start`) and moves the GT footprints into cala's frame before scoring. The estimate is in
  `motion_offset.tsv`; `--gt-offset none` scores against the tissue frame (motion-arm numbers before
  13 Nov 2026). `qc_eval sim ... --rescore RUN` rescores an earlier `--churn-log` run's checkpoint
  footprints both ways (`rescore.tsv`) without running the loops
  (`results/2026-11-13-motion-offset.md`).
- `presets/qc-eval-legacy.json`: the engine's own configuration as a params file (cluster replay
  and merge guard off, no look-back, non-rigid motion), the no-flag arm of results notes written
  before `qc_eval`'s flags were `CalaParams` overrides. With no flags `qc_eval` runs the app's default params (run-control flags keep their own defaults); pass
  `--params tools/cala-eval/presets/qc-eval-legacy.json` to reproduce an older note's no-flag arm.
  `--dump-params` prints what a command line resolves to.
- `qc_eval --motion` registers rigidly, as the app does (the params' `/motion`, non-rigid off), since
  28 Nov 2026. Before that, `--motion` also turned on non-rigid (patch) refinement, so every motion-arm
  number in a qc_eval results note up to then (motion, halo, oof, fpn, v3/size motion arms and
  `real --motion`) is non-rigid. `--motion nonrigid` reproduces those runs byte for byte
  (`results/2026-11-28-qc-eval-rigid-motion.md`); `--motion rigid` forces rigid over a params file.
- `gen_sims.py`: generates `<sims>/<arm>_s<seed>` (600 px, 480 s, 9600 frames).
  Existing recordings whose `spec.json` is byte-identical to what the generator
  would write are symlinked (`--reuse <dir>`) instead of regenerated. At most 2
  generations at once (3 GB check on the first, stop above 6 GB). Run it with
  the pinned minisim venv python (`tools/minisim-calibration/README.md`).
- `run_arms.py`: the queue. At most 4 light `qc_eval sim` runs machine-wide, no
  start while free memory is below 5 GB, each run under `/usr/bin/time -l`
  (wall time and max RSS in `run.json`). Finished runs are skipped.
- `summarize.py`: the paired report (Markdown). Standard library only.
- `split_passes.py`: cuts a `qc_eval --passes N` run (repeated pass 1, S2.3;
  frames are virtual, `pass * frames + t`) into one run directory per pass
  (`<run>_pass<k>`), which `summarize.py` reads as ordinary runs. The held-out
  score is held out in pass 1 only. `qc_eval --later-passes MODE` (`refine`,
  `refine-prune`, `refine-merge`; default `all`) restricts the slow loop's
  edits in passes ≥ 2 (S2.3b, `results/2026-11-12-refine-only-passes.md`).
- `baseline_table.py`: per-arm mean and sd over seeds of one or more run trees
  (`main=<runs>/base [LABEL=DIR ...] [--arms ...]`); the reference numbers in
  `results/2026-11-baseline.md`.
- `fp_classes.py`: the false-cell classifier of `qc_eval` sim runs (noise, merge, piece of a matched or
  unmatched unit, duplicate, missed unit) from the cells' light on ground-truth bodies, with a sensitivity
  grid of its thresholds (`OUT.tsv LABEL=RUN=SIM ...`).
- `seed_jaccard.py`: seed-to-seed reproducibility of two `qc_eval real` runs
  (`<runA> <runB> [--min-cos 0.5]`); needs numpy.
- `churn_attribution.py`: attributes late footprint changes in a
  `qc_eval real --churn-log` run (`RUN_DIR [LABEL_BUNDLE_DIR] > note.md`); reads
  `edits.tsv`, `fp_history.bin`, `adds.tsv`, `removals.tsv` and, with a binary
  built with `--features diagnostics`, `tests.tsv`. Needs numpy.
- `merge_labels.py OUT.tsv RUN...`: labelled merge tests from `qc_eval --merge-log` runs (diagnostics build):
  every test at footprint overlap >= 0.5 with its features (held-out z, `one`, traces, drop-one losses, the refitted
  pair, centre and peak distances), labelled duplicate / real pair from the GT matches and linked to the removal it
  caused (`harm` = the gone cell's unit is unmatched at the end). `merge_rules_eval.py LABELS.tsv [name=expr ...]`
  replays candidate rules over the accepted merges; `merge_saddle.py` adds a single-peaked-union feature.
  `multi_gt_split.py ROOT ARM...` splits "final cells matching 2+ GT units" into resolved close pairs and blends and
  counts duplicates of matched units (`results/2026-11-19-merge-close-pairs.md`).
- `support_sizes.py`: footprint support sizes per pass of `--passes N` runs
  (`LABEL=RUN_TREE ... [--count pos|disk]`): median, p99, largest, runs above
  50k px and the pass-k / pass-1 ratios (S2.1). Needs numpy.
- `demix_suite.py`, `demix_metrics.py`, `demix_report.py`, `make_pair_spec.py`: the demixing suite
  (next section). `test_demix.py` tests the metric and report code (numpy and scipy; skipped without).
- `tile_visits.py RUN...  [--md]`: share of Discover visits, visit time and work on tiles whose core (and 8-tile
  ring) never hosts a cell, overall and per tenth of the recording, from `qc_eval --tile-visits` runs (diagnostics
  build; `results/2026-11-28-discover-visits-on-empty-tiles.md`).
- `factors_default.sh pair|hold`, `factors_default_score.py sims|real`: the Final settle and Extract on Discover's
  factors (the app's default for a recording) against the file (`?factors=0`), as paired `qc_eval` runs of one seed
  (`--settle-source factors`, `--extract-factors`); paired differences on sims by `gt.tsv` `snr` third, truth-free
  proxies on real recordings (`results/2026-11-29-factors-default.md`). Needs numpy and scipy.
- `settle_step.sh run|hold`, `settle_step_score.py sims|real|cost`: Final settle arms (settle batch × observe mode)
  on factors from one Discover per recording and seed (`--branch-after drain` children), scored against `b16-full`
  by the gates of `results/2026-11-30-settle-step.md`. Needs numpy and scipy. Arm `window` (`--settle-engine window`) and
  `ARMS` in the environment: `results/2026-11-30-settle-window.md`.
- `bin_sim.py SIM OUT K`, `spatial_binning.sh prep|run`, `binning_score.py score|report`: spatial binning before
  cala. `bin_sim.py` writes a sim directory whose `oracle.bin` is binned K × K (the video is binned by `qc_eval --bin K`
  while reading); the runner runs the 1×1, 2×2 and 3×3 arms one at a time and the scorer gives recall, false cells,
  trace r, neighbour crosstalk and per-event amplitude against the 1×1 run, with each run's cost
  (`results/2026-12-05-spatial-binning-explore.md`). Needs numpy, scipy, pandas and zarr.
  `score ... LABEL=RUN=SIM=KEEP` reads the score inside a run's final keep region (`keep.u8`); `paired` gives per-seed
  arm − base differences with 95 % CIs.
- `edge_band.py SCORE_DIR --pair BASE:ARM --runs BASE=DIR --runs ARM=DIR --keep-from ARM`: recall, false cells, trace
  r and noise over amplitude in the band within 16 px of the keep region's edge and in the interior, paired over seeds
  (`results/2026-12-08-always-valid-crop.md`). Needs numpy, scipy and pandas.
- `test_summarize.py`: `python -m unittest discover tools/cala-eval`.

## Run

On the lab Mac the sims (arms static, motion, halo, oof; seeds 5-9) and the
minisim venv live outside `/tmp` in `~/Projects/cala-data` (layout and rebuild
steps in its `README.md`); `source ~/Projects/cala-data/sims.env` sets
`CALA_SIMS` (use as `<sims>`), `MINISIM_PY` and `QC_EVAL_BIN`. Do not keep sims
under `/tmp`: macOS deletes them.

```
cargo build --release -p calab-cala --example qc_eval   # from crates/cala
cp target/release/examples/qc_eval tools/cala-eval/bin/<commit>

MS=<minisim venv>/bin/python   # or $MINISIM_PY from sims.env
$MS tools/cala-eval/gen_sims.py --sims <sims> --arms static,motion --seeds 5-9 --reuse <old sims>

python tools/cala-eval/run_arms.py --bin base=tools/cala-eval/bin/<base> \
    --bin new=tools/cala-eval/bin/<new> --extra "new=--joint" \
    --sims <sims> --arms static,motion --seeds 5-9 --out <runs> \
    -- --batch 8 --budget 30000000 --slow-seed 1

python tools/cala-eval/summarize.py --base <runs>/base --new <runs>/new \
    --primary P8 --claim-arms motion > tools/cala-eval/results/<date>-<task>.md
```

Arguments after `--` go to every run; `--extra LABEL="..."` replaces or adds
flags for one binary. `--budget-mult 4` scales `--budget` (the 4x runs).
`qc_eval real` counts as a light run (PI, 19 Nov 2026): it shares the 6-run machine-wide cap with sim runs
(keep the >=5 GB free guard, under ~2.5 GB peak each). Check `ps` before generating sims: no more than 2
heavy processes machine-wide. `run_arms.py` only counts binaries whose path
contains `qc_eval` or `/cala-eval/bin/` towards the cap, so keep them there.

`qc_eval` ignores flags it does not know, without a warning; check the spelling
of every flag (`--every`, not `--checkpoints`; there is no `--no-pass2`).

### Branched runs: Discover once, several end stages

Experiments that differ only AFTER Discover (settling / look-back drain, Refine passes, settle rules) can share one
Discover. `qc_eval` runs to a branch point once, then forks the process (copy-on-write, so the state is exactly the
unbranched run's, with no `Clone` of the pipeline) once per branch, one after another; each child applies its tail
flags, runs on and writes its normal outputs to `<out>/<name>/`.

```bash
qc_eval sim SIM OUT <common flags> --branch-after discover \
    --branch 'refine:--passes 2 --later-passes refine' \
    --branch 'plain:--passes 1 --lookback-drain 4800'
```

- Points: `discover` (end of pass 1, before the look-back drain) and `drain` (after the drain, before later passes).
- Branch flags are the post-Discover ones only (`qc_eval` `TAIL_FLAGS`: `--passes`, `--later-passes`,
  `--lookback-drain`, `--lookback-drain-rate`, `--lookback-settle-all` and the settle's `--settle-*`); any other flag in
  a branch panics. At `drain` the three drain flags belong to the common flags; the settle runs after the `drain`
  point, so `--settle-*` may differ between branches at both points. A new post-Discover option: add it to `Tail` and `TAIL_FLAGS` in
  `qc_eval.rs` and to `run_arms.TAIL_FLAGS`.
- Not combinable with `--churn-log`, `--merge-log`, `--factors-out` (shared files/globals), nor with `--visit-workers` unless `--csettle` is given (then the slow worker finishes every visit out before the branch point; `--offered-fps` without visit workers branches fine).
- Files the prefix already wrote into `<out>/` (e.g. `--lib-at`) are copied into each branch directory. Wall-time
  columns (`passes.tsv`, `cost.txt`, ...) of a branch include the shared prefix.
- Memory: the parent stays resident while a child runs (COW), so peak is about one run plus the child's dirty pages.
- Saving (static_s5, 4 arms with `--passes 1`, `2 refine`, `3 refine`, `2 all`, 19 Nov 2026, machine shared): separate runs
  220 + 389 + 407 + 555 = 1571 s of run wall (about 1580 CPU-s), one branched run 1039 s (-34 %); peak RSS 0.85 GB
  (largest single process; the parent's pages are shared copy-on-write). The saving grows with the Discover share:
  real-recording arms (Discover is about half the wall) gain more.
- Gate: `footprints.bin`, `dump_trace.f32` and the metrics of a branch are byte-identical to the separate run (below).

`run_arms.py --branch-after discover|drain` and `demix_suite.py --branch-after discover|drain` do it for you: arms of
one sim whose args differ only in tail flags run as one branched `qc_eval`, and every arm's directory, `run.json`
(plus `"branched": [labels]`), `stdout.log`, `time.txt`, suite-cache entry and metrics look exactly as for separate runs
(so reports and the cache are unchanged; the arm's `wall_s`/`rss_gb` in `run.json` are the whole group's). Default `off`;
the binary must be built from a tree with `--branch-after` (checked). `test_branch.py` tests the grouping.

## Demixing suite: judge a change with error bars

One command runs a baseline and a candidate over a tier of sims and prints a Markdown diff table with a
flag per metric (`better`, `worse`, `within noise`, `changed`). It exists because single-seed bite numbers
misled twice in the refine-gate work (`results/2026-11-17-refine-gate-refill.md`): about half the close
pairs sit at a bite ratio of exactly 0, so the _median_ ratio at 0.75-1 D flips between 0 and 0.5 on tiny
changes. The robust bite metric is the **share of close pairs with ratio < 0.5**; the median is shown as a
secondary row. Run it with the minisim venv python (numpy, scipy):

```
source ~/Projects/cala-data/sims.env     # CALA_SIMS, CALA_PAIRS, MINISIM_PY, QC_EVAL_BIN
# one binary, two flag sets (here the refine gate z 3 vs 0): quick tier, 10 runs, ~20 min at 6-wide cold
$MINISIM_PY tools/cala-eval/demix_suite.py --tier quick --bin $QC_EVAL_BIN \
    --base-label z3 --new-label z0 --base-flags "--refine-z 3" --new-flags "--refine-z 0" \
    --md tools/cala-eval/results/<date>-<task>.md
# two binaries (main vs branch build): full tier, ~1.7 h
$MINISIM_PY tools/cala-eval/demix_suite.py --tier full --base-bin <main qc_eval> --new-bin <branch qc_eval> \
    --base-label main --new-label branch --md ...
```

- Tiers (`demix_suite.TIERS`): `smoke` = static s5 + pairs s5 (2 sims): a crash/sanity check that the pipeline
  runs and the metrics look sane, **not a significance test**; `quick` = static s5-s7 + pairs s5-s6 (5 sims); `full` = static s5-s9, motion
  s5-s9, pairs s5-s8 (14 sims). `--only static_s5,pairs_s6` runs a subset (smoke test). Static and motion
  sims come from `$CALA_SIMS` (`sims-gt110`), the designed isolated-pairs sims (54 pairs at 4-24 px, soma
  diameter 14.5 px; `make_pair_spec.py`) from `$CALA_PAIRS` (`demix-bench/measure/pairsim_v2191`).
- Each run is `qc_eval sim SIM RUN --passes 2 --later-passes refine --batch 8 --budget 30000000
--slow-seed 1 --dump --no-heldout --no-signed` (the last two skip the held-out score and signed traces the
  metrics never read; footprints.bin, footprints_pass1.bin and dump_trace.f32 were byte-identical with and without them on
  static_s5 and pairs_s5 with a build of main a26f48d, and on static_s5 with `qc_eval-st2-c --joint-update refine
--joint-sign all`; final.tsv differs only in its `ho_*` columns, which become nan/0 without the held-out score and
  which `demix_metrics.py` does not read. Do NOT use `--no-heldout` for runs that need the held-out score) (Discover + one Refine pass; `--motion` on the motion sims), so footprints are the
  app's Refine library and traces its Extract. `--base-flags`/`--new-flags` add or replace flags per arm
  (same rule as `run_arms.py --extra`); `qc_eval` ignores misspelt flags, check them.
- `qc_eval --via-jobs` runs every visit as a worker job through the byte encoding; with
  `--joint-update` the cluster replay runs in the runner and the run is byte-identical to the in-process one
  (`results/2026-11-18-replay-worker-jobs.md`; the log's `ReplayStats` line gives `job_stores`, `job_store_bytes` and the
  owner-side copy/apply time).
- Output goes to `$CALA_DATA/demix-suite/<name>/<arm>/<sim>/` (`--name` to resume: finished runs and
  metrics are skipped; a rebuilt binary needs a new name), with `report.md` beside them.
  `--report-only` re-renders an existing tree. `--parallel` (default and cap 6 = `run_arms.MAX_LIGHT`, the
  PI's machine-wide limit on light runs, raised from 4 on 18 Nov 2026; change that one constant if the PI moves it) counts only this
  suite's `qc_eval sim` runs, and the machine-wide count of light runs still never exceeds the cap, so a suite
  next to another agent's runs waits for a slot (no run starts below 5 GB free). Jobs are queued
  longest-first (motion, static, pairs). Each run is 0.7-1.8 GB; the metrics step peaks near 2.5 GB.
  Scaling (static sims, 6 runs, 18 Nov 2026): per-run wall about 255 s at 4 concurrent, about 315 s at 6
  concurrent (+24 %), so 6-wide still gives about 20 % more runs per hour.
- **Run cache** (`suite_cache.py`): `qc_eval` is deterministic (byte-identical across reruns), so each finished
  run is stored under `$CALA_DATA/suite-cache/v1/<key>/` (override `--cache-dir` / `$CALA_SUITE_CACHE`),
  copy-on-write on APFS. Key = sha256 of the binary + the full ordered `qc_eval` argument list (passes,
  later-passes, batch, budget, slow-seed, every flag) + the sim (`oracle.bin`, `spec.json`, `gen.json`, `daq/`
  names and sizes) + a cache-format version, so any change to any of them is a miss. The `demix_*` metric
  files are cached per run under a hash of `demix_metrics.py` + `demix_clusters.py`, so editing the metric
  code recomputes only the metrics. The baseline arm of a comparison therefore costs nothing the second time.
  `--no-cache` neither reads nor writes it; `--force` skips reads. A rebuilt binary is a new hash, so cached
  runs of the old build are simply not hit. Cached run dirs are complete copies (all dumps included).
- **How many sims?** The quick tier (5 sims) only detects large effects: about 97 % power for an effect the
  size of Stage 1's headline (-0.047), but only about 37 % with 3 sims. A "within noise" verdict on a
  small expected effect is not evidence of no effect; use the full tier, or more seeds, for that.
- `demix_metrics.py SIM RUN` (per run, also usable alone): Hungarian match on footprint correlation
  (r >= 0.7); the motion-frame offset is estimated from matched centroids and the GT moved into cala's
  frame (motion sims; the same offset `qc_eval` reports in `motion_offset.tsv`); bite ratio at each GT
  neighbour within 3 D (estimated A_i at c_j over true, peak-normalised), control ring on the side facing
  away; `leak_sd` from the OLS of the estimated trace on the two true traces; trace correlation of all
  matched pairs within 3 D after a 15 s high-pass. Writes `demix_pairs.tsv`, `demix_corr.tsv`,
  `demix_det.json`.
- `demix_report.py --base RUNS/a --new RUNS/b`: the table.
- Birth frames (look-back metrics): cala logs every add in `adds.tsv` (`recording_frame`, `id`); the id is the `cid` of
  `footprints.bin`, so no extra qc_eval output was needed for births. `demix_metrics.py --ledger DIR` takes `adds.tsv`
  from another run (the stage libraries below are scored in runs without a ledger). Missing births put a cell in no
  birth group (no crash, the n column shows it).

| metric (per arm)                                                                                  | what                                                                                                                                                                                                                                 | better                                       |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| **trace corr excess < 1 D** (headline)                                                            | median r of matched pairs < 1 D minus median r at 1.5-3 D, 15 s high-pass                                                                                                                                                            | lower                                        |
| bite share ratio < 0.5 at 0-0.5, 0.5-0.75, 0.75-1 D                                               | share of close GT-neighbour pairs whose estimate lost more than half the true light at the neighbour's centre                                                                                                                        | lower                                        |
| bite ratio median per bin (secondary)                                                             | unstable when half the pairs are 0; read with the share                                                                                                                                                                              | higher                                       |
| control ring ratio median (< 1 D)                                                                 | same ratio on the far side, truncation not bite                                                                                                                                                                                      | none                                         |
| leak_sd median and share > 0.1 (< 1 D)                                                            | neighbour's trace in the estimate, in units of the cell's own                                                                                                                                                                        | lower                                        |
| matched, false, net, splits, median support / half-max area, QC ms/frame                          | `final.tsv`, `passes.tsv`, `footprints.bin`, `QC cost per frame`                                                                                                                                                                     | matched, net up; false, ms down; others none |
| **final cells matching 2+ GT units**                                                              | estimates with footprint r >= 0.5 to two or more GT footprints (the harmful merges; mlog.py's `diff`)                                                                                                                                | lower                                        |
| **close-pair resolution**                                                                         | GT neuron pairs binned 0-0.25, 0.25-0.5, 0.5-0.75, 0.75-1 D: counts with both / one / neither neuron matched in the final library (`final.tsv`, `gt.tsv`); a table of pooled counts plus a both-matched row per bin                  | both up                                      |
| merge edits                                                                                       | rows of `passes.tsv` merges; about 2/3 fold a duplicate back into its own cell, so read them with the two rows above                                                                                                                 | none                                         |
| **bite share, later-born vs earlier-born cell** (0-0.5, 0.5-0.75, 0.75-1 D)                       | within a matched close pair, the rows whose cell i was born later (or earlier) by more than 3 % of the recording; the bite hypothesis says the later-born one is bitten, the older one is not                                        | lower                                        |
| leak_sd share > 0.1, later- / earlier-born, < 1 D                                                 | same split for the neighbour's trace in the estimate                                                                                                                                                                                 | lower                                        |
| **late-born cells**: bite share per bin, leak share, corr excess of pairs with a late-born member | cell i born in the last 20 % of the recording (`demix_report.LATE_FRAC`); the corr excess uses the same 1.5-3 D reference as the headline                                                                                            | lower                                        |
| late-born cells in the library / matched                                                          | counts of final cells born in the last 20 % and how many match a GT unit                                                                                                                                                             | matched up                                   |
| **over-fill at an undetected neighbour**                                                          | matched cell with a detectable GT neighbour within 1 D that no estimate matches: share of est/true > 1.3 at the neighbour's centre (per bin and < 1 D) and the median ratio; > 1.3 = the cell absorbed the missing neighbour's light | lower                                        |
| cells in a cluster of 2+, largest component                                                       | overlap clusters of the final library (`demix_clusters.py`, rho >= 0.05, K_max 6), plus a pooled cluster-size table under the main table                                                                                             | none                                         |

**Error bars.** Pair metrics are pooled over the sims of the tier; the `[..]` is a 95 % bootstrap CI over
pairs (5000 resamples, each arm on its own pairs) and `sd` is the spread of the per-sim values across seeds.
The diff CI is the percentile CI of the paired bootstrap draws. Run metrics (counts, area, cost) are
per-sim values with a paired t CI over sims (needs >= 3). A metric is `better`/`worse` only if the diff CI
excludes 0 **and** at least 2/3 of the sims moved the same way (the pairs of one sim are not independent,
so the pooled bootstrap alone is optimistic); a CI that excludes 0 with disagreeing seeds is
`within noise (seeds disagree)`. Metrics with no good direction report `changed`. Treat one `better` among
many rows as a lead; the headline, the 0.75-1 D bite share and `matched`/`net` moving together is a result.
A rerun of the same binary and flags reproduces the numbers (fixed `--slow-seed`), so the error bars are
sim-to-sim and pair-to-pair spread, not run noise.

Tests: `python -m unittest discover tools/cala-eval` (`test_demix.py`: the suite; `test_demix_lookback.py`: birth
order, late-born, undetected neighbours, clusters, stage logic, all on synthetic fixtures with planted effects).
Validation run (refine gate z 3 vs 0, quick tier): `results/2026-11-17-demix-suite-validation.md`.

### Quality by stage and over time (`demix_stages.py`)

For judging "Discover with look-back" against "Discover + N Refines" (`design_discover_lookback.md` sections 6-7).
One qc_eval main run per sim and arm (`--passes 4 --later-passes refine --dump --wrap-libs --lib-at ...`), then
fast-loop-only extract runs (`--passes 1 --library F --dump`) for each library scored, then the same
`demix_metrics.py`. About 12 min main + 7 x ~1 min per sim, one run at a time.

```
$MINISIM_PY tools/cala-eval/demix_stages.py run --label z3 --flags "--refine-z 3" --bin <qc_eval of this branch> \
    --only static_s5,pairs_s5 --name lookback-z3-vs-z0        # then again with --label z0 --flags "--refine-z 0"
$MINISIM_PY tools/cala-eval/demix_stages.py report --name lookback-z3-vs-z0 --md results/<date>-<task>.md [--ref z3:1]
```

- **Stages**: S0 Discover only, S1 Discover + 1 Refine, S2, S3, each the library the app ends that step with
  (`footprints_wrap{k}.bin`, the library the wrap publishes; the last stage is the main run's final `footprints.bin`). Every stage is scored through the same extract-only run, never from the main run's own `--dump` (the two differ slightly: pairs_s5 headline +0.122 vs +0.138, trace r median 0.99995). The
  header of each column carries the cumulative wall seconds (sum of `passes.tsv` `wall_s`: the qc_eval pass loop,
  GT scoring included, identical across arms; excludes the finalize at a wrap and the metric extraction).
- **Checkpoints inside Discover**: the live library at 25 / 50 / 75 % of the frames (`footprints_t{frame}.bin`) and at
  100 % (`footprints_pass1.bin`, before the finalize). Cells not yet born are absent, so the undetected-neighbour row
  at early checkpoints measures the cost of cells found later.
- **Time to good footprints**: against a reference stage R (default the arm's last stage; `--ref LABEL:K` takes
  another arm's stage K), a stage is _good_ when both the headline correlation excess and the 0.75-1 D bite share are at
  or below the upper bound of R's 95 % bootstrap CI (lower is better, so better than R is good). The time is the
  cumulative wall of the arm's first good stage (stage granularity only), also as a ratio to R's own wall time (the
  design's Stage 4 asks for <= 0.7 against Discover + 1 Refine). A single-stage arm that is never good reads
  "not reached".
- **Cluster churn**: libraries at 12.5 % steps of pass 1 (footprints only, no traces); per interval the share of
  surviving cells whose overlap cluster changed, split into birth (a new cell joined), loss, regroup, and the implied
  frames between changes for cells in a cluster of 2+.
- qc_eval additions (examples only, no library behaviour change): `--lib-at F,F,..` writes the live library when pass 1
  reaches those shares; `--wrap-libs` writes the library each wrap publishes. Births needed no change.

## Statistics

For each arm and metric: `d_s = new_s - base_s`, `mean(d) +- t(S-1, .975) *
sd(d) / sqrt(S)`, sign counts. One pre-declared `--primary` metric; an effect
is claimed only if its CI excludes 0 on the `--claim-arms`. Pooled-over-arms
numbers are shown, never used for the claim. The per-run binomial SE of
precision (about .011 at 500 cells) is printed next to precision rows.

## Metrics (from `qc_eval sim` outputs)

| name                                                           | source                     | meaning                                                                                   |
| -------------------------------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------- |
| `P2`, `R2`, `P8`, `R8`                                         | `global.tsv`               | GT precision and recall at frame 2400 and 9600                                            |
| `P8x`                                                          | `cells.tsv`                | precision with non-detectable matches left out of the library                             |
| `AUC_P`, `AUC_R`                                               | `global.tsv`               | mean over checkpoints every 300 frames from 1200                                          |
| `slope_P`                                                      | `global.tsv`               | least-squares slope of P over the last 5 checkpoints, per 1000 frames                     |
| `fp_noise`, `fp_adjacent`, `fp_partial`, `fp_dup`, `fp_nondet` | `cells.tsv` `fp_class`     | FP classes in the final library                                                           |
| `fp_edge10`                                                    | `cells.tsv` `edge_px`      | non-TP cells with centroid within 10 px of the sensor-mask edge (the image border counts) |
| `r_fp`                                                         | `cells.tsv`                | median footprint r of the TPs                                                             |
| `r_tr`                                                         | `global.tsv`               | median true-trace r                                                                       |
| `adds_pm`, `readds_pm`, `deletes_pm`                           | `adds.tsv`, `removals.tsv` | per minute over the last 4 minutes                                                        |

Ground-truth-free held-out score (E2, `calab_cala::qc::heldout`; the same
numbers come out of `qc_eval real`):

| name               | source                       | meaning                                                                                           |
| ------------------ | ---------------------------- | ------------------------------------------------------------------------------------------------- |
| `S8`               | `global.tsv` `ho_score`      | penalised held-out gain per held-out frame (units of s²) in the last checkpoint window            |
| `AUC_S`            | `global.tsv` `ho_score`      | mean of `ho_score` over checkpoints from 1200                                                     |
| `rho_S_TP`         | `global.tsv`                 | Spearman of `ho_score` with the TP count (precision x cells) over those checkpoints               |
| `Sf8`, `rho_Sf_TP` | `global.tsv` `ho_score_frac` | S over the held-out light above noise (`ho_signal`): activity in the window divides out           |
| `auc_hoz`          | `ho_cells.tsv`, `cells.tsv`  | AUC of per-cell `ho_marginal_z` for TP vs not at the last checkpoint (unscored cells rank lowest) |

`S = mean over held-out frames of (G_t − k_t μ_t)`: `G_t` is the whitened χ²
the library removes from a frame the slow loop never fitted on, divided by the
running median `s²` of the residual χ² per pixel; `μ_t` is the gain of one
placebo column (a cell's footprint displaced by 2 to 4 diameters onto empty
tissue, solved jointly with the library), so a cell-shaped non-cell adds
nothing to `S` on average and a real cell adds its light. `ho_marginal_z` is a
cell's mean drop-one gain on frames where it is active (trace > 2 σ), against
the same statistic of the placebos in its 128 px tile. Definition and
deviations from the plan: the `qc::heldout` module docs.

`qc_eval ... --library <footprints.bin>` scores a fixed cell set (an earlier
run's final library, or another pipeline's footprints converted to `CALAFP01`)
with no slow loop; its `final.tsv` carries each cell's `ho_marginal_z`.

Footprint convergence (E7, `calab_cala::qc::convergence`; `qc_eval sim` and
`qc_eval real` write `convergence.tsv`, one row per checkpoint and lag k = 1
and 4 checkpoints):

| name                         | source            | meaning                                                                                         |
| ---------------------------- | ----------------- | ----------------------------------------------------------------------------------------------- |
| `conv_med1`, `conv_med4`     | `convergence.tsv` | median `‖a_v − a_{v−k}‖ / ‖a_v‖` over cells present at both checkpoints, last checkpoint        |
| `conv_share1`, `conv_share4` | `convergence.tsv` | share of those cells whose change exceeds their own split-half footprint noise, last checkpoint |

The noise level is the split-half noise of the cell's running footprint
statistics (`SlowLoop::footprint_noise`: half the difference of the two
halves, over the footprint norm, on the cell's support): it is already kept
for the slow loop, needs no extra pass and is scale free. It is conservative,
because the footprint at `v - k` shares most of its data with the one at `v`.
Rows also carry the share of cells that moved by more than 0.1 %, the median change among them, the share that changed by more than 10 %, the median shape-only change (unit-norm footprints) and, per
age bin (frames since birth: <1200, 1200-3000, 3000-6000, >=6000), the cells
counted, the share changing and the median change. The curve over checkpoints:
`summarize.py --convergence <run dir>...`.

FP classes (`qc_eval` `label_rows`): `noise` r < .5 with every GT unit and no GT
centroid within 10 px; `adjacent` r < .5 but a centroid within 10 px; `partial`
r .5 to .7 with a GT unit no other cell matched; `dup` r >= .5 with a unit
another cell matched; `nondetectable` matched only GT units with `detectable ==
false`. `P` is unchanged (TP / library); the non-detectable matches are now a
class of their own instead of being hidden among the FPs, and `P8x` shows the
precision without them.

`edge_px` is a chamfer distance to the nearest pixel outside the FOV mask,
capped at 40.

## Support rule (S2.1)

The statistics path measures a footprint's pixel support with one rule,
`basin-skirt`: the pixels where the PSF-smoothed measured light is significant
(family-wise `--support-alpha`, default 0.05, per footprint; standard error
measured from the split halves) in the single-peaked basin of the cell's peak,
plus a skirt: unfiltered light per 8 px moat block on the rest of the
statistics disk, solved so that the column (the filter of support plus skirt,
whose low-pass reaches the moat) matches the measured light there.

The other rules (`rings`, the rule before S2.1, and `basin`, without the
skirt), the transient-band core test and the basin trim were measured and are
not in the engine (`results/2026-11-12-support-rule.md`,
`results/2026-11-12-skirt-stability.md`, `results/2026-11-11-e1-core-test-trim.md`).
`qc_eval` and `discover_eval` accept `--support-rule basin-skirt` and
`--core-test off` and refuse any other value and `--basin-trim`. Runs made
before the S2.1 default flip that did not pass `--support-rule` used `rings`.

## Refine gate (S2.1c)

`qc_eval --refine-gate legacy|split-half` picks when the statistics path
proposes a refinement (`SlowLoopConfig::refine_gate`, default `split-half`
since 13 Nov 2026). `legacy` is the χ² disagreement test plus
`refine_min_change`, the rule before S2.1c. `split-half` proposes only when `Î = ‖h/a − cur‖² − ½‖(h_A − h_B)/a‖² > 0`: the change from the
current column exceeds the estimate's own split-half noise. The reservoir path,
absorbs and merges are the same under both.

`qc_eval --refine-z Z` sets the paired held-out z a statistics-path
refinement must exceed (`SlowLoopConfig::refine_z`, default 0 since 17 Nov
2026: any held-out gain; 3 before). Reservoir-path refinements keep
`absorb_z`. The 3σ veto on a tile's few held-out frames kept later-born
neighbours bitten (`results/2026-11-17-refine-gate-refill.md`).

## Merge rule (S2.1c)

`qc_eval --merge-rule legacy|split-half` picks which merge tests may merge
(`SlowLoopConfig::merge_rule`, default `split-half` since 13 Nov 2026).
`legacy` is the held-out test alone (a single column explains the tile's
held-out frames within `merge_z` of the pair, or the overlap ≥ ½ shortcut), the
rule before S2.1c. Under `split-half` a pair whose footprints overlap less than
half must also have the same measured shape: on the union support the two
cells' running estimates, best scaled onto each other, differ by no more than
their own split-half noise (`Î ≤ 0` both ways). A pair with a young cell (no
split halves yet) falls back to `legacy`. With a diagnostics build,
`--merge-log` writes one JSON line per merge test (`merges.jsonl`).

With a binary built with `--features diagnostics`,
`CALA_SUPPORT_AUDIT=<file>` writes one `C` row per footprint construction on
the statistics path (every rule: tested pixels `N`, `se`, `phi`, `z_fw`, the
support size and radius, the s20 radii `r_h` and `r_u`, `n_X`, second peak,
mass beyond `r_h`, skirt blocks and mass, and the median and `|z| > 3` share
of the block leftover `h − column` outside the support, overall and split into
whole blocks (every FOV pixel outside the support measured and outside `X`) and
partial ones) and one `L` row per published cell at each publish (`n_pos`,
radius, skirt blocks). The header lines start with `#`.

`CALA_DIVERGE_DIR=<dir>` (any build) writes `solver.tsv` (per frame: library
version, cells, solver sweeps, largest |trace|, non-finite traces) and, at the
first frames of up to six library versions where a trace exceeds 1e6 or is
non-finite (or at frame `CALA_DIVERGE_AT`), a `dump_t<frame>_v<version>`
directory with the library bytes (`Library::to_bytes`), the frame and the warm
start, so the solve can be replayed offline.

## Validation (E1)

- Reproduction of `tools/cala-diagnostics/COMPUTE_VS_PRECISION.md`: the main binary of that table
  (f30ce26, default `--slow-seed`, `--batch 8`) on the existing recordings
  gives `motion s5 1x` P2 .946, R2 .538, P8 .934, R8 .754, 501 cells (exact) and
  `static s6 1x` P2 .966, R2 .582, P8 .969 (table .966), R8 .782, 508 cells.
  The table was made with the default slow-loop seed, so pass no `--slow-seed`
  to compare with it.
- Null comparison (same binary, `--slow-seed 1` vs `2`, seeds 5-9, both arms):
  `results/2026-11-11-e1-null.md`. The primary-metric CIs cover 0.
- Demo comparison (`--core-test trim` vs off; the test is not in the engine):
  `results/2026-11-11-e1-core-test-trim.md`.
- Seed-to-seed spread is larger than the binomial SE: on `motion` the P8 CI
  half-width is about .024 for the null, so one run decides nothing.

## Results notes

`results/` holds one note per comparison or probe. Paths such as
`scratchpad/e6/...` in the notes are the authoring session's scratch directory
under `/private/tmp`; they are not in the repo and macOS may delete them. The
sim recordings they name are kept in `~/Projects/cala-data/sims` (see Run).

qc_eval's look-back reads frames rebuilt from the factors by default, as the app does
(`--lookback-source factors`; `results/2026-12-09-lookback-on-factors.md`). Notes written before that read the file:
add `--lookback-source file` to rerun one of their arms as it ran.

| note                                  | what it settles                                                                                          |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `2026-11-baseline.md`                 | E6 reference numbers at 81f041c (sims and real, seed Jaccard)                                            |
| `2026-11-11-e1-null.md`               | E1 null: same binary, slow seed 1 vs 2; primary CIs cover 0                                              |
| `2026-11-11-e1-core-test-trim.md`     | E1 demo: `--core-test trim` vs off                                                                       |
| `2026-11-11-e2-heldout-score.md`      | E2: ground-truth-free held-out score                                                                     |
| `2026-11-11-e7-convergence.md`        | E7: footprint convergence metric                                                                         |
| `2026-11-11-s12-crossfit.md`          | S1.2: cross-fitted statistics give no gain; the texture is in the data                                   |
| `2026-11-11-d4-flat-field.md`         | D4: textured footprints are sensor-gain shimmer; a flat field removes them                               |
| `2026-11-12-support-rule.md`          | S2.1: measured basin support rule (rings / basin / basin-skirt)                                          |
| `2026-11-12-skirt-stability.md`       | S2.1b: stable skirt, PI's gate redefinitions; `basin-skirt` becomes the default                          |
| `2026-11-11-flat-field-default.md`    | online flat field as the default (#330)                                                                  |
| `2026-11-12-churn-attribution.md`     | late footprint changes are the cells' own refines, merges and absorbs                                    |
| `2026-11-12-repeated-pass.md`         | S2.3: repeating pass 1 settles footprints but false cells grow as with equal budget                      |
| `2026-11-12-refine-only-passes.md`    | S2.3b: refine-only later passes let supports run away; default stays `--later-passes all`                |
| `2026-11-12-refine-gate.md`           | S2.1c minimal option: split-half refine gate cuts late real refines 37 %; the default                    |
| `2026-11-13-merge-rule.md`            | S2.1c merge redesign: split-half merge rule cuts distinct-cell merges 52–67 %; the default               |
| `2026-11-13-app-background-levels.md` | the app's slow loop without the ring-background levels: within noise; fixed so the app matches `qc_eval` |
| `2026-11-17-refine-gate-refill.md`    | refine gate z 3 → 0: bitten neighbours refilled, leak and close-pair corr down, detection unchanged      |

### What a Refine does to a library (`lookback_settled.py`)

For the question "is a library settled, or does one more Refine still move it?"
(`results/2026-11-19-lookback-review.md`). It reads the libraries one run writes with `qc_eval --wrap-libs
--noise-dump` (wrap k = the library after pass k) and compares the same cell (by id) before and after a pass: the
app's Refine readout (relative L2 of the footprint weights), a shape-only change (1 - cosine), the split-half footprint
noise before the pass, and on sims the change in r with ground truth, by the suite's groups (isolated, close-pair,
born in the last 20 %). Always compare against a null step: a second Refine after Discover + 1 Refine.

```
# sims: per-sim medians, mean and paired t CI over the tier
$MINISIM_PY tools/cala-eval/lookback_settled.py sims --root $CALA_DATA/demix-suite/<name> \
    --step "COMBO->COMBO+R=COMBO+R:wrap1:final" --step "D->D+R=DRR:wrap1:wrap2" \
    --step "D+R->D+2R=DRR:wrap2:final" --null "D+R->D+2R" --md out.md
# real data: change by id per run, and agreement between libraries (Hungarian on footprint r >= 0.7), Minian optional
$MINISIM_PY tools/cala-eval/lookback_settled.py real --run A=DIR --run B=DIR --pair A:wrap1,B:final \
    --pair A:final,Minian --minian <minian_out> --md out.md
```

qc_eval flags that go with it (example only): `--lookback-drain N` now also works with `--passes N` > 1 (the drain
runs at the end of pass 1, then the later passes: a Refine after a settled look-back Discover);
`--lookback-drain-rate F` sets the look-back frames per drain step; `--noise-dump` with `--wrap-libs` writes
`fp_noise_wrap{k}.tsv` at every wrap. RAM: about 3.5 GB peak on a motion sim (one sim and step at a time). In zsh, quote
`NAME:wrapK` arguments (`:w` is a modifier).

`real --tags a,b,c` names the libraries of each run in order (default `wrap1,wrap2,final`), for example the settle's
checkpoint libraries `settle0,settle5,settle10`.

### The end-of-Discover settle (`qc_eval --settle-frames`, `settle_ladder.py`, `settle_checks.py`)

For the question "what does a Refine pass add to a settled look-back Discover, and can settling include it?"
(`results/2026-11-19-lookback-settle.md`). `qc_eval --settle-frames N` (with `--lookback-drain`) adds a tail after the
drain: re-read frames go to every cell with the cell set frozen, by default through the ordinary `observe` (as a
Refine pass feeds them); `--settle-observe frozen|stats` are the ablations (reservoir frozen; look-back path). Options
are in the header of `qc_eval.rs` (`--settle-batch`, `--settle-round`, `--settle-check`, the stop rule, `--settle-libs`).
It writes `settle_checks.tsv` (per checkpoint: footprint change since the last checkpoint against split-half noise)
and with `--settle-libs` the checkpoint libraries `footprints_settle{k}.bin` / `final_settle{k}.tsv`.

`--settle-visit-rate R` (with `--via-jobs`, instead of `--settle-steps`) is the app's settle schedule: after each
request the settle makes `floor(R x frames fed)` working tile visits in all (the app's `SETTLE.visitRate` is 0.4),
each as a job applied at once. Without it the settle pays visits in `work` credit (`--settle-steps` x `--budget` per
frame), so the number of visits depends on what a visit costs and changes with any change to the `work` counter; the
flag makes the count independent of it. The settle prints the working visits made and the rate reached (before the
last round of visits, which is unchanged).

Settle on Discover's own factors, and a settle without look-back:

- `--factors-tiling plain|offset` (default `plain`; needs `--factors-out DIR`) cuts the factor dump's windows. The
  dump is complete when Discover ends (before the drain and the settle).
- `--settle-source raw|factors` (default `raw`) says where the settle's frames come from. `factors` rebuilds each frame
  from its window in the `--factors-out` folder: no raw read, no preprocessing. Pixels never valid in a window are NaN,
  as in the live frame. It needs `--factors-out` and `--settle-frames`, and prints
  `settle source: factors (N window files read), 0 raw frames read`.
- `--lookback 0 --settle-frames N` now runs the settle (a settle-only `LookBack`, rate 0; it prints
  `lookback: off (settle only)`). Before, that combination ran no settle and said nothing. Discover is the same as
  without `--settle-frames`.

```
# several arms of a suite run tree against one reference, the rungs between them, and what each tail did
$MINISIM_PY tools/cala-eval/settle_ladder.py --root $CALA_DATA/demix-suite/<name> --ref COMBO+R \
    --arms COMBO,ST-stats,ST-frozen,ST-full --steps --md ladder.md
# the checkpoints of settle runs: change against noise, and on sims footprint r of the checkpoint libraries
$MINISIM_PY tools/cala-eval/settle_checks.py $CALA_DATA/demix-suite/<name>/<arm>/* --md checks.md
```

`run_arms.py`'s machine-wide guard counts `qc_eval real` runs as light runs too (same cap of 6, since 19 Nov 2026).

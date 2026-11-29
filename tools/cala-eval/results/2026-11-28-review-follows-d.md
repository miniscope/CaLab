# History review distances follow the cell diameter (µm audit PR 3)

The history review (`compress::review`, `?review=N` in the app) had its distances fixed for 10 px somata. With this
change they are multiples of the footprint diameter d: patch half 1.4 d, disk 0.7 d, width ≤ 0.33 d, shift ≤ 0.3 d,
stricter neighbour bound within 0.4 d, background spots ≥ 1.0 d from library cells, candidates within 0.6 d merged.
The scan stride stays 4 px (a cost setting). At d = 10 the values are the old ones exactly.

Raw runs, scripts and logs: `~/Projects/cala-data/runs/um-prs/`.

The rules below were written and committed before any d = 16 run.

## Pre-declared rules

### Gate at d = 10 (identity)

- `qc_eval` (base = `origin/main` 1960808c, branch) on `sims-v3/v3_static_s5`, the shipped app arm
  (`--budget 249600000 --visit-rate fixed --batch 8 --passes 1 --joint-update all --joint-sign all --lookback 2
--merge-guard-sep 0.6 --csettle 0.667 --csettle-mode frames --lookback-drain 0 --settle-batch 16 --settle-steps 0.0625
--no-signed --slow-seed 1`), 4,800 frames, `--settle-frames 4800`, `--factors-out` and `--settle-source factors`
  (Extract on factors). Every output file must be byte-identical.
- `qc_eval` does not run the history review, so the review is gated by `history_review` (base and branch, default
  d = 10) on that run's factors and final library: both tables must be byte-identical.

### Sanity check at d = 16

- Sims `sims-v3/size16_static_s5..s9` (GT half-max diameter 15.8 px). One `qc_eval` run per seed, same arm as the gate
  with `--params {"scales": {"cell_diameter_px": 16}}`, writing the factors and the final library. On that one input
  `history_review` runs twice: `fixed` (`--cell-diameter 10`, the old distances) and `scaled` (`--cell-diameter 16`).
  The pair differs in the review's settings only.
- Scoring per candidate, against the sim's GT (`gt.tsv`) and the run's final match (`cells.tsv`, last frame), with
  radius r = 8 px (0.5 d):
  - `find`: within r of a detectable GT unit no library cell matched;
  - `dup`: within r of a library cell's centroid or of a matched GT unit;
  - `faint`: within r of an undetectable GT unit only;
  - `false`: none of these.
- Paired Δ = scaled − fixed per seed, mean ± 95 % t-CI (n = 5, t = 2.776).
- **The review behaves at d = 16** when all hold:
  1. `false` does not rise beyond noise (mean Δ ≤ 0, or the CI includes 0);
  2. `dup` does not rise beyond noise;
  3. `find` does not fall beyond noise (mean Δ ≥ 0, or the CI includes 0).

  Expectation, not a rule: the fixed arm's 3.3 px width bound rejects d = 16 cells (Gaussian width about 5 px), so
  `fixed` finds fewer; its 10 px background radius takes spots on the edge of library cells as background.

## Results

### d = 10 gate

**Identity holds.** Every `qc_eval` result file is byte-identical between base and branch (`footprints.bin`
included); `cost.txt`, `csettle.txt`, `lookback.tsv`, `passes.tsv`, `settle_checks.tsv` and `slow_cost.tsv` differ
only in wall-time fields. `history_review` on the run's factors and library gives byte-identical
`history_review.tsv` and `history_review_candidates.tsv` (15 candidates, 13,673 spots) in both builds.

### d = 16 sanity check

**The review behaves at d = 16: all three rules pass.** Candidates per sim (`review_d_score.py`, r = 8 px; the
final libraries miss 137–174 detectable units at 4,800 frames):

| seed | fixed find / dup / faint / false | scaled find / dup / faint / false |
| ---- | -------------------------------- | --------------------------------- |
| 5    | 4 / 2 / 0 / 0                    | 10 / 0 / 0 / 0                    |
| 6    | 2 / 0 / 0 / 0                    | 11 / 0 / 0 / 0                    |
| 7    | 6 / 2 / 0 / 0                    | 10 / 0 / 0 / 0                    |
| 8    | 7 / 2 / 0 / 0                    | 14 / 1 / 0 / 0                    |
| 9    | 3 / 2 / 0 / 0                    | 16 / 0 / 0 / 0                    |

Paired Δ (scaled − fixed): `find` +7.8 ± 4.3, `dup` −1.4 ± 1.1, `faint` 0, `false` 0.

1. `false` does not rise: 0 in every run of both arms.
2. `dup` does not rise: it falls.
3. `find` does not fall: it rises (CI excludes 0).

The scaled scan costs about 3× the fixed one (patch 45 × 45 against 29 × 29 px, same stride).

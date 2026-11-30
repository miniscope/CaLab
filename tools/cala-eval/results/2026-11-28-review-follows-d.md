# History review distances follow the cell diameter (µm audit PR 3)

The history review (`compress::review`, `?review=N` in the app) had its distances fixed for 10 px somata. With this
change they are multiples of the footprint diameter d: patch half 1.4 d, disk 0.7 d, width ≤ 0.33 d, shift ≤ 0.3 d,
stricter neighbour bound within 0.4 d, background spots ≥ 1.0 d from library cells, candidates within 0.6 d merged.
The scan stride stayed 4 px in this change; it follows d since 30 Nov 2026 ("Scan step follows d" below). At d = 10 the values
are the old ones exactly.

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

## Scan step follows d (30 Nov 2026)

A candidate needs its pattern's peak, a pixel, within `max_shift_px` = 0.3 d of the spot. On a fixed 4 px grid the
farthest pixel is `hypot(2, 2)` = 2.83 px from every spot, so below d = 9.43 px some pixel positions fail the shape test
at every neighbouring spot (at d = 5 and 6, 7 of 16). `ReviewConfig::for_cell_diameter` now takes the largest step up to
4 px at which every pixel is within reach (`stride_for_shift`): 4 from d = 9.43 px, 3 from 4.71 px, 1 below. Steps 2
and 3 share the worst case `hypot(1, 1)`, so 2 is never chosen.

Raw runs and scripts: `~/Projects/cala-data/runs/review-stride/`. `qc_eval` (main `47649114`, branch) on
`sims-gt110/static_s5`, the shipped app arm of `2026-11-29-factors-default.md` at 4,800 frames with
`--factors-out DIR --settle-source factors` (plain tiles), `--slow-seed 1`.

- **Identity at d = 10 and 16.** `qc_eval` does not run the review; its 40 output files are byte-identical but
  `cost.txt`, `csettle.txt`, `lookback.tsv`, `passes.tsv`, `settle_checks.tsv` and `slow_cost.tsv`, which differ in
  wall-time fields only. `history_review` (main and branch builds) on that run's factors and final library gives
  byte-identical `history_review.tsv` and `history_review_candidates.tsv` at `--cell-diameter 10` (2 candidates) and
  `--cell-diameter 16` (6 candidates), 13,673 spots each.
- **d = 6, one sim, one seed** (`sims-v3/size6_static_s5`, same arm, `scales.cell_diameter_px` 6; final library 583
  cells, 127 detectable GT units unmatched). `history_review --cell-diameter 6`: step 4 scans 13,673 spots and finds
  0 candidates; step 3 scans 24,313 spots and finds 2, each within 2.1 px of a detectable GT unit the library missed
  (radius 0.5 d = 3 px) and 0 false. Both peaks lie at grid offsets the 4 px grid cannot reach (2.24 px and 2 px from
  the nearest spot, bound 1.8 px). Not a multi-seed eval: it shows the gap is real, not its size.
- **Cost.** Spots scale with 1 / step²: step 3 scans 1.78 times the spots of step 4 on the same frame. Per spot the
  cost follows the patch (`2 × patch_half + 1` squared): 15² at d = 5, 17² at d = 6 against 29² at d = 10 and 45² at
  d = 16, so a d = 5 or 6 review still costs less than a d = 10 one. Below d = 4.71 px (step 1) the scan has 16 times
  the spots of step 4 on 13² px patches.

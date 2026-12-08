# Evidence screens for one cala decision rule (7 Dec 2026)

Question: before any engine change, do the statistics of a proposed sequential decision rule for cala's cells
behave as the rule needs, on sims with ground truth and on real recordings? The rule replaces the add, keep,
delete, absorb, merge and split tests (each a fixed-level retest at every visit) by evidence accumulated per
location from one held-out statistic, so that the chance a cell-free spot is ever confirmed is bounded however
often it is tested:

- **Statistic.** For a cell, its partial coordinate `u` (unconstrained least squares with its neighbours re-solved,
  footprints as published before the frame, weights `1 / σ²` from the noise map) summed over blocks of `T_B`:
  `z = Σ u/v / sqrt(κ Σ 1/v)`, where `κ` is the variance of the same statistic at cell-free placebo columns.
- **Confirmation.** `log e(z) = log(1 − q + q exp(A min(z, 5) − A²/2))`, q = 1e-4, A = 4; confirmed when the sum
  from birth reaches log(1/α), α = 0.01. One block cannot confirm (largest gain 2.85); two at 5 σ or about 18 at
  4 σ do. Silence costs about 3e-5 per 1 s block and never removes a cell (cells may be quiet for hours, above all
  across the sessions of a Joint run).
- **Removal only on evidence against**, each a sequential test that protects "this is a real cell" at β = 0.05 and
  reads only the cell's own event blocks (z ≥ 4): (a) a background column explains the light (shortfall of the
  coordinate once a local smooth column is in the fit); (b) the footprint does not describe what fires there
  (shift and size modes of the residual on the support). Pieces and duplicates go through (c), the pair test.
- **Pair test.** Two overlapping cells are one when their traces stay proportional. On blocks where either is
  active, the deviation from the fitted ratio enters a two-sided e-value (q_p = 0.5, capped at ±4): first
  crossing of log((1−β)/α) means two cells, of log(β/(1−α)) one (merge).

This note screens those statistics offline on Discover-time dumps. Nothing in the engine changes.

## Tools

- `qc_eval --evidence-dump DIR` (`crates/cala/src/qc/evidence.rs`): on every Discover frame, with the library the
  fast loop used for it, each cell's partial coordinate in its overlap group, its coordinate in a local set without
  and with a background column (a Gaussian of σ = 1 cell diameter, out to 3 σ, high-passed like the data), three
  whitened misfit projections, a fixed placebo grid (Gaussian σ = d/4, every 1.5 d, high-passed), and every cell's
  footprint at birth, removal and the end. Columns are the fast loop's own (support plus the flattening moat), so a
  smooth level cancels: with the support alone, the placebos read a pedestal of about 10 σ on every frame.
- `evidence_screens.py run RUN --sim SIM` scores one run; `table` pools runs. Definitions are in its docstring.
- Runs: the app arm of qc_eval (fixed visit rate 0.15, look-back 2, Background settle 0.667, batch 8, `--slow-seed
  1`), `scripts/run1.sh` in the run folder. Run folder: `~/Projects/cala-data/runs/evidence-screens/`.

## Gates (declared before the seed 5-9 runs were scored)

Populations: the final library of each run (classes from `final.tsv`: matched = Hungarian footprint r ≥ 0.7 to a
detectable unit; false cells by their light on ground-truth bodies: `noise` has no host, a piece or duplicate one,
`merge` two or more), and every cell id Discover ever held (labelled from its last Discover footprint, r ≥ 0.7 to a unit
without the Hungarian step). Cells born in the Final settle have no Discover frames and are reported apart.
Pooled over v3_static and v3_motion s5-s9; msv3_halo s5-s9 for the background test.

- **G-D (cell accumulator).** The first design removed cells on silence; the revised rule does not. Mapping: a
  noise-class false cell counts as "removed" when the revised rule leaves it unconfirmed (it is exported flagged),
  a matched cell is "lost" when an evidence-against test removes it. Go: at least half of the noise-class false
  cells unconfirmed, and at most 0.5 % of matched cells lost. Matched cells left unconfirmed (flagged) and the first
  design's removals are reported beside it.
- **G-against (each evidence-against test).** Go: at most 5 % of matched cells removed, and at least half of the
  noise-class false cells that fire (at least one event block) removed (all false classes on msv3_halo, which has
  local neuropil).
- **G-E (pair test).** On overlapping pairs whose two cells each have one ground-truth host: AUC of the pair's
  summed evidence (two-unit pairs positive) at least 0.9, and of the pairs that reach the merge boundary at most
  1 in 10 are two-unit pairs.
- **G-null.** Mean e over cell-free placebo blocks at most 1, and placebo sites ever confirmed at most α.
- **Reported, no gate:** κ, T_B and tail rate P(z > 4) at placebos (sims and real); undecided entries per hour at add
  levels 0.2, 0.05, 0.01 (placebo sites whose evidence from frame 0 ever reaches log(1/level), per site and hour).
  Placebo streams see every frame, while real proposals come from residual peaks of held-out frames: the count is
  per location over all frames, not the engine's rate.

### Two changes after the smoke run (2,400 frames of v3_static_s5), before the seed 5-9 runs were scored

- **Baseline.** The coordinates have a positive offset at cell-free spots (placebo means 0.35 to 4.5 σ per frame
  even with the moat) and cells carry their resting fluorescence, so the statistic as written confirms every cell
  and many placebos from the offset alone. The primary statistic subtracts a causal baseline: the median of the
  coordinate's block means over the previous 60 s (at least 3 earlier blocks; no evidence before that). The raw
  statistic is reported for the null.
- **Pair gate.** With the gate as written (either cell active), a real neighbour that stays silent while the other
  fires looks proportional with ratio 0 and is merged: in the smoke run 99 merges, all of two distinct cells. The
  primary gate ("both") counts a block only once the ratio is known from blocks where both cells were active, and
  only when the one-cell fit predicts both cells at 4 σ or more; the gate as written ("either") is reported beside
  it. G-E is judged on "both".
- The evidence-against tests are also summarised by an effect-size score that needs no null: per cell, the median
  over its event blocks of the share of the event the background column takes (`bg_frac`) and of the misfit
  modes' excess over noise relative to the event (`misfit_frac`), as AUC between true and false cells.

### Changes after the seed 5 runs were scored (gates unchanged)

- **Classes from the shared classifier.** The false-cell classes come from `fp_classes.py` (main thresholds τ 0.2,
  θ 0.25, κ 0.5), the classifier other cala measurements use, in place of this script's simplified copy. It splits
  `piece_dup` into `piece_m`, `piece_u`, `dup` and `miss`; `noise` (no host) and `merge` (two or more hosts) keep
  their definitions, so G-D and G-against read the same populations. On seed 5 the noise class went from 4 to 3
  cells (motion) and the matched counts did not change.
- **Rows added after seed 5 was scored (post hoc, no gate):** placebo confirmations counted from 60 s (a start-up
  transient confirms a few sites in frames 220-380 of static s5); the pair gate `both_v` (ratio re-learned per
  library version); the gate denominators "of firing"; matched cells and pairs by event size.
- **Exploratory variants (fixed after seed 5, judged on seeds 6-9 apart):** the misfit test with misfit up to 10 %
  of the event counted as consistent, and the pair test with deviations from the fitted ratio up to 20 % of the
  block's vector length counted as "one cell".

## Results

Pending.

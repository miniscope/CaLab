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

The screening code is not on `main`: the rule failed every gate, so the dump and the screens were not merged. They
are kept at the tag `archive/cala-evidence-screens` (commit c60d9f70), where this note was written:

- `qc_eval --evidence-dump DIR` (`crates/cala/src/qc/evidence.rs` at that tag): on every Discover frame, with the library the
  fast loop used for it, each cell's partial coordinate in its overlap group, its coordinate in a local set without
  and with a background column (a Gaussian of σ = 1 cell diameter, out to 3 σ, high-passed like the data), three
  whitened misfit projections, a fixed placebo grid (Gaussian σ = d/4, every 1.5 d, high-passed), and every cell's
  footprint at birth, removal and the end. Columns are the fast loop's own (support plus the flattening moat), so a
  smooth level cancels: with the support alone, the placebos read a pedestal of about 10 σ on every frame.
- `evidence_screens.py run RUN --sim SIM` (at that tag) scores one run; `table` pools runs. Definitions are in its
  docstring.
- `fp_classes.py` (on `main`) labels the false cells.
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
  their definitions, so G-D and G-against read the same populations. On seed 5 the matched counts did not change
  (708 static, 713 motion); the noise class went from 4 to 5 cells (static) and from 4 to 3 (motion). No verdict
  below depends on the change; the seed 5 scores under the old labels are kept in the run folder (`old_json/`).
- **`--kappa` (post hoc):** msv3_halo has no cell-free placebo site, so its κ is unmeasured; a sensitivity run
  borrows κ = 3.7 from v3_static.
- **Rows added after seed 5 was scored (post hoc, no gate):** placebo confirmations counted from 60 s (a start-up
  transient confirms a few sites in frames 220-380 of static s5); the pair gate `both_v` (ratio re-learned per
  library version); the gate denominators "of firing"; matched cells and pairs by event size.
- **Exploratory variants (fixed after seed 5, judged on seeds 6-9 apart):** the misfit test with misfit up to 10 %
  of the event counted as consistent, and the pair test with deviations from the fitted ratio up to 20 % of the
  block's vector length counted as "one cell".

## Results

Pooled over v3_static and v3_motion s5-s9 (10 runs, 9,600 frames each) unless stated; n/N with 95 % Wilson
intervals. Tables: `evidence_screens.py table runs/v3_*_s*/evidence_screens.json` in the run folder.

### Gate verdicts

| gate                                              | quantity                                                    | value                                        | go when        | verdict                                                 |
| ------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------- | -------------- | ------------------------------------------------------- |
| G-null                                            | mean e over cell-free placebo blocks                        | 1.005 (729,454 blocks)                       | ≤ 1            | fail (marginal)                                         |
| G-null                                            | placebo sites ever confirmed                                | 52/1560 (3.3 %, 2.6-4.3)                     | ≤ α = 1 %      | **fail**                                                |
| G-D                                               | noise-class false cells left unconfirmed (final library)    | 9/22 (41 %, 23-61)                           | ≥ half         | **fail**                                                |
| G-D                                               | matched cells removed by an evidence-against test           | 4046/7257 (55.8 %, 54.6-56.9)                | ≤ 0.5 %        | **fail**                                                |
| G-against, background                             | matched cells removed                                       | 322/7257 (4.4 %, 4.0-4.9)                    | ≤ 5 %          | pass                                                    |
| G-against, background                             | noise-class false cells that fire, removed                  | 4/14 (29 %, 12-55)                           | ≥ half         | **fail**                                                |
| G-against, background (msv3_halo, κ = 1 fallback) | matched / all false cells that fire, removed                | 469/947 (49.5 %) / 1402/3042 (46.1 %)        | ≤ 5 % / ≥ half | **fail** (null uncalibrated: no cell-free placebo site) |
| G-against, misfit (msv3_halo, κ = 1 fallback)     | matched / all false cells removed                           | 3/951 / 3/3071 (test evaluated on 87 / 175)  | ≤ 5 % / ≥ half | **fail** (power)                                        |
| G-against, misfit                                 | matched cells removed                                       | 3980/7257 (54.8 %, 53.7-56.0)                | ≤ 5 %          | **fail**                                                |
| G-against, misfit                                 | noise-class false cells that fire, removed                  | 8/14 (57 %, 33-79)                           | ≥ half         | pass                                                    |
| G-E                                               | AUC of pair evidence (two-unit pairs positive), gate "both" | 0.521 (507 same-unit, 24,343 two-unit pairs) | ≥ 0.9          | **fail**                                                |
| G-E                                               | two-unit pairs among merges, gate "both"                    | 168/176 (95.5 %, 91.3-97.7)                  | ≤ 10 %         | **fail**                                                |

Every pre-declared go condition for the cell accumulator (G-D, G-null) and for the pair test (G-E) fails. The
Discover-id population gives the same verdicts (noise unconfirmed 12/29; matched removed 56.3 %). The noise-class
halves rest on 14-22 cells (intervals span one half; s6-s9 alone give 7/14 unconfirmed), so those verdicts are
underpowered, but each gate also fails on its other half, which has thousands of cells. No final cell was born in
the Final settle (0 of 7,488), so every final cell has Discover frames.

### The null

|                 | κ per frame | κ at 1 s | κ at 1 s (MAD) | T_B        | P(z > 4) after κ | mean e      |
| --------------- | ----------- | -------- | -------------- | ---------- | ---------------- | ----------- |
| v3_static s5-s9 | 2.5-3.2     | 3.4-3.9  | 2.9-3.2        | 1.1-1.9 s  | 4.2e-4 to 1.2e-3 | 1.003-1.011 |
| v3_motion s5-s9 | 2.6-3.5     | 4.8-6.0  | 4.2-5.1        | 0.75-1.6 s | 3.9e-4 to 1.3e-3 | 1.003-1.011 |

(Gaussian P(z > 4) = 3.2e-5.) 135-177 cell-free placebo sites per run. With κ the variance is right (mean e within
1 % of 1, the e-value's expectation under a Gaussian null), but the tail above 4 σ is 10-40 times the Gaussian one,
and the confirmation e-value earns all its evidence there: placebo confirmations run at 3.3 %. Counted from 60 s
(post hoc), 16/1560 (1.0 %, 0.6-1.7): about two thirds of the placebo confirmations come from a start-up transient
in the first minute (a few sites with 7 events up to z ≈ 29 in frames 220-380 on static s5), the rest from the heavy
tail. The MAD κ is below the variance κ on every run, which is the same heavy tail.

### The cell accumulator (G-D)

Matched cells: 7201/7257 (99.2 %) confirmed, none removed by silence (the revised rule) and 2 by the first design's
lower boundary. False cells are confirmed almost as often: 203/221 (92 %), noise class 13/22. Simulated cell-free
background carries real events, so a noise-class false cell that sits on them is confirmed by them: confirmation
answers "is there light here", not "is there a cell here".

### The evidence-against tests

- **Background shortfall.** On v3 sims it removes matched cells at about β (4.4 %, rising with event size: 1.5 % at
  z_max 8-16, 5.0 % above 32) and only 4/14 firing noise cells; its effect size `bg_frac` does not separate true
  from false cells (AUC 0.47-0.49). msv3_halo has no cell-free placebo site in any run (cala finds 3,071 false and
  951 matched cells there, so every placebo is near a cell), so κ falls back to 1 and the declared test is
  uncalibrated (it then removes 49 % of matched and 46 % of false cells). With κ = 3.7 borrowed from v3_static
  (sensitivity, post hoc) it removes 513/945 (54 %) firing matched cells and 1479/3024 (49 %) firing false cells: no
  separation, so the halo background is not what this statistic detects. (cala itself is far off on this sim, with
  three false cells per matched one, so it screens the test on an unusual library.)
- **Misfit.** It removes 55 % of matched cells: none below z_max 4, 8 % at 4-8, then 46 % at 8-16, 54 % at 16-32
  and 56 % above 32. The step near z 8 says the test needs events of that size to see misfit at all; the plateau
  says that above it about half of the matched cells carry misfit the null calls significant and half do not, at
  any event size (the 10 % tolerance variant is also flat, at 17-21 %). So the misfit is a property of the cell's
  footprint (a persistent shape error), not noise that grows with z, and a null of zero misfit is wrong for it. As
  an effect size, `misfit_frac` separates somewhat (AUC 0.70-0.73, 191-217 false cells). On msv3_halo with κ 3.7,
  where the test could be evaluated (572 matched, 1505 false cells with enough quiet blocks to scale it), it removes
  30 matched (5 %) and 137 false (9 %).

### The pair test (G-E)

| gate                | AUC   | merges | of which two-unit | same-unit pairs merged | same-unit pairs called two | two-unit pairs called two |
| ------------------- | ----- | ------ | ----------------- | ---------------------- | -------------------------- | ------------------------- |
| both (primary)      | 0.521 | 176    | 168 (95.5 %)      | 8/507 (1.6 %)          | 382/507 (75 %)             | 20000/24343 (82 %)        |
| both_v (post hoc)   | 0.555 | 167    | 159 (95.2 %)      | 8/507                  | 338/507                    | 18676/24343               |
| either (as written) | 0.626 | 3213   | 3186 (99.2 %)     | 27/507 (5.3 %)         | 458/507                    | 20486/24343               |

Two-unit pairs outnumber same-unit pairs 48 to 1, so a wrong-merge rate of 0.7 % per two-unit pair already makes
95 % of merges wrong. The statistic also calls most same-unit pairs (pieces and duplicates with their host's cell)
"two", and it does not discriminate at any event size: by the smaller cell's z_max, same-unit against two-unit
pairs reach "two" 21 against 18 % at 4-8, 66 against 54 % at 8-16, 92 against 77 % at 16-32 and 91 against 88 %
above 32. Both rise with event size, so what it detects is that two partial coordinates are not exactly
proportional, which holds for a piece and its host as much as for two cells: their footprints differ, and the
joint solve splits the light by footprint, not by a fixed ratio.

### Exploratory composite nulls (judged on s6-s9, 8 runs)

- **Misfit with 10 % tolerance:** matched cells removed 970/5803 firing (16.7 %, 15.8-17.7), firing noise cells
  1/7, all firing false cells 50/152 (33 %). Better than 55 %, still three times the 5 % budget, and power falls with it.
- **Pair test with a 20 % shrinkage of the deviation** (one form of ratio tolerance): AUC 0.491; merges 1748, of
  which 1693 (96.9 %) two-unit; same-unit pairs merged 55/385 (14 %). It makes merging easier for every pair, and
  there are far more two-unit pairs: worse than without it. Other forms (a tolerance on the ratio itself, learned
  per pair) were not tried.

### Real recordings

Workshop CA1 (18,000 frames, 20 fps), Samara's V4 (17,874 frames, 29.8 fps) and Miniscope Zero WL25 (37,232 frames,
20 fps; also its first 6 minutes alone, before the late registration jitter). Placebo sites are clear of every cell
cala ever held; with no ground truth, a confirmed placebo may also sit on a cell cala missed.

| recording         | sites | κ per frame | κ at 1 s | κ at 1 s (MAD) | T_B    | P(z > 4) after κ | mean e | sites ever confirmed |
| ----------------- | ----- | ----------- | -------- | -------------- | ------ | ---------------- | ------ | -------------------- |
| workshop          | 385   | 4.60        | 9.82     | 7.59           | 5.8 s  | 1.7e-3           | 1.011  | 47/385 (12.2 %)      |
| Samara            | 590   | 4.69        | 10.88    | 7.04           | ≥ 10 s | 2.7e-3           | 1.024  | 52/590 (8.8 %)       |
| WL25, whole       | 18    | 2.20        | 5.45     | 4.77           | 4.9 s  | 1.2e-3           | 1.010  | 2/18                 |
| WL25, first 6 min | 18    | 2.80        | 7.23     | 6.48           | ≥ 10 s | 8.0e-4           | 1.003  | 0/18                 |

Placebo sites reaching an add level, per site and hour (from frame 0; undecided entries the revised rule would keep):

| recording         | 0.2  | 0.05 | 0.01 |
| ----------------- | ---- | ---- | ---- |
| workshop          | 0.86 | 0.68 | 0.49 |
| Samara            | 0.85 | 0.69 | 0.53 |
| WL25, whole       | 0.86 | 0.43 | 0.22 |
| WL25, first 6 min | 0.56 | 0    | 0    |

(T_B is searched up to 10 s; "≥ 10 s" means the autocorrelation had not fallen below 0.1 by then.) The sims'
placebo sites reached an add level at 0.27-0.57 (0.2), 0.18-0.50 (0.05) and 0.16-0.39 (0.01) per site and hour.
Workshop's frame rate is taken as 20 fps (its folder has no timestamps). WL24 and the minian demo were not run.

Real data are further from the null than the sims: the placebo correlation time is 5 s to at least 10 s, not 1-2 s, so 1 s blocks
are not independent and κ at 1 s is 2-4 times κ per frame; and placebo confirmations run at 9-12 % (101/993 sites
over the three whole recordings, 10.2 %, 8.4-12.2) against α = 1 %. WL25 has only 18 cell-free sites, too few to
calibrate on; its first 6 minutes show no confirmation but cover a fifth of the hours.

## Conclusion

The screens reject the decision rule as designed. What fails, per component:

- **Null calibration.** κ fixes the variance but not the tail; z > 4 is 10-40 times more common than Gaussian at
  cell-free spots, and the confirmation e-value lives in that tail. Placebo confirmations: 3.3 % on sims and 9-12 %
  on real recordings against α = 1 %, where the null is also correlated over 5 s to at least 10 s.
  Direction: calibrate the e-value on the empirical tail of placebo blocks (a placebo-quantile or rank transform of
  z, or a heavier-tailed alternative such as a t), and exclude the start-up minute or give it its own null.
- **Confirmation does not separate false cells.** 92 % of false cells are confirmed. Light at a spot is common in
  the sims' background; confirmation can bound cell-free spots only, not decide cells. Pieces, duplicates, merges
  and event-bearing noise must be removed by the tests against.
- **Misfit test.** An exact null (zero misfit) removes half the real cells. Direction: a composite null scaled to
  the event (a 10 % tolerance still removes 17 %), better a relative statistic: the cell's misfit share against the
  distribution of matched cells' shares at the same z, or a footprint refit on the event blocks compared with the
  published footprint (misfit that a refit removes is the footprint lagging, not a non-cell).
- **Background test.** Calibrated on v3 (removes matched cells at about β) but without power (4/14 firing noise
  cells; AUC 0.47-0.49), and on the halo sim it does not separate at all. Direction: the shared background model
  cala picks for its trace solve as the column, not a fixed Gaussian; re-screen once that model is chosen.
- **Pair test.** Exact proportionality fails both ways: same-unit pairs look like two at event SNR, and with 48
  two-unit pairs per same-unit pair even a small wrong-merge rate makes most merges wrong. A ratio tolerance makes
  it worse (in the one form tried). Direction: not a time-domain proportionality test on partial coordinates. Candidates: the evidence that
  a merged footprint explains both cells' event frames as well as the two (a footprint-space likelihood ratio on
  the pair's event blocks), with a prior that two overlapping detections are two cells; keep today's merge rules,
  the design's own fallback.

For the plan built on these statistics: the cell accumulator does not go as designed; its confirmation half is
usable only with a tail-calibrated null, and its removal half needs a new misfit statistic. The pair test does not
go; merges stay as they are until a different pair statistic passes a re-run of this screen.

## Next

- Redesign the three statistics above and re-run this screen (from the tag above; `--evidence-dump` runs are reproducible from the
  run folder's `jobs.txt`) before any engine change.
- Calibrate on real recordings, not sims: blocks of the measured T_B (5 s to beyond 10 s) or a block bootstrap, and a tail
  calibration measured on each recording's placebos; WL25-like dense fields need time-shifted columns.
- A calibrated halo sim with cell-free regions before the background test is screened again.

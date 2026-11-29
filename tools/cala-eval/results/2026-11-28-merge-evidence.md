# Merge evidence: pooled, information-gated merge tests (28 Nov 2026)

Branch `feat/cala-merge-evidence`, stacked on `feat/cala-split-soma-merge` (#596). Evidence:
`~/Projects/cala-data/runs/merge-evidence/` (scripts/, runs/).

## Question

`2026-11-28-split-soma-merge.md` found that letting the Final settle merge (`settle.final.scope = refine_merge`)
loses 3.4 % of matched cells: in the s5 merge log the settle's accepted merges were 18 same-unit vs 42 two-unit.
Each repeated held-out test is a fresh chance to accept, and the `one` shortcut accepts whatever the held-out
loss. Can a merge decision that accumulates evidence per pair fix that?

## Screen on the s5 merge logs (before any code)

Offline replay of the 1,986 logged merge tests (v3 static_s5 + motion_s5, refine_merge, #596's diagnostics
build), pair by pair, censored at the first accept. Scripts: `scripts/{screen,seq,info,gate}.py`.

- **z does not separate duplicates from real pairs.** Same-unit pairs are rejected at a median z of -47, and
  their accepts span z -377 to +169. Any single test with z > -2 occurs for 49 % of same-unit pairs and 13 % of
  two-unit pairs (26 vs 127 pairs). Pooling z (Stouffer, clipped or not, with or without a z-bounded `one`)
  removes same-unit merges as fast as two-unit ones: at best 3 same vs 10 two in the settle. A z-bounded `one`
  shortcut alone keeps 12 vs 32-35: the shortcut is the more precise accept path (18 vs 19), not the less.
- **Wrong merges are mostly silent tests.** The weaker cell's held-out signal information
  (I = Σ c²/σ_c² over the test frames, a squared SNR) has median 107 on accepted two-unit tests vs 1,052 on
  accepted same-unit tests; accepts with |z| < 3 have median I 30 (two-unit) and 56 (same). A test on frames
  where one cell is silent cannot tell one cell from two, and today it counts as a pass.
- **Information-gated pooling.** Counting only tests with I >= 200 and deciding on the pair's summed loss, null
  mean and null variance over those tests (plus `one` when the summed loss is at most half the summed
  information): first accepts Discover 17 same / 13 two, settle 10 / 12 (today 27 / 40 and 18 / 42).
  The gate is read off these two sims, which are also in the eval below; it was not tuned after.

## The rule (`discover.merge.evidence_min_info`, qc_eval `--merge-evidence`)

Off (`null`) by default. With a gate `g`:

- A merge test whose weaker cell carries I < g on the held-out frames carries no evidence: it neither counts
  nor merges (the pair gets the usual reject cooldown).
- An informative test adds its best single-cell arm's χ² loss, the noise-column null mean and variance, and I to
  the pair's sums. The pair merges when Σloss < Σmu + merge_z √Σvar, or, with `one` (overlap >= 0.5 and
  held-out traces r >= merge_corr), when Σloss <= 0.5 ΣI. The shape gate applies after, unchanged.
- State: one entry per tested pair, keyed by the cell-id pair; dropped when either cell merges and after
  16 reject cooldowns (frames) without an informative test. Visit jobs carry the entries of their cells and
  return them as ops, like the merge cooldowns.

## Decision rule (written before any arm was scored)

Arms, the shipped-app qc_eval arm (the flags of `2026-11-28-split-soma-merge.md`, with rigid `--motion` as in
#595: the eval binaries are built from this branch merged with main 0393c191):

1. base: evidence off, `settle.final.scope = refine`;
2. evidence: `--merge-evidence 200`, scope `refine` (Discover merges only);
3. evidence + settle merges: `--merge-evidence 200`, scope `refine_merge` (forked from arm 2 after Discover).

Sims: v3 static s5-s9 and v3 motion s5-s9 (pairs s5-s8 if time allows). Paired d = arm - base per sim, mean and
95 % t-CI (`split_soma_summary.py`). An arm becomes the default only if:

1. matched cells (Hungarian, r >= 0.7): mean relative change >= -0.5 % and CI lower bound >= -1 %, pooled; and
   CI lower bound >= -1 % on the motion sims alone;
2. duplicates of a matched unit fall: mean d < 0;
3. false cells do not rise: mean d <= 0;
4. blends (r >= 0.5 to 2+ units, not a resolved close pair) do not rise: CI lower bound <= 0;
5. Final settle wall time and Discover wall time reported (no gate; above +25 % is called out).

Expected failure mode: the gate blocks most merges, so recall is safe but duplicates do not fall (arm 2 may even
keep more duplicates than base, since the screen shows fewer same-unit merges in Discover too).

## Results

(pending)

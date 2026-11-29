# Merge evidence: pooled, information-gated merge tests (28 Nov 2026)

Branch `feat/cala-merge-evidence` (#606, stacked on #596). Not merged: the rule failed and the experiment is parked; the code (`discover.merge.evidence_min_info`, qc_eval `--merge-evidence`) exists only on that branch. Evidence:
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

Eval binaries: `qc_eval-base` (evidence code absent) and `qc_eval-ev` from the eval worktree (#596 merged with
main 0393c191, this branch cherry-picked). With the switch off, `qc_eval-ev` gives result files identical to
`qc_eval-base` on v3_static_s5 and v3_motion_s5 (adds, cells, final, footprints, removals, dumps, traces_gt,
global; motion and flat-field files on motion_s5). Arms 2 and 3 are one run forked after Discover
(`--branch-after discover`), so their Discover is shared. Tables: `scripts/me_table.py` (counts from
`split_soma_summary.py`'s cache), output `table.md` and `summary.md` in the evidence directory.

Columns:

- recall: matched cells (Hungarian, r >= 0.7) / detectable GT units, end of Final settle.
- P8, R8: qc_eval's own GT match on the final library (`final.tsv` `matched`; R8's denominator is the GT count
  of the run's `global.tsv`). Not `global.tsv`'s P8/R8, whose last checkpoint precedes the Final settle (arms 2
  and 3 are identical there).
- false: cells not matched. dup: unmatched cells whose best unit (r >= 0.5) is matched by another cell. blend:
  r >= 0.5 to 2+ units and not a resolved close pair.
- Discover merges: the run's cumulative merges at the end of Discover. Settle merges: arm 3 minus arm 2.
- Settle gone / unit lost: cells of arm 2's final library absent from arm 3's (settle merges plus settle
  deletes), and those whose matched unit is matched by no cell of arm 3's library. These runs carry no merge
  log, so this is a final-library proxy for "wrong merge", not the merge-log labels of the split-soma note; it
  sees only the gone cell's unit, not a survivor turned blend.
- Discover s: pass-1 wall seconds minus Final settle seconds. Wall times share the machine with other agents'
  runs, and the motion base and arm 2 runs ran concurrently; settle work (model units) is the machine-free cost.

Pooled, n = 10, mean per sim and paired d = arm - base [95 % t-CI]:

| metric            |  base | evidence | ev + settle merges | evidence - base      | ev + settle - base   |
| ----------------- | ----: | -------: | -----------------: | -------------------- | -------------------- |
| recall (%)        | 88.69 |    89.63 |              88.41 | +0.95 [+0.55, +1.34] | -0.28 [-0.79, +0.24] |
| matched, rel. (%) |       |          |                    | +1.07 [+0.62, +1.51] | -0.32 [-0.89, +0.26] |
| P8 (%)            | 96.52 |    95.70 |              97.18 | -0.82 [-1.56, -0.08] | +0.67 [+0.00, +1.33] |
| R8 (%)            | 92.85 |    93.75 |              92.47 | +0.90 [+0.53, +1.27] | -0.38 [-0.92, +0.15] |
| cells             | 753.2 |    767.3 |              744.6 | +14.1 [+6.9, +21.3]  | -8.6 [-17.7, +0.5]   |
| false             |  28.7 |     35.1 |               22.4 | +6.4 [+0.8, +12.0]   | -6.3 [-11.8, -0.8]   |
| dup               |  22.2 |     28.1 |               15.7 | +5.9 [+0.2, +11.6]   | -6.5 [-12.1, -0.9]   |
| blend             |  49.5 |     42.9 |               48.3 | -6.6 [-10.7, -2.5]   | -1.2 [-3.8, +1.4]    |
| Discover merges   |  39.0 |     22.7 |               22.7 | -16.3 [-20.3, -12.3] | -16.3 [-20.3, -12.3] |
| settle merges     |     0 |        0 |               20.7 |                      | +20.7 [+11.4, +30.0] |
| settle gone       |     0 |        0 |               22.7 |                      |                      |
| settle unit lost  |     0 |        0 |                7.1 |                      | +7.1 [+5.4, +8.8]    |
| Discover s        | 372.4 |    373.1 |              373.1 | +0.7 [-15.2, +16.6]  | +0.7 [-15.2, +16.6]  |
| Final settle s    | 122.9 |    137.1 |              124.5 | +14.2 [+2.1, +26.3]  | +1.6 [-3.6, +6.8]    |
| settle work (e11) | 2.529 |    2.544 |              2.517 | +0.6 %               | -0.5 %               |

Static (n = 5):

| metric            |  base | evidence | ev + settle merges | evidence - base      | ev + settle - base   |
| ----------------- | ----: | -------: | -----------------: | -------------------- | -------------------- |
| recall (%)        | 89.60 |    90.71 |              89.67 | +1.12 [+0.57, +1.66] | +0.07 [-0.55, +0.70] |
| matched, rel. (%) |       |          |                    | +1.24 [+0.65, +1.84] | +0.08 [-0.63, +0.78] |
| P8 (%)            | 99.39 |    99.08 |              99.45 | -0.31 [-0.67, +0.05] | +0.05 [-0.31, +0.42] |
| R8 (%)            | 93.53 |    94.72 |              93.58 | +1.19 [+0.62, +1.75] | +0.04 [-0.63, +0.72] |
| cells             | 727.8 |    739.4 |              727.8 | +11.6 [+4.7, +18.5]  | +0.0 [-6.4, +6.4]    |
| false             |   6.2 |      8.8 |                5.6 | +2.6 [-0.1, +5.3]    | -0.6 [-3.7, +2.5]    |
| dup               |   1.8 |      3.6 |                1.2 | +1.8 [-0.0, +3.6]    | -0.6 [-2.5, +1.3]    |
| blend             |  49.0 |     39.0 |               45.4 | -10.0 [-14.1, -5.9]  | -3.6 [-5.5, -1.7]    |
| Discover merges   |  28.4 |     11.0 |               11.0 | -17.4 [-21.6, -13.2] | -17.4 [-21.6, -13.2] |
| settle merges     |     0 |        0 |                9.2 |                      | +9.2 [+6.2, +12.2]   |
| settle gone       |     0 |        0 |               11.6 |                      |                      |
| settle unit lost  |     0 |        0 |                7.0 |                      | +7.0 [+5.0, +9.0]    |
| Discover s        | 310.8 |    306.7 |              306.7 | -4.1 [-38.3, +30.2]  | -4.1 [-38.3, +30.2]  |
| Final settle s    | 110.4 |    122.7 |              115.2 | +12.3 [-5.4, +29.9]  | +4.8 [-0.9, +10.5]   |

Motion (n = 5):

| metric            |  base | evidence | ev + settle merges | evidence - base      | ev + settle - base   |
| ----------------- | ----: | -------: | -----------------: | -------------------- | -------------------- |
| recall (%)        | 87.78 |    88.55 |              87.15 | +0.78 [-0.03, +1.58] | -0.62 [-1.58, +0.33] |
| matched, rel. (%) |       |          |                    | +0.89 [-0.03, +1.82] | -0.71 [-1.80, +0.38] |
| P8 (%)            | 93.64 |    92.31 |              94.92 | -1.33 [-2.94, +0.29] | +1.28 [+0.09, +2.46] |
| R8 (%)            | 92.17 |    92.78 |              91.36 | +0.61 [+0.07, +1.16] | -0.81 [-1.69, +0.07] |
| cells             | 778.6 |    795.2 |              761.4 | +16.6 [-0.2, +33.4]  | -17.2 [-32.5, -1.9]  |
| false             |  51.2 |     61.4 |               39.2 | +10.2 [-1.9, +22.3]  | -12.0 [-20.5, -3.5]  |
| dup               |  42.6 |     52.6 |               30.2 | +10.0 [-2.4, +22.4]  | -12.4 [-21.1, -3.7]  |
| blend             |  50.0 |     46.8 |               51.2 | -3.2 [-10.6, +4.2]   | +1.2 [-3.2, +5.6]    |
| Discover merges   |  49.6 |     34.4 |               34.4 | -15.2 [-24.5, -5.9]  | -15.2 [-24.5, -5.9]  |
| settle merges     |     0 |        0 |               32.2 |                      | +32.2 [+24.0, +40.4] |
| settle gone       |     0 |        0 |               33.8 |                      |                      |
| settle unit lost  |     0 |        0 |                7.2 |                      | +7.2 [+3.1, +11.3]   |
| Discover s        | 434.0 |    439.4 |              439.4 | +5.4 [-16.0, +26.8]  | +5.4 [-16.0, +26.8]  |
| Final settle s    | 135.4 |    151.6 |              133.8 | +16.2 [-9.5, +41.9]  | -1.6 [-12.1, +8.9]   |

Context, not part of the rule: arm 3 minus arm 2 (the settle merges alone) costs 10.0 matched cells per sim
(static 8.4, motion 11.6), more than the 7.1 units the proxy sees lost; the rest are survivors that no longer
match their unit. The settle's 9.2 merges per static sim lose 7.0 units: on static sims most settle merges are
two-unit merges.

## Verdict (against the rule above)

| clause                                         | evidence (arm 2)                | evidence + settle merges (arm 3) |
| ---------------------------------------------- | ------------------------------- | -------------------------------- |
| 1. matched, pooled: mean >= -0.5 %, lo >= -1 % | pass (+1.07 %, lo +0.62 %)      | pass (-0.32 %, lo -0.89 %)       |
| 1. matched, motion: lo >= -1 %                 | pass (lo -0.03 %)               | **fail** (lo -1.80 %)            |
| 2. dup mean d < 0                              | **fail** (+5.9)                 | pass (-6.5)                      |
| 3. false mean d <= 0                           | **fail** (+6.4)                 | pass (-6.3)                      |
| 4. blend CI lower bound <= 0                   | pass (-10.7)                    | pass (-3.8)                      |
| 5. times (report; > +25 % called out)          | settle +11.6 %, Discover +0.2 % | settle +1.3 %, Discover +0.2 %   |

Neither arm passes. Arm 2 fails as the expected failure mode said: the gate blocks Discover merges
(39.0 -> 22.7), so duplicates and false cells rise. Arm 3 fails clause 1 on the motion sims only.
`discover.merge.evidence_min_info` stays `null` (off) and `settle.final.scope` stays `refine`.

## Opinion (not part of the verdict)

- Arm 3 is close: duplicates and false cells fall, recall moves -0.3 % pooled, and only the motion CI misses the
  bound. But the settle merges themselves still cost about 10 matched cells per sim against arm 2, and on static
  sims most settle merges lose a unit. The information gate alone does not make the Final settle's merges safe;
  the settle needs a test that separates same-unit from two-unit pairs, and the screen found no logged statistic
  that does.
- Arm 2 has an unexpected upside: matched +1.07 % (CI above 0) and blends -6.6, at the cost of +5.9 duplicates.
  Fewer Discover merges keep more real close pairs apart. That trade may be worth a rule of its own, with a
  duplicate clean-up that is not a merge test.
- The +14 s Final settle wall time of arm 2 is not a cost of the rule: settle work rises 0.6 %, and the wall
  times shared the machine with other runs.

## How the switch is decided and removed

`discover.merge.evidence_min_info` stays off. It is adopted only if a later arm (a different gate, or this gate
with a settle-specific merge test) passes the rule above; otherwise the field, the qc_eval flag
`--merge-evidence` and the per-pair evidence state are removed in their own PR together with
`settle.final.scope` (see `2026-11-28-split-soma-merge.md`).

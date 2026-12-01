# M0: a persistent per-tile SVD basis, grown by leftover components (30 Nov 2026)

Question (SVD track, gate M0 of `svd/DESIGN.md`, approved design of 29 Nov 2026): if each tile keeps one spatial
basis `U` for the run, and each 600-frame window only adds the leftover's components that carry real signal (the
shipped lag-1 cut), with an occasional compaction when the rank passes a cap, does the rank stay small, is a
window kept as well as by its own factors, are the footprints held, and does it cost less disk than today?

**Verdict: NO-GO, for the approved rule and for the hybrid variant, at every cap (32, 64, 96).** The rank grows
linearly with no sign of saturating (2.6–5.1 directions per tile per window at the median), so a cap only turns
growth into compactions that drop signal, and the disk is larger than today's. The basis does hold the footprints
far better than one window's span, which is the case for the idea; what fails is append-only growth.

## Method

- Data: `v3_static_s5`, `v3_motion_s5` (9,600 frames), Samara `14_57_02` (17,875 frames), the workshop
  recording (23,711 frames); 600 px, `qc_eval` (main `47649114` plus `--frames-out`), slow seed 1, plain 64 px
  tiles, full 600-frame windows only. Debug only on `static_s5` and Samara `10_43_21` (already seen in DESIGN §1.3).
- Code: `qc_eval --frames-out` writes the frames the compressor gets (quantized, `CALAWIN1`);
  `crates/cala/examples/basis_probe.rs` emulates the basis on them; `tools/cala-eval/svd_m0.py` scores it.
  The reference is today's `compress_tile`, bit-identical to the `--factors-out` dumps (ranks checked).
- Persistent update per tile and window: `C = Uᵀ Y`; the leftover `Y − U C` through `compress_tile`; its
  components passing the lag-1 cut join `U`. Compaction (rank > cap): eigenvectors of the summed coefficient Gram
  rotate `U` and the stored coefficients; drop directions failing the cut in every stored window, then the weakest
  down to 0.75 × cap.
- **Hybrid** (secondary, added after debug): a passing component joins `U` only above 2× the white-noise edge
  `σ²(√P+√T)²`; passing components below it stay the window's own (stored `P + T` each, as today).
- Measured on frames, not on factor dumps: a dump's leftover consists of components that already passed the cut,
  so the cut has no power there.
- Fidelity: leftover share of the frame energy outside the representation (energy-weighted over tile-windows), and
  of the lag-1 energy `Σ⟨y_t, y_{t−1}⟩`, which white noise does not bias. The reference basis is fit on the same
  frames, so its lag-1 capture is biased in its favour (it reads −0.017 on the static sim).
- Footprints: DESIGN §1.3's method (cells with ≥ 80 % of their energy in one tile; run footprints, unfiltered; on
  sims also planted footprints with the constant removed).

## Rule (frozen before any scored output was read; `svd/m0/RULE.md`)

A cap K passes on a recording when: **R1** p90 late growth ≤ 0.25 K / 10 (≤ one compaction per 10 windows);
**R2** p90 lag-1 energy dropped per compaction ≤ 0.01; **R3** frame-energy leftover ≤ reference + 0.002 and p99
per tile-window ≤ 0.01 (after every compaction); **R4** lag-1 leftover ≤ reference + 0.03; **R5** footprint share
median and p10 ≥ 0.9 × the pooled-16 basis; **R6** disk ≤ today's (same tiling). GO = smallest K passing on all
four. Basis starts at window 0 on sims and window 5 (after the first flat-field map) on real recordings.

## Results

Growth = directions added per tile per window over the last half of the run; R at 1 h = 180 windows (30 fps),
linear in the late growth (p90). Disk: float32, plain tiles, MB per 1,000 frames (offset grids double both sides).

| recording       | arm      | R end p50 / p90 (uncapped) | growth p50 / p90 | R at 1 h p90 | R1 limit at K = 96 |
| --------------- | -------- | -------------------------- | ---------------- | ------------ | ------------------ |
| v3_static       | approved | 66 / 85                    | 3.4 / 4.3        | 783          | 2.4                |
| v3_motion       | approved | 107 / 141                  | 5.1 / 6.9        | 1,257        | 2.4                |
| Samara 14_57_02 | approved | 68 / 104                   | 2.6 / 3.7        | 674          | 2.4                |
| workshop        | approved | 122 / 213                  | 3.2 / 4.9        | 929          | 2.4                |
| v3_static       | hybrid   | 25 / 35                    | 1.1 / 1.4        | 267          | 2.4                |
| v3_motion       | hybrid   | 38 / 55                    | 1.5 / 2.3        | 426          | 2.4                |
| Samara 14_57_02 | hybrid   | 24 / 42                    | 0.9 / 1.5        | 278          | 2.4                |
| workshop        | hybrid   | 52 / 109                   | 1.3 / 2.6        | 485          | 2.4                |

Dense tiles (top quartile of cells) end at p90 R 92 / 168 / 134 / 230 (approved, uncapped), sparse ones at 66 /
107 / 79 / 159. The power-law fit gives about two thirds of the linear figure; it saturates nowhere.

Cap 64 (the middle cap; 32 is worse on every line, 96 in between):

| recording | arm      | compactions per tile p50 / p90 | lag-1 dropped per compaction p50 / p90 | leftover ref → persistent (p99 diff) | lag-1 leftover ref → persistent | footprints median (p10): pooled-16 → persistent | disk today → persistent | time ratio |
| --------- | -------- | ------------------------------ | -------------------------------------- | ------------------------------------ | ------------------------------- | ----------------------------------------------- | ----------------------- | ---------- |
| v3_static | approved | 1 / 2                          | 0.011 / 0.022                          | 0.843 → 0.843 (0.009)                | −0.018 → 0.018                  | 0.929 (0.429) → 0.940 (0.649)                   | 25.0 → 31.3             | 1.19       |
| v3_motion | approved | 3 / 4                          | 0.011 / 0.018                          | 0.737 → 0.747 (0.024)                | −0.017 → 0.030                  | 0.758 (0.362) → 0.867 (0.617)                   | 39.6 → 41.0             | 1.14       |
| Samara    | approved | 1 / 3                          | 0.046 / 0.090                          | 0.958 → 0.954 (0.011)                | 0.094 → 0.171                   | 0.685 (0.126) → 0.800 (0.329)                   | 18.0 → 27.1             | 1.22       |
| workshop  | approved | 4 / 9                          | 0.023 / 0.082                          | 0.804 → 0.809 (0.036)                | 0.006 → 0.060                   | 0.696 (0.192) → 0.923 (0.695)                   | 24.8 → 33.6             | 1.20       |
| v3_static | hybrid   | 0 / 0                          | –                                      | 0.843 → 0.843 (0.006)                | −0.018 → 0.007                  | 0.929 → 0.912 (0.477)                           | 25.0 → 25.1             | 1.13       |
| v3_motion | hybrid   | 0 / 0                          | 0.007 / 0.009                          | 0.737 → 0.738 (0.010)                | −0.017 → 0.005                  | 0.758 → 0.829 (0.540)                           | 39.6 → 37.9             | 1.47       |
| Samara    | hybrid   | 0 / 0                          | 0.106 (1 event)                        | 0.958 → 0.955 (0.004)                | 0.094 → 0.115                   | 0.685 → 0.735 (0.214)                           | 18.0 → 21.3             | 1.21       |
| workshop  | hybrid   | 0 / 3                          | 0.015 / 0.076                          | 0.804 → 0.803 (0.018)                | 0.006 → 0.034                   | 0.696 → 0.911 (0.662)                           | 24.8 → 30.2             | 1.28       |

Planted footprints on the sims (approved, cap 64): v3_static 0.796 → 0.810, v3_motion 0.037 → 0.099 (low in
absolute terms there: planted footprints are in sim coordinates, frames are registered). One window's span holds
0.42 / 0.42 / 0.05 / 0.13 of the median run footprint (static, motion, Samara, workshop), every window's span
together 0.96 / 0.91 / 0.85 / 0.96.

Gates:

| gate                | approved (any cap)                                           | hybrid (best cap, 96)                                 |
| ------------------- | ------------------------------------------------------------ | ----------------------------------------------------- |
| R1 growth           | fails on all four (p90 3.7–6.9 against ≤ 2.4)                | passes on 3, fails on the workshop (2.59)             |
| R2 compaction loss  | fails (p90 0.018–0.09 per compaction at K = 64)              | fails where it compacts (workshop p90 0.076)          |
| R3 fidelity, energy | fails at K = 64 on motion, Samara, workshop; passes uncapped | passes (p99 ≤ 0.01) except workshop at K = 64 (0.018) |
| R4 fidelity, lag-1  | fails on Samara and workshop at K = 64                       | passes                                                |
| R5 footprints       | passes on all four                                           | passes on all four                                    |
| R6 disk             | fails on all four                                            | fails on Samara and the workshop                      |

## Reading

- **Append-only growth does not converge.** Each window adds directions even on a static sim with fixed
  footprints: a strong cell leaves, in every window, a part orthogonal to its earlier noisy estimate that is above
  the noise and has the cell's time course, so it passes the cut. The basis collects many noisy copies of the same
  footprints. Under compaction every direction is "alive" (passes the cut somewhere), so compaction can only make
  room by dropping signal-bearing directions, 1–10 % of the stored lag-1 energy each time.
- **The hybrid fixes fidelity, not growth.** Raising the bar for joining `U` and keeping the rest per window keeps
  every window as well as today (R3, R4 pass), but `U` still grows by 1–2.6 directions per window, and on the real
  recordings the local components plus coefficients cost more disk than today's factors.
- **The pooled basis is the right home for footprints.** At 54 directions the basis holds 0.80–0.94 of the median
  run footprint, against 0.05–0.42 for one window and 0.70–0.93 for the pooled top 16, and its weakest tenth is
  2–3 times better than pooled-16's. That supports a persistent basis built differently.
- Cost per window: the update (projection, leftover SVD, orthogonalisation) takes 1.1–1.5 times today's window
  SVD, single thread: the leftover sketch costs about as much as the full one.

## Recommendation: re-fit, not append

The data imply a basis that is periodically re-fit from what it represents, not grown by appending:

- Per tile keep `U` (R directions) and, per window, its coefficients plus its local components (the hybrid's
  storage, which already keeps every window as well as today).
- Every span (e.g. 10 windows, or when the local components of a tile pass a share of its energy), re-fit `U` by
  an SVD of `[U·Gᵁ, local components of the span]` weighted by their energies (or of the span's stored
  representation), keep the directions above a noise floor accumulated over the span, rotate the span's
  coefficients and re-express its local components in the new `U` (dropping those it now holds). Noisy copies of
  one footprint then merge into one direction, because their energies add while the noise does not.
- Cap R as a bound only, reported when reached.

Open questions before it is built:

1. Does a span re-fit saturate? R at the end of a span against the number of cells touching the tile, on the
   same four recordings, out to a 1 h recording (`sims-long` or a real one).
2. Which noise floor for keeping a direction after a re-fit: accumulated lag-1 energy against its null over the
   span, the white-noise edge scaled by the span length, or a repeat test across halves of the span.
3. Whether old coefficients are rewritten at each re-fit (an r × r rotation per window, I/O over the span) or a
   chain of rotations is kept; and how far back a re-fit reaches (only the last span, or all windows).
4. Motion: the motion sim grows fastest (5 per window) and holds the planted footprints worst; registration
   residue may need its own handling before any basis is stable.
5. Disk: with today's rank of 4–8 per window, coefficients for R ≥ 30 directions cost more than the window
   factors they replace; a persistent basis saves disk only if R stays near the per-window rank or coefficients
   go to 16 bits (decision 10).

Until then, the uses of SVD that need no persistent basis (stream look-back on windowed factors, a disk budget,
settle traces by projection) are unaffected by this result.

## Reproduce

```bash
# qc_eval from this branch; per recording (real ones add --motion)
qc_eval sim $SIMV3_V3_STATIC_S5 OUT --batch 8 --slow-seed 1 --factors-out OUT/factors --frames-out OUT/frames.i16
basis_probe OUT/frames.i16 PROBE --configs 0:0,0:32,0:64,0:96,0:0:2,0:64:2,0:96:2 --threads 4   # real: 0:0,5:0,5:32,...
python tools/cala-eval/svd_m0.py PROBE OUT [--zarr <sim>/daq/ground_truth/ground_truth.zarr]
```

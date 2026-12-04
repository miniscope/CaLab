# QC noise σ from the noise map: route-independent, but it ranks cells worse (4 Dec 2026)

Question: can the QC's trace noise σ come from the per-pixel noise map (measured on real frames) propagated
through each cell's footprint, so that the QC means the same whether Extract ran on the file or on Discover's
factors? The factor route rebuilds frames from a few temporal components per 600-frame window, so a trace's own
frame-to-frame noise is mostly gone and today's σ (MAD of the trace's differences, `qc/stats.rs`) reads low.

## Verdict: no candidate meets both goals; nothing in the engine or app changes

- **σ from the map is route-independent.** The spread of the per-cell log ratio of factor to replay peak SNR
  (IQR) is 0.23–0.50 today. With the map σ it is 0.02–0.05 on the sims and 0.15–0.21 on Samara's sessions 1–3.
  With the noise-standardised numerator below it is 0.01–0.03 and 0.05–0.06. Samara's dim session 4 stays at 0.24.
- **It ranks cells against truth worse than today's replay QC on every sim arm.** AUC (matched vs unmatched),
  paired over 5 seeds, for `map`: ctl −0.23 ± 0.04, gt110 motion −0.10 ± 0.05, gt110 static −0.04 ± 0.03. For
  `std_map`: −0.20 / −0.09 / −0.04. The best candidate, `std_disc`, also carries a ratio measured on Discover's
  traces; it loses −0.05 / −0.04 / −0.01.
- **On real data with a reference the AUC ties and the correlation drops a little.** Workshop CA1 against Minian:
  AUC 0.81 against 0.80, and 0.70–0.75 against 0.69–0.74 per 2.5-min span. ρ with the Minian trace r is 0.69
  against 0.72.
- **Thresholds: unchanged** (`min_snr` 5). Factor-route QC still passes nearly every cell; the choice below is the
  PI's.

## 1. What ran

- **Code.** `qc_eval` from main `ecfc1166` (no change under `crates/cala` or `crates/numerics` between it and
  main `ad4b8a7a`). It ran the shipped app arm of `factors_default.sh` with the Final settle on the
  file, `--dump` (Extract on the file, "replay") and `--factors-out` + `--extract-factors` (Extract on factors
  of the _same_ final library). Slow seed 1. Runner: `qc_noise_map.sh` (new).
- **Arms.**
  - gt110 `motion_s5`–`s9` (`--motion`) and `static_s5`–`s9`: the 13 Nov calibration sims, 9,600 frames.
  - The workshop CA1 recording: first 18,000 frames, 20 fps, `--motion`, Minian reference.
  - Reused, not rerun: the `R-s1` runs of `2026-12-04-joint-factors-verdict.md`. These are `ctl` stitched sims, seeds 5–9 (one library, both
    Extract routes), and Samara's Joint of 4 (65,632 frames, 4 sessions, slow seeds 1 and 2).
  - Only `ctl` is used of the stitched sims: `qc_eval`'s Extract on the file skips the session fixes, so the
    replay traces of `rot1` and `shift15gain1.25` are not valid (that note, section 3.4).
- **Per cell and span.** `qc_noise_map.py` (new) computes the statistics of `QcConfig::trace_stats` on both routes
  (Python replica; see the cross-check below). `qc_noise_candidates.py` (new) scores the candidates and
  `qc_noise_agg.py` gives seed means and paired CIs. Spans are the whole run, and each session on Samara (the
  app's Extract QC runs per session).
- **Truth-derived trace noise (sims).** The MAD-of-differences σ of the signed replay trace minus its
  least-squares fit on the GT traces of its matched unit and every GT unit within 20 px. Matched cells only.
- **Cross-check.** The committed `qc_snr_defs.py` on gt110 `motion_s5` reproduces this note's numbers.
  - `b_full` (today's statistic) AUC .864 against .865 here, `c_model` (the map σ) .713 against .713, and its
    Python-vs-Rust identity check passes (max rel 9.6e-7).
  - The 13 Nov note had `c_model` at .942 on the same sim. The difference is the arm: that note ran the engine's
    own configuration, this one the shipped app arm (look-back, Background settle, Final settle, merge guard).

## 2. Today's QC on the two routes (the "before")

Peak SNR median and cells failing at 5, replay / factors, the app's Extract QC rule (σ = zero-skip MAD of the
clipped trace, whole span):

| run                          | peak SNR median, replay / factors | failing, replay / factors |
| ---------------------------- | --------------------------------: | ------------------------: |
| Samara s1, sessions 1–3      |                     15–18 / 47–53 |               10–17 / 1–2 |
| Samara s1, session 4         |                          7.1 / 21 |                    78 / 4 |
| workshop, whole              |                           33 / 75 |                     0 / 0 |
| ctl, gt110 motion and static |        32–46 / 56–65 (seed means) |                   0–1 / 0 |

This reproduces the factor-route QC numbers of the verdict note (median 44–53 against 14–17; 0–2 fails against
11–87).

## 3. How good is σ from the map?

The map σ is `Library::trace_noise`, ‖hσ‖ / mdiag (`trace/library.rs`): the projection's noise with the
background eliminated, for an isolated cell, from Discover's last noise map. `cells_pass2.tsv` writes it as
`model_sigma`.

Median σ / truth-derived σ, matched cells, whole run (ranges over seeds):

| arm              | MAD, replay (today) | MAD, factors (today) | signed MAD, replay |       map | map · √vif |
| ---------------- | ------------------: | -------------------: | -----------------: | --------: | ---------: |
| ctl (5 seeds)    |           0.82–0.84 |            0.44–0.48 |               1.02 | 0.81–0.83 |  0.83–0.84 |
| gt110 motion (5) |           0.93–0.96 |            0.65–0.71 |          1.03–1.04 | 0.83–0.84 |  0.89–0.90 |
| gt110 static (5) |           0.92–0.95 |            0.61–0.66 |               1.04 |      1.05 |  1.12–1.14 |

- **Spread.** On static the map is right to ±6 % (p10–p90 0.97–1.11). With motion it reads 0.83–0.84 of the
  truth with a wider per-cell spread (p10–p90 0.72–0.89). The mechanism was not tested.
- **Real data.** No truth. The signed replay trace's σ is 1.28× the map σ on the workshop recording and
  1.31–1.33× on Samara, in every one of its four sessions. So on Samara the final library's map (Discover's last,
  session 4's level) predicts every session's noise equally well. A Joint run with a real noise step between
  sessions was not tested: `qc_eval`'s dump pass applies no noise rescale.
- Figure: `plots/sigma_vs_truth.png`.

So σ from the map is the right size on static data, about 20 % low with motion, and it does not depend on the
route. The trace's own MAD is close to the truth on replay and 30–55 % low on factors.

## 4. Candidates

`tm` = mean of the top 1 % minus the median of the route's clipped trace (today's numerator). σ_map as above.
k = Discover's σ / model σ of the cell (`cells.tsv`, the last QC checkpoint in the span; a route-independent
measure of how much noisier the cell's real-frame trace is than the map predicts).

| name             | peak SNR                                                |
| ---------------- | ------------------------------------------------------- |
| `today`          | tm / σ_MAD(route)                                       |
| `map`            | tm / σ_map (option A as specified)                      |
| `mapvif`         | tm / (σ_map √vif)                                       |
| `disc`           | tm / (k σ_map)                                          |
| `std_map`        | (tm + 2.665 (σ_map − σ_MAD(route))) / σ_map             |
| `std_disc`       | as `std_map` with σ_ref = k σ_map                       |
| `std_map_signed` | as `std_map` with the signed trace's σ in the bias term |

The `std_` variants also change the numerator, which goes beyond option A. Pure Gaussian noise has
top-1 %-minus-median ≈ 2.665σ. Replay traces carry that bias in `tm` and factor traces mostly do not, so with a
route-independent σ alone a weak cell still reads higher on replay. `std_` removes the route's own noise bias and
adds back that of the map noise.

### 4.1 Ranking against the reference (whole run)

AUC (replay / factors), seed means:

| candidate  | ctl (5)     | gt110 motion (5) | gt110 static (5) | workshop, Minian |
| ---------- | ----------- | ---------------- | ---------------- | ---------------- |
| `today`    | .893 / .949 | .870 / .863      | .946 / .869      | .799 / .802      |
| `map`      | .661 / .677 | .768 / .775      | .904 / .899      | .809 / .807      |
| `mapvif`   | .797 / .801 | .817 / .820      | .926 / .920      | .803 / .802      |
| `disc`     | .837 / .839 | .820 / .831      | .937 / .932      | .794 / .794      |
| `std_map`  | .696 / .713 | .779 / .784      | .910 / .899      | .808 / .808      |
| `std_disc` | .847 / .855 | .827 / .834      | .938 / .930      | .796 / .796      |

Paired difference from `today` replay, mean ± 95 % CI over 5 seeds:

| candidate  | ctl AUC        | motion AUC     | static AUC     | ctl ρ(GT r)    | ctl ρ(GT SNR)  |
| ---------- | -------------- | -------------- | -------------- | -------------- | -------------- |
| `map`      | −0.233 ± 0.035 | −0.102 ± 0.050 | −0.042 ± 0.026 | −0.095 ± 0.015 | +0.047 ± 0.010 |
| `std_map`  | −0.197 ± 0.031 | −0.091 ± 0.045 | −0.036 ± 0.022 | −0.087 ± 0.014 | +0.047 ± 0.010 |
| `std_disc` | −0.046 ± 0.019 | −0.043 ± 0.023 | −0.008 ± 0.015 | −0.025 ± 0.009 | +0.005 ± 0.006 |

- Every map-based candidate ranks the matched cells of the sims below today's replay QC. The losses are
  largest with motion and on `ctl`, and smallest on static.
- **Correlations.** `map` and `std_map` correlate _better_ with the true unit's SNR among matched cells (ρ +0.02
  to +0.05); `disc` and `std_disc` correlate +0.005 to −0.027. Every candidate correlates worse with the trace's r
  against truth.
- **Cells the duplicate flag already fails.** Excluding them changes nothing on `ctl`, where the flag catches almost
  none of the unmatched cells. On gt110 motion every candidate rises by .04–.06 (today .870 → .909, `std_disc`
  .827 → .888); the order is unchanged.
- **Where the lost ranking sits.** In today's σ itself. On `ctl` replay, σ_MAD / σ_map is 1.01–1.05 for matched
  cells and 1.62–1.79 for unmatched ones (mostly extra cells on a neuron already found), and that ratio alone
  ranks them with AUC .89–.94. `vif` explains part of it (unmatched vif median about 2). The map cannot see noise
  that comes from demixing an extra cell or from motion; a trace's own MAD does. Discover's ratio k carries some
  of it into `disc` / `std_disc`, measured on Discover's library rather than the final one.
- Figure: `plots/auc_candidates.png`.

### 4.2 Pass/fail at 5 on the two routes (real data)

The sims have no cells near 5. Cells failing (replay / factors) and cells whose verdict flips between routes:

| span                        |           `today` fail | `today` flips |             `std_map` fail | `std_map` flips |             `std_disc` fail | `std_disc` flips |                 `map` fail |     `map` flips |
| --------------------------- | ---------------------: | ------------: | -------------------------: | --------------: | --------------------------: | ---------------: | -------------------------: | --------------: |
| Samara s1, session 1        |                 17 / 1 |            16 |                    16 / 15 |               9 |                     17 / 18 |               11 |                    12 / 43 |              31 |
| Samara s1, session 2        |                 10 / 2 |             8 |                    10 / 10 |              10 |                     11 / 12 |               11 |                     7 / 38 |              31 |
| Samara s1, session 3        |                 13 / 2 |            11 |                    11 / 16 |              13 |                     10 / 17 |               13 |                    10 / 52 |              42 |
| Samara s1, session 4        |                 78 / 4 |            74 |                   67 / 112 |              65 |                    75 / 129 |               80 |                   62 / 213 |             151 |
| Samara s2, sessions 1–4     | 16/1, 11/2, 12/2, 78/4 | 15, 9, 12, 76 | 12/14, 7/13, 10/16, 66/117 |    6, 8, 12, 67 | 15/17, 11/14, 11/16, 73/136 |     8, 9, 13, 73 | 11/39, 8/35, 12/53, 64/225 | 28, 27, 41, 161 |
| workshop, six 2.5-min spans |                 45 / 4 |            43 |                    42 / 55 |              35 |                     52 / 59 |               37 |                   44 / 226 |             182 |

- **`map` alone reverses the gap and widens it.** The factor route then fails 3–5× more cells than replay, because
  the replay numerator keeps its noise bias.
- **`std_map` balances the failing counts** in Samara sessions 1–3 and in the workshop spans, and flips fewer cells
  than today in most spans.
- **Samara session 4 keeps the most flips under every candidate.** It is the dim session, with a median replay SNR
  of 7, close to the threshold.
  - `std_map` fails 67 cells on replay against 112 on factors.
  - The gap of the factor numerator below replay is what noise bias alone predicts on a running mean: 0.58 measured
    against about 0.6 on 1 s, and 1.46 against 1.3 on 0.25 s.
  - The signed-σ bias term (`std_map_signed`) balances the session's failures (103 / 111), but 54 cells still flip.
    It tips the bright sessions the other way (23 / 16, 17 / 11, 22 / 16).
- The workshop per-span Minian AUC is equal or higher under `std_map` than today in every span (+.011 to +.018).
- Figure: `plots/route_pairs_samara.png`.

### 4.3 Other consumers of σ

- **Event rate.** Route-dependent under every σ. Under the map σ, factor traces count about half the events of
  replay traces: ctl 38–42 against 59–66 per cell, Samara session 4 20 against 112, workshop 54 against 122. On
  replay, noise splits transients and crosses the 4σ_map threshold, since σ_map is below the trace's real noise.
  Under today's σ the factor route counts more instead (86–90 against 57–61 on ctl).
- **`slow_frac`** subtracts σ² from the trace's variance. With the map σ on factor traces that variance can sit below
  σ², so it would need the measured σ.
- **Exports, Python, CaDecon.** `qc_peak_snr`, `qc_pass` and `qc_event_rate` are carried, not thresholded, by
  `packages/io` and `python/src/calab`. A change of σ would change their values, not their names.

## 5. Options for the PI (none is implemented)

1. **`std_map`.** QC means the same on both routes for most cells, and real-data agreement with Minian is
   unchanged or better. The cost: sim ranking drops (AUC −0.04 to −0.20), the numerator departs from the shared
   `crates/solver/src/snr.rs` convention, and Samara's dim session stays route-dependent. Plumbing: per-cell
   σ_map per session into `QcMonitor.spanStats` (today it gets NaN from `extract-qc-wasm.ts`).
2. **`std_disc`.** Smaller sim loss (−0.01 to −0.05), and it carries Discover's per-cell ratio k. It needs k per
   cell and session from Discover's live QC, and a fallback for cells born after a session ended.
3. **Measure σ on real frames with the final library**, so nothing is borrowed from Discover's library. Extract on
   factors would read a sample of raw frames, a cost that route was built to avoid.
4. **Keep today's σ on both routes** and record the route next to the QC in exports and the UI, so the two are
   not compared. Factor-route QC then keeps passing nearly every cell.

## 6. Files

Code: `tools/cala-eval/qc_noise_map.sh` (runs), `qc_noise_map.py` (per-cell statistics, both routes),
`qc_noise_candidates.py` (candidates against the references), `qc_noise_agg.py` (seed means and paired CIs),
`qc_noise_plots.py` (figures), `qc_noise_diag.py` (the σ / truth table, the event counts, σ_MAD / σ_map by match
and its AUC, and the numerator gap on running means). Minian agreement: `qc_snr_minian.py` (unchanged). Raw outputs and the figures
(`plots/sigma_vs_truth.png`, `plots/route_pairs_samara.png`, `plots/auc_candidates.png`) are in
`~/Projects/cala-data/runs/qc-noise-from-map/` (not in the repo).

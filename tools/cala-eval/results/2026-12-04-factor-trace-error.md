# Extract on factors against ground truth: where the error goes (4 Dec 2026)

Question: traces from Extract on factors have about 3× the QC peak SNR of traces from Extract on the file
(replay). Is that **(A)** real cleaning (the factors drop mostly noise that is not the cell's, so QC only needs a
new threshold) or **(B)** inflation plus lost signal (the factors drop frame-to-frame jitter but add slow,
structured error and drop real signal, so the SNR rise is only apparent)?

## Verdict: (B), with the lost signal concentrated in small transients

Paired per cell, same library, Extract on factors minus Extract on the file, mean and 95 % t-CI over 5 sim
seeds. Errors are RMS of the residual against the affinely fitted true calcium, over the cell's amplitude:

| arm            | fast error (> 1 Hz)      | slow error (< 1 Hz)      | total error               | global scale | scale in weak windows |
| -------------- | ------------------------ | ------------------------ | ------------------------- | ------------ | --------------------- |
| gt110 static   | −0.0057 ± 0.0007 (−20 %) | +0.0046 ± 0.0007 (+6 %)  | +0.0020 ± 0.0003 (+2.5 %) | −3.3 %       | 0.54 of replay        |
| gt110 motion   | −0.0085 ± 0.0057 (−22 %) | +0.0037 ± 0.0029 (+4 %)  | +0.0005 ± 0.0016 (0 %)    | −2.3 %       | 0.58 of replay        |
| ctl (stitched) | −0.0121 ± 0.0011 (−25 %) | +0.0071 ± 0.0010 (+12 %) | −0.0019 ± 0.0006 (−2.4 %) | −4.3 %       | 0.52 of replay        |

- **Fast error falls, slow error rises about as much, total error does not fall** beyond ±2.5 %. That is (B)'s
  prediction on all three arms. (A) needs a lower total error with no larger slow error; slow error rises on every
  arm, beyond noise.
- **Real signal is lost, and most of it in small transients.** Over the whole run the factor trace carries 2–4 %
  less of the true calcium (fitted scale). Within factor windows where the cell only rises 0.1–0.5 of its
  amplitude (about 11 % of cell-windows), the factor trace's slope on the truth is about half of replay's
  (0.52–0.58 against 1.00–1.02). In strongly active windows it is 5–10 % lower. So the factor route is not a
  scaled copy of replay: it shrinks small events far more than large ones.
- **QC SNR rises because its σ only sees the fast band.** The QC σ estimator (MAD of first differences) applied to
  the residual falls to 0.52–0.67 of replay's, which matches the QC trace σ ratios of the QC-noise study. The fast
  band holds only 16–39 % of replay's squared error (10–25 % on factors); the rest is slow, and it rises.
- **Both arms of the AUC split fit this.** On gt110 static the dimmest third gets worse in total error
  (+0.0064 ± 0.0007) as its signal falls 6.6 %; on ctl the noise drop of the dimmest third (−0.0243) balances its
  slow rise (+0.0179), total −0.0014 ± 0.0016.

- **The lag-1 rank cut drives it, and the 0.2 floor is not the binding part.** Removing the floor (cut
  4/√600 = 0.163) keeps 0.3 more components per tile and closes about 1 % of the gap. Lowering the cut to
  1/√600 ≈ 0.04 (static seeds 5–7) raises the kept rank from 6.5 to 37 per tile: total error falls below the file
  route's (−0.0006 ± 0.0007), the slow excess falls by two thirds, and the fast error stays lower than replay's.
  Yet the weak-window scale only rises from 0.53 to 0.67: even six times the rank keeps a third of the small-event
  loss (section 3).
- **The QC-noise study's "truth-derived trace noise" was replay's own residual for both routes** (section 4).

## 1. What ran

- **Runs (reused, nothing re-settled).** Each run holds one final library and both Extract routes:
  `dump_signed.f32` (Extract on the file) and `dump_signed_factors.f32` (Extract on factors of the same run,
  offset tiling, 600-frame windows, rank cut `max(4/√600, 0.2)` = 0.2).
  - gt110 static and motion, sim seeds 5–9 (`sims-gt110`, 9,600 frames at 20 fps, one recording): the QC-noise
    study's runs (`qc_noise_map.sh`, main `ecfc1166`, the shipped app arm, Final settle on the file).
  - ctl, sim seeds 5–9 (`sims-joint`: `v3_motion` stitched at frame 5,000, two sessions, 20 fps): the `R` run of
    each Joint pair (`joint_factors.sh`, Final settle on the file), whose library was also extracted on the `F`
    run's factors. This is RR against RF in the Joint verdict's terms: the library is the same, so the comparison
    is Extract alone.
- **Cells.** Every matched row of `final.tsv` (qc_eval's match: `best_gt` → `gt.tsv` unit): 2,554 static, 2,587
  motion, 3,655 ctl cell pairs.
- **Score** (`factor_trace_error.py cells`, then `report`). Per cell and route:
  1. Least-squares fit y ≈ a·c + b of the signed trace y on the unit's true calcium c (`oracle.bin`), whole run.
     The existing trace scoring (`factors_default_score.py`) is plain Pearson r with no baseline term, so no slow
     baseline is fitted: a baseline term would absorb exactly the slow error (B) predicts. A sensitivity fit adds
     the true traces of every GT unit within 20 px (`nb_*`), so crosstalk from neighbours stops counting as error.
  2. Residual e = y − fit, split by a zero-phase 4th-order Butterworth low-pass at **1 s** (1 Hz): slow = low-pass,
     fast = e − slow (fast² + slow² ≈ total²). Slow is split again at the window length (30 s): `mid`
     (1/30–1 Hz) and `win` (< 1/30 Hz).
  3. Every RMS is divided by the cell's amplitude on that route, a·(mean of c's top 1 % − median of c), the
     peak of `snr.rs` on the fitted truth. A uniform loss of signal shows in a (reported as `scale`), not in the
     residual.
  4. Per factor window the cell's activity is its largest true rise over the window median, in amplitudes:
     quiet below 0.1, weak 0.1–0.5, strong from 0.5. Per weak or strong window, the slope of y on c within the
     window, over replay's global a, is the local scale.
- **Statistics.** Per seed the mean over cells of each route and of the paired per-cell difference; mean and
  95 % t-CI over the 5 seeds. Arms are kept apart.
- **Anchors.** Whole-run r, Extract on factors minus on the file: ctl +0.0029 ± 0.0007 (the Joint verdict's RF − RR
  median: +0.0034 ± 0.0008). Median within-window r: −0.017 (static), −0.010 (motion), −0.017 (ctl), against
  about −0.02 per window in the Joint verdict.

## 2. Results

### 2.1 Error by time scale

Mean of seeds; difference factor − file with 95 % CI over the seeds.

| arm          | metric                   |   file | factors |   factors − file |
| ------------ | ------------------------ | -----: | ------: | ---------------: |
| gt110 static | r                        | 0.9209 |  0.9178 | −0.0031 ± 0.0004 |
|              | scale a                  | 0.9015 |  0.8719 | −0.0296 ± 0.0035 |
|              | total                    | 0.0816 |  0.0837 | +0.0020 ± 0.0003 |
|              | fast (> 1 Hz)            | 0.0290 |  0.0233 | −0.0057 ± 0.0007 |
|              | slow (< 1 Hz)            | 0.0750 |  0.0796 | +0.0046 ± 0.0007 |
|              | of which 1/30–1 Hz       | 0.0511 |  0.0550 | +0.0039 ± 0.0006 |
|              | of which < 1/30 Hz       | 0.0468 |  0.0490 | +0.0022 ± 0.0003 |
|              | QC σ estimator on e      | 0.0300 |  0.0192 | −0.0108 ± 0.0011 |
|              | total, neighbours fitted | 0.0695 |  0.0709 | +0.0015 ± 0.0002 |
| gt110 motion | r                        | 0.9074 |  0.9077 | +0.0004 ± 0.0002 |
|              | scale a                  | 0.8789 |  0.8588 | −0.0201 ± 0.0027 |
|              | total                    | 0.1126 |  0.1131 | +0.0005 ± 0.0016 |
|              | fast                     | 0.0391 |  0.0306 | −0.0085 ± 0.0057 |
|              | slow                     | 0.1040 |  0.1077 | +0.0037 ± 0.0029 |
|              | of which 1/30–1 Hz       | 0.0765 |  0.0787 | +0.0022 ± 0.0014 |
|              | of which < 1/30 Hz       | 0.0587 |  0.0614 | +0.0027 ± 0.0024 |
|              | QC σ estimator on e      | 0.0375 |  0.0252 | −0.0123 ± 0.0047 |
|              | total, neighbours fitted | 0.0778 |  0.0771 | −0.0007 ± 0.0002 |
| ctl          | r                        | 0.9247 |  0.9276 | +0.0029 ± 0.0007 |
|              | scale a                  | 0.8699 |  0.8324 | −0.0375 ± 0.0067 |
|              | total                    | 0.0795 |  0.0776 | −0.0019 ± 0.0006 |
|              | fast                     | 0.0479 |  0.0358 | −0.0121 ± 0.0011 |
|              | slow                     | 0.0602 |  0.0673 | +0.0071 ± 0.0010 |
|              | of which 1/30–1 Hz       | 0.0455 |  0.0525 | +0.0070 ± 0.0009 |
|              | of which < 1/30 Hz       | 0.0336 |  0.0356 | +0.0020 ± 0.0002 |
|              | QC σ estimator on e      | 0.0481 |  0.0248 | −0.0232 ± 0.0022 |
|              | total, neighbours fitted | 0.0741 |  0.0719 | −0.0022 ± 0.0005 |

- The motion arm's wide fast CI comes from one seed (s7: −0.017; the other four −0.006 to −0.007).
- First differences (RMS of Δe/√2) give the same fast numbers within 0.001 (`dfast` in the cells file).
- The slow error the factors add is mostly between 1/30 and 1 Hz, i.e. within a window, not a step at its
  edges (2.3). That is why the within-window r falls by 0.01–0.02 while the whole-run r barely moves.
- With neighbours fitted the totals drop by 0.01–0.04 on both routes alike (crosstalk is shared) and the
  differences keep their sign and size: the added slow error is not crosstalk from fitted neighbours.

### 2.2 Lost signal by the cell's activity in the window

| arm          | windows quiet / weak / strong | local scale, weak: file → factors | strong: file → factors       | error in quiet windows, factors − file |
| ------------ | ----------------------------- | --------------------------------- | ---------------------------- | -------------------------------------- |
| gt110 static | 0.27 / 0.11 / 0.62            | 1.01 → 0.54 (−0.47 ± 0.01)        | 1.04 → 0.97 (−0.074 ± 0.009) | −0.0072 ± 0.0008                       |
| gt110 motion | 0.27 / 0.10 / 0.63            | 1.00 → 0.58 (−0.42 ± 0.05)        | 1.05 → 0.99 (−0.056 ± 0.006) | −0.0072 ± 0.0024                       |
| ctl          | 0.29 / 0.11 / 0.60            | 1.02 → 0.52 (−0.50 ± 0.04)        | 1.04 → 0.94 (−0.097 ± 0.014) | −0.0198 ± 0.0025                       |

The local slope is not biased by noise in y (the regressor c is exact), and replay's is 1.00–1.05. In quiet
windows the factor trace is cleaner; in weak windows it keeps about half of the cell's small transients; in strong
windows the error rises (+0.003 to +0.005). Downstream, small events on factor traces come out about half size,
which a QC threshold cannot correct.

### 2.3 Breakdown

**By truth peak SNR third** (`gt.tsv` `snr`, thirds over each arm's cells), factors − file:

| arm          | third  | total            | fast             | slow             | < 1/30 Hz        | scale a        |
| ------------ | ------ | ---------------- | ---------------- | ---------------- | ---------------- | -------------- |
| gt110 static | dim    | +0.0064 ± 0.0007 | −0.0109 ± 0.0012 | +0.0117 ± 0.0012 | +0.0060 ± 0.0009 | −0.066 ± 0.004 |
|              | mid    | +0.0002 ± 0.0003 | −0.0041 ± 0.0003 | +0.0018 ± 0.0002 | +0.0006 ± 0.0002 | −0.018 ± 0.001 |
|              | bright | −0.0004 ± 0.0000 | −0.0021 ± 0.0001 | +0.0003 ± 0.0000 | +0.0000 ± 0.0001 | −0.005 ± 0.000 |
| gt110 motion | dim    | +0.0033 ± 0.0042 | −0.0180 ± 0.0147 | +0.0104 ± 0.0072 | +0.0074 ± 0.0061 | −0.046 ± 0.008 |
|              | mid    | −0.0012 ± 0.0002 | −0.0045 ± 0.0003 | +0.0006 ± 0.0003 | +0.0004 ± 0.0001 | −0.012 ± 0.001 |
|              | bright | −0.0008 ± 0.0001 | −0.0022 ± 0.0002 | −0.0001 ± 0.0001 | +0.0000 ± 0.0001 | −0.003 ± 0.000 |
| ctl          | dim    | −0.0014 ± 0.0016 | −0.0243 ± 0.0023 | +0.0179 ± 0.0012 | +0.0056 ± 0.0006 | −0.090 ± 0.010 |
|              | mid    | −0.0025 ± 0.0003 | −0.0081 ± 0.0012 | +0.0030 ± 0.0008 | +0.0004 ± 0.0004 | −0.019 ± 0.003 |
|              | bright | −0.0018 ± 0.0004 | −0.0040 ± 0.0006 | +0.0002 ± 0.0004 | +0.0001 ± 0.0001 | −0.003 ± 0.001 |

The excess slow error and the lost signal sit in the dimmest third. Bright cells gain a little on factors.

**By position in the window** (RMS over the frames within 1.5 s of a window's start or end, and over the rest):

| arm          | zone     | fast: file → factors | slow: file → factors | slow, factors − file |
| ------------ | -------- | -------------------- | -------------------- | -------------------- |
| gt110 static | edges    | 0.0291 → 0.0247      | 0.0772 → 0.0829      | +0.0057 ± 0.0009     |
|              | interior | 0.0290 → 0.0232      | 0.0743 → 0.0788      | +0.0045 ± 0.0007     |
| gt110 motion | edges    | 0.0397 → 0.0321      | 0.1106 → 0.1153      | +0.0047 ± 0.0030     |
|              | interior | 0.0390 → 0.0305      | 0.1028 → 0.1065      | +0.0036 ± 0.0029     |
| ctl          | edges    | 0.0477 → 0.0366      | 0.0621 → 0.0707      | +0.0086 ± 0.0013     |
|              | interior | 0.0479 → 0.0357      | 0.0597 → 0.0665      | +0.0069 ± 0.0009     |

Edges are a little worse than the interior (+0.001 to +0.002 slow), but the excess is spread over the whole window.

**By kept rank of the tiles under the cell.** The QC-noise runs deleted their factors, so each run's final
library was run again fixed (`--library`, no slow loop) with its factors kept (`factor_trace_error.sh rerun`).
These reruns are not byte-identical to the originals (trace r between them 0.998), so their own replay is the
reference; they reproduce section 2.1 within 0.001 on static and ctl (the motion arm's levels are lower on both
routes: total 0.092 against 0.113, the differences alike). Tiles keep a mean rank of 6.3 (static) to 7.8 (all arms)
per 64 px tile and window, about 20 % of the window's variance. `rank` is the footprint-weighted kept rank of the
tiles under the cell, averaged over windows; thirds over each arm's cells, factors − file:

| arm          | rank third | mean rank | mean truth SNR | total            | fast             | slow             | < 1/30 Hz        |
| ------------ | ---------- | --------: | -------------: | ---------------- | ---------------- | ---------------- | ---------------- |
| gt110 static | low        |       6.5 |            6.4 | +0.0016 ± 0.0004 | −0.0079 ± 0.0007 | +0.0054 ± 0.0007 | +0.0027 ± 0.0003 |
|              | mid        |       7.9 |            8.0 | +0.0018 ± 0.0007 | −0.0056 ± 0.0013 | +0.0043 ± 0.0011 | +0.0022 ± 0.0008 |
|              | high       |       9.0 |            8.8 | +0.0018 ± 0.0007 | −0.0046 ± 0.0007 | +0.0037 ± 0.0007 | +0.0016 ± 0.0005 |
| gt110 motion | low        |       8.0 |            6.8 | −0.0007 ± 0.0006 | −0.0092 ± 0.0010 | +0.0036 ± 0.0010 | +0.0028 ± 0.0008 |
|              | mid        |       9.2 |            8.9 | −0.0001 ± 0.0011 | −0.0064 ± 0.0007 | +0.0027 ± 0.0010 | +0.0017 ± 0.0005 |
|              | high       |      10.8 |           11.7 | −0.0001 ± 0.0006 | −0.0045 ± 0.0005 | +0.0017 ± 0.0006 | +0.0010 ± 0.0004 |
| ctl          | low        |       7.6 |            6.6 | −0.0037 ± 0.0010 | −0.0159 ± 0.0013 | +0.0087 ± 0.0018 | +0.0029 ± 0.0009 |
|              | mid        |       9.2 |            8.1 | −0.0020 ± 0.0008 | −0.0115 ± 0.0015 | +0.0067 ± 0.0009 | +0.0015 ± 0.0004 |
|              | high       |      11.3 |           10.5 | −0.0008 ± 0.0006 | −0.0089 ± 0.0011 | +0.0053 ± 0.0003 | +0.0016 ± 0.0004 |

Cells under low-rank tiles lose more fast error and gain more slow error, but rank tracks brightness (bright cells
raise their tiles' rank), and the spread in total error between thirds is within the CIs. Rank alone does not
separate the excess from brightness here; the probe below tests the cut directly.

## 3. Rank-cut probe

Arm `4/√T`: the same reruns with the 0.2 floor removed, so a component is kept when its lag-1 autocorrelation
exceeds 4/√600 = 0.163. The cut is not a params field (it sits in `CompressConfig`, built in `qc_eval`'s factor
writer), and making it one means a schema change, so the probe used an uncommitted `qc_eval` (main `ecfc1166`)
that reads the cut from the environment in `FactorDump::new`:

```diff
             window: FACTOR_WINDOW,
             tiling,
+            rho_min: std::env::var("PROBE_RHO_MIN").ok().and_then(|v| v.parse().ok()).unwrap_or(0.2),
+            z: std::env::var("PROBE_Z").ok().and_then(|v| v.parse().ok()).unwrap_or(4.0),
             ..calab_cala::compress::CompressConfig::default()
```

The replay traces of both arms are identical (same fixed library, same frames), so the comparison is the factor
route alone. Mean of seeds, 95 % CI over 5 seeds:

| arm          | metric            |   file | factors, cut 0.2 | factors, cut 0.163 | 0.163 − file     | 0.163 − 0.2      |
| ------------ | ----------------- | -----: | ---------------: | -----------------: | ---------------- | ---------------- |
| gt110 static | total             | 0.0815 |           0.0833 |             0.0832 | +0.0017 ± 0.0002 | −0.0001 ± 0.0000 |
|              | fast              | 0.0294 |           0.0234 |             0.0234 | −0.0059 ± 0.0007 | +0.0001 ± 0.0000 |
|              | slow              | 0.0747 |           0.0792 |             0.0791 | +0.0044 ± 0.0005 | −0.0001 ± 0.0000 |
|              | weak-window scale |  1.016 |            0.543 |              0.546 | −0.469 ± 0.012   | +0.003 ± 0.002   |
| gt110 motion | total             | 0.0920 |           0.0917 |             0.0917 | −0.0003 ± 0.0003 | −0.0000 ± 0.0000 |
|              | fast              | 0.0342 |           0.0274 |             0.0275 | −0.0067 ± 0.0004 | +0.0001 ± 0.0000 |
|              | slow              | 0.0840 |           0.0866 |             0.0866 | +0.0026 ± 0.0002 | −0.0001 ± 0.0000 |
|              | weak-window scale |  1.008 |            0.608 |              0.612 | −0.396 ± 0.016   | +0.004 ± 0.001   |
| ctl          | total             | 0.0792 |           0.0770 |             0.0769 | −0.0023 ± 0.0006 | −0.0001 ± 0.0000 |
|              | fast              | 0.0480 |           0.0358 |             0.0360 | −0.0120 ± 0.0011 | +0.0001 ± 0.0000 |
|              | slow              | 0.0597 |           0.0666 |             0.0664 | +0.0067 ± 0.0009 | −0.0002 ± 0.0001 |
|              | weak-window scale |  1.022 |            0.520 |              0.524 | −0.499 ± 0.036   | +0.004 ± 0.001   |

Removing the floor keeps 0.3 more components per tile (7.75 → 8.05, kept variance 20.1 → 20.3 %) and closes
about 1 % of the gap: **the 0.2 floor is not the cause.** At 20 fps, 4/√600 = 0.163 is already the binding scale
of the cut.

Arm `z1`: z = 1, so the cut is max(1/√600, 0) ≈ 0.041, on gt110 static seeds 5–7 only (each run took about 35 min
against 3 min, as the kept rank grows sixfold). Mean of 3 seeds, 95 % CI over the seeds:

| metric                        |   file | factors, cut 0.2 | factors, cut 0.041 | 0.041 − file     | 0.041 − 0.2      |
| ----------------------------- | -----: | ---------------: | -----------------: | ---------------- | ---------------- |
| kept rank per tile            |        |              6.5 |               37.4 |                  |                  |
| kept share of window variance |        |            0.169 |              0.246 |                  |                  |
| r                             | 0.9227 |           0.9199 |             0.9238 | +0.0011 ± 0.0010 | +0.0039 ± 0.0016 |
| within-window r               | 0.9442 |           0.9277 |             0.9377 | −0.0065 ± 0.0019 | +0.0100 ± 0.0044 |
| scale a                       | 0.8752 |           0.8460 |             0.8603 | −0.0148 ± 0.0036 | +0.0144 ± 0.0043 |
| total                         | 0.0802 |           0.0820 |             0.0796 | −0.0006 ± 0.0007 | −0.0024 ± 0.0008 |
| fast                          | 0.0294 |           0.0233 |             0.0245 | −0.0049 ± 0.0015 | +0.0012 ± 0.0004 |
| slow                          | 0.0733 |           0.0779 |             0.0749 | +0.0015 ± 0.0004 | −0.0031 ± 0.0012 |
| QC σ estimator on e           | 0.0304 |           0.0191 |             0.0223 | −0.0081 ± 0.0021 | +0.0032 ± 0.0009 |
| weak-window scale             |  0.996 |            0.526 |              0.673 | −0.322 ± 0.023   | +0.148 ± 0.010   |
| strong-window scale           |  1.045 |            0.969 |              1.005 | −0.040 ± 0.013   | +0.036 ± 0.012   |

A much looser cut moves the factor route towards (A): total error at least as low as the file's, with lower fast
error and a third of the slow excess. The QC σ ratio rises from 0.63 to 0.73 of replay's, so the QC SNR inflation
shrinks with it. But a third of the weak-window loss remains (scale 0.67), so the rank cut is the main lever and
not the only one. The other losses were not separated here (blending of the offset grids, the window's
mean-plus-low-rank model, quantization).

No sim set at another frame rate was on hand (gt110, ctl and v3 are all 20 fps), so the frame-rate arm was not
run. At 10 fps a lag-1 cut sees a transient's decay over half as many frames, so a fixed cut in lag-1 should be
stricter at low fps; that is untested here.

## 4. The truth noise of the QC-noise study

`2026-12-04-qc-noise-from-map.md`'s "truth-derived trace noise" was **one shared reference: for both routes it
was replay's own residual error** (Extract on the file minus its fit on truth), not each route's own. `qc_noise_map.py` computes both (`sigma_truth`: the route's own residual;
`sigma_truth_replay`: replay's), but `qc_noise_diag.py` and `qc_noise_plots.py` divide by `sigma_truth_replay`.
So "factors' MAD σ at 0.44–0.71 of truth" means "of replay's residual noise". Against its own residual the
factor trace's MAD σ is 0.89–0.99 (replay: 0.82–0.96), and the factor residual's own MAD σ is 0.51–0.71 of
replay's (medians per seed, from the study's output tables). Two limits of that σ: it is a MAD of first
differences, so it sees only the fast band, and its fit included the GT neighbours within 20 px. Read with
section 2: the factor trace's σ is an honest estimate of its own frame-to-frame error, and that error is smaller;
what σ does not see is the slow error and the lost signal.

## 5. What this means for QC on factor traces

- A recalibrated threshold on today's QC SNR would treat a factor trace as cleaner than its replay trace while its
  total error is the same and its small events are half size. QC on factors needs a σ that reflects the slow error
  (or the map σ of the QC-noise study), not just a new threshold.
- The rank cut is the lever that changes the trade-off; the 0.2 floor is not. A looser lag-1 cut (z near 1)
  gives factor traces whose total error matches the file's and whose QC σ is less deflated, at a much higher cost on
  these 600 × 600 sims: 140–180 MB of factors per 600-frame window against about 30 MB, and a fixed-library
  `qc_eval` run of 35 min against 3 min. Whether
  a looser cut, a cut that keeps components overlapping cells' footprints, or a QC σ that sees slow error is the
  better fix is a design question this note does not settle.

## 6. Files

- `factor_trace_error.py` (`cells`, `report`, `probe`), `factor_tile_ranks.py`, `factor_trace_error.sh`
  (`score`, `rerun`, `rescore`) (this PR). Section 2 is `factor_trace_error.sh score`; the rank table and section 3
  are `rerun base 0.2`, `rerun rho0 0.0` and `PROBE_Z=1 rerun z1 0.0` with the probe `qc_eval`, then `rescore` and
  `probe`.
- Raw outputs, cells tables and figures in `~/Projects/cala-data/runs/factor-trace-error/` (not in the repo).

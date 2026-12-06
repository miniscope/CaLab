# Trace noise on binned and subsampled frames: it is the hot-pixel stage (5 Dec 2026)

Follow-up to `2026-12-05-spatial-binning-eval.md`. That note found that 2 × 2 binning raises cala's trace noise
over amplitude by 24 % (10 px cells that become 5 px) and 41–48 % (6 px that become 3 px), even with the exact
ground-truth footprints, while a plain matched filter on the same frames loses nothing. This note finds the stage
that causes it, measures 2 × 2 subsampling (pixels skipped, not averaged), and proposes a fix.

Why it matters: binning or subsampling is a direct 4× cut in pixels (speed, memory, very large sensors), and the
wireless Miniscope Zero runs its PYTHON 480 sensor 2 × 2 subsampled to save bandwidth. cala should then get out of
a coarse grid what the grid holds.

## Answers

- **The whole loss comes from one stage, the hot-pixel repair** (`preprocess/hot_pixels.rs`). It flags a pixel
  whose warm-up mean stands 5 σ above the median of its 5 × 5 px neighbourhood, and replaces it in every frame by
  the median of its 3 × 3 neighbours. A cell 3–5 px wide has a peak that passes that test. On sims with no hot pixel
  at all the map flags 0.6 % of the pixels at 1 × 1 and 5 % at 2 × 2: the peaks of the bright cells. Their brightest
  pixels are then overwritten by a neighbour median in every frame.
- **With the stage off, 2 × 2 costs no trace noise.** Exact footprints, seeds 5–9: noise over amplitude at 2 × 2 against
  1 × 1 is −0.2 ± 0.6 % on 3 px cells and −2.1 ± 1.1 % on 5 px cells (stage off in both), against +44.0 ± 2.5 % and
  +21.4 ± 3.6 % with the stage on. In the full runs (cala's own footprints) the 2 × 2 noise change is +0.8 ± 0.7 %
  on 5 px cells with the stage off, and the extra false cells and the lost small events of the earlier note are
  gone too (section 3).
- **It also explains the false cells of 2 × 2 with motion** (+143 per ~780 in the earlier note, cause not found).
  With the hot-pixel test fixed, 2 × 2 with motion has 5.6 ± 13.2 fewer false cells than 1 × 1 (section 3). The
  likely mechanism: the flagged pixels stay on the sensor while the tissue moves, so they cut moving holes into
  cells.
- **A small recall cost of 2 × 2 remains on 10 → 5 px cells** and is not explained here: −0.011 ± 0.008 static and
  −0.020 ± 0.007 with motion (bounded test in both arms); none on 6 → 3 px cells (−0.000 ± 0.011).
- **It is a loss of signal, not added noise.** The absolute white noise of the traces changes by +2 to +17 %; the
  amplitude of the affected cells falls (5th percentile of the amplitude ratio 0.37–0.44). Per cell, the share of
  the footprint's weight on flagged pixels predicts the loss (Spearman ρ +0.93 with the noise ratio, −0.88 with
  the amplitude ratio; cells with no flagged pixel change by +1 %).
- **No other stage matters.** With the hot-pixel stage off, each of the line correction, the flicker correction,
  the ring radii and the flatten σ moves the 2 × 2 noise by −4 to +0.1 % (section 2.3). cala's white trace noise is
  1.25 × the bound of an ideal estimator for a cell alone at 1 × 1, and 1.23 × at 2 × 2.
- **The stage already costs at full resolution when cells are small:** −5.7 ± 2.5 % noise on 6 px cells with the
  stage off at 1 × 1 (−36 % on the brightest fifth of the cells), −0.7 ± 0.6 % on 10 px cells.
- **2 × 2 subsampling** (section 4). Three quarters of the light is discarded, so the bound doubles, and cala
  follows it exactly once the hot-pixel stage is out of the way: white noise over amplitude +98–99 % against
  1 × 1 (×2), 1.24–1.25 × the bound, the same efficiency as at full resolution. As shipped it is +154 % (10 px
  cells) and +200 % (6 px cells), 1.36 × and 1.86 × the bound.
- **Proposed fix: bound the hot-pixel test by the optics** (section 5). Light that came through the lens is never
  sharper than the point-spread function, so a pixel's excess counts only beyond what its eight neighbours' excess
  allows for a point source. One physical scale, the point-spread σ the params already hold in µm; no new
  parameter. A prototype (`HotPixelMap::detect_psf_bounded`, reached by `qc_eval --hot-pixels psf` only) cuts the
  false flags from 2,200–4,600 to 9–78 per recording, gives the same traces as the stage off, and still finds
  injected hot pixels of 6 grey levels and more at 1 × 1 (99–100 %). It is weaker than the plain test on faint
  defects, most of all on frames averaged 2 × 2, where a defect is diluted fourfold (section 5.3).
  A defect left in the frames is cheap on these sims: 400 of them, none repaired, add 9 false cells at 1 × 1 with
  motion and none measurable at 2 × 2 (section 5.4).
- **On the real workshop CA1 recording** (V4, 600 px) the plain test flags 116 px at 1 × 1, nearly all single
  pixels of 9–30 grey levels excess: real defects. Binned 2 × 2 it flags 407 px, of which 34 hold one of those
  defects; the bounded test flags 22, of which 21 do.

## 1. What ran

- **Binary.** `qc_eval` from this branch (stacked on the binning-evaluation branch, main `d5870c71`). Without the
  new flags it reproduces that evaluation's runs byte for byte (`dump_signed.f32`, `final.tsv`, `footprints.bin`,
  `cells_pass2.tsv`): the `v3_static_s5` oracle runs at 1 × 1 and 2 × 2, and the full shipped arm at 2 × 2 on
  `v3_static_s5` and, with motion and the flat field, on `v3_motion_s5`.
  The as-shipped full arms (`b1`, `b2` of `v3_static`, `size6_static` and `v3_motion`) are that evaluation's runs,
  reused; every other arm is new.
- **Measurement-only flags** (not params; the app cannot reach them): `--hot-pixels off` (an empty hot-pixel map),
  `--hot-pixels psf` (the prototype test), `--hot-dump` (writes the map), `--inject-hot N:E` (synthetic hot pixels
  added to every frame read), `--oracle-ring I:O` (the oracle library's ring radii, 12 / 20 px by default whatever
  the pixel size).
- **Recordings.** `v3_static` (cells of 10.1 px half-max diameter, 16.7 µm) and `size6_static` (6.1 px, 10.1 µm),
  seeds 5–9, V4 pixels (600 px, 1.655 µm/px), 9,600 frames at 20 fps, no motion, no sensor defects in the spec.
  Binned 2 × 2 with `bin_sim.py` as before (mean of each block). `v3_motion` for the motion arm.
- **Subsampled recordings.** `bin_sim.py --skip` keeps the top-left pixel of each 2 × 2 block. This is the
  read-1-skip-1 scheme of a monochrome PYTHON 480 in x and y (onsemi datasheet NOIP1SN0480A/D, "Subsampling"; the
  colour variant reads 2 and skips 2, which is not modelled). The Miniscope's sensor is assumed monochrome. The
  datasheet's feature table also lists a binned read-out mode, which its text does not describe; whether the
  Miniscope could use it was not checked. The ground-truth footprints are sampled at the same pixels.
- **Arms.** As in the earlier note: the shipped app arm with Extract on the file, the microscope preset, slow-loop
  tile and margin halved at 2 × 2 (`spatial_binning.sh`). Oracle arms (`qc_eval oracle`, no footprint perturbed)
  run the preprocessing, the fast loop and Extract on the exact ground-truth footprints. Variants are listed in
  `spatial_binning.sh`; "nh" is the hot-pixel stage off, "psf" the prototype test, "d2" the subsampled recording.
- **Scoring.** `binning_score.py` as before (noise over amplitude on quiet frames of the signed Extract trace;
  detected = event at least 3 noise SD tall), and `binning_noise.py` (new): the white part of the noise (SD of the
  residual's first differences on quiet frames over √2), the fitted amplitude, the share of each footprint's squared
  weight on flagged pixels, and the bound below. Paired per seed, mean ± 95 % t-CI over seeds 5–9.
- **Bound.** For a cell alone on a known background, no linear estimator has less noise over amplitude than
  1 / (amplitude · √Σ(a_p² / σ_p²)), with a the true footprint in grey levels per unit of calcium and σ_p the
  pixel's temporal noise in the raw frames. It ignores neighbours and the unknown background, so a real estimator
  sits above it; the ratio says how much.
- **Machine.** Lab Mac, up to six runs at a time; wall times are not comparable with the earlier note's and are not
  reported.

## 2. Where the loss is (exact footprints)

### 2.1 The hot-pixel stage on and off

The hot-pixel map of `v3_static_s5` (a sim with no defects): 2,173 hot and 193 cold of 360,000 px at 1 × 1;
4,538 hot and 273 cold of 90,000 px at 2 × 2. `size6_static_s5`: 3,698 + 172 at 1 × 1, 3,228 + 195 at 2 × 2.

| recording      | arms                                | noise / amp   | white part    | white noise, trace units | amplitude ratio, median | 5th percentile | white part, brightest fifth |
| -------------- | ----------------------------------- | ------------- | ------------- | ------------------------ | ----------------------- | -------------- | --------------------------- |
| `size6_static` | 1 × 1 → 2 × 2, as shipped           | +44.0 ± 2.5 % | +48.0 ± 2.3 % | +2.1 ± 1.0 %             | 0.786 ± 0.026           | 0.371 ± 0.016  | +84.0 ± 8.2 %               |
| `v3_static`    | 1 × 1 → 2 × 2, as shipped           | +21.4 ± 3.6 % | +32.7 ± 5.3 % | +16.6 ± 1.9 %            | 0.993 ± 0.005           | 0.436 ± 0.090  | +109.1 ± 36.6 %             |
| `size6_static` | 1 × 1 → 2 × 2, stage off in both    | −0.2 ± 0.6 %  | +2.1 ± 0.6 %  | +4.0 ± 0.6 %             | 1.011 ± 0.000           | 0.996 ± 0.001  | +2.9 ± 0.7 %                |
| `v3_static`    | 1 × 1 → 2 × 2, stage off in both    | −2.1 ± 1.1 %  | +1.2 ± 0.5 %  | +2.5 ± 0.6 %             | 1.007 ± 0.001           | 0.995 ± 0.001  | +2.8 ± 0.7 %                |
| `size6_static` | 1 × 1, stage on → off               | −5.7 ± 2.5 %  | −6.1 ± 2.7 %  | −10.6 ± 1.6 %            | 1.001 ± 0.000           | 0.997 ± 0.001  | −36.2 ± 2.3 %               |
| `v3_static`    | 1 × 1, stage on → off               | −0.7 ± 0.6 %  | −0.6 ± 0.5 %  | −2.2 ± 0.9 %             | 1.000 ± 0.000           | 0.999 ± 0.000  | −4.3 ± 1.6 %                |
| `size6_static` | 1 × 1 as shipped → 2 × 2, stage off | −5.9 ± 2.1 %  | −4.2 ± 2.6 %  | −7.0 ± 1.3 %             | 1.020 ± 0.001           | 0.998 ± 0.002  | −34.3 ± 2.2 %               |
| `v3_static`    | 1 × 1 as shipped → 2 × 2, stage off | −2.8 ± 1.2 %  | +0.5 ± 1.0 %  | +0.2 ± 1.2 %             | 1.009 ± 0.001           | 0.996 ± 0.001  | −1.6 ± 2.0 %                |

- With the stage off in both arms the 2 × 2 change is within ±2 % in every column. The remaining +1 to +2 % of
  white noise is what the bound itself loses to block averaging and u8 rounding (+3 to +4 %, section 4).
- At 1 × 1 the replaced pixel of a 6 px cell differs from its neighbours' median by noise and by the curvature of
  the peak; the replacement adds noise (−10.6 % in trace units with the stage off) without moving the amplitude.
  At 2 × 2 the neighbours are far down the cell's flank, and the amplitude goes.

### 2.2 Dose and response, per cell

2 × 2 against 1 × 1, as shipped, cells grouped by the share of their squared ground-truth footprint that lies on
flagged pixels of the 2 × 2 map (seed 5):

| footprint weight on flagged pixels | `v3_static` cells | amplitude ratio | white noise / amp ratio | `size6_static` cells | amplitude ratio | white noise / amp ratio |
| ---------------------------------- | ----------------- | --------------- | ----------------------- | -------------------- | --------------- | ----------------------- |
| 0                                  | 118               | 1.017           | 1.009                   | 98                   | 1.019           | 1.016                   |
| 0–0.1                              | 242               | 1.013           | 1.021                   | 127                  | 1.019           | 1.016                   |
| 0.1–0.2                            | 62                | 0.984           | 1.113                   | 38                   | 0.970           | 1.105                   |
| 0.2–0.4                            | 92                | 0.941           | 1.231                   | 68                   | 0.900           | 1.253                   |
| ≥ 0.4                              | 247               | 0.701           | 1.985                   | 369                  | 0.584           | 1.774                   |

Spearman ρ of the weight with the amplitude ratio −0.88 (`v3`) and −0.95 (`size6`), with the noise ratio +0.93 and
+0.91. The flagged cells are the bright ones: their mean image has the tallest peaks.

### 2.3 The other stages

Each changed alone at 2 × 2 (and at 1 × 1 where it applies), with the hot-pixel stage off, against the same
binning with the stage off:

| stage changed                                   | `v3_static`, 1 × 1 | `v3_static`, 2 × 2 | `size6_static`, 1 × 1 | `size6_static`, 2 × 2 |
| ----------------------------------------------- | ------------------ | ------------------ | --------------------- | --------------------- |
| line correction off (`preprocess.lines`)        | −2.1 ± 0.9 %       | −1.5 ± 1.2 %       | −0.8 ± 0.4 %          | −0.9 ± 0.4 %          |
| flicker correction off (`preprocess.flicker`)   | −0.4 ± 0.4 %       | −0.6 ± 0.4 %       | −0.2 ± 0.2 %          | −0.1 ± 0.1 %          |
| ring radii 6 / 10 px instead of 12 / 20 px      | –                  | +0.1 ± 0.1 %       | –                     | +0.1 ± 0.1 %          |
| flatten σ 20 px instead of 10 px (2 × the cell) | –                  | −4.4 ± 1.6 %       | –                     | −1.9 ± 0.7 %          |

- The line and flicker corrections cost the same at both binnings (these sims have neither artifact, so off can
  only help).
- The oracle library's ring is 12 / 20 px at either binning, twice the tissue radius at 2 × 2. Halving it changes
  nothing.
- A wider flatten gives slightly less noise at 2 × 2 (not run at 1 × 1). This is a general property of the
  high-pass, small beside the hot-pixel effect; it is not followed up here.
- The noise map and the trace solve are not separate arms: with the hot-pixel stage off the run is at 1.23–1.25 ×
  the bound at both binnings (section 4), so they lose nothing that depends on the pixel size.
- The engine's 4 px floor on the cell diameter and its 0.6 px blur floor are slow-loop scales; the oracle arms do
  not run the slow loop and show the whole loss and its whole recovery.

## 3. Full runs (cala's own footprints)

Paired per seed, seeds 5–9 (`binning_score.py paired`; its noise is the residual of the event fit, so the values
differ a little from section 2's). "Bounded" is the prototype test of section 5.

| recording      | arms                             | Δ recall       | Δ false cells | Δ false share, pp | noise / amp   | Δ detected < 0.25 | Δ detected 0.25–0.5 | Δ median r (common) |
| -------------- | -------------------------------- | -------------- | ------------- | ----------------- | ------------- | ----------------- | ------------------- | ------------------- |
| `size6_static` | 1 × 1 → 2 × 2, as shipped        | −0.014 ± 0.011 | +13.2 ± 8.2   | +1.93 ± 1.19      | +41.4 ± 2.8 % | −0.019 ± 0.001    | −0.110 ± 0.022      | −0.046 ± 0.004      |
| `v3_static`    | 1 × 1 → 2 × 2, as shipped        | +0.005 ± 0.008 | +11.0 ± 5.0   | +1.48 ± 0.67      | +24.4 ± 3.5 % | −0.086 ± 0.014    | −0.009 ± 0.006      | −0.008 ± 0.002      |
| `size6_static` | 1 × 1 → 2 × 2, stage off in both | +0.002 ± 0.011 | −0.6 ± 2.9    | −0.09 ± 0.42      | +2.0 ± 0.9 %  | −0.003 ± 0.001    | −0.012 ± 0.006      | +0.001 ± 0.001      |
| `v3_static`    | 1 × 1 → 2 × 2, stage off in both | −0.004 ± 0.005 | −0.6 ± 3.2    | −0.08 ± 0.45      | +0.8 ± 0.7 %  | −0.005 ± 0.002    | +0.000 ± 0.004      | +0.001 ± 0.001      |
| `size6_static` | 1 × 1 → 2 × 2, bounded in both   | −0.000 ± 0.011 | +0.4 ± 2.9    | +0.06 ± 0.43      | +2.6 ± 0.9 %  | −0.003 ± 0.001    | −0.012 ± 0.006      | +0.000 ± 0.002      |
| `v3_static`    | 1 × 1 → 2 × 2, bounded in both   | −0.011 ± 0.008 | −1.8 ± 3.1    | −0.24 ± 0.42      | +1.7 ± 1.7 %  | −0.004 ± 0.001    | −0.004 ± 0.005      | +0.001 ± 0.001      |
| `size6_static` | 1 × 1, as shipped → bounded      | −0.004 ± 0.010 | −8.2 ± 4.8    | −1.21 ± 0.72      | −4.9 ± 1.5 %  | +0.026 ± 0.005    | +0.007 ± 0.006      | +0.005 ± 0.001      |
| `v3_static`    | 1 × 1, as shipped → bounded      | −0.001 ± 0.005 | +1.0 ± 2.6    | +0.14 ± 0.37      | −0.1 ± 0.7 %  | +0.005 ± 0.003    | +0.001 ± 0.003      | +0.000 ± 0.001      |
| `size6_static` | 1 × 1 as shipped → 2 × 2 bounded | −0.005 ± 0.011 | −7.8 ± 5.6    | −1.15 ± 0.85      | −2.5 ± 1.3 %  | +0.023 ± 0.004    | −0.005 ± 0.010      | +0.005 ± 0.002      |
| `v3_static`    | 1 × 1 as shipped → 2 × 2 bounded | −0.013 ± 0.010 | −0.8 ± 2.7    | −0.10 ± 0.37      | +1.7 ± 1.4 %  | +0.002 ± 0.003    | −0.004 ± 0.007      | +0.001 ± 0.001      |

- By the earlier note's rule (recall ≥ −0.02, false share ≤ +1 pp, noise ≤ +10 %, events of 0.25–0.5 ≥ −0.03,
  median r ≥ −0.01), 2 × 2 is **acceptable on both static V4 points** once the hot-pixel stage stops taking cell
  peaks, with the stage off or with the bounded test. Both were "not acceptable" as shipped.
- The extra false cells of 2 × 2 (+11 and +13) go with the noise: they were cells split or duplicated around
  overwritten peaks.
- On 6 px cells the bounded test is also better than the shipped one at 1 × 1: 8 fewer false cells of about 700,
  5 % less noise.
- The stage off and the bounded test give the same results within the CIs (these sims have no defects to repair).

**With motion** (`v3_motion`, 10 → 5 px cells, seeds 5–9, the app's rigid registration and online flat field):

| arms                             | Δ recall       | Δ false cells | Δ false share, pp | noise / amp   | Δ detected < 0.25 | Δ detected 0.25–0.5 | Δ median r (common) |
| -------------------------------- | -------------- | ------------- | ----------------- | ------------- | ----------------- | ------------------- | ------------------- |
| 1 × 1 → 2 × 2, as shipped        | +0.001 ± 0.011 | +142.8 ± 25.5 | +14.37 ± 2.63     | +46.4 ± 8.7 % | −0.079 ± 0.005    | −0.109 ± 0.016      | −0.029 ± 0.007      |
| 1 × 1 → 2 × 2, bounded in both   | −0.020 ± 0.007 | −5.6 ± 13.2   | −0.57 ± 1.59      | +3.4 ± 1.7 %  | −0.011 ± 0.002    | −0.009 ± 0.003      | −0.001 ± 0.001      |
| 2 × 2, as shipped → bounded      | −0.017 ± 0.009 | −164.6 ± 15.8 | −16.93 ± 1.48     | −28.9 ± 4.1 % | +0.075 ± 0.005    | +0.096 ± 0.016      | +0.028 ± 0.007      |
| 1 × 1, as shipped → bounded      | +0.004 ± 0.013 | −16.2 ± 10.6  | −1.99 ± 1.34      | +0.8 ± 1.4 %  | +0.007 ± 0.002    | −0.001 ± 0.005      | −0.000 ± 0.001      |
| 1 × 1 as shipped → 2 × 2 bounded | −0.016 ± 0.017 | −21.8 ± 10.1  | −2.56 ± 1.25      | +3.9 ± 2.2 %  | −0.004 ± 0.003    | −0.010 ± 0.004      | −0.001 ± 0.001      |

- **The extra false cells of 2 × 2 with motion, which the earlier note left unexplained, are the hot-pixel stage
  too.** The flagged pixels are fixed to the sensor while the tissue moves under them, so each overwritten pixel
  would cut a moving hole into the cells it crosses: a residual on a matched cell's footprint that follows the frame
  shift, which is what that note measured on those false cells (class `dup`, trace R² on the shift). With the
  bounded test 2 × 2 has 6 fewer false cells than 1 × 1 instead of 143 more.
  The mechanism itself was not measured, only the count.
- The shipped test costs 16 false cells of about 800 at 1 × 1 with motion as well.
- A recall cost remains at 2 × 2 with the test fixed (−0.020 ± 0.007 here, −0.011 ± 0.008 static). It is small,
  it is on the 10 → 5 px cells only, and nothing here explains it; the slow loop's px-fixed scales that the
  earlier note lists (blur floor, coarse detection grid) are the candidates.
- With the bounded test, 2 × 2 with motion meets four of the five criteria and sits on the fifth (recall
  −0.020 ± 0.007 against a bound of −0.02): from "not acceptable" to the margin of acceptable. The stage-off arm
  was not run with motion.

## 4. 2 × 2 subsampled frames

Read-1-skip-1 in both directions (section 1): each kept pixel has the full frame's noise and a quarter of the
frame's pixels remain, so a cell's photon count falls fourfold and the bound on noise over amplitude doubles. The
comparison is with that bound and with the matched filter on the same frames, not with 1 × 1.

Exact footprints, seeds 5–9. White noise over amplitude, median over cells, and the run over the bound (per-cell
median, mean ± SD over seeds):

| recording      | frames                         | bound  | cala, white part | cala over bound |
| -------------- | ------------------------------ | ------ | ---------------- | --------------- |
| `v3_static`    | 1 × 1, stage off               | 0.0287 | 0.0355           | 1.247 ± 0.007   |
| `v3_static`    | 2 × 2 binned, stage off        | 0.0296 | 0.0359           | 1.226 ± 0.007   |
| `v3_static`    | 2 × 2 subsampled, as shipped   | 0.0575 | 0.0910           | 1.355 ± 0.023   |
| `v3_static`    | 2 × 2 subsampled, stage off    | 0.0575 | 0.0705           | 1.240 ± 0.006   |
| `v3_static`    | 2 × 2 subsampled, bounded test | 0.0575 | 0.0705           | 1.240 ± 0.006   |
| `size6_static` | 1 × 1, stage off               | 0.0519 | 0.0644           | 1.251 ± 0.008   |
| `size6_static` | 2 × 2 binned, stage off        | 0.0540 | 0.0657           | 1.229 ± 0.007   |
| `size6_static` | 2 × 2 subsampled, as shipped   | 0.1036 | 0.2053           | 1.864 ± 0.048   |
| `size6_static` | 2 × 2 subsampled, stage off    | 0.1036 | 0.1283           | 1.249 ± 0.008   |
| `size6_static` | 2 × 2 subsampled, bounded test | 0.1036 | 0.1284           | 1.250 ± 0.008   |

- The bound doubles (×2.00 on both recordings), and cala stays at 1.24–1.25 × the bound: on subsampled frames it
  is as efficient as at full resolution, once the hot-pixel stage is fixed. As shipped it is 9 % (10 px cells) and
  49 % (6 px cells) worse than that.
- The 25 % above the bound at every sampling is the price of the unknown background and the neighbours (the
  high-pass and the ring are estimated from the same frame); it does not depend on the pixel size.
- The plain matched filter of the earlier note (`binning_checks.py mf`, true footprints on raw frames) gives a
  noise over amplitude of 0.100 → 0.121 and 0.088 → 0.111 on subsampled `v3_static` seeds 5 and 6. It is not
  white-noise limited (background and neighbours dominate it), so it is not a ceiling: cala's total noise over
  amplitude on the same frames is 0.076 (seeds 5 and 6, bounded test).

Against 1 × 1 as shipped (`binning_noise.py paired` for the first two columns, `binning_score.py paired` for the
rest; "oracle" = exact footprints, "full" = cala's own):

| recording      | run    | subsampled arm | noise / amp     | white part      | Δ recall       | Δ false cells | Δ detected 0.25–0.5 | Δ detected ≥ 0.5 | Δ median r (common) |
| -------------- | ------ | -------------- | --------------- | --------------- | -------------- | ------------- | ------------------- | ---------------- | ------------------- |
| `v3_static`    | oracle | as shipped     | +116.6 ± 10.4 % | +154.4 ± 11.3 % | –              | –             | −0.232 ± 0.033      | −0.046 ± 0.010   | −0.074 ± 0.011      |
| `v3_static`    | oracle | bounded test   | +70.8 ± 1.4 %   | +97.0 ± 2.2 %   | –              | –             | −0.162 ± 0.022      | −0.032 ± 0.006   | −0.042 ± 0.005      |
| `size6_static` | oracle | as shipped     | +182.8 ± 2.1 %  | +199.8 ± 4.1 %  | –              | –             | −0.679 ± 0.021      | −0.198 ± 0.022   | −0.244 ± 0.008      |
| `size6_static` | oracle | bounded test   | +77.9 ± 5.0 %   | +87.4 ± 5.9 %   | –              | –             | −0.309 ± 0.025      | −0.094 ± 0.014   | −0.098 ± 0.009      |
| `v3_static`    | full   | as shipped     | +132.8 ± 8.0 %  |                 | −0.080 ± 0.015 | +21.0 ± 8.5   | −0.186 ± 0.026      | −0.012 ± 0.003   | −0.063 ± 0.007      |
| `v3_static`    | full   | bounded test   | +86.0 ± 3.8 %   |                 | −0.088 ± 0.016 | −2.8 ± 2.4    | −0.132 ± 0.018      | −0.007 ± 0.003   | −0.038 ± 0.003      |

- With the stage off in both arms the white part is +98.2 ± 1.7 % (`v3_static`) and +99.3 ± 1.5 % (`size6_static`):
  the factor 2 of the photon count. The total rises less (+72 and +88 %) because the part of the noise that is not
  white (neighbours, background) does not grow.
- The full runs' noise column is the event fit's (section 3) and is on the cells found in both arms. Subsampling
  loses 8–9 % of the detectable cells whichever test is used (the dim ones, now under twice the noise); the shipped
  test adds 21 false cells and the bounded test none.
- What subsampling costs is therefore the physics: half the SNR per cell, and with it a share of
  mid-size events above 3 SD that is 0.16 (10 px cells) to 0.31 (6 px cells) lower. Nothing more can be recovered in cala's trace estimate. Averaging 2 × 2 before the link instead of
  skipping (on the sensor if its binned read-out is usable, or in the DAQ), where the bandwidth allows, would keep
  the factor 2.

## 5. The fix: bound the hot-pixel test by the optics

### 5.1 Why the test fails, and the rule

The detector's module doc says the 5 × 5 median "follows the vignette, cells and vessels (all wider than one
pixel)". That holds when a cell is much wider than the 5 px window. A cell of 3–5 px half-max diameter has a
centre pixel that stands above the median of its 5 × 5 neighbourhood by a quarter of its brightness, far beyond
5 σ of the pixel-scale texture. The 5 px window is a length fixed in pixels that assumes a cell size.

A defect and a cell differ in one physical way: the cell's light passed through the optics. A point source imaged
with a Gaussian point-spread function of σ puts at least a known share of its peak excess on the eight
neighbours of the peak pixel. Measured above the median of the 16 pixels of the 5 × 5 ring, with the neighbours'
median: 0.58 for σ = 1.5 px (V4 at full frame), 0.28 for σ = 0.75 px (V4 at 2 × 2). Anything wider than a point,
or off the pixel centre, puts more there. So:

```text
excess beyond optics = (pixel − ring median) − max(neighbour median − ring median, 0) / share(σ_psf)
```

and the pixel is hot only if that, too, exceeds the same k · σ threshold (mirrored for cold pixels). A defect's
neighbours carry none of its excess, so it passes; a cell peak does not. The only scale is the point-spread σ in
pixels of the frame, which the params already derive from µm (`scales.psf_sigma_um` and the optics), so it follows
binning and subsampling by itself. No footprint size enters.

The prototype is `HotPixelMap::detect_psf_bounded` in `preprocess/hot_pixels.rs`, a second entry point beside
`detect`, with a unit test. The pipeline does not call it; `detect`, the config and the state format are unchanged.

### 5.2 False flags and traces

Flags on sims with no defects (seeds 5–9, mean; hot + cold):

| recording      | frames           | plain test | bounded test |
| -------------- | ---------------- | ---------- | ------------ |
| `v3_static`    | 1 × 1            | 2,231      | 9            |
| `v3_static`    | 2 × 2 binned     | 4,647      | 33           |
| `v3_static`    | 2 × 2 subsampled | 4,565      | 47           |
| `size6_static` | 1 × 1            | 3,764      | 12           |
| `size6_static` | 2 × 2 binned     | 3,528      | 46           |
| `size6_static` | 2 × 2 subsampled | 3,644      | 78           |

Exact footprints, noise over amplitude against 1 × 1 as shipped: 2 × 2 with the bounded test −2.7 ± 1.2 %
(`v3_static`) and −5.9 ± 2.1 % (`size6_static`), the same as with the stage off (−2.8 and −5.9 %); 1 × 1 with the
bounded test −0.7 ± 0.6 % and −5.7 ± 2.5 %. Full runs: section 3.

### 5.3 Does it still find real defects?

Injected defects (`--inject-hot 400:E`: 400 pixels with a constant excess, 100 at each of four levels; seeds 5–9,
share found). On binned frames the excess is a quarter of the sensor pixel's, as the block mean dilutes it.

| recording      | frames           | test    | 3 (0.75) grey levels | 6 (1.5) | 12 (3) | 24 (6) |
| -------------- | ---------------- | ------- | -------------------- | ------- | ------ | ------ |
| `v3_static`    | 1 × 1            | plain   | 89 %                 | 100 %   | 100 %  | 100 %  |
| `v3_static`    | 1 × 1            | bounded | 77 %                 | 99 %    | 100 %  | 100 %  |
| `v3_static`    | 2 × 2 subsampled | plain   | 66 %                 | 96 %    | 100 %  | 100 %  |
| `v3_static`    | 2 × 2 subsampled | bounded | 34 %                 | 85 %    | 95 %   | 98 %   |
| `v3_static`    | 2 × 2 binned     | plain   | 7 %                  | 12 %    | 79 %   | 97 %   |
| `v3_static`    | 2 × 2 binned     | bounded | 0 %                  | 0 %     | 51 %   | 85 %   |
| `size6_static` | 1 × 1            | plain   | 91 %                 | 100 %   | 100 %  | 100 %  |
| `size6_static` | 1 × 1            | bounded | 81 %                 | 100 %   | 100 %  | 100 %  |
| `size6_static` | 2 × 2 subsampled | plain   | 77 %                 | 100 %   | 100 %  | 100 %  |
| `size6_static` | 2 × 2 subsampled | bounded | 49 %                 | 96 %    | 99 %   | 100 %  |
| `size6_static` | 2 × 2 binned     | plain   | 7 %                  | 8 %     | 86 %   | 100 %  |
| `size6_static` | 2 × 2 binned     | bounded | 0 %                  | 0 %     | 63 %   | 95 %   |

(Levels in brackets are the excess in the binned frame.)

- At 1 × 1 the bounded test loses only at the faintest level. On subsampled frames it loses 4–15 % at 6–12 grey
  levels; on binned frames it loses a third of what the plain test finds at 3 grey levels in the binned frame.
  The cause is the division by the share: at σ = 0.75 px the neighbours' texture counts 3.6-fold against the pixel.
- For scale: the defects the plain test finds on the workshop recording have 9.5–30 grey levels of excess (median 14) at 1 × 1.

The workshop CA1 recording (V4, 600 px, first 300 frames; `qc_eval real ... --hot-dump`):

| frames            | plain test: flagged | of them on a 1 × 1 defect | bounded test: flagged | of them on a 1 × 1 defect |
| ----------------- | ------------------- | ------------------------- | --------------------- | ------------------------- |
| 1 × 1             | 116 (103 hot)       | –                         | 90 (84 hot)           | –                         |
| 2 × 2 (`--bin 2`) | 407                 | 34                        | 22                    | 21                        |

- At 1 × 1 the plain test's flags are single pixels (115 connected groups for 116 px): sensor defects. The bounded
  test keeps 84 of the 103 hot ones; the 19 it drops are the faintest (median excess 10.4 grey levels against 14.9
  for those kept).
- At 2 × 2 the plain test flags 373 pixels that hold no 1 × 1 defect. The earlier note's workshop run at 2 × 2
  ran with those pixels overwritten.
- No 2 × 2 subsampled real recording was at hand; a V4 file saved at 304 px would be one.

### 5.4 What an unrepaired defect costs under motion

The stage exists because a defect registered with the tissue smears along the motion path. `v3_motion`, seeds 5–7,
with 400 injected defects (3, 6, 12 and 24 grey levels at 1 × 1; a quarter of that at 2 × 2), against the run with
the bounded test and no defects:

| frames | defects, bounded test | defects, stage off (none repaired) | defects, plain test |
| ------ | --------------------- | ---------------------------------- | ------------------- |
| 1 × 1  | +7.0 ± 13.8           | +8.7 ± 2.9                         | +19.3 ± 18.6        |
| 2 × 2  | −0.3 ± 16.0           | +2.7 ± 11.2                        | +170.7 ± 46.0       |

(Δ false cells of about 800; recall, noise and detection are within their CIs in every arm but the last, which
repeats the 2 × 2 loss of section 3.)

- Leaving all 400 defects in the frames costs about 9 false cells at 1 × 1 and nothing measurable at 2 × 2. The
  defects the bounded test misses (the faintest quarter at 1 × 1; two thirds at 2 × 2, where the block mean has
  already diluted them) cost nothing measurable.
- On these sims a missed defect is therefore far cheaper than a flagged cell peak. Three seeds, one defect
  density, rigid motion of the sims' size: an indication, to be repeated in the adoption run.

### 5.5 Proposal

1. Replace the hot-pixel test by the bounded one in the pipeline, with σ from `scales.psf_sigma_px` (already
   resolved from µm and the optics; the stage sits before registration, on the frame's own grid, which is the grid
   that σ is in). No new parameter, no size cap, no footprint assumption.
2. That changes results at 1 × 1 as well (a gain of up to 6 % in trace noise on small cells, 16 fewer false
   cells with motion, a few faint defects no longer repaired), so it needs the usual paired run on the standard
   arms, with injected defects (`--inject-hot`) in one of them, since the sims have none.
3. The faint-defect loss is the open design point. Ignoring the first σ of the neighbours' excess before dividing
   by the share was tried on a Python copy of the detector (seed 5 mean images): at 3 grey levels on binned frames
   it finds 50 % instead of 32 % of the defects and flags 45 instead of 10 cell pixels, a small gain for a second
   constant, so it is not in the prototype. Not tried: time. A defect's excess does not follow the tissue (it stays
   on the sensor pixel when the frame moves, and it does not rise with a cell's transients).
4. Until that lands, 2 × 2 binned or subsampled V4 recordings lose trace SNR on bright small cells, and so does
   any recording whose cells are below about 6 px.

`--hot-pixels`, `--hot-dump`, `--inject-hot` and `--oracle-ring` are probes for this question. Adopting the
bounded test makes `--hot-pixels psf` and `detect_psf_bounded`'s separate entry point obsolete (it becomes
`detect`); dropping it deletes both. `--hot-pixels off` and `--inject-hot` stay as long as this note's arms are
to be reproducible, and go in the PR that concludes the binning work.

## Reproduce

```bash
source ~/Projects/cala-data/sims.env
export OUT=~/Projects/cala-data/runs/binning-snr BIN=$OUT/bin/qc_eval-snr2   # cargo build --release --example qc_eval
S=tools/cala-eval/spatial_binning.sh
D2=1 $S prep v3_static_s5 ... size6_static_s5 ... v3_motion_s5 ...   # D2=1 also writes the subsampled <name>_d2
printf '%s\n' v3_static_s5:o1 v3_static_s5:o2nh ... | xargs -P 6 -n 1 $S run
# variants: o1 o2 o1nh o2nh o1psf o2psf o1nhl o2nhl o1nhf o2nhf o2nhr o2nhg od2 od2nh od2psf
#           b1nh b2nh b1psf b2psf d2 d2psf  h1 h1psf h2 h2psf hd2 hd2psf (400 frames, injected defects)
#           b1i b1inh b1ipsf b2i b2inh b2ipsf (v3_motion with injected defects)
$S score
$MINISIM_PY tools/cala-eval/binning_score.py paired $OUT/score --pair b1:b2 --pair b1nh:b2nh --pair b1:b2psf ...
$MINISIM_PY tools/cala-eval/binning_noise.py cells $OUT/noise <label>=<run>=<sim> ...
$MINISIM_PY tools/cala-eval/binning_noise.py paired $OUT/noise --pair o1:o2 --pair o1nh:o2nh --pair o1:od2psf ...
$MINISIM_PY tools/cala-eval/binning_noise.py dose $OUT/noise v3_static_s5_o1 v3_static_s5_o2
$MINISIM_PY tools/cala-eval/binning_noise.py bound $OUT/noise <label>=x=<sim> ...
$BIN real <workshop raw> <out> --frames 300 --settle-frames 0 --fps 20 --bin 2 --scope miniscope-v4 --hot-dump [--hot-pixels psf]
```

Runs and scores: `~/Projects/cala-data/runs/binning-snr/` (lab Mac). The binned and subsampled videos were deleted
after scoring; `prep` rebuilds them.

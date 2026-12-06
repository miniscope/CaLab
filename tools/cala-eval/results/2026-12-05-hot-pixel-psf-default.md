# The hot-pixel test bounded by the optics as cala's only detector (5 Dec 2026)

`results/2026-12-05-binning-trace-noise.md` found that the hot-pixel test (warm-up mean 5 σ above the 5 × 5
median) flags the peaks of cells 3–6 px wide. The flagged pixels are then replaced by a neighbour median in every
frame. That note prototyped a test bounded by the optics (`qc_eval --hot-pixels psf`): a pixel is hot or cold only
beyond what its eight neighbours allow for a point source of the run's point-spread σ (`scales.psf_sigma_px`). This
note covers making it the only detector, in the app and in `qc_eval`. The cost is accepted: very faint defects, a few
grey levels above the texture, are no longer repaired.

## Answers

- **Standard arms, 1 × 1, seeds 5–9, paired.** Small cells gain (`size6_static`: −8.2 false cells, −4.9 % trace noise
  over amplitude, +2.6 pp of small events detected). Motion has fewer false cells (`v3_motion`: −16.2). Recall, trace r
  and noise do not change measurably on `v3_static`, `v3_motion` or gt110 `motion`.
- **One loss, unexplained: gt110 `static` recall −0.013 ± 0.009.** It is negative on every seed (4–13 fewer matched
  units of about 510). The branch flags no pixel there, so it equals the stage off. The plain test flags 175–387
  tissue pixels on these sims, which have no sensor defects, and that helped recall a little. The units lost are faint
  (median matched-filter SNR 2.8 against 4.8 for all detectable units) and mostly far from any flagged pixel. False
  cells −3.2 ± 4.2, noise and trace r unchanged.
- **Faint defects.** 400 injected defects (`v3_motion`, seeds 5–9) at 3 grey levels: 76 % found against 87 %. From
  6 grey levels: 100 % both. With the defects in, the branch has −10.2 ± 13.0 false cells against main, and the
  defects it leaves cost +4.8 ± 6.9 false cells (within the CI).
- **Workshop CA1 recording.** Flagged pixels: 90 against 116 at 1 × 1, and 22 against 407 at 2 × 2 (21 of the 22 lie
  on a 1 × 1 defect, binning note). Agreement with Minian (a reference, not ground truth) moves by −8 matched units of
  708 at both binnings. The 1 × 1 runs agree with each other at r ≥ 0.5 on 703 of 767 / 771 cells (footprint r 0.984,
  trace r 0.982).
- **A known property.** A point source exactly as sharp as the point-spread function can lose one diagonal flank
  pixel next to its peak: that pixel's neighbour median falls on the source's dim side. Peaks are never flagged at any
  size from the point-spread function up. A blob 1.25 × that width or wider is not flagged at all (unit test). Cells
  are wider than that, so the detector stays as measured.

## 1. What changed

- `HotPixelMap::detect` is the bounded test; `HotPixelConfig.psf_sigma_px` comes from the params' point-spread σ (px
  of the frame the map is detected on). No new parameter.
- The preprocess state (kept in saved results for replay) stores that σ: format version 4. Versions 2 and 3 still
  load, with the default σ, and apply their stored flag image.
- The run record's `tunables.hotPixels.test` is `psf-bounded`. Older records lack it; their runs used the plain test.
  Neither the params fingerprint nor `engine_version` would show the change.
- `qc_eval --hot-pixels psf` is accepted and runs the default, so the binning notes' `psf` arms still reproduce.
  `--hot-pixels off`, `--hot-dump` and `--inject-hot` stay as measurement flags. They go in the PR that concludes the
  binning work. The plain test reproduces only with a binary built at or before commit a41eebff.

## 2. What ran

- **Arms.** The shipped app arm with Extract on the file (`spatial_binning.sh`, variant `b1`, plus `b1i` with
  `--inject-hot 400:3`). Microscope preset `miniscope-v4`, seeds 5–9, 9,600 frames.
- **Binaries.** Base: `qc_eval` at a41eebff (main with the prototype flag; no flag = the plain test). Branch: this
  change, with no flag.
- **Reuse, verified byte for byte** (`final.tsv`, `footprints.bin`, `dump_signed.f32`, `cells_pass2.tsv`,
  `hot_flags.u8`):
  - The base binary reproduces the binning notes' `b1` runs on `v3_static_s5` and `v3_motion_s5`.
  - The branch reproduces their `b1psf` runs on the same two sims.
  - The workshop 300-frame flag maps (1 × 1 and 2 × 2) are identical to the prototype's.
  - The full workshop base runs are identical to the binning evaluation's.

  So those notes' `b1` / `b1psf` runs (`v3_static`, `size6_static`, `v3_motion`) and `b1i` / `b1ipsf` (`v3_motion`,
  seeds 5–7) are reused. Every gt110 run, seeds 8–9 of the injected arm and the workshop branch runs are new.

- **Scoring.** `binning_score.py score` / `paired` (detection, noise over amplitude on quiet frames, event detection
  by size, trace r on units matched in both arms), and `binning_score.py workshop` against Minian. All footprints are
  binned to 300 px for that comparison. Paired per seed, mean ± 95 % t-CI.

## 3. Results

Main (plain test) → branch (bounded test), 1 × 1, seeds 5–9:

| recording      | Δ recall       | Δ false cells | Δ false passing QC | noise / amp change | Δ detected < 0.25 | Δ detected 0.25–0.5 | Δ median r (common) |
| -------------- | -------------- | ------------- | ------------------ | ------------------ | ----------------- | ------------------- | ------------------- |
| `v3_static`    | −0.001 ± 0.005 | +1.0 ± 2.6    | +0.4 ± 2.9         | −0.1 ± 0.7 %       | +0.005 ± 0.003    | +0.001 ± 0.003      | +0.0003 ± 0.0006    |
| `size6_static` | −0.004 ± 0.010 | −8.2 ± 4.8    | −5.0 ± 3.8         | −4.9 ± 1.5 %       | +0.026 ± 0.005    | +0.007 ± 0.006      | +0.0049 ± 0.0009    |
| `v3_motion`    | +0.004 ± 0.013 | −16.2 ± 10.6  | −16.0 ± 10.9       | +0.8 ± 1.4 %       | +0.007 ± 0.002    | −0.001 ± 0.005      | −0.0001 ± 0.0012    |
| gt110 `static` | −0.013 ± 0.009 | −3.2 ± 4.2    | −2.2 ± 2.2         | +0.4 ± 1.7 %       | −0.003 ± 0.004    | −0.005 ± 0.004      | −0.0003 ± 0.0007    |
| gt110 `motion` | +0.003 ± 0.002 | +3.6 ± 4.7    | +1.6 ± 2.6         | −0.3 ± 0.7 %       | −0.002 ± 0.003    | −0.002 ± 0.004      | −0.0001 ± 0.0011    |

Flagged pixels per recording on the defect-free sims fall from 2,200–4,600 to 9–78 (`v3`, `size6`; binning note)
and from 92–404 to 0 (gt110).

### 3.1 Injected defects (`v3_motion`, 400 defects, 100 at each of 3, 6, 12 and 24 grey levels)

| seed | main: found at 3 / 6 / 12 / 24 | branch: found at 3 / 6 / 12 / 24 |
| ---- | ------------------------------ | -------------------------------- |
| 5    | 90 / 100 / 100 / 100           | 74 / 100 / 100 / 100             |
| 6    | 85 / 100 / 100 / 100           | 78 / 100 / 100 / 100             |
| 7    | 87 / 100 / 100 / 100           | 78 / 100 / 100 / 100             |
| 8    | 83 / 100 / 100 / 100           | 74 / 100 / 100 / 100             |
| 9    | 90 / 100 / 100 / 100           | 77 / 100 / 100 / 100             |

| arms (seeds 5–9)                        | Δ recall       | Δ false cells | noise / amp change |
| --------------------------------------- | -------------- | ------------- | ------------------ |
| main with defects → branch with defects | −0.001 ± 0.009 | −10.2 ± 13.0  | −0.3 ± 2.5 %       |
| branch, no defects → with defects       | −0.002 ± 0.006 | +4.8 ± 6.9    | −0.3 ± 1.2 %       |
| main, no defects → with defects         | +0.003 ± 0.014 | −1.2 ± 10.6   | +0.4 ± 2.0 %       |

On the workshop recording, the defects the plain test finds have 9.5–30 grey levels of excess at 1 × 1 (binning
note). The bounded test drops the 19 faintest of its 103 hot pixels.

### 3.2 Workshop CA1 recording against Minian (18,000 frames, motion on)

| run                  | cells | pass QC | Minian units matched, r ≥ 0.5 | r ≥ 0.7 | median footprint r | median trace r with Minian |
| -------------------- | ----- | ------- | ----------------------------- | ------- | ------------------ | -------------------------- |
| main 1 × 1           | 767   | 666     | 567                           | 530     | 0.948              | 0.807                      |
| branch 1 × 1         | 771   | 668     | 559                           | 524     | 0.948              | 0.812                      |
| main 2 × 2 (binned)  | 702   | 638     | 554                           | 502     | 0.916              | 0.809                      |
| branch 2 × 2         | 715   | 636     | 546                           | 488     | 0.905              | 0.800                      |
| main vs branch 1 × 1 | –     | –       | 703 cells matched             | 691     | 0.984              | 0.982                      |
| main vs branch 2 × 2 | –     | –       | 646 cells matched             | 624     | 0.981              | 0.977                      |

One run per arm; no seed spread is available on real data, so an 8-unit change in agreement with a reference that
has missing and wrong cells is not a measured loss.

## 4. Open

- The gt110 `static` recall loss: the plain test's removal of 175–387 tissue pixels helps there, and the mechanism
  is not known. It does not appear on the V4-calibrated `v3` arms.
- A cala binning option is the next step (its own PR). With this test, 2 × 2 passes the binning note's
  acceptability rule on both static V4 arms.

## Reproduce

```bash
source ~/Projects/cala-data/sims.env
H=~/Projects/cala-data/runs/hot-pixel-psf S=tools/cala-eval/spatial_binning.sh
# qc_eval-base: built at a41eebff; qc_eval-branch: built from this change (cargo build --release --example qc_eval)
BIN=$H/bin/qc_eval-base OUT=$H $S run static_s5:b1 ... motion_s9:b1 v3_motion_s8:b1i v3_motion_s9:b1i workshop:b1 workshop:b2
BIN=$H/bin/qc_eval-branch OUT=$H/branch $S run static_s5:b1 ... motion_s9:b1 v3_motion_s8:b1i v3_motion_s9:b1i workshop:b1 workshop:b2
$MINISIM_PY tools/cala-eval/binning_score.py score $H/score <label>=<run>=<sim> ...   # branch runs labelled <variant>psf
$MINISIM_PY tools/cala-eval/binning_score.py paired $H/score --pair b1:b1psf --pair b1i:b1ipsf --pair b1psf:b1ipsf --pair b1:b1i
$MINISIM_PY tools/cala-eval/binning_score.py workshop --minian <minian_out> --run main1=$H/runs/workshop_b1 \
  --run main2=$H/runs/workshop_b2 --run br1=$H/branch/runs/workshop_b1 --run br2=$H/branch/runs/workshop_b2
```

Runs, scores and per-seed tables: `~/Projects/cala-data/runs/hot-pixel-psf/` (lab Mac). The `v3`, `size6` and
seed 5–7 injected runs are in `~/Projects/cala-data/runs/binning-snr/`.

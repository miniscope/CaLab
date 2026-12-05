# Extract on factors per true event: missed or scaled, footprint retention, and the projected Gram (5 Dec 2026)

Question: in a factor window where a cell is not very active, does Extract on factors **miss** the cell's weak
events (gone, not distinguishable from noise) or **pick up most of them, scaled down** more than its large ones?
And is the shrinkage the cell's footprint retention rᵢw (the share of its filtered column inside the window's kept
subspace), which a solve with the projected Gram would undo?

## Answers

**Mostly kept but scaled down, by a gain that varies per cell-window over nearly the whole 0–1 range (median near a half); enough to drop a large share below detection.** Per true
event (5 sim seeds, 3 arms, 330,615 events), with one detection rule on both routes (amplitude ≥ 3 σ of the route's
own residual):

| arm          | events 0.1–0.25 in weak windows: factor/replay (sums) | detected, replay → factor | 0.25–0.5, weak: factor/replay | detected    | events ≥ 0.5 (any window): factor/replay |
| ------------ | ----------------------------------------------------- | ------------------------- | ----------------------------- | ----------- | ---------------------------------------- |
| gt110 static | 0.43 ± 0.04                                           | 0.65 → 0.30               | 0.62 ± 0.03                   | 0.91 → 0.69 | 0.92–0.97                                |
| gt110 motion | 0.51 ± 0.03                                           | 0.60 → 0.33               | 0.70 ± 0.02                   | 0.87 → 0.71 | 0.94–0.97                                |
| ctl          | 0.39 ± 0.04                                           | 0.59 → 0.23               | 0.57 ± 0.04                   | 0.91 → 0.66 | 0.89–0.95                                |

- The amplitude of a small event in a weak window is a fraction of replay's that varies from window to window, with
  no spike at 0 beyond noise. The per cell-window gain (slope of the factor trace on the truth within the window, over replay's) in
  weak windows has median 0.46 (ctl), 0.52 (static) and 0.62 (motion), and a lower tail: 13–23 % of weak
  cell-windows keep less than a quarter of the signal (`share < 0.25`, 0.20 ± 0.03 static). In those windows the
  events are as good as gone. Its histogram (0.1 bins) is broad and roughly flat from 0.2 to 1.0, highest at
  0.3–0.6 on ctl and static and at 0.6–1.0 on motion, with no separate group at 0: neither "a few windows lose
  everything, the rest keep it" nor "all are halved".
- Because the gain is often about one half, an event that replay detects at 1–2× threshold falls under it. Of the
  0.1–0.25 events in weak windows that replay detects, the factor route still detects 0.45 ± 0.04 (static),
  0.55 ± 0.05 (motion) and 0.39 ± 0.05 (ctl); of the 0.25–0.5 ones, 0.76 ± 0.02, 0.82 ± 0.03 and 0.72 ± 0.05. Events of at least half the cell's amplitude are kept (96 % against 98 %) at 0.89–0.97 of
  replay's size.
- Single spikes (true size below 0.1) in quiet windows keep 0.29–0.40 of their size, and detection on factors falls
  from 0.09–0.18 to 0.02–0.05. Small events in strong windows keep about 0.8.
- Events found on factors but not on replay are rare (at most 3.6 % of events in any bin), so the factor route does not trade the
  lost events for new ones.
- The median ratio among events detected on both routes (0.90–0.98 in every bin) is a selected statistic: it keeps
  only the events that happened to survive. The ratio of sums over all events (the dashed lines of the figure) is the
  unbiased one.

**rᵢw explains the order but not the size: the ratio is not rᵢw.** Per weak or strong cell-window the factor/replay
gain rises with rᵢw (Spearman 0.90–0.93) but follows gain ≈ 0.44–0.48 + 0.60–0.66·rᵢw, not gain = rᵢw: at rᵢw below
0.1 the gain is 0.30–0.36, about 6× rᵢw; above 0.75 it is 0.98–1.00 against rᵢw ≈ 0.84–0.94. The neighbour-aware
prediction (diagonal of (G − SQ)⁻¹(G̃ − SQ̃)) does no better (slope 0.57–0.63). rᵢw tracks the cell's activity in
the window (median 0.02–0.13 in quiet windows, 0.08–0.27 in weak, 0.73–0.82 in strong) and its brightness (weak
windows: 0.03–0.14 for the dimmest third, 0.34–0.55 for the brightest), and rises a little with neighbour overlap
(Spearman 0.16–0.18). The basis follows the window's activity, as hypothesised, but the cell's real signal keeps more
of itself than the library column does.

**The consistent (projected) Gram does not help.** Solving the deviation with G̃ = FᵀPF (neighbours and ring
included) over-corrects and amplifies noise. With the guard λ = 0.001 traces blow up (σ 4–14× replay's, detection
of even large events 0.3–0.85). With λ = 0.1 the small-event gain returns to about 1 (1.07–1.18 for events below
0.25), but every event is now 15–25 % above truth (replay: 4–8 %), σ doubles, and detection falls below the plain factor route's in
every size bin (0.1–0.25: 0.33–0.39 against 0.42–0.47). With λ = 1 it sits between the two and still detects less.
Total error rises on every arm (λ = 0.1: +0.040 to +0.051; plain factors: −0.002 to +0.002). The over-correction
follows from Test A alone: any correction that divides by rᵢw multiplies by about 1/rᵢw, while the data kept far more
than rᵢw (about 6× at low rᵢw). The probe's arithmetic is checked (gates below) but not end to end: on isolated
cells (largest neighbour overlap < 0.1) with large events at r 0.5–0.75 the λ = 0.001 arm raises amplitudes 1.35–1.39×
over the factor route against 1/rᵢw = 1.52–1.56 (1.04–1.05 against 1.06–1.07 above r 0.9); the shortfall is not
explained.

**Test C: compression raises neighbour overlap and a little leakage.** In the projected Gram the median normalised
overlap of neighbouring cells (|ρ| ≥ 0.05) rises from 0.06–0.10 to 0.17–0.24, most where a cell's retention is low
(min r < 0.1: 0.06–0.09 → 0.26–0.31). On the traces, crosstalk from GT neighbours within 20 px (the residual's fit on
their true traces) rises by 0.007–0.009 of the amplitude (0.13–0.25 on replay). ρ̃ is a library-column quantity, so
it carries the same caveat as rᵢw.

**What it means for factor traces.** Small events in windows where the cell is quiet come out shrunk by a
window-dependent gain (median about a half), not as a missing/present split; QC and downstream event detection will lose a share of them that no
threshold restores, and a per-window correction from library columns (rᵢw or the projected Gram) over-corrects.
A correction would need the retention of the cell's actual signal in the window, not of its library column.

## 1. What ran

- **Runs.** gt110 static and motion, sim seeds 5–9 (`sims-gt110`, 9,600 frames at 20 fps), and ctl seeds 5–9
  (`sims-joint`, two sessions stitched at frame 5,000). Each run fixes the final library of the run that
  `factor_trace_error.sh` reused (branch `results/factor-trace-error`, note `2026-12-04-factor-trace-error.md`, the
  previous study) (`--library`: the QC-noise study's runs for gt110, the `R` run of each Joint pair for
  ctl), extracts on the file (replay) and on factors written by the same run (offset tiling, 600-frame windows,
  today's rank cut), so replay and factor traces come from one run and one library
  (`factor_retention.sh run`). Main at `8bb928b5` plus the probe patch below.
- **Cells.** Every matched row of `final.tsv` (`best_gt` → `gt.tsv` unit).
- **Events** (`factor_retention.py events`). The sims store spike counts per frame (`ground_truth.zarr`, `S`, same
  unit order as `oracle.bin`). A unit's spike frames are grouped into events; a gap over 0.5 s starts a new one. Each
  event's template is its spikes convolved with the spec's kernel (rise 0.05 s, decay 0.7 s). One least-squares
  fit per cell and series, y ≈ Σ_e β_e·k_e + a constant and a slope per factor window, is made for the true calcium and
  for each route, so co-occurring events are nuisance terms of each other and each amplitude is relative to the
  local (window) baseline. The fit of the true calcium has median R² 0.9996.
  - True size = β_e(truth)·max k_e over the cell's amplitude (mean of the true calcium's top 1 % − median).
  - Route amplitude = β_e(route)·max k_e over replay's whole-run scale (y_replay ≈ a·c + b), in the same units, so
    replay's gain on truth is about 1.05 and a factor/replay ratio is a ratio of β.
  - Detection: amplitude ≥ k·σ with **k = 3**, σ = SD of the route's own fit residual over frames where the true
    calcium is below 2 % of the amplitude (the `sd` rule; it sees fast and slow error). Sensitivity: σ = the QC
    estimator, MAD of first differences / 0.6745 / √2, on the same residual (the `mad` rule; fast band only).
    The same rule on both routes.
  - Window activity: the cell's largest true rise over the window median, in amplitudes: quiet < 0.1, weak 0.1–0.5,
    strong ≥ 0.5 (the classes of the previous study). An event belongs to the window of its first spike.
- **Footprint retention** (probe). For cell i and window w, rᵢw = fᵢᵀPfᵢ / fᵢᵀfᵢ, fᵢ the cell's functional (its
  filtered column: support values minus the moat's block constants, over the field of view), P the window's
  linear rebuild operator, P = Σ_k diag(b_k)·W_k(W_kᵀW_k)⁻¹W_kᵀ over the tiles of both offset grids (blend
  weights b_k). The rebuild passes the window mean at gain 1 (`offset` = Fᵀμ), so rᵢw is the gain on the deviation
  from the window mean. `pred` is the diagonal of (G − SQ)⁻¹(G̃ − SQ̃) (G = FᵀF, Q = ring means of F, S = diag(s)):
  the plain factor route's predicted gain on the cell's own deviation with its neighbours and ring included.
- **Consistent-Gram arm (B).** An engine probe, not an analysis script: `footprints.bin` lacks the moat blocks,
  ring terms and the solver's curvature rule, so a script could not reproduce the solve. Per window the probe
  solves the deviation with the projected terms and adds back what P removed of the cells' light, so the unchanged
  engine (non-negativity on the traces, ring background) sees the frame route's functionals:
  - (G̃ − S Q̃ + λ·diag(G − S Q)) Δĉ = (z_c − Fᵀμ) − S (z_r − Rᵀμ), with G̃ = FᵀPF, Q̃ = RᵀPF (R: ring means);
  - z'_c = z_c + (G − G̃) Δĉ, z'_r = z_r + (Q − Q̃) Δĉ, then the engine's usual `process_projected`.
  - The mean part keeps the frame-route terms, the deviation uses the full projected Gram (neighbours included),
    and the ring functionals are corrected the same way.
  - Guard λ = 0.001 (`pg0`), 0.1 (`pg1`), 1 (`pg2`), one engine each in the same run.
  - Gates, per run (`pg_check.txt`): with P = I the probe's G and Q equal the library's Gram and ring couplings to
    about 1e-7 and 1e-6 (relative); `P fⱼ` rebuilt through the blend layout and read by the dense functionals equals
    G̃ to about 1e-6. G̃ is not symmetric (blend weights): ‖G̃ − G̃ᵀ‖/‖G̃‖ ≈ 0.07–0.08.
  - Windows that the factor route solves on rebuilt frames (a pixel without data under the library) are solved by
    projection in the probe; they are flagged in `retention.tsv`.
- **Statistics.** Per seed the statistic over cells or events (ratios of sums, not means of ratios); mean and 95 % t-CI
  over the 5 seeds; arms kept apart.

## 2. Results

Mean of seeds; ± is the 95 % t-CI over the 5 seeds. Full tables: `report.md` in the run folder. Leaving out the 6
windows solved on rebuilt frames (5 in ctl_s9, 1 in a motion run) moves no number by more than 0.01.

### 2.1 Per event, by true size (all windows)

Gain = route amplitude over true size (ratio of sums); detected = share of events at ≥ 3 σ (SD rule).

| arm          | size     | events/seed | factor gain (replay ≈ 1.05) | factor/replay | detected replay | detected factor | replay only | factor only |
| ------------ | -------- | ----------: | --------------------------- | ------------- | --------------- | --------------- | ----------- | ----------- |
| gt110 static | < 0.1    |      10,566 | 0.67 ± 0.05                 | 0.63 ± 0.02   | 0.19            | 0.15            | 0.062       | 0.022       |
|              | 0.1–0.25 |         686 | 0.72 ± 0.07                 | 0.67 ± 0.02   | 0.65            | 0.47            | 0.190       | 0.012       |
|              | 0.25–0.5 |       1,225 | 0.82 ± 0.02                 | 0.76 ± 0.02   | 0.92            | 0.79            | 0.128       | 0.001       |
|              | 0.5–1    |       4,598 | 0.98 ± 0.01                 | 0.92 ± 0.01   | 0.98            | 0.96            | 0.020       | 0.000       |
|              | ≥ 1      |       2,079 | 1.01 ± 0.01                 | 0.97 ± 0.01   | 0.99            | 0.99            | 0.001       | 0.000       |
| gt110 motion | < 0.1    |      10,722 | 0.72 ± 0.04                 | 0.68 ± 0.02   | 0.15            | 0.13            | 0.038       | 0.018       |
|              | 0.1–0.25 |         707 | 0.75 ± 0.06                 | 0.72 ± 0.02   | 0.59            | 0.46            | 0.138       | 0.012       |
|              | 0.25–0.5 |       1,212 | 0.88 ± 0.02                 | 0.81 ± 0.01   | 0.88            | 0.79            | 0.095       | 0.004       |
|              | 0.5–1    |       4,685 | 1.00 ± 0.01                 | 0.94 ± 0.01   | 0.98            | 0.96            | 0.016       | 0.000       |
|              | ≥ 1      |       2,083 | 1.02 ± 0.01                 | 0.97 ± 0.00   | 0.99            | 0.99            | 0.001       | 0.000       |
| ctl          | < 0.1    |      15,136 | 0.61 ± 0.02                 | 0.58 ± 0.02   | 0.10            | 0.11            | 0.033       | 0.036       |
|              | 0.1–0.25 |         992 | 0.67 ± 0.05                 | 0.62 ± 0.03   | 0.58            | 0.42            | 0.185       | 0.026       |
|              | 0.25–0.5 |       1,774 | 0.77 ± 0.03                 | 0.72 ± 0.03   | 0.90            | 0.76            | 0.145       | 0.005       |
|              | 0.5–1    |       6,656 | 0.94 ± 0.02                 | 0.89 ± 0.01   | 0.98            | 0.96            | 0.027       | 0.001       |
|              | ≥ 1      |       2,970 | 0.99 ± 0.01                 | 0.95 ± 0.01   | 0.99            | 0.99            | 0.002       | 0.000       |

### 2.2 Per event, by size and the cell's activity in the window

factor/replay (ratio of sums) and detection replay → factor; SD rule, then the MAD (fast-band) rule. Rows with
fewer than 10 events per seed are left out (large events in quiet or weak windows are rare by definition).

| arm          | size     | window | events/seed | factor/replay | detected (SD) | detected (MAD) |
| ------------ | -------- | ------ | ----------: | ------------- | ------------- | -------------- |
| gt110 static | < 0.1    | quiet  |       3,187 | 0.34 ± 0.05   | 0.18 → 0.04   | 0.42 → 0.28    |
|              | < 0.1    | weak   |       1,242 | 0.46 ± 0.04   | 0.18 → 0.11   | 0.41 → 0.39    |
|              | 0.1–0.25 | weak   |         293 | 0.43 ± 0.04   | 0.65 → 0.30   | 0.83 → 0.62    |
|              | 0.25–0.5 | weak   |         523 | 0.62 ± 0.03   | 0.91 → 0.69   | 0.97 → 0.89    |
|              | 0.5–1    | weak   |          53 | 0.89 ± 0.02   | 0.98 → 0.96   | 0.99 → 0.98    |
| gt110 motion | < 0.1    | quiet  |       3,292 | 0.40 ± 0.04   | 0.14 → 0.05   | 0.39 → 0.30    |
|              | < 0.1    | weak   |       1,230 | 0.55 ± 0.03   | 0.14 → 0.11   | 0.40 → 0.40    |
|              | 0.1–0.25 | weak   |         299 | 0.51 ± 0.03   | 0.60 → 0.33   | 0.79 → 0.64    |
|              | 0.25–0.5 | weak   |         503 | 0.70 ± 0.02   | 0.87 → 0.71   | 0.96 → 0.90    |
|              | 0.5–1    | weak   |          57 | 0.91 ± 0.02   | 0.97 → 0.94   | 0.99 → 0.99    |
| ctl          | < 0.1    | quiet  |       4,859 | 0.29 ± 0.02   | 0.09 → 0.02   | 0.19 → 0.18    |
|              | < 0.1    | weak   |       1,735 | 0.43 ± 0.04   | 0.10 → 0.07   | 0.20 → 0.30    |
|              | 0.1–0.25 | weak   |         420 | 0.39 ± 0.04   | 0.59 → 0.23   | 0.69 → 0.54    |
|              | 0.25–0.5 | weak   |         758 | 0.57 ± 0.04   | 0.91 → 0.66   | 0.95 → 0.88    |
|              | 0.5–1    | weak   |          91 | 0.87 ± 0.02   | 0.97 → 0.95   | 0.99 → 0.99    |

In strong windows small events keep 0.77–0.88 and lose little detection. The MAD rule, whose σ sees only the
fast band, flatters the factor route (its fast noise is lower) and halves the loss, but the order is the same.

**Shape of the per-event ratio, no detection filter, weak windows** (quantiles 10/25/50/75/90 %; the replay
amplitude of a 0.1–0.25 event has a noise of about ±0.3 of its size, which widens these):

| arm          | size     | median | q25–q75   | q10–q90    | share < 0.25 |
| ------------ | -------- | ------ | --------- | ---------- | ------------ |
| gt110 static | 0.1–0.25 | 0.41   | 0.21–0.63 | 0.02–0.89  | 0.30 ± 0.04  |
|              | 0.25–0.5 | 0.61   | 0.38–0.85 | 0.20–0.96  | 0.13 ± 0.03  |
| gt110 motion | 0.1–0.25 | 0.51   | 0.30–0.74 | 0.02–0.93  | 0.22 ± 0.05  |
|              | 0.25–0.5 | 0.71   | 0.49–0.91 | 0.29–0.98  | 0.08 ± 0.03  |
| ctl          | 0.1–0.25 | 0.33   | 0.16–0.52 | −0.04–0.79 | 0.39 ± 0.04  |
|              | 0.25–0.5 | 0.54   | 0.32–0.79 | 0.18–0.95  | 0.18 ± 0.04  |

Broad, centred at 0.3–0.7, with no split between 0 and 1 (part of the width is the replay amplitude's noise). Figure: `event_ratio.png` (points: events
detected on both routes; solid lines: ratio of sums over those; dashed: over all events, so the gap is the
selection).

### 2.3 Test A: is the factor/replay gain rᵢw?

Per weak or strong cell-window, the local slope of the factor trace on the truth over replay's (windows where
replay's slope is above 0.2):

| arm          | Spearman(gain, r) | Spearman(gain, pred) | OLS gain on r | gain at r < 0.1 / 0.1–0.25 / 0.25–0.5 / 0.5–0.75 / 0.75–0.9 / > 0.9 (median) |
| ------------ | ----------------- | -------------------- | ------------- | ---------------------------------------------------------------------------- |
| gt110 static | 0.925 ± 0.006     | 0.936 ± 0.004        | 0.44 + 0.66·r | 0.30 / 0.56 / 0.81 / 0.95 / 0.99 / 1.00                                      |
| gt110 motion | 0.900 ± 0.010     | 0.900 ± 0.015        | 0.48 + 0.60·r | 0.35 / 0.55 / 0.81 / 0.95 / 0.99 / 1.00                                      |
| ctl          | 0.921 ± 0.010     | 0.923 ± 0.015        | 0.47 + 0.64·r | 0.36 / 0.65 / 0.85 / 0.97 / 1.00 / 1.00                                      |

Per event (detected on replay) the same: ratio of sums 0.48–0.53 at r < 0.1 (median r 0.04–0.07), 0.62–0.65 at
0.1–0.25, 0.99–1.00 above 0.9.

What rᵢw follows (medians): window class quiet / weak / strong 0.08 / 0.20 / 0.80 (static), 0.13 / 0.27 / 0.82
(motion), 0.02 / 0.08 / 0.73 (ctl). By truth SNR third, weak windows: dim 0.03–0.14, mid 0.08–0.26, bright 0.34–0.55;
strong windows: dim 0.36–0.58, bright 0.91–0.94. Against the cell's largest normalised overlap with a neighbour:
Spearman 0.16–0.18, r higher for strongly overlapped cells (the neighbour's activity keeps shared directions).

Why the gain exceeds rᵢw is open. The gap is about 1.1× at high r and about 6× at r < 0.1, so it is not a fixed
mismatch between the library column and the data's column (that would scale both ends alike). One reading is that
when a cell fires, even weakly, the basis keeps directions of its actual light that the library column only partly
shares; a test would compute rᵢw from the ground-truth footprints filtered the same way.

### 2.4 Test B: the projected Gram

Gain against truth (ratio of sums) and detection (SD rule), per event:

| arm          | size     | replay     | factor     | pg λ 0.001 | pg λ 0.1   | pg λ 1     |
| ------------ | -------- | ---------- | ---------- | ---------- | ---------- | ---------- |
| gt110 static | 0.1–0.25 | 1.07, 0.65 | 0.72, 0.47 | 2.04, 0.14 | 1.15, 0.39 | 0.84, 0.44 |
|              | 0.25–0.5 | 1.08, 0.91 | 0.82, 0.79 | 1.55, 0.37 | 1.22, 0.75 | 0.94, 0.76 |
|              | ≥ 1      | 1.05, 0.99 | 1.01, 0.99 | 1.23, 0.72 | 1.16, 0.99 | 1.07, 0.99 |
| gt110 motion | 0.1–0.25 | 1.05, 0.59 | 0.75, 0.46 | 1.58, 0.20 | 1.18, 0.37 | 0.88, 0.43 |
|              | 0.25–0.5 | 1.08, 0.88 | 0.88, 0.79 | 1.53, 0.49 | 1.24, 0.74 | 0.99, 0.76 |
|              | ≥ 1      | 1.05, 0.99 | 1.02, 0.99 | 1.20, 0.85 | 1.15, 0.98 | 1.07, 0.99 |
| ctl          | 0.1–0.25 | 1.08, 0.58 | 0.67, 0.42 | 1.81, 0.04 | 1.15, 0.33 | 0.80, 0.40 |
|              | 0.25–0.5 | 1.07, 0.90 | 0.77, 0.76 | 2.09, 0.10 | 1.25, 0.70 | 0.90, 0.75 |
|              | ≥ 1      | 1.04, 0.99 | 0.99, 0.99 | 1.28, 0.32 | 1.19, 0.98 | 1.06, 0.99 |

Route σ (SD rule, median over cells, in amplitudes): replay 0.042 / 0.049 / 0.046 (static / motion / ctl), factor
0.039 / 0.045 / 0.038, λ 0.001 0.26 / 0.20 / 0.67, λ 0.1 0.085 / 0.090 / 0.093, λ 1 0.055 / 0.059 / 0.050.

Whole-trace error (as in the previous study, per cell, paired with replay):

| arm          | metric                          | factor − replay  | λ 0.1 − replay | λ 1 − replay   |
| ------------ | ------------------------------- | ---------------- | -------------- | -------------- |
| gt110 static | total                           | +0.0018 ± 0.0002 | +0.043 ± 0.002 | +0.017 ± 0.001 |
|              | fast                            | −0.0060 ± 0.0007 | +0.014 ± 0.001 | −0.002 ± 0.001 |
|              | weak-window scale (replay 1.02) | −0.47 ± 0.01     | +0.12 ± 0.05   | −0.32 ± 0.02   |
| gt110 motion | total                           | −0.0003 ± 0.0003 | +0.040 ± 0.002 | +0.014 ± 0.001 |
|              | fast                            | −0.0067 ± 0.0004 | +0.015 ± 0.001 | −0.002 ± 0.000 |
|              | weak-window scale (replay 1.01) | −0.40 ± 0.02     | +0.16 ± 0.04   | −0.25 ± 0.02   |
| ctl          | total                           | −0.0022 ± 0.0006 | +0.051 ± 0.002 | +0.010 ± 0.002 |
|              | fast                            | −0.0121 ± 0.0011 | +0.019 ± 0.001 | −0.006 ± 0.001 |
|              | weak-window scale (replay 1.02) | −0.50 ± 0.04     | +0.19 ± 0.05   | −0.35 ± 0.03   |

The plain factor route reproduces the previous study (weak-window scale 0.54 / 0.61 / 0.52 of replay; total error
within ±0.002). λ = 0.001 is far worse (total +0.17 to +1.1). Slow error (< 1 Hz), λ 0.1 / λ 1 − replay: +0.040 / +0.019
(static), +0.037 / +0.016 (motion), +0.049 / +0.017 (ctl), against +0.003 to +0.007 on plain factors.
Detection shares carry 95 % CIs of at most ±0.05 over the seeds (full tables in `report.md`).

### 2.5 Test C: neighbour overlap and leakage

| arm          | median overlap, original → projected (all pair-windows) | at min r < 0.1 | share where projected overlap is larger | leakage, factor − replay (replay level) |
| ------------ | ------------------------------------------------------- | -------------- | --------------------------------------- | --------------------------------------- |
| gt110 static | 0.098 → 0.186                                           | 0.092 → 0.280  | 0.88                                    | +0.0085 ± 0.0020 (0.219)                |
| gt110 motion | 0.098 → 0.169                                           | 0.092 → 0.256  | 0.88                                    | +0.0068 ± 0.0022 (0.255)                |
| ctl          | 0.064 → 0.242                                           | 0.061 → 0.307  | 0.87                                    | +0.0075 ± 0.0021 (0.130)                |

ρ = G_ij/√(G_ii G_jj), ρ̃ the same on G̃ (symmetrised), for pairs with |ρ| ≥ 0.05. Leakage: the factor or replay
residual (after the fit on the cell's own truth) regressed on the true traces of GT units within 20 px,
Σ |coefficient × the unit's amplitude| over the cell's amplitude. The projected subspace makes neighbours far more
alike, but the solve still separates them: measured crosstalk rises by under 0.01 of the amplitude.

## Files

- `factor_retention.sh` (`run`, `score`), `factor_retention.py` (`events`, `cells`, `pairs`, `report`), and
  `factor_retention_probe.patch`, the uncommitted probe (`compress/project/pg.rs` and the `PROBE_PG` hook of
  `qc_eval`'s `--extract-factors`; apply with `git apply` on main `8bb928b5`).
- Raw outputs, tables and figures in `~/Projects/cala-data/runs/factor-footprint-retention/` (not in the repo).

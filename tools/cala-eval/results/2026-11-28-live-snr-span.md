# Live peak SNR: the session so far, not the last minute

28 Nov 2026. Branch `fix/cala-peak-snr`. Follows `2026-11-13-qc-snr.md`.

## The report

The PI's screenshot came from a Joint run of the first three Samara sessions, taken after Final settle
and before Extract finished. Cell 313 had a clean trace: sparse sharp events and a flat baseline near zero.
QC said "low SNR: Peak SNR 4.1 is below 5", and the population median was 5.8. Once Extract finished,
the cell's SNR jumped to a value that looked right.

## Cause: the QC monitor's 60 s window

Until Extract's QC lands, the app shows the QC monitor's snapshot. That snapshot measures each cell's
**last 60 s** of Discover trace. Extract's QC (`extract-qc.ts`, since 13 Nov) runs the same function
(`QcConfig::trace_stats`) over the **whole session**. With sparse firing, a quiet minute reads low. The top
1 % of a minute is 18 frames, mostly noise, while over a session the top 1 % is filled by events.

The data is the PI's 27 Nov export of the same Joint run: v2.23.1, 395 cells, 53,632 frames, 29.79 fps,
read only. Today's run has no export yet, so cell ids differ between the two. The table uses Extract's
traces and the same statistic for every column; only the span changes.
Script: `tools/cala-eval/live_snr_span.py RUN_DIR`.

| session  | median, whole session | median, last 60 s | per-60-s-window medians | cells < 5: session / last 60 s |
| -------- | --------------------- | ----------------- | ----------------------- | ------------------------------ |
| 10_31_33 | 17.3                  | 9.8               | 7.6 – 11.4              | 7 / 57                         |
| 10_43_21 | 18.7                  | 6.5               | 6.5 – 11.4              | 3 / 114                        |
| 10_55_21 | 15.2                  | **5.8**           | 5.9 – 11.6              | 4 / 137                        |

- Session 3's last-60-s median, 5.8, is the screenshot's population median.
- Within one cell, the 60-s-window SNR varies from minute to minute with a CV of 0.50–0.57.
- Over a session, the median cell has 527–728 frames above median + 5σ, against a top 1 % of 178 frames.

## Hypotheses refuted

- **Zero-pair skipping inflates σ.** It does not. The σ that skips zero pairs is _smaller_ than the
  symmetric σ of the signed traces: median ratio 0.86–0.87, p10 .75, p90 .96, the same in all three
  sessions and as on 13 Nov. The same holds window by window (`live_snr_span.py --windows`). Take
  cells with whole-session SNR above 15, and their 60-s windows that read below 5 (830 of 6,560).
  In those windows σ is the session's (median ratio 0.98; none above 1.5), and so is the zero
  fraction (0.28 vs 0.29). The peak is what drops: top-1 % − median is 0.17 of the session's, and
  under 0.3 in 98 % of them. Across all windows, log(window SNR / session SNR) correlates 1.00 with
  the peak ratio and 0.22 with the σ ratio. A low window is a minute without events, not σ
  measured on event slopes.
- **Top 1 % diluted on a long trace.** This is the opposite of what happens. The dilution is on the
  short window.
- **Joint session mixing, pre-detection frames.** A cell's monitor ring starts empty at its birth. The
  snapshot is the end of the last session.
- **fps.** QC durations are seconds × fps already. The only effect is through the window's length.

Over the same last 60 s, Discover and Extract traces gave equivalent statistics on 13 Nov: medians 33.1 vs 32.8 and 32.1 vs 32.6 on sims, 13.9 vs 14.4 on the workshop
recording. The whole session ranked cells better against ground truth and Minian. Over the
whole session, Discover's trace does read lower than Extract's: see the sim section below.

## Fix (app only, no engine bits)

`apps/cala/src/lib/live-qc.ts` gives the live table Extract's definition:

- **What it measures.** `QcMonitor.spanStats` runs over each cell's Discover trace from the start of the
  current session, or the first frame the trace view holds, up to now. It reads the main-thread
  `TraceHistory`, and the result goes in through the same row update as Extract's QC.
- **Short spans.** Until a cell has the monitor's window (60 s) of frames in the session, the
  monitor's row stands, because a shorter span would read even lower. This covers a new cell and,
  in a Joint run, the first minute after a session start. Before that point the previous session's
  values are dropped.
- **Refresh.** Each snapshot (1 s of stream time) recomputes up to `ceil(n / 15)` cells
  round-robin. It stops once it has read 250,000 trace samples, always reading at least one cell.
  The budget counts samples, not milliseconds, so the refreshes do not depend on machine speed.
  When Discover ends, every cell is recomputed, so the final values do not depend on the
  round-robin's position.
- **Global metrics.** The snapshot's measured count, SNR median and pass fraction are recomputed
  only when a row is replaced, with the monitor's definitions: measured means a finite SNR, and
  the pass fraction is over measured cells.
- **Labelling.** The Cell tab's SNR tooltip names the span: "Measured on the session so far, frames
  X–Y (Discover traces); it settles when Extract finishes."
- **Unchanged.** The engine's own uses of the window SNR stay as they were: the duplicate tie-break
  and `fp_error`. So do `qc_eval` and every engine output. No paired eval applies: no engine bits
  change.

## Live vs Extract on a sim, and the cost

The recording is `sims-gt110/static_s5` (9,600 frames, 20 fps, about 500 cells). Each run was at
Max in headed Chrome with a real GPU (WebGPU). The arms are `main` (088adf06, the
monitor's window) and this branch, with builds served by `vite preview`. There were 3 runs per arm,
interleaved before/after.
Scripts: `tools/cala-eval/live_qc_chrome.mjs` (driver) and `tools/cala-eval/live_qc_compare.py`.
Raw output: `cala-data/runs/snr-fix/fps/`.

**Peak SNR at the end of Discover, against Extract's QC of the same run (per cell):**

| arm    | run | median, Discover end | median, Extract | ratio, median (p10–p90) | Spearman with Extract | cells < 5 at Discover end (Extract: 0) |
| ------ | --- | -------------------- | --------------- | ----------------------- | --------------------- | -------------------------------------- |
| main   | 1   | 33.1                 | 63.8            | 0.56 (0.15–0.85)        | .639                  | 22                                     |
| main   | 2   | 33.6                 | 64.4            | 0.55 (0.16–0.82)        | .652                  | 19                                     |
| main   | 3   | 33.4                 | 62.1            | 0.55 (0.18–0.82)        | .663                  | 23                                     |
| branch | 1   | 42.0                 | 63.6            | 0.66 (0.44–0.87)        | .878                  | 6                                      |
| branch | 2   | 42.1                 | 61.9            | 0.65 (0.44–0.86)        | .893                  | 6                                      |
| branch | 3   | 42.0                 | 63.9            | 0.66 (0.44–0.88)        | .873                  | 6                                      |

- Every cell below 5 at the end of Discover passes after Extract, on both arms.
- The branch removes the long low tail (p10 ratio .15 → .44) and ranks cells far closer to Extract
  (Spearman .65 → .88).
- The live value still reads lower than Extract's, at about two thirds. This is Discover trace
  against Extract trace; the cause is not isolated. Birth time explains part of it, since a cell's
  Discover trace starts at its birth with a young footprint.
  - The ratio falls with birth time. Cells whose span starts before frame 500 read 0.73, frames
    500–3,000 read 0.67, and later cells 0.57 (branch, run 1).
  - Even cells born before frame 500 read 0.73, so youth is not the whole cause.
  - The 6 cells still below 5 are late-born (spans starting at frames 3,376–8,176), or under a
    minute old and still on the monitor's row. One of the late-born cells has a 311 s span and
    reads 4.6 against Extract's 24.4, so the window floor does not cover them. A red low-SNR verdict
    before Extract can still be wrong: about 1 % of cells here, against about 4 % on `main`.
  - This is the "settles at Extract" the tooltip names.

**Discover fps, wall time:**

| segment (frames) | main, mean (3 runs) | branch, mean (3 runs) |
| ---------------- | ------------------- | --------------------- |
| 500–3,000        | 226.1               | 228.5                 |
| 3,000–6,000      | 170.2               | 170.2                 |
| 6,000–9,000      | 147.1               | 151.8                 |
| 500–9,000        | 173.0               | 175.9                 |

The paired difference over 500–9,000 frames is +2.9 fps (runs +6.2, +6.8, −4.5; sd 6.3). That is
no measurable cost.

**Main-thread cost of `apply`.** The bench runs vitest with node and the real wasm statistic, on
synthetic traces held in `TraceHistory`:

| cells × frames held | per snapshot | every cell at once (end of Discover) | round of refreshes |
| ------------------- | ------------ | ------------------------------------ | ------------------ |
| 400 × 18,000        | 3.1 ms       | 91 ms                                | ~31 snapshots      |
| 400 × 54,000        | 3.0 ms       | 275 ms                               | ~100 snapshots     |
| 800 × 83,886        | 2.3 ms       | 847 ms                               | ~400 snapshots     |

- **Before the budget.** Without the sample budget the same three cases cost 6.5, 18 and 56 ms per
  snapshot, against about 7 snapshots per wall second at Max. The budget is what bounds it.
- **The 800 × 83,886 case.** The row is the history's per-cell cap under its 256 MB budget, which is
  why 83,886 frames are held and not 100,000. Its full refresh at the end of Discover is a single
  0.85 s main-thread task.

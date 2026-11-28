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

The Discover trace itself is not at fault. On 13 Nov, the last 60 s of Discover and of Extract traces
gave equivalent statistics: medians 33.1 vs 32.8 and 32.1 vs 32.6 on sims, 13.9 vs 14.4 on the workshop
recording. The whole session ranked cells better against ground truth and Minian.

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
- **Labelling.** The Cell tab's SNR tooltip names the span: "Measured on the session so far, frames
  X–Y (Discover traces); it settles when Extract finishes."
- **Unchanged.** The engine's own uses of the window SNR stay as they were: the duplicate tie-break
  and `fp_error`. So do `qc_eval` and every engine output. No paired eval applies: no engine bits
  change.

## Cost

FPS_RESULTS

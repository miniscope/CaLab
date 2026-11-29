#!/usr/bin/env python3
"""Peak SNR on a cala export's traces: whole session span vs the QC monitor's last 60 s.

Results note: tools/cala-eval/results/2026-11-28-live-snr-span.md.

Reads every `<run>/<session>/img/cala-export.npz` of a run folder (read only) and recomputes the
QC statistic of `crates/cala/src/qc/stats.rs` (`trace_stats`: (mean of the top 1 % - median) / σ,
σ = MAD of differences / 0.6745 / √2 with zero-zero pairs skipped) on the Extract traces over
(a) the whole session, (b) its last 60 s, (c) every 60 s window. Also the σ check: the zero-skip σ
of the clipped traces over the symmetric σ of the signed traces (`traces_signed`).

With `--windows`: for cells whose whole-session SNR is above 15, the 60 s windows that read below 5,
and whether σ or the peak (top 1 % - median) moved, against the session.

usage: live_snr_span.py RUN_DIR [--cell ID] [--windows]   (needs numpy; the minisim venv has it)
"""
import argparse
import glob
import os

import numpy as np

MAD = 0.67448975


def sigma(x, zero):
    d = np.abs(np.diff(x))
    keep = ~((x[:-1] <= zero) & (x[1:] <= zero))
    d = d[keep]
    return np.median(d) / MAD / np.sqrt(2) if len(d) >= 8 else np.nan


def parts(x):
    """(peak SNR, σ, top-1 % mean - median, zero fraction)."""
    n = len(x)
    s = sigma(x, 0.0)
    top = max(n // 100, 3)
    peak = np.partition(x, n - top)[n - top:].mean() - np.median(x)
    return peak / s, s, peak, float(np.mean(x <= 0))


def peak_snr(x):
    return parts(x)[0]


def windows_report(rows):
    a = np.array(rows)  # session SNR, window SNR, σ ratio, peak ratio, zero frac window, session
    m = (a[:, 0] > 15) & (a[:, 1] < 5)
    print(f"windows of cells with session SNR > 15: {int((a[:, 0] > 15).sum())}, below 5: {int(m.sum())}")
    if m.any():
        med = np.median(a[m], axis=0)
        print(f"  σ_window/σ_session {med[2]:.2f} (share > 1.5: {(a[m][:, 2] > 1.5).mean():.2f}); "
              f"peak_window/peak_session {med[3]:.2f} (share < 0.3: {(a[m][:, 3] < 0.3).mean():.2f}); "
              f"zero fraction {med[4]:.2f} vs {med[5]:.2f}")
    ok = (a[:, 1] > 0) & (a[:, 3] > 0)
    r = np.log(a[ok, 1] / a[ok, 0])
    print(f"  all windows: corr(log SNR ratio, log σ ratio) {np.corrcoef(r, np.log(a[ok, 2]))[0, 1]:.2f}, "
          f"corr(log SNR ratio, log peak ratio) {np.corrcoef(r, np.log(a[ok, 3]))[0, 1]:.2f}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("run")
    ap.add_argument("--cell", type=int, default=None)
    ap.add_argument("--windows", action="store_true")
    a = ap.parse_args()
    wrows = []
    for path in sorted(glob.glob(os.path.join(a.run, "*", "img", "cala-export.npz"))):
        z = np.load(path)
        fps = float(z["sampling_rate_hz"][0])
        w = int(round(60 * fps))
        t = z["traces"].astype(np.float64)
        sg = z["traces_signed"].astype(np.float64)
        ids = z["cell_ids"]
        span = np.array([peak_snr(x) for x in t])
        last = np.array([peak_snr(x[-w:]) for x in t])
        nw = t.shape[1] // w
        win = np.array([[peak_snr(x[k * w:(k + 1) * w]) for k in range(nw)] for x in t])
        ratio = np.array([sigma(t[i], 0.0) / sigma(sg[i], -np.inf) for i in range(len(t))])
        name = path.split(os.sep)[-3]
        print(f"{name}: {len(ids)} cells, {t.shape[1]} frames, {fps:.2f} fps")
        print(f"  median peak SNR: session {np.nanmedian(span):.1f}, last 60 s {np.nanmedian(last):.1f}")
        print(f"  per-60-s-window medians: {np.round(np.nanmedian(win, axis=0), 1).tolist()}")
        print(f"  cells < 5: session {int(np.sum(span < 5))}, last 60 s {int(np.sum(last < 5))}")
        cv = np.nanmedian(np.nanstd(win, 1) / np.nanmean(win, 1))
        print(f"  within-cell CV of the 60-s-window SNR (median): {cv:.2f}")
        print(f"  zero-skip σ / signed σ: median {np.median(ratio):.2f}, "
              f"p10 {np.percentile(ratio, 10):.2f}, p90 {np.percentile(ratio, 90):.2f}")
        if a.windows:
            for x in t:
                snr_s, s_s, pk_s, zf_s = parts(x)
                for k in range(nw):
                    snr_w, s_w, pk_w, zf_w = parts(x[k * w:(k + 1) * w])
                    wrows.append((snr_s, snr_w, s_w / s_s, pk_w / pk_s, zf_w, zf_s))
        if a.cell is not None and a.cell in ids:
            i = int(np.where(ids == a.cell)[0][0])
            print(f"  cell {a.cell}: session {span[i]:.1f}, last 60 s {last[i]:.1f}, "
                  f"windows {np.round(win[i], 1).tolist()}")
    if a.windows:
        windows_report(wrows)


if __name__ == "__main__":
    main()

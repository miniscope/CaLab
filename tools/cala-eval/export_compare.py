#!/usr/bin/env python
"""Truth-free comparison of two cala exports of one recording (`cala-export.npz` from the app's project zip, e.g. a
`memory-measure.mjs` run), for real recordings without ground truth.

    export_compare.py BASE.npz NEW.npz [--min-cos 0.5]

Per export: cells, cells passing QC, median QC peak SNR, and the trace noise over amplitude of each cell's signed
trace (noise = 1.4826 MAD of the first difference / sqrt 2, amplitude = 99th percentile − median), median over cells.
Between the two: cells matched one to one on footprint cosine (Hungarian, cosine >= --min-cos), the median footprint
cosine and trace Pearson r of the matches, and on the matched pairs the paired change in noise over amplitude (NEW −
BASE, median and the share of pairs where NEW is lower; the same for the QC peak SNR). Run the same build twice for
the run-to-run null: a recording's Discover is not repeatable by default. Both exports must be on the same frame (`fov_shape`).

`--keep EXPORT.npz`: only the cells of both exports whose rounded footprint centre (`centroids_yx`) lies inside that
export's `keep_mask` are compared (the region a keep run solves in), so a run without keep and one with it are read on
one region. Use the same file for every pair of a comparison, null included.

Needs numpy and scipy (the minisim venv).
"""

from __future__ import annotations

import argparse

import numpy as np
import scipy.sparse as sp
from scipy.optimize import linear_sum_assignment


def load(path: str) -> dict:
    z = np.load(path, allow_pickle=False)
    h, w = (int(v) for v in z["fov_shape"])
    starts = z["footprint_starts"].astype(np.int64)
    n = len(starts) - 1
    rows = np.repeat(np.arange(n), np.diff(starts))
    a = sp.csr_matrix((z["footprint_values"], (rows, z["footprint_pixels"].astype(np.int64))), shape=(n, h * w))
    return {
        "shape": (h, w),
        "A": a,
        "y": z["traces_signed"].astype(np.float64),
        "snr": z["qc_peak_snr"].astype(np.float64),
        "qc": z["qc_pass"].astype(bool),
        "yx": z["centroids_yx"].astype(np.float64).reshape(n, 2),
    }


def restrict(e: dict, keep: np.ndarray) -> dict:
    """The cells of `e` whose rounded centre is inside `keep` (H x W, nonzero = kept)."""
    h, w = e["shape"]
    y = np.clip(np.rint(e["yx"][:, 0]).astype(int), 0, h - 1)
    x = np.clip(np.rint(e["yx"][:, 1]).astype(int), 0, w - 1)
    m = keep[y, x] != 0
    return {**e, "A": e["A"][m], "y": e["y"][m], "snr": e["snr"][m], "qc": e["qc"][m], "yx": e["yx"][m]}


def noise_over_amp(y: np.ndarray) -> np.ndarray:
    d = np.diff(y, axis=1)
    sd = 1.4826 * np.median(np.abs(d - np.median(d, axis=1, keepdims=True)), axis=1) / np.sqrt(2)
    amp = np.percentile(y, 99, axis=1) - np.median(y, axis=1)
    return sd / np.where(amp > 0, amp, np.nan)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("base")
    p.add_argument("new")
    p.add_argument("--min-cos", type=float, default=0.5)
    p.add_argument("--keep", help="compare only cells centred inside this export's keep_mask")
    a = p.parse_args()
    b, n = load(a.base), load(a.new)
    assert b["shape"] == n["shape"], "the exports are on different frames"
    if a.keep:
        keep = np.load(a.keep, allow_pickle=False)["keep_mask"]
        assert keep.shape == b["shape"], "keep_mask is on another frame"
        b, n = restrict(b, keep), restrict(n, keep)
        print(f"cells centred inside keep_mask of {a.keep} ({int((keep != 0).sum())} px)\n")
    nb, nn = noise_over_amp(b["y"]), noise_over_amp(n["y"])
    print("| export | cells | passing QC | median QC peak SNR | median noise / amp |")
    print("|---|---|---|---|---|")
    for name, e, na in (("base", b, nb), ("new", n, nn)):
        print(f"| {name} | {e['A'].shape[0]} | {int(e['qc'].sum())} | {np.median(e['snr']):.2f} | {np.nanmedian(na):.4f} |")

    def unit(m: sp.csr_matrix) -> sp.csr_matrix:
        norm = np.sqrt(np.asarray(m.multiply(m).sum(axis=1)).ravel())
        return sp.diags(1 / np.where(norm > 0, norm, 1)) @ m

    cos = (unit(b["A"]) @ unit(n["A"]).T).toarray()
    i, j = linear_sum_assignment(-cos)
    keep = cos[i, j] >= a.min_cos
    i, j = i[keep], j[keep]
    r = np.array([np.corrcoef(b["y"][p], n["y"][q])[0, 1] for p, q in zip(i, j)])
    dn = nn[j] - nb[i]
    ds = n["snr"][j] - b["snr"][i]
    print()
    print(f"matched at cosine >= {a.min_cos}: {len(i)} of {b['A'].shape[0]} base / {n['A'].shape[0]} new cells")
    print(f"median footprint cosine {np.median(cos[i, j]):.4f}, median trace r {np.nanmedian(r):.4f}")
    print(
        f"noise / amp on matched pairs, new - base: median {np.nanmedian(dn):+.5f}, "
        f"new lower in {np.mean(dn[np.isfinite(dn)] < 0):.1%} of pairs"
    )
    print(f"QC peak SNR on matched pairs, new - base: median {np.nanmedian(ds):+.3f}, new higher in {np.mean(ds > 0):.1%}")


if __name__ == "__main__":
    main()

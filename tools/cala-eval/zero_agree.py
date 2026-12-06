#!/usr/bin/env python
"""Agreement of a cala run on a Miniscope Zero recording with its Minian output, and a figure
(results/2026-12-06-miniscope-zero-crop.md).

    zero_agree.py RUN_DIR MINIAN_DIR [--fig OUT.png] [--title T]

RUN_DIR is a `qc_eval real ... --dump` run; MINIAN_DIR holds A.zarr, C.zarr and max_proj.zarr. Matching is
`binning_score.match` (Hungarian on whole-frame footprint r), counted at r >= 0.5 and >= 0.7, with the trace r of the
matches (Minian C, cala's signed Extract trace), both high-passed by a 20 s moving mean (Minian's C carries slow
baseline). Minian's A is used as saved (shift 0, 0; `--shift DY DX` moves it): the matched count is flat over shifts
of -3..3 px (reported), so no shift is tuned. Also, per Minian unit, the best trace r (lag 0, high-passed) among the cala
cells whose footprint peak lies within 4 px of the unit's peak. Minian is a reference with missing and wrong cells:
this is agreement, not recall.
Needs numpy, scipy, pandas, zarr, matplotlib (the minisim venv).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import scipy.sparse as sp

sys.path.insert(0, str(Path(__file__).resolve().parent))
import binning_score as B
import demix_metrics as M
import lookback_settled as LS


def minian_units(path: Path, h: int, w: int, dy: int, dx: int) -> sp.csr_matrix:
    import zarr

    A = np.nan_to_num(np.asarray(zarr.open(str(path / "A.zarr"), mode="r")["A"], dtype=np.float64))
    out = []
    for img in A:
        img = np.roll(np.roll(img, -dy, axis=0), -dx, axis=1)
        nz = np.flatnonzero(img.ravel() > 0)
        if len(nz):
            out.append((nz, img.ravel()[nz]))
    return LS.to_csr(out, h * w)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("run")
    ap.add_argument("minian")
    ap.add_argument("--shift", type=int, nargs=2, default=[0, 0])
    ap.add_argument("--fig")
    ap.add_argument("--title", default="")
    a = ap.parse_args()
    import zarr

    d, mp = Path(a.run), Path(a.minian)
    h, w, ids, cells, _ = M.read_library(d / "footprints.bin")
    fin = pd.read_csv(d / "final.tsv", sep="\t")
    tr = np.fromfile(d / "dump_signed.f32", "<f4").reshape(-1, len(fin))
    order = [int(np.flatnonzero(fin.id.values == c)[0]) for c in ids]
    tr = tr[:, order]
    cala = LS.to_csr(cells, h * w)
    C = np.asarray(zarr.open(str(mp / "C.zarr"), mode="r")["C"], dtype=np.float64)
    print(f"cala cells {cala.shape[0]}, frames {tr.shape[0]}; Minian units {C.shape[0]}, frames {C.shape[1]}")
    counts = {}
    for dy in range(-3, 4):
        for dx in range(-3, 4):
            _, _, r_ = B.match(cala, minian_units(mp, h, w, dy, dx))
            counts[(dy, dx)] = int((r_ >= 0.5).sum())
    print(f"matched at r >= 0.5 over shifts -3..3: min {min(counts.values())}, max {max(counts.values())}, "
          f"at (0, 0) {counts[(0, 0)]}")  # fmt: skip
    dy, dx = a.shift
    mini = minian_units(mp, h, w, dy, dx)
    ri, ci, r = B.match(cala, mini)
    ok = r >= 0.5
    from scipy.ndimage import uniform_filter1d

    def hp(x):
        return x - uniform_filter1d(x, 400, mode="nearest")

    T = min(tr.shape[0], C.shape[1])
    trr = np.array([np.corrcoef(hp(tr[:T, i].astype(np.float64)), hp(C[j, :T]))[0, 1] for i, j in zip(ri[ok], ci[ok])])
    print(f"cala {cala.shape[0]} | Minian {mini.shape[0]} | matched r>=.5 {int(ok.sum())} | r>=.7 {int((r >= .7).sum())} | "
          f"median footprint r (>=.5) {np.median(r[ok]):.3f} | median trace r (>=.5) {np.nanmedian(trr):.3f}")  # fmt: skip
    def peak(M_, i):
        row = M_.getrow(i)
        k = row.indices[np.argmax(row.data)]
        return divmod(k, w)

    cp = np.array([peak(cala, i) for i in range(cala.shape[0])])
    hpt = np.array([hp(tr[:T, i].astype(np.float64)) for i in range(cala.shape[0])])
    best = []
    for j in range(mini.shape[0]):
        py, px = peak(mini, j)
        near = np.flatnonzero(np.hypot(cp[:, 0] - py, cp[:, 1] - px) <= 4)
        if len(near) == 0:
            best.append(np.nan)
            continue
        y = hp(C[j, :T])
        best.append(max(np.corrcoef(hpt[i], y)[0, 1] for i in near))
    best = np.array(best)
    print(f"Minian units with a cala cell within 4 px: {int(np.isfinite(best).sum())}/{len(best)}; best high-passed trace r "
          f"median {np.nanmedian(best):.3f}, share >= 0.3: {np.nansum(best >= 0.3) / len(best):.2f}, >= 0.5: "
          f"{np.nansum(best >= 0.5) / len(best):.2f}")  # fmt: skip
    print(f"share of Minian units matched at r>=.5: {ok.sum() / mini.shape[0]:.2f}; share of cala cells: {ok.sum() / cala.shape[0]:.2f}")
    qc = B.qc_counts(d)
    print("QC:", qc)
    # half-max diameter of cala footprints
    dia = []
    for i, v in cells:
        v = np.maximum(v, 0)
        dia.append(2 * np.sqrt((v >= v.max() / 2).sum() / np.pi))
    print(f"cala footprint half-max diameter median {np.median(dia):.1f} px")
    if a.fig:
        import matplotlib

        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        mx = np.asarray(zarr.open(str(mp / "max_proj.zarr"), mode="r")["max_proj"], dtype=float)
        mx = np.roll(np.roll(mx, -dy, axis=0), -dx, axis=1)
        fig, ax = plt.subplots(1, 3, figsize=(15, 5.2))
        lo, hi = np.percentile(mx, [1, 99.7])
        matched_c = {int(i) for i in ri[ok]}
        for k, (title, lib, col) in enumerate(
            [("max projection (Minian)", None, None), (f"cala footprints ({cala.shape[0]})", cala, "tab:red"),
             (f"Minian units ({mini.shape[0]}) over cala", mini, "tab:cyan")]):  # fmt: skip
            ax[k].imshow(mx, cmap="gray", vmin=lo, vmax=hi)
            ax[k].set_title(title)
            ax[k].axis("off")
            if lib is None:
                continue
            for i in range(lib.shape[0]):
                img = np.zeros(h * w)
                row = lib.getrow(i)
                img[row.indices] = row.data
                img = img.reshape(h, w)
                if img.max() > 0:
                    isin = (i in matched_c) if lib is cala else True
                    ax[k].contour(img, levels=[img.max() / 2], colors=[col], linewidths=0.6 if isin else 0.5,
                                  linestyles="solid" if isin else "dashed")  # fmt: skip
            if k == 2:
                for i in range(cala.shape[0]):
                    img = np.zeros(h * w)
                    row = cala.getrow(i)
                    img[row.indices] = row.data
                    img = img.reshape(h, w)
                    if img.max() > 0:
                        ax[k].contour(img.reshape(h, w), levels=[img.max() / 2], colors=["tab:red"], linewidths=0.4)
        fig.suptitle(a.title)
        fig.tight_layout()
        fig.savefig(a.fig, dpi=110)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

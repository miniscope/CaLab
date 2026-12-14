#!/usr/bin/env python
"""Classify the false cells of qc_eval sim runs by their overlap with ground-truth bodies.

    fp_classes.py OUT.tsv LABEL=RUN=SIM ...            (main thresholds and the sensitivity grid)

A final cell is true when `final.tsv` matched it (footprint r >= 0.7, Hungarian) to a detectable GT unit; `dim`
when matched to a non-detectable unit. Every other final cell is false and gets a class from its footprint `a`
(unfiltered, `footprints.bin`) and the GT full footprints `g_j` (`oracle.bin`, moved into cala's frame by the
median centroid offset of the matched cells; zero on static sims):

- body of unit j: pixels where g_j >= tau * max g_j; a pixel in several bodies belongs to the unit with the
  largest g_j / max g_j there (bodies are disjoint).
- share_j = (light of a in body j) / (light of a): the cell's light on unit j.
- cover_j = (light of g_j on the cell's support a >= tau * max a) / (light of g_j): the unit's light the cell spans.
- hosts = units with share_j >= theta.
  * no host: `noise` (background, no true cell under it)
  * 2+ hosts: `merge` (spans neighbours)
  * one host j, cover_j < kappa: `piece_m` if j is matched by a true cell, else `piece_u`
  * one host j, cover_j >= kappa: `dup` if j is matched by a true cell, else `miss` (a whole unmatched unit
    that failed the r >= 0.7 match)
"""

from __future__ import annotations

import csv
import itertools
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import demix_metrics as DM  # noqa: E402

MAIN = (0.2, 0.25, 0.5)  # tau, theta, kappa
GRID = list(itertools.product((0.1, 0.2, 0.35), (0.15, 0.25, 0.4), (0.3, 0.5, 0.7)))
CLASSES = ["noise", "merge", "piece_m", "piece_u", "dup", "miss"]


def tsv(p: Path) -> list[dict]:
    with open(p) as f:
        return list(csv.DictReader(f, delimiter="\t"))


def prepare(run: Path, sim: Path):
    h, w, units, _C = DM.read_oracle(sim / "oracle.bin")
    hh, ww, ids, cells, _f = DM.read_library(run / "footprints.bin")
    assert (hh, ww) == (h, w)
    fin = tsv(run / "final.tsv")
    assert [int(r["id"]) for r in fin] == list(ids), "final.tsv order != footprints.bin order"
    gt = tsv(run / "gt.tsv")
    gt_unit = [int(r["unit"]) for r in gt]
    gt_det = [r["detectable"] == "1" for r in gt]
    status = []  # 'tp' | 'dim' | 'false'
    matched_units = set()
    loose = {}
    for i, r in enumerate(fin):
        if r["matched"] == "1":
            g = int(r["best_gt"])
            u = gt_unit[g]
            loose[i] = u
            if gt_det[g]:
                status.append("tp")
                matched_units.add(u)
            else:
                status.append("dim")
        else:
            status.append("false")
    dy, dx = DM.estimate_offset(cells, units, loose, w)
    if not (sim / "shifts.npy").exists():  # static sim: GT is already in cala's frame
        dy = dx = 0.0
    G = []  # per unit: (y0, x0, patch) moved
    cen = []
    for u in units:
        y0, x0, v = u["full"]
        if dy or dx:
            pad = 4
            vp = np.pad(v, pad)
            vp = np.maximum(DM.nd_shift(vp, (dy, dx), order=3, mode="constant"), 0)
            y0, x0, v = y0 - pad, x0 - pad, vp
        G.append((y0, x0, v))
        if v.max() > 0:
            ys, xs = np.nonzero(v >= 0.5 * v.max())
            cen.append((y0 + ys.mean(), x0 + xs.mean()))
        else:
            cen.append((np.nan, np.nan))
    return dict(h=h, w=w, cells=cells, status=status, matched=matched_units, G=G, cen=np.array(cen),
                offset=(dy, dx), fin=fin)


def classify(P: dict, tau: float, theta: float, kappa: float) -> list[str]:
    h, w, G, cen = P["h"], P["w"], P["G"], P["cen"]
    out = []
    for i, (idx, val) in enumerate(P["cells"]):
        if P["status"][i] != "false":
            out.append(P["status"][i])
            continue
        val = np.maximum(val, 0)
        if val.sum() <= 0:
            out.append("noise")
            continue
        ys, xs = idx // w, idx % w
        cy, cx = (ys * val).sum() / val.sum(), (xs * val).sum() / val.sum()
        span = max(ys.max() - ys.min(), xs.max() - xs.min())
        near = np.nonzero(np.hypot(cen[:, 0] - cy, cen[:, 1] - cx) <= span / 2 + 40)[0]
        # per pixel of the cell: the owning unit (largest normalised g >= tau), else -1
        best = np.full(idx.size, -1)
        bestv = np.zeros(idx.size)
        gvals = {}
        for j in near:
            y0, x0, v = G[j]
            m = v.max()
            if m <= 0:
                continue
            iy, ix = ys - y0, xs - x0
            ok = (iy >= 0) & (iy < v.shape[0]) & (ix >= 0) & (ix < v.shape[1])
            g = np.zeros(idx.size)
            g[ok] = v[iy[ok], ix[ok]]
            gvals[j] = g
            gn = g / m
            take = (gn >= tau) & (gn > bestv)
            best[take] = j
            bestv[take] = gn[take]
        tot = val.sum()
        supp = val >= tau * val.max()
        hosts = []
        for j in np.unique(best[best >= 0]):
            share = val[best == j].sum() / tot
            if share >= theta:
                cover = gvals[j][supp].sum() / G[j][2].sum()
                hosts.append((j, share, cover))
        if not hosts:
            out.append("noise")
        elif len(hosts) >= 2:
            out.append("merge")
        else:
            j, _s, cover = hosts[0]
            m = j in P["matched"]
            if cover < kappa:
                out.append("piece_m" if m else "piece_u")
            else:
                out.append("dup" if m else "miss")
    return out


def main(argv):
    out = Path(argv[1])
    rows = []
    for spec in argv[2:]:
        label, run, sim = spec.split("=")
        P = prepare(Path(run), Path(sim))
        for tau, theta, kappa in GRID:
            cls = classify(P, tau, theta, kappa)
            r = dict(label=label, tau=tau, theta=theta, kappa=kappa, cells=len(cls),
                     tp=cls.count("tp"), dim=cls.count("dim"), off_dy=round(P["offset"][0], 3),
                     off_dx=round(P["offset"][1], 3))
            for c in CLASSES:
                r[c] = cls.count(c)
            rows.append(r)
        m = [r for r in rows if r["label"] == label and (r["tau"], r["theta"], r["kappa"]) == MAIN][0]
        print(label, {k: m[k] for k in ["cells", "tp", "dim", *CLASSES, "off_dy", "off_dx"]}, flush=True)
    new = not out.exists()
    with open(out, "a") as f:
        wr = csv.DictWriter(f, fieldnames=list(rows[0]), delimiter="\t")
        if new:
            wr.writeheader()
        wr.writerows(rows)


if __name__ == "__main__":
    main(sys.argv)

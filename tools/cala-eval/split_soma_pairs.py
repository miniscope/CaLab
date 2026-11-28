#!/usr/bin/env python
"""Close, correlated cell pairs of a finished run: one soma split in two, or two real cells?

    python tools/cala-eval/split_soma_pairs.py RUN_DIR [SIM_DIR] [--d-px 10] [--all-det] [--out TSV]

Reads `RUN_DIR/{footprints.bin,dump_trace.f32}` or, for an app export, every `cala-export.npz` under RUN_DIR
(one library over its sessions, traces concatenated; `ovl` is then unfiltered too) (the library after Final settle and its Extract traces,
`qc_eval --dump`) and, for sims, `SIM_DIR/oracle.bin`. Writes `RUN_DIR/split_pairs.tsv`, one row per pair of
cells whose footprint supports share a pixel and whose centres are closer than 2 configured diameters
(`--d-px`, the run's `cell_diameter_px`):

* `r_tr`: Pearson r of the two Extract traces over the whole session; `r_hp` the same after a 300-frame
  moving-average high-pass.
* `ovl`: cosine of the filtered footprints (the slow loop's `overlap`); `ovl_raw` the same unfiltered.
* `sep_d`: distance of the half-max centroids of the unfiltered footprints, in configured diameters.
* `sad_eq`, `sad_tr`: the saddle test of `merge_saddle.py` on the union of the two unfiltered footprints,
  smoothed by the PSF (sigma 1.5 px): minimum of the sum on the segment between the two peaks over the
  lower end, each footprint scaled to unit peak (`eq`) or to its trace's sd (`tr`). >= 1: one peak.
* `asym`: the weaker cell's energy share (footprint norm x trace sd), weaker / stronger.
* Sims only. Each cell's best GT unit by unfiltered footprint Pearson r (every non-empty unit, motion
  offset estimated and removed as in `demix_metrics.py`); `label`: `same` (both cells best on one unit,
  both r >= 0.5: a duplicate or a fragment), `two` (different units, both r >= 0.5: a real close pair, or
  a blend), `unmatched` otherwise. `matched_a/b`: strict Hungarian match (r >= 0.7, detectable units unless
  `--all-det`). `gt_sep_d`: centre distance of the two units, configured diameters. `union_r`: r of the
  trace-weighted union footprint with the better cell's unit, minus the better cell's own r (> 0: the
  union explains the unit better than either part).
"""

from __future__ import annotations

import argparse
import csv
import sys
from pathlib import Path

import numpy as np
from scipy.ndimage import shift as nd_shift
from scipy.ndimage import uniform_filter1d
from scipy.optimize import linear_sum_assignment

sys.path.insert(0, str(Path(__file__).resolve().parent))
from demix_metrics import read_library, read_oracle  # noqa: E402

PSF = 1.5
HP = 300
COLS = [
    "run", "a", "b", "id_a", "id_b", "r_tr", "r_hp", "ovl", "ovl_raw", "sep_px", "sep_d", "sad_eq", "sad_tr",
    "asym", "label", "unit_a", "unit_b", "r_a", "r_b", "matched_a", "matched_b", "gt_sep_d", "union_r",
]  # fmt: skip


def centroid(idx, val, w):
    m = val > 0.5 * val.max()
    ww = val[m]
    return np.array([(idx[m] // w * ww).sum() / ww.sum(), (idx[m] % w * ww).sum() / ww.sum()])


def smooth(img, s=PSF):
    r = int(3 * s)
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / s) ** 2)
    k /= k.sum()
    img = np.apply_along_axis(lambda v: np.convolve(v, k, "same"), 0, img)
    return np.apply_along_axis(lambda v: np.convolve(v, k, "same"), 1, img)


def box_of(pix_list, w, pad=6):
    pix = np.concatenate(pix_list)
    y, x = pix // w, pix % w
    return y.min() - pad, x.min() - pad, y.max() - y.min() + 2 * pad + 1, x.max() - x.min() + 2 * pad + 1


def dense(idx, val, w, box):
    y0, x0, h, ww = box
    img = np.zeros((h, ww))
    img[idx // w - y0, idx % w - x0] = val
    return img


def profile_min(s, pa, pb):
    n = max(int(np.ceil(np.hypot(*(pa - pb)) * 4)), 2)
    t = np.linspace(0, 1, n)
    yy, xx = pa[0] + t * (pb[0] - pa[0]), pa[1] + t * (pb[1] - pa[1])
    y0, x0 = np.floor(yy).astype(int), np.floor(xx).astype(int)
    dy, dx = yy - y0, xx - x0
    y1, x1 = np.minimum(y0 + 1, s.shape[0] - 1), np.minimum(x0 + 1, s.shape[1] - 1)
    prof = s[y0, x0] * (1 - dy) * (1 - dx) + s[y1, x0] * dy * (1 - dx) + s[y0, x1] * (1 - dy) * dx + s[y1, x1] * dy * dx
    lo = min(prof[0], prof[-1])
    return float(prof.min() / lo) if lo > 0 else np.nan


def saddle(ca, cb, wa_tr, wb_tr, w):
    box = box_of([ca[0], cb[0]], w)
    fa, fb = smooth(dense(*ca, w, box)), smooth(dense(*cb, w, box))
    pa = np.array(np.unravel_index(np.argmax(fa), fa.shape))
    pb = np.array(np.unravel_index(np.argmax(fb), fb.shape))
    if (pa == pb).all():
        return 1.0, 1.0
    eq = profile_min(fa / fa.max() + fb / fb.max(), pa, pb)
    tr = profile_min(wa_tr * fa + wb_tr * fb, pa, pb)
    return eq, tr


class Gt:
    """Sparse GT patches with Pearson r against sparse cells on the whole frame."""

    def __init__(self, sim: Path, h, w):
        self.h, self.w = h, w
        H, W, units, _ = read_oracle(sim / "oracle.bin")
        assert (H, W) == (h, w)
        self.units = units
        self.keep = [k for k, u in enumerate(units) if u["full"][2].max() > 0]
        self.det = {k for k in self.keep if units[k]["det"]}
        self.shift = (0.0, 0.0)
        self._build()

    def _build(self):
        N = self.h * self.w
        self.dense_pix, self.sum, self.ss = {}, {}, {}
        self.cen = {}
        dy, dx = self.shift
        for k in self.keep:
            y0, x0, v = self.units[k]["full"]
            if dy or dx:
                p = 3
                v = nd_shift(np.pad(v, p), (dy, dx), order=1)
                y0, x0 = y0 - p, x0 - p
            ys, xs = np.nonzero(v > 0)
            yy, xx = ys + y0, xs + x0
            ok = (yy >= 0) & (yy < self.h) & (xx >= 0) & (xx < self.w)
            pix = (yy[ok] * self.w + xx[ok]).astype(np.int64)
            val = v[ys[ok], xs[ok]].astype(np.float64)
            self.dense_pix[k] = dict(zip(pix.tolist(), val.tolist()))
            self.sum[k], self.ss[k] = val.sum(), (val**2).sum()
            m = val > 0.5 * val.max()
            self.cen[k] = np.array([(pix[m] // self.w * val[m]).sum(), (pix[m] % self.w * val[m]).sum()]) / val[m].sum()
        self.N = N
        # pixel -> units index for candidate lookup
        self.by_pix = {}
        for k, d in self.dense_pix.items():
            for p in d:
                self.by_pix.setdefault(p, []).append(k)

    def r(self, idx, val, k):
        N = self.N
        d = self.dense_pix[k]
        sab = sum(d.get(int(p), 0.0) * v for p, v in zip(idx, val))
        ma, mg = val.sum() / N, self.sum[k] / N
        sa = np.sqrt(max((val**2).sum() / N - ma * ma, 0)) + 1e-12
        sg = np.sqrt(max(self.ss[k] / N - mg * mg, 0)) + 1e-12
        return (sab / N - ma * mg) / (sa * sg)

    def candidates(self, idx):
        out = set()
        for p in idx[:: max(1, len(idx) // 200)]:
            out.update(self.by_pix.get(int(p), ()))
        return out

    def best(self, idx, val):
        rs = {k: self.r(idx, val, k) for k in self.candidates(idx)}
        return rs

    def estimate_offset(self, cells):
        d = []
        for idx, val in cells:
            if val.max() <= 0:
                continue
            rs = self.best(idx, val)
            if not rs:
                continue
            k = max(rs, key=rs.get)
            if rs[k] >= 0.5:
                d.append(centroid(idx, val, self.w) - self.cen[k])
        if len(d) < 10:
            return
        dy, dx = np.median(np.array(d), axis=0)
        if np.hypot(dy, dx) >= 0.2:
            self.shift = (float(dy), float(dx))
            self._build()


def read_export(root: Path):
    """An app export: every `cala-export.npz` under `root` (sessions of one library, in path order). Returns
    (h, w, ids, cells, filt, traces frames x cells); `filt` is the unfiltered footprint (exports keep only it)."""
    files = sorted(root.rglob("cala-export.npz"))
    zs = [np.load(f) for f in files]
    z = zs[0]
    h, w = (int(v) for v in z["fov_shape"])
    st, px, val = z["footprint_starts"], z["footprint_pixels"].astype(np.int64), z["footprint_values"].astype(np.float64)
    cells = [(px[st[k] : st[k + 1]], val[st[k] : st[k + 1]]) for k in range(len(st) - 1)]
    for o in zs[1:]:
        assert np.array_equal(o["cell_ids"], z["cell_ids"]), "sessions of different libraries"
    tr = np.concatenate([o["traces"] for o in zs], axis=1).T.astype(np.float64)
    return h, w, [int(i) for i in z["cell_ids"]], cells, cells, tr


def run_pairs(run: Path, sim: Path | None, d_px: float, all_det=False, out: Path | None = None):
    if (run / "footprints.bin").exists():
        h, w, ids, cells, filt = read_library(run / "footprints.bin")
        n = len(cells)
        tr = np.fromfile(run / "dump_trace.f32", "<f4").reshape(-1, n).astype(np.float64)
    else:
        h, w, ids, cells, filt, tr = read_export(run)
        n = len(cells)
    hp = tr - uniform_filter1d(tr, HP, axis=0, mode="nearest")
    sd = tr.std(0)
    cen = np.array([centroid(i, v, w) if v.max() > 0 else (np.nan, np.nan) for i, v in cells])
    sup = [set(i.tolist()) for i, _ in cells]
    gt = None
    best = [None] * n
    rs_all = [{}] * n
    matched = np.zeros(n, bool)
    if sim is not None:
        gt = Gt(sim, h, w)
        gt.estimate_offset(cells)
        rs_all = [gt.best(i, v) if v.max() > 0 else {} for i, v in cells]
        best = [max(r, key=r.get) if r else None for r in rs_all]
        det = sorted(k for k in gt.keep if all_det or k in gt.det)
        col = {k: c for c, k in enumerate(det)}
        R = np.zeros((n, len(det)))
        for i, r in enumerate(rs_all):
            for k, v in r.items():
                if k in col:
                    R[i, col[k]] = v
        ri, ci = linear_sum_assignment(-R)
        for a, c in zip(ri, ci):
            if R[a, c] >= 0.7:
                matched[a] = True
    rows = []
    for a in range(n):
        for b in range(a + 1, n):
            dist = np.hypot(*(cen[a] - cen[b]))
            if not dist < 2 * d_px or not (sup[a] & sup[b]):
                continue
            fa = dict(zip(filt[a][0].tolist(), filt[a][1].tolist()))
            fb = filt[b]
            dot = sum(fa.get(int(p), 0.0) * v for p, v in zip(*fb))
            nf = np.sqrt((filt[a][1] ** 2).sum() * (fb[1] ** 2).sum())
            ua = dict(zip(cells[a][0].tolist(), cells[a][1].tolist()))
            dot_u = sum(ua.get(int(p), 0.0) * v for p, v in zip(*cells[b]))
            nu = np.sqrt((cells[a][1] ** 2).sum() * (cells[b][1] ** 2).sum())
            ea = np.sqrt((cells[a][1] ** 2).sum()) * sd[a]
            eb = np.sqrt((cells[b][1] ** 2).sum()) * sd[b]
            sad_eq, sad_tr = saddle(cells[a], cells[b], sd[a], sd[b], w)
            row = {
                "run": run.name, "a": a, "b": b, "id_a": ids[a], "id_b": ids[b],
                "r_tr": np.corrcoef(tr[:, a], tr[:, b])[0, 1], "r_hp": np.corrcoef(hp[:, a], hp[:, b])[0, 1],
                "ovl": dot / nf if nf > 0 else 0.0, "ovl_raw": dot_u / nu if nu > 0 else 0.0,
                "sep_px": dist, "sep_d": dist / d_px, "sad_eq": sad_eq, "sad_tr": sad_tr,
                "asym": min(ea, eb) / max(ea, eb) if max(ea, eb) > 0 else np.nan,
            }  # fmt: skip
            if gt is not None:
                ka, kb = best[a], best[b]
                ra = rs_all[a].get(ka, 0.0) if ka is not None else 0.0
                rb = rs_all[b].get(kb, 0.0) if kb is not None else 0.0
                if ka is not None and ka == kb and ra >= 0.5 and rb >= 0.5:
                    lab = "same"
                elif ka is not None and kb is not None and ka != kb and ra >= 0.5 and rb >= 0.5:
                    lab = "two"
                else:
                    lab = "unmatched"
                # union (trace-weighted) against the better cell's unit
                kk, rr = (ka, ra) if ra >= rb else (kb, rb)
                union_r = np.nan
                if kk is not None:
                    uv = {}
                    for (ii, vv), s in ((cells[a], sd[a]), (cells[b], sd[b])):
                        for p, v in zip(ii.tolist(), vv.tolist()):
                            uv[p] = uv.get(p, 0.0) + v * s
                    ui = np.array(list(uv), np.int64)
                    union_r = gt.r(ui, np.array(list(uv.values())), kk) - rr
                gs = np.hypot(*(gt.cen[ka] - gt.cen[kb])) / d_px if (ka is not None and kb is not None) else np.nan
                row.update({"label": lab, "unit_a": ka, "unit_b": kb, "r_a": ra, "r_b": rb,
                            "matched_a": int(matched[a]), "matched_b": int(matched[b]), "gt_sep_d": gs,
                            "union_r": union_r})  # fmt: skip
            rows.append(row)
    with open(out or run / "split_pairs.tsv", "w", newline="") as f:
        wr = csv.DictWriter(f, COLS, delimiter="\t", extrasaction="ignore")
        wr.writeheader()
        for r in rows:
            wr.writerow({k: (f"{v:.5g}" if isinstance(v, (float, np.floating)) else v) for k, v in r.items()})
    return rows


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("run", type=Path)
    ap.add_argument("sim", type=Path, nargs="?")
    ap.add_argument("--d-px", type=float, default=10.0)
    ap.add_argument("--all-det", action="store_true")
    ap.add_argument("--out", type=Path, help="default RUN_DIR/split_pairs.tsv")
    a = ap.parse_args(argv)
    rows = run_pairs(a.run, a.sim, a.d_px, a.all_det, a.out)
    print(f"{a.run.name}: {len(rows)} pairs")


if __name__ == "__main__":
    main()

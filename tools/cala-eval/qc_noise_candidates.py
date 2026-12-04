"""Score σ / numerator candidates for a route-independent QC peak SNR.

usage: qc_noise_candidates.py KIND RUNDIR OUT_TSV [cuts]   (KIND sim|real; OUT_TSV from qc_noise_map.py)

Candidates (per cell, route, span; tm = top 1 % mean - median of the route's clipped trace):
  today   tm / σ_mad(route)                         (the app's Extract QC)
  map     tm / σ_map                                (σ_map = Library::trace_noise, cells_pass2 model_sigma)
  mapvif  tm / (σ_map √vif)
  disc    tm / (k σ_map), k = Discover's σ / model σ of the cell (cells.tsv, last checkpoint in the span;
          run median when the cell has none)
  std_map (tm + B (σ_map − σ_mad(route))) / σ_map   noise-standardised numerator, B = 2.665
  std_disc same with σ_ref = k σ_map
  std_map_signed  as std_map with the signed trace's MAD of all differences in the bias term
KMODE=med takes k as the median over the checkpoints of the span's second half instead of the last one.
"""
import os
import sys

import numpy as np
import pandas as pd
from scipy.stats import rankdata, spearmanr

B = 2.665  # E[top-1 % mean - median] of Gaussian noise, in σ
kind, run, out = sys.argv[1], sys.argv[2], sys.argv[3]
cuts = [int(x) for x in sys.argv[4].split(",")] if len(sys.argv) > 4 and sys.argv[4] else []


def auc(s, l):
    ok = np.isfinite(s)
    s, l = s[ok], l[ok].astype(bool)
    if l.sum() == 0 or (~l).sum() == 0:
        return np.nan
    rk = rankdata(s)
    return (rk[l].sum() - l.sum() * (l.sum() + 1) / 2) / (l.sum() * (~l).sum())


df = pd.read_csv(out, sep="\t")
p2 = pd.read_csv(f"{run}/cells_pass2.tsv", sep="\t").set_index("id")
cells = pd.read_csv(f"{run}/cells.tsv", sep="\t", usecols=["frame", "id", "sigma", "model_sigma"])
cells = cells[np.isfinite(cells.sigma) & np.isfinite(cells.model_sigma) & (cells.model_sigma > 0)]
cells = cells.assign(k=cells.sigma / cells.model_sigma)
T = int(df.frames.max())
ends = {"all": T}
bounds = [0] + cuts + [T]
for i in range(len(bounds) - 1):
    ends[f"s{i + 1}"] = bounds[i + 1]
kmap = {}
starts = {"all": 0}
for i in range(len(bounds) - 1):
    starts[f"s{i + 1}"] = bounds[i]
KMODE = os.environ.get("KMODE", "last")
for span, e in ends.items():
    c = cells[cells.frame <= e]
    if KMODE == "last":
        kmap[span] = c.sort_values("frame").groupby("id").tail(1).set_index("id").k
    else:  # median over the checkpoints of the span's second half
        h = c[c.frame >= (starts[span] + e) / 2]
        kmap[span] = h.groupby("id").k.median()
k_all_med = float(kmap["all"].median())
fl = p2["flags"]
df["dup"] = df.id.map(lambda i: int(fl.get(i, 0)) & 4 != 0)
df["k"] = [kmap[s].get(i, k_all_med) for i, s in zip(df.id, df.span)]
ms = df.model_sigma
ref = df.k * ms
tm = df.top_minus_med
df["c_today"] = df.snr_mad
df["c_map"] = tm / ms
df["c_mapvif"] = tm / (ms * np.sqrt(df.vif))
df["c_disc"] = tm / ref
df["c_std_map"] = (tm + B * (ms - df.sigma_mad)) / ms
df["c_std_disc"] = (tm + B * (ref - df.sigma_mad)) / ref
df["c_std_map_signed"] = (tm + B * (ms - df.sigma_signed)) / ms
C = ["c_today", "c_map", "c_mapvif", "c_disc", "c_std_map", "c_std_disc", "c_std_map_signed"]
df.to_csv(out.replace(".tsv", "_cand.tsv"), sep="\t", index=False)

name = out.split("/")[-1].removesuffix(".tsv")
mp = f"{run}/minian.tsv"
minian = pd.read_csv(mp, sep="\t").set_index("id") if os.path.exists(mp) else None
rows = []
for span, d in df.groupby("span", sort=False):
    rep = d[d.route == "replay"].set_index("id")
    fac = d[d.route == "factor"].set_index("id").loc[rep.index]
    for c in C:
        r = dict(run=name, span=span, cand=c)
        pr, pf = rep[c] >= 5, fac[c] >= 5
        r["fail_rep"] = int((~pr).sum())
        r["fail_fac"] = int((~pf).sum())
        r["flips"] = int((pr != pf).sum())
        r["med_rep"] = rep[c].median()
        r["med_fac"] = fac[c].median()
        lr = np.log(fac[c].clip(lower=0.1) / rep[c].clip(lower=0.1))
        r["log_ratio_iqr"] = float(np.nanquantile(lr, .75) - np.nanquantile(lr, .25))
        if kind == "real" and minian is not None:
            m = np.asarray(rep.index.map(minian.mr) >= 0.5, dtype=bool)
            mtr = np.asarray(rep.index.map(minian.minian_tr), dtype=float)
            for route, x in (("rep", rep), ("fac", fac)):
                v = x[c].values
                r[f"auc_minian_{route}"] = auc(v, m)
                ok = np.isfinite(v) & np.isfinite(mtr)
                r[f"rho_mtr_{route}"] = spearmanr(v[ok], mtr[ok]).correlation
        if kind == "sim":
            m = rep.matched.values.astype(bool)
            nd = ~rep.dup.values
            for route, x in (("rep", rep), ("fac", fac)):
                v = x[c].values
                r[f"auc_{route}"] = auc(v, m)
                r[f"auc_nodup_{route}"] = auc(v[nd], m[nd])
                ok = np.isfinite(v) & np.isfinite(x.r_signed.values)
                r[f"rho_r_{route}"] = spearmanr(v[ok], x.r_signed.values[ok]).correlation
                mm = m & np.isfinite(v) & np.isfinite(x.gt_snr.values)
                r[f"rho_gt_{route}"] = spearmanr(v[mm], x.gt_snr.values[mm]).correlation
        rows.append(r)
res = pd.DataFrame(rows)
pd.set_option("display.width", 250)
pd.set_option("display.max_columns", 40)
print(res.round(3).to_string(index=False))
res.to_csv(out.replace(".tsv", "_cand_summary.tsv"), sep="\t", index=False)

"""Diagnostics of results/2026-12-04-qc-noise-from-map.md.

usage:
  qc_noise_diag.py sigma TSV...                  σ / truth (sims) or σ / map (real), peak SNR, pass counts and
                                                 event counts per route and span (TSVs from qc_noise_map.py)
  qc_noise_diag.py ratio TSV...                  σ_MAD / σ_map of matched and unmatched cells and its AUC (sims)
  qc_noise_diag.py numerator RUN OUT cuts fps    route gap of the peak-SNR numerator in map-σ units, on the raw
                                                 trace and on running means of 0.25 s and 1 s
"""
import sys

import numpy as np
import pandas as pd
from scipy.stats import rankdata, spearmanr


def auc(score, lab):
    ok = np.isfinite(score)
    s, l = score[ok], lab[ok].astype(bool)
    if l.sum() == 0 or (~l).sum() == 0:
        return np.nan
    rk = rankdata(s)
    return (rk[l].sum() - l.sum() * (l.sum() + 1) / 2) / (l.sum() * (~l).sum())


def q(v, p):
    v = np.asarray(v, float)
    v = v[np.isfinite(v)]
    return np.quantile(v, p) if v.size else np.nan


def sigma(paths):
    rows = []
    for path in paths:
        name = path.split("/")[-1].removesuffix(".tsv")
        df = pd.read_csv(path, sep="\t")
        sim = "sigma_truth" in df
        for (route, span), d in df.groupby(["route", "span"], sort=False):
            r = dict(run=name, route=route, span=span, cells=len(d))
            if sim:
                t = d.sigma_truth_replay
                m = d.matched.astype(bool)
                r["mad/truth"] = q(d.sigma_mad[m] / t[m], .5)
                r["signed/truth"] = q(d.sigma_signed[m] / t[m], .5)
                r["map/truth"] = q(d.model_sigma[m] / t[m], .5)
                r["map/truth_p10"] = q(d.model_sigma[m] / t[m], .1)
                r["map/truth_p90"] = q(d.model_sigma[m] / t[m], .9)
                r["mapvif/truth"] = q(d.model_sigma[m] * np.sqrt(d.vif[m]) / t[m], .5)
            else:
                r["mad/map"] = q(d.sigma_mad / d.model_sigma, .5)
                r["signed/map"] = q(d.sigma_signed / d.model_sigma, .5)
                r["signed/map_p10"] = q(d.sigma_signed / d.model_sigma, .1)
                r["signed/map_p90"] = q(d.sigma_signed / d.model_sigma, .9)
            for k in ("mad", "map"):
                v = d[f"snr_{k}"].values
                r[f"snr_{k}_med"] = q(v, .5)
                r[f"pass_{k}"] = int((v >= 5).sum())
                r[f"ev_{k}_med"] = q(d[f"events_{k}"], .5)
            rows.append(r)
    pd.set_option("display.width", 250)
    pd.set_option("display.max_columns", 60)
    print(pd.DataFrame(rows).round(3).to_string(index=False))


def ratio(paths):
    for path in paths:
        df = pd.read_csv(path, sep="\t")
        df = df[df.span == "all"]
        for route, d in df.groupby("route", sort=False):
            m = d.matched.values.astype(bool)
            rat = (d.sigma_mad / d.model_sigma).values
            print(f"{path.split('/')[-1]} {route}: σ_MAD/σ_map matched {np.nanmedian(rat[m]):.2f} "
                  f"unmatched {np.nanmedian(rat[~m]):.2f}; AUC(−ratio) {auc(-rat, m):.3f}; "
                  f"vif matched {np.nanmedian(d.vif[m]):.2f} unmatched {np.nanmedian(d.vif[~m]):.2f}")


def numerator(run, out, cuts, fps):
    fin = pd.read_csv(f"{run}/final.tsv", sep="\t")
    p2 = pd.read_csv(f"{run}/cells_pass2.tsv", sep="\t").set_index("id")
    n = len(fin)
    rep = np.fromfile(f"{run}/dump_trace.f32", "<f4")
    T = rep.size // n
    rep = rep.reshape(T, n)
    fac = np.fromfile(f"{run}/dump_trace_factors.f32", "<f4").reshape(T, n)
    c = [0] + [int(x) for x in cuts.split(",") if x] + [T]

    def num(x, w):
        if w > 1:
            x = np.convolve(x, np.ones(w) / w, mode="same")
        m = np.partition(x, x.size // 2)[x.size // 2]
        return np.sort(x)[-max(x.size // 100, 3):].mean() - m

    ws = [1, int(round(0.25 * fps)) | 1, int(round(1.0 * fps)) | 1]
    rows = []
    for s in range(n):
        cid = int(fin.id[s])
        ms = float(p2.model_sigma.get(cid, np.nan))
        for i in range(len(c) - 1):
            a, b = c[i], c[i + 1]
            r = dict(id=cid, span=f"s{i + 1}", model_sigma=ms)
            for w in ws:
                r[f"rep_w{w}"] = num(rep[a:b, s].astype(np.float64), w) / ms
                r[f"fac_w{w}"] = num(fac[a:b, s].astype(np.float64), w) / ms
            rows.append(r)
    df = pd.DataFrame(rows)
    df.to_csv(out, sep="\t", index=False)
    for span, d in df.groupby("span"):
        parts = [span]
        for w in ws:
            r_, f_ = d[f"rep_w{w}"], d[f"fac_w{w}"]
            parts.append(f"w{w}: replay {r_.median():.1f} factors {f_.median():.1f} gap {(r_ - f_).median():.2f} "
                         f"pass5 {(r_ >= 5).sum()} / {(f_ >= 5).sum()}")
        print(" | ".join(parts))


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "sigma":
        sigma(sys.argv[2:])
    elif cmd == "ratio":
        ratio(sys.argv[2:])
    elif cmd == "numerator":
        numerator(sys.argv[2], sys.argv[3], sys.argv[4], float(sys.argv[5]))
    else:
        print(__doc__)
        sys.exit(2)

"""Seed means of qc_noise_candidates.py summaries, and paired differences from `c_today` (mean ± 95 % t-CI).

usage: qc_noise_agg.py SPAN *_cand_summary.tsv
"""
import sys

import numpy as np
import pandas as pd
from scipy.stats import t as student_t

span = sys.argv[1]
df = pd.concat([pd.read_csv(p, sep="\t") for p in sys.argv[2:]])
df = df[df.span == span]
cols = [c for c in df.columns if c not in ("run", "span", "cand")]
g = df.groupby("cand", sort=False)[cols]
out = g.mean().round(3)
out["n_runs"] = g.size()
pd.set_option("display.width", 250)
pd.set_option("display.max_columns", 40)
print(out.to_string())

keys = [c for c in ("auc_rep", "auc_fac", "rho_r_rep", "rho_gt_rep") if c in df.columns]
if keys and df.run.nunique() > 1:
    base = df[df.cand == "c_today"].set_index("run")
    print(f"\npaired difference from c_today (replay unless named), mean ± 95 % CI over {df.run.nunique()} runs")
    for cand, d in df[df.cand != "c_today"].groupby("cand", sort=False):
        d = d.set_index("run")
        parts = []
        for k in keys:
            x = (d[k] - base.loc[d.index, "auc_rep" if k == "auc_fac" else k]).values
            h = student_t.ppf(0.975, len(x) - 1) * x.std(ddof=1) / np.sqrt(len(x))
            parts.append(f"{k} {x.mean():+.3f} ± {h:.3f}")
        print(f"  {cand:17s} " + "  ".join(parts))

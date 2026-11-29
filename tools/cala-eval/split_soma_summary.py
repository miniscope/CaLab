#!/usr/bin/env python
"""Per-run cell counts for the Final settle scope / split-soma merge arms, paired over sims.

    python tools/cala-eval/split_soma_summary.py ROOT BASE_ARM ARM [ARM ...] [--md OUT.md]

ROOT/<sim>/<arm>/ (the layout of `qc_eval --branch-after discover --branch ARM:...`) or ROOT/<arm>/<sim>/ hold
`qc_eval sim --dump` outputs. Per run, against the sim's GT (`multi_gt_split.py`'s definitions; motion
offset removed; pairs sims count every unit as detectable):
matched (Hungarian, r >= 0.7), false (cells not matched), dup (unmatched, best unit r >= 0.5 matched by
another cell), blend (r >= 0.5 to 2+ units and not a resolved close pair), resolved, cells; from stdout the
Final settle wall seconds, slow-loop work and cells at settle start and end. Prints paired d = arm - base,
mean and 95 % t-CI, pooled and per kind (static, motion, pairs).
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import numpy as np
from scipy import stats as st

sys.path.insert(0, str(Path(__file__).resolve().parent))
import demix_metrics as DM  # noqa: E402

CD = Path.home() / "Projects/cala-data"
KEYS = ["cells", "matched", "false", "dup", "blend", "resolved", "settle_s", "settle_work", "settle_dcells"]


def simdir(s):
    if s.startswith("pairs"):
        return CD / "demix-bench/measure/pairsim_v2191" / s
    return CD / ("sims-v3" if s.startswith(("v3_", "size")) else "sims-gt110") / s


def kind(s):
    return "pairs" if s.startswith("pairs") else ("motion" if "motion" in s else "static")


def settle_stats(run: Path):
    out = {"settle_s": np.nan, "settle_work": np.nan, "settle_dcells": np.nan}
    p = run / "stdout.log"
    if not p.exists():
        return out
    txt = p.read_text(errors="replace")
    m = re.search(r"settle: \d+ frames in ([\d.]+) s .*?work ([\d.e+]+)", txt)
    if m:
        out["settle_s"], out["settle_work"] = float(m.group(1)), float(m.group(2))
    c0 = re.search(r"stage settle-start: frames \d+ cells (\d+)", txt)
    c1 = re.search(r"stage settle-end wall_s [\d.]+: frames \d+ cells (\d+)", txt)
    if c0 and c1:
        out["settle_dcells"] = int(c1.group(1)) - int(c0.group(1))
    return out


def run_counts(run: Path, sim: str):
    cache = run / "split_counts.json"
    if cache.exists() and cache.stat().st_mtime >= (run / "footprints.bin").stat().st_mtime:
        return json.loads(cache.read_text())
    h, w, units, _ = DM.read_oracle(simdir(sim) / "oracle.bin")
    _, _, ids, cells, _ = DM.read_library(run / "footprints.bin")
    all_det = sim.startswith("pairs")
    det = [k for k, u in enumerate(units) if (u["det"] or all_det) and u["full"][2].max() > 0]
    G = np.stack([DM.dense_patch(units[k]["full"], h, w).ravel() for k in det])
    R = DM.pearson_matrix(cells, G, h, w)
    dy, dx = DM.estimate_offset(cells, units, DM.match(R, det, DM.LOOSE_R), w)
    if np.hypot(dy, dx) >= DM.MIN_OFFSET_PX:
        from scipy.ndimage import shift as nd_shift

        for r in range(G.shape[0]):
            G[r] = nd_shift(G[r].reshape(h, w), (dy, dx), order=1).ravel()
        R = DM.pearson_matrix(cells, G, h, w)
    del G
    m = DM.match(R, det, DM.MATCH_R)
    owner = {u: i for i, u in m.items()}
    res = blend = dup = 0
    for i in range(R.shape[0]):
        reach = [det[j] for j in np.flatnonzero(R[i] >= DM.LOOSE_R)]
        if len(reach) >= 2:
            if i in m and all(u in owner and owner[u] != i for u in reach if u != m[i]):
                res += 1
            else:
                blend += 1
        if i not in m and R[i].size and R[i].max() >= DM.LOOSE_R and det[int(np.argmax(R[i]))] in owner:
            dup += 1
    out = {"cells": len(cells), "matched": len(m), "false": len(cells) - len(m), "dup": dup, "blend": blend,
           "resolved": res}  # fmt: skip
    out.update(settle_stats(run))
    cache.write_text(json.dumps(out))
    return out


def find_runs(root: Path, arm: str):
    out = {}
    for d in sorted(root.iterdir()):
        if (d / arm / "footprints.bin").exists():
            out[d.name] = d / arm
        elif d.name == arm:
            for r in sorted(d.iterdir()):
                if (r / "footprints.bin").exists():
                    out[r.name] = r
    return out


def ci(x):
    x = np.asarray(x, float)
    x = x[np.isfinite(x)]
    if len(x) < 2:
        return np.nan, np.nan, np.nan
    m, se = x.mean(), x.std(ddof=1) / np.sqrt(len(x))
    h = st.t.ppf(0.975, len(x) - 1) * se
    return m, m - h, m + h


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("root", type=Path)
    ap.add_argument("base")
    ap.add_argument("arms", nargs="+")
    ap.add_argument("--md", type=Path)
    a = ap.parse_args(argv)
    base = find_runs(a.root, a.base)
    lines = []
    for arm in a.arms:
        runs = find_runs(a.root, arm)
        sims = [s for s in base if s in runs]
        rows = {s: (run_counts(base[s], s), run_counts(runs[s], s)) for s in sims}
        lines.append(f"\n### {arm} vs {a.base} ({len(sims)} sims)\n")
        lines.append("| metric | group | base | arm | d mean [95 % CI] |")
        lines.append("| --- | --- | ---: | ---: | --- |")
        for k in KEYS:
            for g in ("all", "static", "motion", "pairs"):
                ss = [s for s in sims if g == "all" or kind(s) == g]
                if not ss:
                    continue
                b = np.array([rows[s][0][k] for s in ss], float)
                n = np.array([rows[s][1][k] for s in ss], float)
                m, lo, hi = ci(n - b)
                extra = ""
                if k == "matched" and g in ("all", "motion"):
                    rel = ci((n - b) / b * 100)
                    extra = f"; rel {rel[0]:+.2f} % [{rel[1]:+.2f}, {rel[2]:+.2f}]"
                lines.append(f"| {k} | {g} | {np.nanmean(b):.2f} | {np.nanmean(n):.2f} | {m:+.2f} [{lo:+.2f}, {hi:+.2f}]{extra} |")
    txt = "\n".join(lines)
    print(txt)
    if a.md:
        a.md.write_text(txt + "\n")


if __name__ == "__main__":
    main()

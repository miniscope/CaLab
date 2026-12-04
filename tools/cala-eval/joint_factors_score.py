#!/usr/bin/env python
"""Score the paired runs of `joint_factors.sh` by the gates of results/2026-12-03-joint-factors-plan.md.

    joint_factors_score.py sims RUN_ROOT SIM_ROOT ARM [ARM ...] [--seeds 5-9] [--boundary 5000] [--json OUT]
    joint_factors_score.py real RUN_ROOT REC --cut 65632 [--diam 10] [--json OUT]

RUN_ROOT holds `<recording>/{F,R}-s<seed>/` as `factors_default_score.py` reads them (`F` settled on factors with
the window engine, `R` on the file with the frame engine; each run holds Extract on the file and on factors).

`sims` prints, per stitched arm, the gate rows S1-S7, D1, D2 and B1 (whole run; S6, S7 and D1 also over session B,
frames from `--boundary` on; B1 over the first 600 frames of session B) and the B2 caveat (rim units of session B:
true centre within 20 px of the frame edge), each as the paired mean over the sims with its 95 % t-CI, its margin
and the verdict "fail" (worse than the margin and the CI excludes 0) or "pass". Δ is F − R for footprints and
FF − RR for traces; the settle-only (FR − RR) and Extract-only (RF − RR) parts of the trace gates are reported.

`windows` prints, per factor window of the run (the window list of `F-s1/factor-windows.txt`), the median trace r
with truth of RR, RF and FF, as the mean over the sims (a diagnostic: is a window's deficit specific to the boundary).

`real` prints R1-R3 for Samara's Joint of 4 from the held-out runs (`hold/`, frames from `--cut` on).

Needs numpy and scipy (the minisim venv).
"""

from __future__ import annotations

import argparse
import itertools
import json
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import demix_metrics as M
import factors_default_score as FD
import settle_size as S

WINDOW = 600
RIM_PX = 20.0

# (id, label, key, kind of Δ, +1 if higher is better, margin)
SIM_GATES = (
    ("S1", "recall", "recall", "F", +1, 0.01),
    ("S2", "unmatched share", "unmatched", "F", -1, 0.01),
    ("S3", "light left out, median", "missed", "F", -1, 0.01),
    ("S4", "core shape error, median", "err_core", "F", -1, 0.005),
    ("S5", "excess on a neighbour's core, median", "excess_nb", "F", -1, 0.005),
    ("S6", "trace r with truth, median", "tr", "T", +1, 0.01),
    ("S7", "close-pair crosstalk, median", "xt", "T", -1, 0.02),
    ("D1", "dim third: trace r, median", "tr_dim", "T", +1, 0.03),
    ("D2", "dim third: light left out, median", "missed_dim", "F", -1, 0.02),
    ("B1", "trace r, first window of session B", "tr_b1", "T", +1, 0.01),
)
SESSION_B = ("S6", "S7", "D1")


def verdict(m: float, hw: float, better: int, margin: float) -> str:
    """'fail' when the mean Δ is worse than the margin and its 95 % CI excludes 0 (the plan's rule)."""
    if math.isnan(m):
        return "n/a"
    worse = -better * m
    lo_excl = (m - hw > 0) if better < 0 else (m + hw < 0)
    return "fail" if worse > margin and not math.isnan(hw) and lo_excl else "pass"


def run_traces(runs: dict, rows: dict, both: list, ncells: dict) -> dict[str, np.ndarray]:
    tr: dict[str, np.ndarray] = {}
    for a in "FR":
        idx = [int(rows[a][u]["i"]) for u in both]
        for src, name in (("R", "dump_signed.f32"), ("F", "dump_signed_factors.f32")):
            tr[a + src] = FD.traces(runs[a], name, ncells[a])[:, idx]
    return tr


def sim_extra(sim: Path, root: Path, boundary: int, base: dict) -> dict:
    """Session-B, first-window and rim measures of one sim's pair (on the units matched in both runs)."""
    runs = {a: root / sim.name / f"{a}-s1" for a in "FR"}
    h, w, units, C = M.read_oracle(sim / "oracle.bin")
    rows = {a: {int(r["u"]): r for r in S.score_run(sim, runs[a])} for a in "FR"}
    ncells = {a: len(M.read_library(runs[a] / "footprints.bin")[3]) for a in "FR"}
    both = base["units"]
    tr = run_traces(runs, rows, both, ncells)
    t = min(v.shape[0] for v in tr.values())
    G = C[both, :t].T.astype(np.float64)
    out: dict = {}
    for k in FD.KINDS:
        out[f"trB_{k}"] = FD.pearson_cols(tr[k][boundary:t], G[boundary:])
        out[f"trB1_{k}"] = FD.pearson_cols(tr[k][boundary : boundary + WINDOW], G[boundary : boundary + WINDOW])
    # Close pairs as FD.sim_pair picks them, over session B.
    cen = np.array([[units[u]["cy"], units[u]["cx"]] for u in both])
    areas = [(u["full"][2] > 0.5 * u["full"][2].max()).sum() for u in units if u["det"] and u["full"][2].max() > 0]
    diam = float(np.median(2 * np.sqrt(np.array(areas) / np.pi)))
    d = np.hypot(cen[:, None, 0] - cen[None, :, 0], cen[:, None, 1] - cen[None, :, 1]) / diam
    iu = np.triu_indices(len(both), 1)
    close = d[iu] < 1
    ia, ib = iu[0][close], iu[1][close]
    if len(ia):
        cg = FD.pearson_cols(G[boundary:, ia], G[boundary:, ib])
        for k in FD.KINDS:
            out[f"xtB_{k}"] = float(np.nanmedian(FD.pearson_cols(tr[k][boundary:t, ia], tr[k][boundary:t, ib]) - cg))
    # B2: rim units (true centre within RIM_PX of the frame edge).
    det = base["det_snr"]

    def rim(u: int) -> bool:
        cy, cx = units[u]["cy"], units[u]["cx"]
        return min(cy, cx, h - 1 - cy, w - 1 - cx) < RIM_PX

    rim_det = [u for u in det if rim(u)]
    out["rim_detectable"] = len(rim_det)
    for a in "FR":
        out[f"rim_recall_{a}"] = (
            sum(u in rows[a] for u in rim_det) / len(rim_det) if rim_det else float("nan")
        )
    keep = np.array([rim(u) for u in both])
    out["rim_both"] = int(keep.sum())
    for k in ("RR", "FF"):
        out[f"rim_trB_{k}"] = FD.med(out[f"trB_{k}"], keep) if keep.any() else float("nan")
    return out


def gate_values(p: dict, cuts: np.ndarray) -> dict[str, dict[str, float]]:
    """Per-sim gate values: {key: {'R': .., 'F': ..}} for footprints, {key: {'RR','FF','FR','RF'}} for traces."""
    dim = p["snr"] <= cuts[0]
    v: dict[str, dict[str, float]] = {
        "recall": {a: p[f"matched_{a}"] / p["detectable"] for a in "FR"},
        "unmatched": {a: 1 - p[f"matched_{a}"] / p[f"cells_{a}"] for a in "FR"},
        "missed": {a: FD.med(p[f"missed_{a}"]) for a in "FR"},
        "err_core": {a: FD.med(p[f"err_core_{a}"]) for a in "FR"},
        "excess_nb": {a: FD.med(p[f"excess_nb_{a}"]) for a in "FR"},
        "missed_dim": {a: FD.med(p[f"missed_{a}"], dim) for a in "FR"},
    }
    v["tr"] = {k: FD.med(p[f"tr_{k}"]) for k in FD.KINDS}
    v["tr_dim"] = {k: FD.med(p[f"tr_{k}"], dim) for k in FD.KINDS}
    v["xt"] = {k: p.get(f"xt_{k}", float("nan")) for k in FD.KINDS}
    v["tr_b1"] = {k: FD.med(p[f"trB1_{k}"]) for k in FD.KINDS}
    v["trB"] = {k: FD.med(p[f"trB_{k}"]) for k in FD.KINDS}
    v["tr_dimB"] = {k: FD.med(p[f"trB_{k}"], dim) for k in FD.KINDS}
    v["xtB"] = {k: p.get(f"xtB_{k}", float("nan")) for k in FD.KINDS}
    return v


def cmd_sims(a) -> int:
    lo, hi = (int(x) for x in a.seeds.split("-"))
    root, sims = Path(a.runs), Path(a.sims)
    report: dict = {}
    for arm in a.arms:
        P = []
        for s in range(lo, hi + 1):
            sim = sims / f"{arm}_s{s}"
            p = FD.sim_pair(sim, root)
            if p is None:
                continue
            p.update(sim_extra(sim, root, a.boundary, p))
            P.append(p)
        print(f"\n## {arm} ({len(P)} sims)\n")
        if not P:
            continue
        cuts = np.quantile(np.concatenate([q["all_snr"] for q in P]), [1 / 3, 2 / 3])
        print("| sim | same Discover | detectable | cells F / R | matched F / R | in both | dim in both | close pairs |")
        print("| --- | --- |" + " ---: |" * 6)
        for p in P:
            print(
                f"| {p['sim']} | {'yes' if p['same'] else '**no**'} | {p['detectable']} | {p['cells_F']} / {p['cells_R']} "
                f"| {p['matched_F']} / {p['matched_R']} | {len(p['units'])} | {int((p['snr'] <= cuts[0]).sum())} "
                f"| {p['close_pairs']} |"
            )
        V = [gate_values(p, cuts) for p in P]
        rows = []
        print("\n| gate | scope | R (RR) | F (FF) | Δ mean ± 95 % CI | margin | +/− | verdict | FR − RR | RF − RR |")
        print("| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |")
        for gid, label, key, kind, better, margin in SIM_GATES:
            scopes = [("whole", key)]
            if gid in SESSION_B:
                scopes.append(("session B", {"tr": "trB", "xt": "xtB", "tr_dim": "tr_dimB"}[key]))
            for scope, k in scopes:
                b, n = ("R", "F") if kind == "F" else ("RR", "FF")
                base = [v[k][b] for v in V]
                new = [v[k][n] for v in V]
                diffs = [y - x for x, y in zip(base, new, strict=True)]
                m, hw = FD.ci(diffs)
                pos = sum(d > 0 for d in diffs if not math.isnan(d))
                neg = sum(d < 0 for d in diffs if not math.isnan(d))
                ver = verdict(m, hw, better, margin)
                parts = ["", ""]
                if kind == "T":
                    parts = []
                    for x in ("FR", "RF"):
                        pm, ph = FD.ci([v[k][x] - v[k]["RR"] for v in V])
                        parts.append(f"{pm:+.4f} ± {FD.fmt(ph)}")
                print(
                    f"| {gid} {label} | {scope} | {FD.fmt(float(np.nanmean(base)))} | {FD.fmt(float(np.nanmean(new)))} "
                    f"| {m:+.4f} ± {FD.fmt(hw)} | {margin} | {pos}/{neg} | **{ver}** | {parts[0]} | {parts[1]} |"
                )
                rows.append(
                    {"gate": gid, "scope": scope, "base": base, "new": new, "mean": m, "hw": hw,
                     "margin": margin, "better": better, "verdict": ver}
                )  # fmt: skip
        # B2 caveat.
        rr = [p["rim_recall_R"] for p in P]
        rf = [p["rim_recall_F"] for p in P]
        tR = [p["rim_trB_RR"] for p in P]
        tF = [p["rim_trB_FF"] for p in P]
        m1, h1 = FD.ci([y - x for x, y in zip(rr, rf, strict=True)])
        m2, h2 = FD.ci([y - x for x, y in zip(tR, tF, strict=True)])
        print(
            f"\nB2 (caveat; rim units of session B, {sum(p['rim_detectable'] for p in P)} detectable, "
            f"{sum(p['rim_both'] for p in P)} matched in both): recall R {np.nanmean(rr):.4f}, F {np.nanmean(rf):.4f}, "
            f"Δ {m1:+.4f} ± {FD.fmt(h1)} ({verdict(m1, h1, +1, 0.02)} at 0.02); session-B trace r RR "
            f"{np.nanmean(tR):.4f}, FF {np.nanmean(tF):.4f}, Δ {m2:+.4f} ± {FD.fmt(h2)} ({verdict(m2, h2, +1, 0.02)} at 0.02)"
        )
        rows.append({"gate": "B2", "scope": "recall", "base": rr, "new": rf, "mean": m1, "hw": h1, "margin": 0.02,
                     "better": 1, "verdict": verdict(m1, h1, +1, 0.02)})  # fmt: skip
        rows.append({"gate": "B2", "scope": "trace r B", "base": tR, "new": tF, "mean": m2, "hw": h2, "margin": 0.02,
                     "better": 1, "verdict": verdict(m2, h2, +1, 0.02)})  # fmt: skip
        report[arm] = {"sims": [p["sim"] for p in P], "same": [p["same"] for p in P], "rows": rows}
    if a.json:
        Path(a.json).write_text(json.dumps(report, indent=1, default=float))
    return 0


def cmd_windows(a) -> int:
    lo, hi = (int(x) for x in a.seeds.split("-"))
    root, sims = Path(a.runs), Path(a.sims)
    for arm in a.arms:
        per = []
        starts: list[int] = []
        for s in range(lo, hi + 1):
            sim = sims / f"{arm}_s{s}"
            runs = {k: root / sim.name / f"{k}-s1" for k in "FR"}
            names = (runs["F"] / "factor-windows.txt").read_text().split()
            starts = sorted(int(n[1:].split(".")[0]) for n in names)
            _, _, _, C = M.read_oracle(sim / "oracle.bin")
            rows = {k: {int(r["u"]): r for r in S.score_run(sim, runs[k])} for k in "FR"}
            ncells = {k: len(M.read_library(runs[k] / "footprints.bin")[3]) for k in "FR"}
            both = sorted(set(rows["F"]) & set(rows["R"]))
            tr = run_traces(runs, rows, both, ncells)
            t = min(v.shape[0] for v in tr.values())
            G = C[both, :t].T.astype(np.float64)
            edges = [*starts, t]
            per.append([[FD.med(FD.pearson_cols(tr[k][w0:w1], G[w0:w1])) for k in ("RR", "RF", "FF")]
                        for w0, w1 in itertools.pairwise(edges)])  # fmt: skip
        x = np.array(per)
        print(f"\n## {arm} ({len(per)} sims)\n")
        print("| window start | frames | RR | RF | FF | FF − RR (min, max over sims) |")
        print("| ---: | ---: | ---: | ---: | ---: | ---: |")
        edges = [*starts, t]
        for i, w0 in enumerate(starts):
            d = x[:, i, 2] - x[:, i, 0]
            print(f"| {w0} | {edges[i + 1] - w0} | {x[:, i, 0].mean():.4f} | {x[:, i, 1].mean():.4f} | {x[:, i, 2].mean():.4f} "
                  f"| {d.mean():+.4f} ({d.min():+.4f}, {d.max():+.4f}) |")  # fmt: skip
    return 0


def cmd_real(a) -> int:
    d = Path(a.runs) / a.rec
    share: dict[str, list[float]] = {"R": [], "F": []}
    excess: dict[str, list[float]] = {"R": [], "F": []}
    print("| arm | seed | same Discover | cells | held-out share | close-pair excess |")
    print("| --- | ---: | --- | ---: | ---: | ---: |")
    for arm in "RF":
        for seed in (1, 2):
            run = d / f"{arm}-s{seed}"
            if not (run / "hold" / "dump_trace.f32").exists():
                continue
            pair = d / f"pair-s{seed}.txt"
            same = "yes" if pair.exists() and pair.read_text().startswith("same") else "**no**"
            p = S.proxies(run / "hold", a.cut, a.diam)
            s, e = p["new"]["frac"], p["corr_close"] - p["corr_far"]
            share[arm].append(s)
            excess[arm].append(e)
            n = len(M.read_footprints(run / "footprints.bin")[2])
            print(f"| {arm} | {seed} | {same} | {n} | {s:.4f} | {e:+.4f} |")
    rep: dict = {}
    if len(share["R"]) == 2 and len(share["F"]) == 2:
        rng = abs(share["R"][0] - share["R"][1])
        mR, mF = float(np.mean(share["R"])), float(np.mean(share["F"]))
        margin = max(rng, 0.2 * mR)
        ok = not (mF < mR - margin)
        print(f"\nR1 held-out share: R {mR:.4f} (range {rng:.4f}), F {mF:.4f}, margin {margin:.4f}: {'pass' if ok else 'fail'}")  # fmt: skip
        rep["R1"] = {"R": share["R"], "F": share["F"], "margin": margin, "verdict": "pass" if ok else "fail"}
        eR, eF = float(np.mean(excess["R"])), float(np.mean(excess["F"]))
        ok = not (eF > eR + 0.02)
        print(f"R2 close-pair excess: R {eR:+.4f}, F {eF:+.4f}, margin 0.02: {'pass' if ok else 'fail'}")
        rep["R2"] = {"R": excess["R"], "F": excess["F"], "margin": 0.02, "verdict": "pass" if ok else "fail"}
    cos: dict[str, float] = {}
    for arm in "RF":
        libs = [d / f"{arm}-s{s}" / "footprints.bin" for s in (1, 2)]
        if all(p.exists() for p in libs):
            m = FD.match_libs(*libs)
            cos[arm] = float(np.median([c for *_, c in m]))
            print(f"repeatability {arm}: {len(m)} shared cells, median cosine {cos[arm]:.4f}")
    if len(cos) == 2:
        ok = not (cos["F"] < cos["R"] - 0.02)
        print(f"R3 repeatability: R {cos['R']:.4f}, F {cos['F']:.4f}, margin 0.02: {'pass' if ok else 'fail'}")
        rep["R3"] = {"R": cos["R"], "F": cos["F"], "margin": 0.02, "verdict": "pass" if ok else "fail"}
    if a.json:
        Path(a.json).write_text(json.dumps(rep, indent=1))
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("sims")
    s.add_argument("runs")
    s.add_argument("sims")
    s.add_argument("arms", nargs="+")
    s.add_argument("--seeds", default="5-9")
    s.add_argument("--boundary", type=int, default=5000)
    s.add_argument("--json")
    s.set_defaults(fn=cmd_sims)
    w = sub.add_parser("windows")
    w.add_argument("runs")
    w.add_argument("sims")
    w.add_argument("arms", nargs="+")
    w.add_argument("--seeds", default="5-9")
    w.set_defaults(fn=cmd_windows)
    r = sub.add_parser("real")
    r.add_argument("runs")
    r.add_argument("rec")
    r.add_argument("--cut", type=int, required=True)
    r.add_argument("--diam", type=float, default=10.0)
    r.add_argument("--json")
    r.set_defaults(fn=cmd_real)
    a = ap.parse_args(argv)
    return a.fn(a)


if __name__ == "__main__":
    sys.exit(main())

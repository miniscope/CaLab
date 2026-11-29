#!/usr/bin/env python
"""Score the paired runs of `factors_default.sh` (results/2026-11-29-factors-default.md).

    factors_default_score.py sims RUN_ROOT SIM_ROOT ARM [ARM ...] [--seeds 5-9]
    factors_default_score.py real RUN_ROOT REC [REC ...] --cut 12000 [--diam 10]

RUN_ROOT holds `<recording>/{F,R}-s<seed>/` (`factors_default.sh pair`), real ones with `hold/`
(`factors_default.sh hold`). A sim recording is `<ARM>_s<seed>` with slow seed 1; a real one has slow seeds 1 and 2.
`F` settled on factors, `R` on the file. Each run holds Extract on the file (`dump_signed.f32`) and on factors
(`dump_signed_factors.f32`), so traces come in four kinds, named settle source then Extract source: RR, RF, FR, FF.

`sims` prints, per arm: the per-sim values, the paired differences F - R (footprints) and FF - RR, RF - RR, FR - RR
(traces) as mean and 95 % t-CI over the sims, on the units matched in both runs, for all cells and for the dim bin
(the third of the arm's detectable units with the lowest `gt.tsv` `snr`); and recall by `snr` third.

`real` prints, per recording: the held-out proxies of each fixed-library run after `--cut`, repeatability between
the two slow seeds per arm, footprint sizes, the agreement of F's and R's libraries (same Discover) and of the FF and
RR traces.

Needs numpy and scipy (the minisim venv).
"""

from __future__ import annotations

import argparse
import csv
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import demix_metrics as M
import settle_size as S

# Two-sided 95 % Student t by degrees of freedom.
T95 = {1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262}
FOOT = ("missed", "excess_nb", "err_core", "r")
KINDS = ("RR", "RF", "FR", "FF")


def tsv(path: Path) -> list[dict]:
    with path.open() as f:
        return list(csv.DictReader(f, delimiter="\t"))


def ci(d: list[float]) -> tuple[float, float]:
    """Mean and 95 % t half-width of paired differences (NaN half-width below 2 values)."""
    d = [v for v in d if not math.isnan(v)]
    if not d:
        return float("nan"), float("nan")
    m = float(np.mean(d))
    if len(d) < 2:
        return m, float("nan")
    return m, T95[len(d) - 1] * float(np.std(d, ddof=1)) / math.sqrt(len(d))


def pearson_cols(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Pearson r of matching columns of two (frames, n) arrays; NaN where a column is constant."""
    a = a - a.mean(0)
    b = b - b.mean(0)
    den = np.sqrt((a * a).sum(0) * (b * b).sum(0))
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(den > 0, (a * b).sum(0) / den, np.nan)


def traces(run: Path, name: str, n: int) -> np.ndarray:
    return np.fromfile(run / name, "<f4").reshape(-1, n).astype(np.float64)


def first_map(run: Path) -> int | None:
    """Frame of the run's first flat-field map (`flat_field_updates.tsv`), or None without one."""
    p = run / "flat_field_updates.tsv"
    if not p.exists():
        return None
    rows = tsv(p)
    if not rows:
        return None
    key = "frame" if "frame" in rows[0] else next(iter(rows[0]))
    return int(float(rows[0][key]))


def sim_pair(sim: Path, root: Path) -> dict | None:
    """Everything `sims` needs of one sim's pair, on the units matched in both runs."""
    runs = {a: root / sim.name / f"{a}-s1" for a in "FR"}
    if not all((r / "footprints.bin").exists() and (r / "dump_signed_factors.f32").exists() for r in runs.values()):
        return None
    pair = root / sim.name / "pair-s1.txt"
    same = pair.exists() and pair.read_text().startswith("same")
    _, _, units, C = M.read_oracle(sim / "oracle.bin")
    gt = tsv(runs["R"] / "gt.tsv")
    snr = {int(r["unit"]): float(r["snr"]) for r in gt if r["detectable"] == "1"}
    rows = {a: {int(r["u"]): r for r in S.score_run(sim, runs[a])} for a in "FR"}
    ncells = {a: len(M.read_library(runs[a] / "footprints.bin")[3]) for a in "FR"}
    both = sorted(set(rows["F"]) & set(rows["R"]))
    out: dict = {
        "sim": sim.name,
        "same": same,
        "detectable": len(snr),
        "units": both,
        "snr": np.array([snr.get(u, np.nan) for u in both]),
        "all_snr": np.array(sorted(snr.values())),
        "matched_units": {a: set(rows[a]) for a in "FR"},
        "det_snr": snr,
    }
    for a in "FR":
        out[f"cells_{a}"] = ncells[a]
        out[f"matched_{a}"] = len(rows[a])
        for k in FOOT:
            out[f"{k}_{a}"] = np.array([float(rows[a][u][k]) for u in both])
    # Traces of the matched cells, against their units' true traces.
    tr: dict[str, np.ndarray] = {}
    for a in "FR":
        idx = [int(rows[a][u]["i"]) for u in both]
        for src, name in (("R", "dump_signed.f32"), ("F", "dump_signed_factors.f32")):
            tr[a + src] = traces(runs[a], name, ncells[a])[:, idx]
    t = min(v.shape[0] for v in tr.values())
    G = C[both, :t].T.astype(np.float64)
    cut = first_map(runs["R"])
    out["first_map"] = cut
    for k in KINDS:
        out[f"tr_{k}"] = pearson_cols(tr[k][:t], G)
        if cut and 200 < cut < t - 200:
            out[f"tr_early_{k}"] = pearson_cols(tr[k][:cut], G[:cut])
            out[f"tr_late_{k}"] = pearson_cols(tr[k][cut:t], G[cut:])
    # Crosstalk: close matched pairs, trace correlation minus the truth's.
    cen = np.array([[units[u]["cy"], units[u]["cx"]] for u in both])
    areas = [(u["full"][2] > 0.5 * u["full"][2].max()).sum() for u in units if u["det"] and u["full"][2].max() > 0]
    diam = float(np.median(2 * np.sqrt(np.array(areas) / np.pi)))
    d = np.hypot(cen[:, None, 0] - cen[None, :, 0], cen[:, None, 1] - cen[None, :, 1]) / diam
    iu = np.triu_indices(len(both), 1)
    close = d[iu] < 1
    ia, ib = iu[0][close], iu[1][close]
    out["close_pairs"] = int(close.sum())
    if len(ia):
        cg = pearson_cols(G[:, ia], G[:, ib])
        for k in KINDS:
            out[f"xt_{k}"] = float(np.nanmedian(pearson_cols(tr[k][:t, ia], tr[k][:t, ib]) - cg))
    return out


def med(v: np.ndarray, keep: np.ndarray | None = None) -> float:
    v = v if keep is None else v[keep]
    v = v[~np.isnan(v)]
    return float(np.median(v)) if len(v) else float("nan")


def fmt(v: float, d: int = 4) -> str:
    return "-" if v is None or (isinstance(v, float) and math.isnan(v)) else f"{v:.{d}f}"


def delta_row(label: str, base: list[float], new: list[float], d: int = 4) -> str:
    m, hw = ci([n - b for b, n in zip(base, new, strict=True)])
    signs = [n - b for b, n in zip(base, new, strict=True) if not math.isnan(n - b)]
    pos, neg = sum(v > 0 for v in signs), sum(v < 0 for v in signs)
    mb = float(np.nanmean(base)) if base else float("nan")
    mn = float(np.nanmean(new)) if new else float("nan")
    return f"| {label} | {fmt(mb, d)} | {fmt(mn, d)} | {m:+.{d}f} ± {fmt(hw, d)} | {pos}/{neg} |"


def cmd_sims(a) -> int:
    lo, hi = (int(v) for v in a.seeds.split("-"))
    root, sims = Path(a.runs), Path(a.sims)
    for arm in a.arms:
        P = [p for s in range(lo, hi + 1) if (p := sim_pair(sims / f"{arm}_s{s}", root)) is not None]
        print(f"\n## {arm} ({len(P)} sims)\n")
        if not P:
            continue
        cuts = np.quantile(np.concatenate([p["all_snr"] for p in P]), [1 / 3, 2 / 3])
        print(f"`snr` thirds of the detectable units: below {cuts[0]:.2f}, to {cuts[1]:.2f}, above.\n")
        print("| sim | same Discover | detectable | cells F / R | matched F / R | unmatched F / R | in both | dim in both | close pairs | first map |")  # fmt: skip
        print("| --- | --- |" + " ---: |" * 8)
        for p in P:
            dim = int((p["snr"] <= cuts[0]).sum())
            print(
                f"| {p['sim']} | {'yes' if p['same'] else '**no**'} | {p['detectable']} | {p['cells_F']} / {p['cells_R']} | "
                f"{p['matched_F']} / {p['matched_R']} | {p['cells_F'] - p['matched_F']} / {p['cells_R'] - p['matched_R']} | "
                f"{len(p['units'])} | {dim} | {p['close_pairs']} | {p['first_map'] or '-'} |"
            )
        print("\nRecall by `snr` third (matched / detectable, summed over the sims):\n")
        print("| third | detectable | recall R | recall F |")
        print("| --- | ---: | ---: | ---: |")
        edges = [-np.inf, cuts[0], cuts[1], np.inf]
        for b, name in enumerate(("dim", "middle", "bright")):
            n = hit_r = hit_f = 0
            for p in P:
                us = [u for u, s in p["det_snr"].items() if edges[b] < s <= edges[b + 1]]
                n += len(us)
                hit_r += sum(u in p["matched_units"]["R"] for u in us)
                hit_f += sum(u in p["matched_units"]["F"] for u in us)
            print(f"| {name} | {n} | {hit_r / max(n, 1):.3f} | {hit_f / max(n, 1):.3f} |")

        print("\nPaired differences over the sims (per-sim medians; mean ± 95 % t-CI; signs +/−):\n")
        print("| measure | base | new | Δ | +/− |")
        print("| --- | ---: | ---: | ---: | ---: |")
        print(delta_row("S1 recall, F − R", [p["matched_R"] / p["detectable"] for p in P], [p["matched_F"] / p["detectable"] for p in P]))  # fmt: skip
        print(delta_row("S2 unmatched share, F − R", [1 - p["matched_R"] / p["cells_R"] for p in P], [1 - p["matched_F"] / p["cells_F"] for p in P]))  # fmt: skip
        for scope, keep in (("all", lambda p: None), ("dim", lambda p: p["snr"] <= cuts[0])):
            for k, name in zip(FOOT, ("light left out", "excess on a neighbour's core", "core shape error", "footprint r"), strict=True):  # fmt: skip
                print(delta_row(f"{name}, {scope}, F − R", [med(p[f"{k}_R"], keep(p)) for p in P], [med(p[f"{k}_F"], keep(p)) for p in P], 5 if k == "err_core" else 4))  # fmt: skip
            for kind in ("FF", "RF", "FR"):
                print(delta_row(f"trace r, {scope}, {kind} − RR", [med(p["tr_RR"], keep(p)) for p in P], [med(p[f"tr_{kind}"], keep(p)) for p in P]))  # fmt: skip
            for part in ("early", "late"):
                Q = [p for p in P if f"tr_{part}_RR" in p]
                if Q:
                    print(delta_row(f"trace r, {scope}, {part} frames, FF − RR", [med(p[f"tr_{part}_RR"], keep(p)) for p in Q], [med(p[f"tr_{part}_FF"], keep(p)) for p in Q]))  # fmt: skip
        Q = [p for p in P if "xt_RR" in p]
        for kind in ("FF", "RF", "FR"):
            print(delta_row(f"S7 close-pair crosstalk, {kind} − RR", [p["xt_RR"] for p in Q], [p[f"xt_{kind}"] for p in Q]))  # fmt: skip

        print("\nPer cell, pooled over the sims: trace r of FF minus RR.\n")
        print("| cells | n | median Δ | share better on FF | 10th percentile of Δ | cells worse by more than 0.05 |")
        print("| --- | ---: | ---: | ---: | ---: | ---: |")
        d = np.concatenate([p["tr_FF"] - p["tr_RR"] for p in P])
        s = np.concatenate([p["snr"] for p in P])
        for name, keep in (("all", np.ones(len(d), bool)), ("dim", s <= cuts[0]), ("middle", (s > cuts[0]) & (s <= cuts[1])), ("bright", s > cuts[1])):  # fmt: skip
            v = d[keep & ~np.isnan(d)]
            if len(v):
                print(f"| {name} | {len(v)} | {np.median(v):+.4f} | {(v > 0).mean():.2f} | {np.quantile(v, 0.1):+.4f} | {(v < -0.05).sum()} |")  # fmt: skip
    return 0


def unit_rows(cells: list) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    r = np.concatenate([np.full(len(i), k) for k, (i, _) in enumerate(cells)])
    c = np.concatenate([i for i, _ in cells])
    v = np.concatenate([v / np.sqrt((v * v).sum()) for _, v in cells])
    return r, c, v


def match_libs(a: Path, b: Path, floor: float = 0.7) -> list[tuple[int, int, float]]:
    """One-to-one matches (cosine >= floor) of two `footprints.bin`: (index in a, index in b, cosine)."""
    from scipy.optimize import linear_sum_assignment
    from scipy.sparse import csr_matrix

    h, w, A = M.read_footprints(a)
    _, _, B = M.read_footprints(b)

    def mat(cells: list) -> csr_matrix:
        keep = [(i[v > 0], v[v > 0]) if (v > 0).any() else (i[:1], np.ones(1)) for i, v in cells]
        r, c, v = unit_rows(keep)
        return csr_matrix((v, (r, c)), shape=(len(cells), h * w))

    Cm = (mat(A) @ mat(B).T).toarray()
    ri, ci_ = linear_sum_assignment(-Cm)
    return [(int(i), int(j), float(Cm[i, j])) for i, j in zip(ri, ci_, strict=True) if Cm[i, j] >= floor]


def sizes(lib: Path) -> tuple[float, float, int]:
    """Median pixels with light and pixels at >= 10 % of peak, and the cell count."""
    _, _, cells, _ = S.load_any(lib)
    return (
        float(np.median([len(v) for _, v in cells])),
        float(np.median([(v >= 0.1 * v.max()).sum() for _, v in cells])),
        len(cells),
    )


def cmd_real(a) -> int:
    root = Path(a.runs)
    for rec in a.recs:
        d = root / rec
        print(f"\n## {rec}\n")
        print("| arm | seed | same Discover | cells | pixels with light | pixels ≥ 10 % of peak | held-out share | close-pair excess |")  # fmt: skip
        print("| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |")
        for arm in "RF":
            for seed in (1, 2):
                run = d / f"{arm}-s{seed}"
                if not (run / "footprints.bin").exists():
                    continue
                pair = d / f"pair-s{seed}.txt"
                same = "yes" if pair.exists() and pair.read_text().startswith("same") else "**no**"
                npos, n10, n = sizes(run / "footprints.bin")
                share = excess = float("nan")
                if (run / "hold" / "final.tsv").exists() and (run / "hold" / "dump_trace.f32").exists():
                    p = S.proxies(run / "hold", a.cut, a.diam)
                    share, excess = p["new"]["frac"], p["corr_close"] - p["corr_far"]
                print(f"| {arm} | {seed} | {same} | {n} | {npos:.0f} | {n10:.0f} | {fmt(share)} | {excess:+.3f} |")
        print("\n| comparison | matched cells | median cosine |")
        print("| --- | ---: | ---: |")
        for arm in "RF":
            libs = [d / f"{arm}-s{s}" / "footprints.bin" for s in (1, 2)]
            if all(p.exists() for p in libs):
                m = match_libs(*libs)
                print(f"| repeatability, {arm}: seed 1 against seed 2 | {len(m)} | {np.median([c for *_, c in m]):.4f} |")
        for seed in (1, 2):
            libs = [d / f"{arm}-s{seed}" / "footprints.bin" for arm in "FR"]
            if all(p.exists() for p in libs):
                m = match_libs(*libs, floor=0.0)
                print(f"| same Discover, seed {seed}: F against R | {len(m)} | {np.median([c for *_, c in m]):.4f} |")
                m0 = match_libs(d / f"R-s{seed}" / "footprints_settle0.bin", libs[1], floor=0.0)
                print(f"| seed {seed}: R against Discover's library | {len(m0)} | {np.median([c for *_, c in m0]):.4f} |")
        print("\n| traces, seed | matched cells | median r | median sd(x − y) / sd(y) | 90th percentile |")
        print("| --- | ---: | ---: | ---: | ---: |")
        for seed in (1, 2):
            f, r = d / f"F-s{seed}", d / f"R-s{seed}"
            if not ((f / "dump_signed_factors.f32").exists() and (r / "dump_signed.f32").exists()):
                continue
            nf, nr = (len(M.read_footprints(x / "footprints.bin")[2]) for x in (f, r))
            m = match_libs(f / "footprints.bin", r / "footprints.bin")
            for label, x, y in (
                ("FF against RR", traces(f, "dump_signed_factors.f32", nf), traces(r, "dump_signed.f32", nr)),
                ("RF against RR (Extract only)", traces(r, "dump_signed_factors.f32", nr), traces(r, "dump_signed.f32", nr)),  # fmt: skip
                ("FR against RR (settle only)", traces(f, "dump_signed.f32", nf), traces(r, "dump_signed.f32", nr)),
            ):
                same_lib = label.startswith("RF")
                ia = [j if same_lib else i for i, j, _ in m]
                ib = [j for _, j, _ in m]
                xa, yb = x[:, ia], y[:, ib]
                rr = pearson_cols(xa, yb)
                with np.errstate(invalid="ignore", divide="ignore"):
                    sd = (xa - yb).std(0) / yb.std(0)
                sd = sd[np.isfinite(sd)]
                print(f"| {label}, {seed} | {len(m)} | {np.nanmedian(rr):.3f} | {np.median(sd):.3f} | {np.quantile(sd, 0.9):.2f} |")  # fmt: skip
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("sims")
    s.add_argument("runs")
    s.add_argument("sims")
    s.add_argument("arms", nargs="+")
    s.add_argument("--seeds", default="5-9")
    s.set_defaults(fn=cmd_sims)
    r = sub.add_parser("real")
    r.add_argument("runs")
    r.add_argument("recs", nargs="+")
    r.add_argument("--cut", type=int, required=True)
    r.add_argument("--diam", type=float, default=10.0)
    r.set_defaults(fn=cmd_real)
    a = ap.parse_args(argv)
    return a.fn(a)


if __name__ == "__main__":
    sys.exit(main())

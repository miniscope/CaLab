#!/usr/bin/env python
"""Score the runs of `settle_step.sh` (results/2026-11-30-settle-step.md): every arm against `b16-full`.

    settle_step_score.py sims RUN_ROOT SIM_ROOT FAMILY [FAMILY ...] [--seeds 5-9] [--base b16-full]
    settle_step_score.py real RUN_ROOT REC [REC ...] --cut 12000 [--diam 10] [--base b16-full]
    settle_step_score.py cost RUN_DIR [RUN_DIR ...]
    settle_step_score.py pooled RUN_DIR:SIM_DIR [...] [--base b16-full]
    settle_step_score.py band-real RUN_ROOT REC --fov MASK [--diam 10] [--base b16-full]
    settle_step_score.py agree RUN_DIR [RUN_DIR ...] [--base b16-full]

A sim run tree is `RUN_ROOT/<FAMILY>_s<seed>/<arm>/` (slow seed 1); a real one `RUN_ROOT/<REC>/s<seed>/<arm>/`
with `hold/` (`settle_step.sh hold`), slow seeds 1 and 2.

`sims` prints, per family, the gate table of the rule: for each arm, the paired Δ arm − base over the sims (mean ±
95 % t-CI, on the units matched in both runs) of recall, unmatched share, light left out, excess on a neighbour's
core, core shape error, footprint r, signed trace r and close-pair crosstalk, each marked FAIL when worse than its
margin with a CI that excludes 0. `real` prints the held-out share, close-pair excess and seed-to-seed
repeatability per arm and the R gates. `cost` prints each arm's settle line (wall, frames/s, visits, refines,
publishes, work) from the run logs.

`pooled` (results/2026-11-30-settle-window.md, section 8): the sim gate table pooled over the given runs (a run dir
paired with its sim), FAIL when the mean Δ is worse than its margin, and the band report: detectable units centred
within one cell diameter of the field of view's edge (FOV mask from the run's `never/never0000000.u8`, written by
`--settle-never-out`), their recall and, on the units matched in both, light left out, core shape error and
footprint r. `band-real`: cells centred in the band per arm and seed, and the median cosine of the band cells matched
one to one with the base of the same seed; MASK is a `--settle-never-out` mask of the recording.

`agree` (results/2026-11-30-settle-window-app.md, part 4): per run dir (one Discover), the median cosine of the
final footprints matched one to one at ≥ 0.7 of each arm against the base and against the arm before it in `ARMS`
(the ladder), with the cells matched; for two run dirs of one recording (`.../s1`, `.../s2`) also the base's seed 1
vs seed 2.

Needs numpy and scipy (the minisim venv).
"""

from __future__ import annotations

import argparse
import math
import os
import re
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import demix_metrics as M
import factors_default_score as F
import settle_size as S

# The scored arms (the rule as amended before scoring: results/2026-11-30-settle-step.md); `ARMS` in the
# environment overrides them, as in `settle_step.sh` (results/2026-11-30-settle-window.md: `b16-full b600-stats
# window`).
ARMS = os.environ.get("ARMS", "b16-full b600-full b600-frozen b600-stats").split()
# (key, label, margin, sign): sign +1 when larger is better.
GATES = [
    ("recall", "S1 recall", 0.01, +1),
    ("unmatched", "S2 unmatched share", 0.01, -1),
    ("missed", "S3 light left out", 0.01, -1),
    ("err_core", "S4 core shape error", 0.005, -1),
    ("excess_nb", "S5 excess on a neighbour's core", 0.005, -1),
    ("r", "S6 footprint r", 0.002, +1),
    ("trace", "S7 signed trace r", 0.01, +1),
    ("xt", "S8 close-pair crosstalk", 0.02, -1),
]


def sim_values(sim: Path, base: Path, run: Path) -> dict | None:
    """Per-sim medians of one arm and the base on the units both matched, plus counts."""
    if not all((r / "footprints.bin").exists() and (r / "dump_signed.f32").exists() for r in (base, run)):
        return None
    _, _, units, C = M.read_oracle(sim / "oracle.bin")
    det = {int(r["unit"]) for r in F.tsv(base / "gt.tsv") if r["detectable"] == "1"}
    rows = {k: {int(r["u"]): r for r in S.score_run(sim, d)} for k, d in (("b", base), ("a", run))}
    n = {k: len(M.read_library(d / "footprints.bin")[3]) for k, d in (("b", base), ("a", run))}
    both = sorted(set(rows["a"]) & set(rows["b"]))
    out: dict = {}
    for k, d in (("b", base), ("a", run)):
        v = {
            "recall": len(rows[k]) / len(det),
            "unmatched": 1 - len(rows[k]) / n[k],
            "cells": n[k],
        }
        for key in ("missed", "err_core", "excess_nb", "r"):
            v[key] = float(np.median([float(rows[k][u][key]) for u in both]))
        idx = [int(rows[k][u]["i"]) for u in both]
        tr = F.traces(d, "dump_signed.f32", n[k])[:, idx]
        t = min(tr.shape[0], C.shape[1])
        G = C[both, :t].T.astype(np.float64)
        v["trace"] = float(np.nanmedian(F.pearson_cols(tr[:t], G)))
        cen = np.array([[units[u]["cy"], units[u]["cx"]] for u in both])
        areas = [(u["full"][2] > 0.5 * u["full"][2].max()).sum() for u in units if u["det"] and u["full"][2].max() > 0]
        diam = float(np.median(2 * np.sqrt(np.array(areas) / np.pi)))
        dd = np.hypot(cen[:, None, 0] - cen[None, :, 0], cen[:, None, 1] - cen[None, :, 1]) / diam
        iu = np.triu_indices(len(both), 1)
        close = dd[iu] < 1
        ia, ib = iu[0][close], iu[1][close]
        v["xt"] = (
            float(np.nanmedian(F.pearson_cols(tr[:t, ia], tr[:t, ib]) - F.pearson_cols(G[:, ia], G[:, ib])))
            if len(ia)
            else float("nan")
        )
        out[k] = v
    out["n_both"] = len(both)
    return out


def verdict(d: list[float], margin: float, sign: int) -> str:
    m, hw = F.ci(d)
    if math.isnan(m):
        return "-"
    worse = -sign * m
    excl = not math.isnan(hw) and abs(m) > hw
    return "**FAIL**" if worse > margin and excl else "pass"


def cmd_sims(a) -> int:
    lo, hi = (int(v) for v in a.seeds.split("-"))
    root, sims = Path(a.runs), Path(a.sims)
    for fam in a.families:
        vals: dict[str, list[dict]] = {}
        for s in range(lo, hi + 1):
            d = root / f"{fam}_s{s}"
            for arm in ARMS:
                if arm == a.base:
                    continue
                v = sim_values(sims / f"{fam}_s{s}", d / a.base, d / arm)
                if v is not None:
                    vals.setdefault(arm, []).append(v)
        print(f"\n## {fam}\n")
        print("Paired Δ arm − " + a.base + " over the sims (mean ± 95 % t-CI); FAIL: worse than the margin and CI excludes 0.\n")  # fmt: skip
        print("| arm | sims | " + " | ".join(f"{lab} (±{mg})" for _, lab, mg, _ in GATES) + " | gates |")
        print("| --- | ---: |" + " ---: |" * len(GATES) + " --- |")
        for arm in ARMS:
            V = vals.get(arm)
            if not V:
                continue
            cells, fails = [], []
            for key, lab, mg, sg in GATES:
                d = [v["a"][key] - v["b"][key] for v in V]
                m, hw = F.ci(d)
                vd = verdict(d, mg, sg)
                if vd != "pass" and vd != "-":
                    fails.append(lab.split()[0])
                cells.append(f"{m:+.4f} ± {F.fmt(hw)}" + (" **FAIL**" if vd.startswith("**") else ""))
            print(f"| {arm} | {len(V)} | " + " | ".join(cells) + f" | {'FAIL ' + ','.join(fails) if fails else 'pass'} |")
        base = vals.get(next(iter(vals)), []) if vals else []
        if base:
            print("\nBase (" + a.base + ") means over the sims: " + ", ".join(f"{k} {np.mean([v['b'][k] for v in base]):.4f}" for k, *_ in GATES))  # fmt: skip
    return 0


def cmd_real(a) -> int:
    root = Path(a.runs)
    for rec in a.recs:
        d = root / rec
        print(f"\n## {rec}\n")
        res: dict[str, dict] = {}
        for arm in ARMS:
            share, excess, cells = [], [], []
            for s in (1, 2):
                run = d / f"s{s}" / arm
                if (run / "hold" / "final.tsv").exists() and (run / "hold" / "dump_trace.f32").exists():
                    p = S.proxies(run / "hold", a.cut, a.diam)
                    share.append(p["new"]["frac"])
                    excess.append(p["corr_close"] - p["corr_far"])
                if (run / "footprints.bin").exists():
                    cells.append(len(M.read_footprints(run / "footprints.bin")[2]))
            libs = [d / f"s{s}" / arm / "footprints.bin" for s in (1, 2)]
            rep = shared = float("nan")
            if all(p.exists() for p in libs):
                m = F.match_libs(*libs)
                rep, shared = float(np.median([c for *_, c in m])), len(m)
            res[arm] = {"share": share, "excess": excess, "rep": rep, "shared": shared, "cells": cells}
        b = res[a.base]
        print("| arm | cells s1, s2 | held-out share s1, s2 | close-pair excess s1, s2 | repeatability (shared) | R1 | R2 | R3 |")  # fmt: skip
        print("| --- | --- | --- | --- | --- | --- | --- | --- |")
        for arm in ARMS:
            r = res[arm]
            if len(r["share"]) < 2:
                print(f"| {arm} | {r['cells']} | {r['share']} | - | {F.fmt(r['rep'])} ({r['shared']}) | - | - | - |")
                continue
            g = ["-", "-", "-"]
            if len(b["share"]) == 2:
                lim = max(abs(b["share"][0] - b["share"][1]), 0.1 * float(np.mean(b["share"])))
                dr1 = float(np.mean(b["share"]) - np.mean(r["share"]))
                g[0] = f"{'FAIL' if dr1 > lim else 'pass'} ({-dr1:+.5f}; line {lim:.5f})"
                dr2 = float(np.mean(r["excess"]) - np.mean(b["excess"]))
                g[1] = f"{'FAIL' if dr2 > 0.02 else 'pass'} ({dr2:+.3f})"
            if not math.isnan(r["rep"]) and not math.isnan(b["rep"]):
                dr3 = b["rep"] - r["rep"]
                g[2] = f"{'FAIL' if dr3 > 0.01 else 'pass'} ({-dr3:+.4f})"
            print(
                f"| {arm} | {', '.join(map(str, r['cells']))} | {', '.join(f'{x:.5f}' for x in r['share'])} | "
                f"{', '.join(f'{x:+.3f}' for x in r['excess'])} | {F.fmt(r['rep'])} ({r['shared']}) | {g[0]} | {g[1]} | {g[2]} |"  # fmt: skip
            )
    return 0


SETTLE = re.compile(
    r"settle: (\d+) frames in ([\d.]+) s \((\d+) frames/s\), (\d+) visits, (\d+) refines, (\d+) publishes, work ([\d.e+]+)"
)
SOURCE = re.compile(r"settle source: (.*)")
ENGINE = re.compile(r"settle engine: (.*)")


def cmd_cost(a) -> int:
    print("| run | arm | frames | settle wall s | frames/s | visits / frame | refines / frame | publishes | work / frame | source; engine |")  # fmt: skip
    print("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |")
    for run in a.runs:
        run = Path(run)
        for arm in ARMS:
            log = run / arm / "settle.txt"
            if not log.exists():
                continue
            txt = log.read_text()
            m, src, eng = SETTLE.search(txt), SOURCE.search(txt), ENGINE.search(txt)
            if not m:
                continue
            fr, wall, fps, vis, ref, pub, work = m.groups()
            fr = int(fr)
            label = f"{run.parent.name}/{run.name}" if run.parent.parent.name == "real" else run.name
            print(
                f"| {label} | {arm} | {fr} | {float(wall):.1f} | {fps} | {int(vis) / fr:.3f} | {int(ref) / fr:.3f} | "
                f"{pub} | {float(work) / fr:.3e} | {src.group(1) if src else '-'}; {eng.group(1) if eng else 'frame'} |"
            )
    return 0


def fov_from_never(path: Path, side: tuple[int, int]) -> np.ndarray:
    """The FOV mask (True inside) of a `--settle-never-out` mask file (bit 2: outside the field of view)."""
    a = np.fromfile(path, np.uint8).reshape(side)
    return (a & 2) == 0


def band_of(fov: np.ndarray, diam: float) -> np.ndarray:
    """Pixels inside the FOV within `diam` of a pixel outside it (the frame border counts as outside)."""
    from scipy import ndimage

    padded = np.pad(fov, 1, constant_values=False)
    return fov & (ndimage.distance_transform_edt(padded)[1:-1, 1:-1] <= diam)


def band_values(sim: Path, run: Path, band: np.ndarray) -> dict:
    """Detectable units centred in the band: count, recall, and medians on the matched ones."""
    h, w, units, _ = M.read_oracle(sim / "oracle.bin")
    det = {int(r["unit"]) for r in F.tsv(run / "gt.tsv") if r["detectable"] == "1"}
    inb = {u for u in det if band[min(h - 1, max(0, round(units[u]["cy"]))), min(w - 1, max(0, round(units[u]["cx"])))]}
    rows = {int(r["u"]): r for r in S.score_run(sim, run) if int(r["u"]) in inb}
    return {"n": len(inb), "rows": rows}


def cmd_pooled(a) -> int:
    pairs = [tuple(Path(x) for x in p.split(":", 1)) for p in a.pairs]
    vals: dict[str, list[dict]] = {}
    bands: dict[str, list[tuple[dict, dict]]] = {}
    for run, sim in pairs:
        never = run / "never" / "never0000000.u8"
        for arm in ARMS:
            if arm == a.base:
                continue
            v = sim_values(sim, run / a.base, run / arm)
            if v is not None:
                vals.setdefault(arm, []).append(v)
            if never.exists() and (run / arm / "footprints.bin").exists():
                h, w, units, _ = M.read_oracle(sim / "oracle.bin")
                areas = [(u["full"][2] > 0.5 * u["full"][2].max()).sum() for u in units if u["det"] and u["full"][2].max() > 0]  # fmt: skip
                diam = float(np.median(2 * np.sqrt(np.array(areas) / np.pi)))
                band = band_of(fov_from_never(never, (h, w)), diam)
                bands.setdefault(arm, []).append((band_values(sim, run / a.base, band), band_values(sim, run / arm, band)))  # fmt: skip
    print(f"\n## pooled over {len(pairs)} runs\n")
    print("Δ arm − " + a.base + " (mean ± 95 % t-CI); FAIL: the mean is worse than the margin.\n")
    print("| arm | runs | " + " | ".join(f"{lab} (±{mg})" for _, lab, mg, _ in GATES) + " | gates |")
    print("| --- | ---: |" + " ---: |" * len(GATES) + " --- |")
    for arm in ARMS:
        V = vals.get(arm)
        if not V:
            continue
        cells, fails = [], []
        for key, lab, mg, sg in GATES:
            d = [v["a"][key] - v["b"][key] for v in V]
            m, hw = F.ci(d)
            bad = -sg * m > mg
            if bad:
                fails.append(lab.split()[0])
            cells.append(f"{m:+.4f} ± {F.fmt(hw)}" + (" **FAIL**" if bad else ""))
        print(f"| {arm} | {len(V)} | " + " | ".join(cells) + f" | {'FAIL ' + ','.join(fails) if fails else 'pass'} |")
    print("\nBand (units centred within one cell diameter of the FOV edge), per run: units, recall base → arm; on the units matched in both, median light left out, core shape error, footprint r, base → arm.\n")  # fmt: skip
    print("| arm | run | band units | recall | light left out | core error | footprint r |")
    print("| --- | --- | ---: | --- | --- | --- | --- |")
    for arm, lst in bands.items():
        for (run, _), (b, r) in zip(pairs, lst, strict=True):
            both = sorted(set(b["rows"]) & set(r["rows"]))
            med = lambda x, k: float(np.median([float(x["rows"][u][k]) for u in both])) if both else float("nan")  # noqa: E731
            rec = lambda x: len(x["rows"]) / x["n"] if x["n"] else float("nan")  # noqa: E731
            print(
                f"| {arm} | {run.name} | {b['n']} | {rec(b):.3f} → {rec(r):.3f} | {med(b, 'missed'):.4f} → {med(r, 'missed'):.4f} | "  # fmt: skip
                f"{med(b, 'err_core'):.4f} → {med(r, 'err_core'):.4f} | {med(b, 'r'):.4f} → {med(r, 'r'):.4f} |"
            )
    return 0


def cmd_band_real(a) -> int:
    d = Path(a.runs) / a.rec
    print(f"\n## {a.rec}: cells centred within {a.diam} px of the FOV edge\n")
    print("| seed | arm | cells | in the band | band cells matched to " + a.base + " (cosine ≥ 0.7) | median cosine |")
    print("| --- | --- | ---: | ---: | ---: | ---: |")
    for s in (1, 2):
        for arm in ARMS:
            lib = d / f"s{s}" / arm / "footprints.bin"
            if not lib.exists():
                continue
            h, w, cells = M.read_footprints(lib)
            band = band_of(fov_from_never(Path(a.fov), (h, w)), a.diam)

            def centre(c: tuple) -> tuple[int, int]:
                """Centroid of the footprint's light, (row, column)."""
                i, v = c
                wt = np.clip(v, 0, None) + 1e-12
                return int(np.average(i // w, weights=wt)), int(np.average(i % w, weights=wt))

            inb = {k for k, c in enumerate(cells) if band[centre(c)]}
            m = [(i, j, c) for i, j, c in F.match_libs(lib, d / f"s{s}" / a.base / "footprints.bin") if i in inb]
            med = float(np.median([c for *_, c in m])) if m else float("nan")
            print(f"| {s} | {arm} | {len(cells)} | {len(inb)} | {len(m)} | {med:.4f} |")
    return 0


def agree_cell(a: Path, b: Path) -> str:
    """Median cosine of the one-to-one matches of two final libraries, and how many of the cells of `a` match."""
    if not (a.exists() and b.exists()):
        return "-"
    m = F.match_libs(a, b)
    n = len(M.read_footprints(a)[2])
    return f"{np.median([c for *_, c in m]):.4f} ({len(m)}/{n})" if m else "-"


def cmd_agree(a) -> int:
    print(f"| run | arm | vs {a.base} | vs the arm before |")
    print("| --- | --- | ---: | ---: |")
    for run in map(Path, a.runs):
        for k, arm in enumerate(ARMS):
            if arm == a.base:
                continue
            lib = run / arm / "footprints.bin"
            prev = agree_cell(lib, run / ARMS[k - 1] / "footprints.bin") if k > 0 else "-"
            print(f"| {run.parent.name}/{run.name} | {arm} | {agree_cell(lib, run / a.base / 'footprints.bin')} | {prev} |")
    pairs = [(r, r.parent / "s2") for r in map(Path, a.runs) if r.name == "s1" and (r.parent / "s2").exists()]
    for s1, s2 in pairs:
        print(f"\n{s1.parent.name}: {a.base} seed 1 vs seed 2: {agree_cell(s1 / a.base / 'footprints.bin', s2 / a.base / 'footprints.bin')}")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("sims")
    s.add_argument("runs")
    s.add_argument("sims")
    s.add_argument("families", nargs="+")
    s.add_argument("--seeds", default="5-9")
    s.add_argument("--base", default="b16-full")
    s.set_defaults(fn=cmd_sims)
    r = sub.add_parser("real")
    r.add_argument("runs")
    r.add_argument("recs", nargs="+")
    r.add_argument("--cut", type=int, required=True)
    r.add_argument("--diam", type=float, default=10.0)
    r.add_argument("--base", default="b16-full")
    r.set_defaults(fn=cmd_real)
    c = sub.add_parser("cost")
    c.add_argument("runs", nargs="+")
    c.set_defaults(fn=cmd_cost)
    p = sub.add_parser("pooled")
    p.add_argument("pairs", nargs="+")
    p.add_argument("--base", default="b16-full")
    p.set_defaults(fn=cmd_pooled)
    ag = sub.add_parser("agree")
    ag.add_argument("runs", nargs="+")
    ag.add_argument("--base", default="b16-full")
    ag.set_defaults(fn=cmd_agree)

    br = sub.add_parser("band-real")
    br.add_argument("runs")
    br.add_argument("rec")
    br.add_argument("--fov", required=True)
    br.add_argument("--diam", type=float, default=10.0)
    br.add_argument("--base", default="b16-full")
    br.set_defaults(fn=cmd_band_real)
    a = ap.parse_args(argv)
    return a.fn(a)


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""Score the seeding / Apply paired eval (results note 2026-11-28-seeding.md, section 2).

Reads qc_eval output folders laid out as

    ROOT/s<seed>/A_fresh, ROOT/s<seed>/A_seeded,
    ROOT/s<seed>/<arm>/B_fresh, .../B_seeded, .../B_apply

and prints the per-arm tables (means over seeds, paired seeded - fresh differences with 95 %
t intervals) and the rule verdicts. A seeded or Apply folder without `seed.tsv` is an error
(qc_eval ignores unknown flags, so a missing seed report means the run was not seeded).

Usage: seeding_score.py ROOT [--seeds 5,6,7,8,9] [--arms ctl,shift15,rot1]
Standard library only.
"""

import argparse
import csv
import math
import re
import statistics
import sys
from pathlib import Path

# Two-sided 95 % Student t quantiles by degrees of freedom.
T975 = {1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262}


def rows(path):
    with open(path, newline="") as f:
        return list(csv.DictReader(f, delimiter="\t"))


def ci(diffs):
    """Mean and 95 % t half-width of paired differences."""
    n = len(diffs)
    m = statistics.fmean(diffs)
    if n < 2:
        return m, float("nan")
    return m, T975.get(n - 1, 1.96) * statistics.stdev(diffs) / math.sqrt(n)


class Run:
    """One qc_eval output folder."""

    def __init__(self, d: Path, seeded: bool):
        self.dir = d
        cells = rows(d / "cells_pass2.tsv")
        gt = rows(d / "gt.tsv")
        # `gt` indexes this run's gt.tsv, whose order differs between runs (sessions A and B);
        # `unit` is the GT cell's own id.
        unit = {int(r["gt"]): int(r["unit"]) for r in gt}
        self.tp = {int(float(r["id"])): unit[int(r["gt"])] for r in cells if r["tp"] == "1"}
        self.false = sum(1 for r in cells if r["tp"] != "1")
        self.ids = {int(float(r["id"])) for r in cells}
        rs = [float(r["true_r"]) for r in cells if r["tp"] == "1" and r["true_r"] != "NaN"]
        self.trace_r = statistics.median(rs) if rs else float("nan")
        self.detectable = sum(1 for r in gt if r["detectable"] == "1")
        self.recall = len(self.tp) / max(self.detectable, 1)
        self.added = {}
        for r in rows(d / "adds.tsv"):
            i = int(r["id"])
            self.added.setdefault(i, int(r["recording_frame"]))
        self.seed = None
        self.seed_ids = set()
        if seeded:
            if not (d / "seed.tsv").exists():
                sys.exit(f"{d}: no seed.tsv, the run was not seeded")
            self.seed = rows(d / "seed.tsv")[0]
            self.seed_ids = {int(x) for x in (d / "seed_ids.txt").read_text().split()}
            for i in self.seed_ids:
                self.added[i] = int(self.seed["frame"])
        m = re.search(r"of ([0-9.]+) s wall", (d / "cost.txt").read_text())
        self.wall = float(m.group(1)) if m else float("nan")

    def frames_to(self, n):
        """Recording frame by which `n` of the final matched cells were in the library."""
        t = sorted(self.added.get(i, 10**9) for i in self.tp)
        return t[n - 1] if 0 < n <= len(t) else float("nan")


def identity(source: Run, seeded: Run):
    """Seed ids matched in both runs, and the share matched to the same GT cell."""
    both = [i for i in seeded.seed_ids if i in seeded.tp and i in source.tp]
    same = sum(1 for i in both if seeded.tp[i] == source.tp[i])
    return len(both), (same / len(both) if both else float("nan"))


def fmt(x, p=1):
    return "–" if isinstance(x, float) and math.isnan(x) else f"{x:.{p}f}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root", type=Path)
    ap.add_argument("--seeds", default="5,6,7,8,9")
    ap.add_argument("--arms", default="ctl,shift15,rot1")
    a = ap.parse_args()
    seeds = [int(s) for s in a.seeds.split(",")]
    arms = a.arms.split(",")
    verdicts = []

    print("## Session A (same session): seeded-A vs fresh-A\n")
    print("| seed | fresh matched | seeded matched | fresh false | seeded false | kept / offered |")
    print("|---|---|---|---|---|---|")
    fa_runs = {}
    for s in seeds:
        fa = Run(a.root / f"s{s}" / "A_fresh", False)
        sa = Run(a.root / f"s{s}" / "A_seeded", True)
        fa_runs[s] = fa
        print(
            f"| {s} | {len(fa.tp)} | {len(sa.tp)} | {fa.false} | {sa.false} | "
            f"{sa.seed['kept']} / {sa.seed['offered']} |"
        )
    print()

    for arm in arms:
        rec = []
        for s in seeds:
            d = a.root / f"s{s}" / arm
            fb, sb, ab = Run(d / "B_fresh", False), Run(d / "B_seeded", True), Run(d / "B_apply", True)
            n = round(0.8 * len(fb.tp))
            nb, agree = identity(fa_runs[s], sb)
            rec.append(
                dict(
                    seed=s,
                    fb=fb,
                    sb=sb,
                    ab=ab,
                    n=n,
                    t_f=fb.frames_to(n),
                    t_s=sb.frames_to(n),
                    both=nb,
                    agree=agree,
                    kept=sum(1 for i in sb.seed_ids if i in sb.ids),
                )
            )
        print(f"## Arm `{arm}`: session B\n")
        print(
            "| seed | align (method, dy, dx, rot, ncc - chance) | seeds placed / offered | seeds in final | "
            "matched fresh / seeded / Apply | false fresh / seeded / Apply | recall fresh / seeded | "
            "frames to N fresh / seeded (N) | identity agree (n) | trace r fresh / seeded / Apply |"
        )
        print("|---|---|---|---|---|---|---|---|---|---|")
        for r in rec:
            fb, sb, ab = r["fb"], r["sb"], r["ab"]
            sd = sb.seed
            margin = float(sd["ncc"]) - float(sd["chance_ncc"])
            print(
                f"| {r['seed']} | {sd['method']}, {sd['dy']}, {sd['dx']}, {sd['rot_deg']}, {fmt(margin, 3)} | "
                f"{sd['kept']} / {sd['offered']} | {r['kept']} | "
                f"{len(fb.tp)} / {len(sb.tp)} / {len(ab.tp)} | {fb.false} / {sb.false} / {ab.false} | "
                f"{fmt(fb.recall, 3)} / {fmt(sb.recall, 3)} | {fmt(r['t_f'], 0)} / {fmt(r['t_s'], 0)} ({r['n']}) | "
                f"{fmt(r['agree'], 3)} ({r['both']}) | {fmt(fb.trace_r, 3)} / {fmt(sb.trace_r, 3)} / {fmt(ab.trace_r, 3)} |"
            )
        diffs = {
            "matched, seeded - fresh": [len(r["sb"].tp) - len(r["fb"].tp) for r in rec],
            "false, seeded - fresh": [r["sb"].false - r["fb"].false for r in rec],
            "recall, seeded - fresh": [r["sb"].recall - r["fb"].recall for r in rec],
            "frames to N, seeded - fresh": [r["t_s"] - r["t_f"] for r in rec],
            "trace r, seeded - fresh": [r["sb"].trace_r - r["fb"].trace_r for r in rec],
            "trace r, Apply - fresh": [r["ab"].trace_r - r["fb"].trace_r for r in rec],
            "matched, Apply - fresh": [len(r["ab"].tp) - len(r["fb"].tp) for r in rec],
            "false, Apply - fresh": [r["ab"].false - r["fb"].false for r in rec],
        }
        print("\n| paired difference (mean over seeds, 95 % t CI) | value |\n|---|---|")
        for k, v in diffs.items():
            v = [x for x in v if not math.isnan(x)]
            m, h = ci(v) if v else (float("nan"), float("nan"))
            p = 3 if ("recall" in k or "trace" in k) else 1
            print(f"| {k} | {fmt(m, p)} ± {fmt(h, p)} |")
        print()
        # Rules (section 2).
        r2a = all(len(r["sb"].tp) >= 0.98 * len(r["fb"].tp) for r in rec)
        mf = statistics.fmean(r["fb"].false for r in rec)
        ms = statistics.fmean(r["sb"].false for r in rec)
        r2b = ms <= 1.02 * mf
        r2c = all(r["agree"] >= 0.95 for r in rec)
        r3 = sum(1 for r in rec if r["t_s"] < r["t_f"]) >= 4
        tf = statistics.fmean(r["fb"].trace_r for r in rec)
        ta = statistics.fmean(r["ab"].trace_r for r in rec)
        r4 = ta >= tf - 0.02
        verdicts.append((arm, "2a matched >= fresh - 2 % every seed", r2a))
        verdicts.append((arm, f"2b mean false {ms:.1f} <= fresh {mf:.1f} + 2 %", r2b))
        verdicts.append((arm, "2c identity agreement >= 0.95 every seed", r2c))
        verdicts.append((arm, "3 seeded reaches N sooner on >= 4 of 5 seeds", r3))
        verdicts.append(
            (arm, f"4 Apply trace r {ta:.3f} >= fresh {tf:.3f} - 0.02" + (" (reported)" if arm == "rot1" else ""), r4)
        )

    print("## Rule verdicts\n\n| arm | rule | holds |\n|---|---|---|")
    for arm, rule, ok in verdicts:
        print(f"| {arm} | {rule} | {'yes' if ok else 'NO'} |")


if __name__ == "__main__":
    main()

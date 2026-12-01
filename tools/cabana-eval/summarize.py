"""Paired multi-seed report of `cabana_eval` runs (standard library only).

Reads one or more TSVs written by `crates/cabana/examples/cabana_eval.rs` and
prints Markdown:

- calibration: per arm (regime, activity, duration, simulator modulation,
  variant), the
  false-positive rate on untuned cells (gain 0) of each raw test at ALPHA and
  of the place-cell call, mean over seeds with a 95 % t interval;
- power: per planted gain, the rate at which each test passes raw
  (`power_<test>`) and corrected (`power_<test>_adj`), and the place-cell
  call rate (`power_place`), same interval; and the false discovery
  proportion among called cells;
- paired differences of each variant against `default` on the same seeds
  and simulation.

The modulation columns (`drift`, `speed_mod`, `modulated`) are part of the
arm; files without them read as unmodulated.

Cells of one session share the trajectory and the shifts, so they are not
independent: every interval is over seeds (one value per seed), never a
pooled binomial over cells.

Usage: python3 summarize.py RUN.tsv [RUN.tsv ...] [--alpha 0.05]
"""

import argparse
import math
import statistics
import sys
from collections import defaultdict
from pathlib import Path

# Two-sided 95 % Student t quantiles, df = 1..30.
T975 = [
    12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
    2.201, 2.179, 2.160, 2.145, 2.131, 2.120, 2.110, 2.101, 2.093, 2.086,
    2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042,
]


def t_crit(df: int) -> float:
    return T975[df - 1] if 1 <= df <= 30 else 1.96


def mean_ci(values: list[float]) -> tuple[float, float, float, int]:
    """Mean, CI low, CI high and n over the finite values."""
    v = [x for x in values if not math.isnan(x)]
    n = len(v)
    if n == 0:
        return math.nan, math.nan, math.nan, 0
    m = statistics.fmean(v)
    if n == 1:
        return m, math.nan, math.nan, 1
    half = t_crit(n - 1) * statistics.stdev(v) / math.sqrt(n)
    return m, m - half, m + half, n


def read_rows(paths: list[Path]) -> list[dict]:
    rows = []
    for p in paths:
        lines = p.read_text().splitlines()
        head = lines[0].split("\t")
        rows.extend(dict(zip(head, line.split("\t"))) for line in lines[1:] if line)
    return rows


def arm_of(r: dict) -> tuple:
    """(regime, activity, duration s, drift, speed_mod, modulated, variant)."""
    return (
        r["regime"],
        r["activity"],
        float(r["duration_s"]),
        float(r.get("drift", 0)),
        float(r.get("speed_mod", 0)),
        r.get("modulated", "untuned"),
        r["variant"],
    )


ARM_HEAD = "| regime | activity | duration s | drift | speed_mod | modulated | variant |"
ARM_RULE = "| --- | --- | ---: | ---: | ---: | --- | --- |"


def arm_cells(arm: tuple) -> list[str]:
    return [arm[0], arm[1], f"{arm[2]:g}", f"{arm[3]:g}", f"{arm[4]:g}", arm[5], arm[6]]


def per_seed(rows: list[dict], alpha: float) -> dict:
    """{arm: {seed: {metric: value}}}."""
    cells = defaultdict(lambda: defaultdict(list))
    for r in rows:
        cells[arm_of(r)][int(r["seed"])].append(r)
    out = {}
    for arm, seeds in cells.items():
        out[arm] = {}
        for seed, cs in seeds.items():
            m = {}
            null = [c for c in cs if float(c["gain"]) == 0.0]
            if null:
                n = len(null)
                p_i = [float(c["p_information"]) < alpha for c in null]
                p_s = [float(c["p_stability"]) < alpha for c in null]
                m["fpr_information"] = sum(p_i) / n
                m["fpr_stability"] = sum(p_s) / n
                m["fpr_both_raw"] = sum(a and b for a, b in zip(p_i, p_s)) / n
                m["fpr_place"] = sum(c["is_place"] == "1" for c in null) / n
            called = [c for c in cs if c["is_place"] == "1"]
            m["fdp"] = (
                sum(float(c["gain"]) == 0.0 for c in called) / len(called) if called else math.nan
            )
            m["sigma_cm"] = float(cs[0]["sigma_cm"])
            gains = sorted({float(c["gain"]) for c in cs if float(c["gain"]) > 0})
            for g in gains:
                gc = [c for c in cs if float(c["gain"]) == g]
                m[f"power_place_g{g:g}"] = sum(c["is_place"] == "1" for c in gc) / len(gc)
                for test in ("information", "stability"):
                    m[f"power_{test}_g{g:g}"] = sum(
                        float(c[f"p_{test}"]) < alpha for c in gc
                    ) / len(gc)
                    m[f"power_{test}_adj_g{g:g}"] = sum(
                        float(c[f"padj_{test}"]) < alpha for c in gc
                    ) / len(gc)
            out[arm][seed] = m
    return out


def fmt(x: float, nd: int = 3) -> str:
    return "nan" if math.isnan(x) else f"{x:.{nd}f}"


def cell(values: list[float]) -> str:
    m, lo, hi, n = mean_ci(values)
    return f"{fmt(m)} [{fmt(lo)}, {fmt(hi)}]"


def report(stats: dict, alpha: float) -> str:
    out = [f"alpha = {alpha}; mean over seeds [95 % t interval over seeds].", ""]
    arms = sorted(stats)
    metrics = ["fpr_information", "fpr_stability", "fpr_both_raw", "fpr_place", "fdp", "sigma_cm"]
    out.append("## Calibration (untuned cells)")
    out.append("")
    out.append(ARM_HEAD + " seeds | " + " | ".join(metrics) + " |")
    out.append(ARM_RULE + " ---: | " + " | ".join("---" for _ in metrics) + " |")
    for arm in arms:
        seeds = stats[arm]
        row = arm_cells(arm) + [str(len(seeds))]
        row += [cell([s.get(k, math.nan) for s in seeds.values()]) for k in metrics]
        out.append("| " + " | ".join(row) + " |")
    out.append("")
    out.append("## Power (planted cells called place cells)")
    out.append("")
    keys = sorted(
        {k for a in arms for s in stats[a].values() for k in s if k.startswith("power_")},
        key=lambda k: (k.split("_g")[0], float(k.split("_g")[1])),
    )
    out.append(ARM_HEAD + " " + " | ".join(keys) + " |")
    out.append(ARM_RULE + " " + " | ".join("---" for _ in keys) + " |")
    for arm in arms:
        seeds = stats[arm]
        row = arm_cells(arm)
        row += [cell([s.get(k, math.nan) for s in seeds.values()]) for k in keys]
        out.append("| " + " | ".join(row) + " |")
    out.append("")
    out.append("## Paired against `default` (variant − default, same seeds)")
    out.append("")
    out.append(ARM_HEAD + " metric | diff [95 % CI] | excludes 0 |")
    out.append(ARM_RULE + " --- | --- | --- |")
    for arm in arms:
        base = stats.get(arm[:-1] + ("default",))
        if arm[-1] == "default" or base is None:
            continue
        for k in ["fpr_information", "fpr_stability", "fpr_place", "fdp"] + keys:
            d = [
                stats[arm][s][k] - base[s][k]
                for s in stats[arm]
                if s in base and k in stats[arm][s] and k in base[s]
            ]
            m, lo, hi, n = mean_ci(d)
            if n == 0:
                continue
            excl = "yes" if (lo > 0 or hi < 0) else "no"
            out.append(
                "| " + " | ".join(arm_cells(arm)) + f" | {k} | "
                f"{fmt(m)} [{fmt(lo)}, {fmt(hi)}] | {excl} |"
            )
    return "\n".join(out) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("runs", nargs="+", type=Path)
    ap.add_argument("--alpha", type=float, default=0.05)
    a = ap.parse_args()
    sys.stdout.write(report(per_seed(read_rows(a.runs), a.alpha), a.alpha))
    return 0


if __name__ == "__main__":
    sys.exit(main())

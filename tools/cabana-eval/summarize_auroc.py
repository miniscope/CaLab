"""Paired multi-seed report of `auroc_eval` runs (standard library only).

Reads TSVs written by `crates/cabana/examples/auroc_eval.rs` and prints
Markdown, one row per arm (regime, activity, duration, state speeds,
comparison) and variant:

- calibration: the false-positive rate of the raw p-value at ALPHA on cells
  with no state tuning, split into untuned cells (`fpr_untuned`) and cells
  that follow speed only (`fpr_speed`: the null of the speed-confounded
  arm), and the shuffles the null kept;
- power: per planted (state gain, speed gain), the rate of raw and of
  corrected calls; and the false discovery proportion among corrected calls;
- the speed confound: the KS distance between the two groups' speeds and
  the share of seeds flagged as confounded;
- paired differences of each variant against `plain` on the same seeds.

Every interval is a 95 % t interval over seeds (one value per seed): cells of
one session share the behaviour and the shifts.

Usage: python3 summarize_auroc.py RUN.tsv [RUN.tsv ...] [--alpha 0.05]
"""

import argparse
import math
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from summarize import cell, fmt, mean_ci, read_rows  # noqa: E402


def arm_of(r: dict) -> tuple:
    return (
        r["regime"],
        r["activity"],
        float(r["duration_s"]),
        r["speeds"],
        r["comparison"],
        r["variant"],
    )


def gain_key(sg: float, vg: float) -> str:
    return f"g{sg:g}_v{vg:g}"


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
            sg = [float(c["state_gain"]) for c in cs]
            vg = [float(c["speed_gain"]) for c in cs]
            p = [float(c["p"]) for c in cs]
            padj = [float(c["padj"]) for c in cs]
            untuned = [i for i in range(len(cs)) if sg[i] == 0 and vg[i] == 0]
            speed = [i for i in range(len(cs)) if sg[i] == 0 and vg[i] > 0]
            def rate(idx: list[int], v: list[float]) -> float:
                # A NaN p-value is no test (no shift matched, a group too
                # short): it counts in neither the calls nor the tests.
                tested = [i for i in idx if not math.isnan(v[i])]
                return sum(v[i] < alpha for i in tested) / len(tested) if tested else math.nan

            for name, idx in (("fpr_untuned", untuned), ("fpr_speed", speed)):
                if idx:
                    m[name] = rate(idx, p)
            for key in sorted({(sg[i], vg[i]) for i in range(len(cs)) if sg[i] != 0}):
                idx = [i for i in range(len(cs)) if (sg[i], vg[i]) == key]
                m[f"power_{gain_key(*key)}"] = rate(idx, p)
                m[f"power_adj_{gain_key(*key)}"] = rate(idx, padj)
            called = [i for i in range(len(cs)) if padj[i] < alpha]
            m["fdp"] = sum(sg[i] == 0 for i in called) / len(called) if called else math.nan
            m["n_shuffles"] = float(cs[0]["n_shuffles"])
            m["groups_ks"] = float(cs[0]["groups_ks"])
            m["warn"] = float(cs[0].get("warn", "nan"))
            out[arm][seed] = m
    return out


def table(stats: dict, arms: list, keys: list, title: str) -> list[str]:
    head = "| regime | activity | s | speeds | comparison | variant | seeds | "
    out = [f"## {title}", "", head + " | ".join(keys) + " |"]
    out.append("| --- " * 7 + "| " + " | ".join("---" for _ in keys) + " |")
    for arm in arms:
        seeds = stats[arm]
        row = [arm[0], arm[1], f"{arm[2]:g}", arm[3], arm[4], arm[5], str(len(seeds))]
        row += [cell([s.get(k, math.nan) for s in seeds.values()]) for k in keys]
        out.append("| " + " | ".join(row) + " |")
    out.append("")
    return out


def report(stats: dict, alpha: float) -> str:
    out = [f"alpha = {alpha}; mean over seeds [95 % t interval over seeds].", ""]
    arms = sorted(stats)
    out += table(stats, arms, ["fpr_untuned", "fpr_speed", "fdp", "n_shuffles"], "Calibration")
    power = sorted({k for a in arms for s in stats[a].values() for k in s if k.startswith("power")})
    if power:
        out += table(stats, arms, power, "Power (cells with state tuning)")
    out += table(stats, arms, ["groups_ks", "warn"], "Speed confound (KS distance between the groups' speeds; warn = flagged)")
    out.append("## Paired against `plain` (variant − plain, same seeds)")
    out.append("")
    out.append("| regime | activity | s | speeds | comparison | variant | metric | diff [95 % CI] | excludes 0 |")
    out.append("| --- " * 9 + "|")
    for arm in arms:
        base = stats.get(arm[:5] + ("plain",))
        if arm[5] == "plain" or base is None:
            continue
        for k in ["fpr_untuned", "fpr_speed"] + power:
            d = [stats[arm][s][k] - base[s][k] for s in stats[arm]
                 if s in base and k in stats[arm][s] and k in base[s]]
            m, lo, hi, n = mean_ci(d)
            if n == 0:
                continue
            excl = "yes" if (lo > 0 or hi < 0) else "no"
            out.append(f"| {' | '.join([arm[0], arm[1], f'{arm[2]:g}', arm[3], arm[4], arm[5]])} | "
                       f"{k} | {fmt(m)} [{fmt(lo)}, {fmt(hi)}] | {excl} |")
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

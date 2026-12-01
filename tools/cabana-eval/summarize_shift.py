"""Smallest-shift runs behind results/2026-12-01-shift-null-bursts.md: per variant, the false-positive
rate (raw p < 0.05) on untuned cells and its paired difference against the one-frame variant, and, for
auROC TSVs with planted cells, power per state gain (raw and BH).

Reads `auroc_eval` TSVs (column `state_gain`) and `cabana_eval` TSVs (column `gain`; both the
information and the stability test). Means over seeds with a 95 % t interval over seeds.
Standard library only.

    python3 tools/cabana-eval/summarize_shift.py RUN.tsv ...
"""

import collections
import csv
import math
import sys
from statistics import mean, stdev

ONE_FRAME = ("z0.034", "shift0.034")


def ci(values):
    """`mean [lo, hi]`, a 95 % t interval (normal quantile with a small-sample correction)."""
    m = mean(values)
    h = (1.96 + 2.4 / (len(values) - 1)) * stdev(values) / math.sqrt(len(values))
    return f"{m:.4f} [{m - h:.4f}, {m + h:.4f}]"


def summarize(path):
    """Prints one line per variant of the TSV at `path`."""
    with open(path) as f:
        rows = list(csv.DictReader(f, delimiter="\t"))
    place = "gain" in rows[0]
    tests = [("information", "p_information"), ("stability", "p_stability")] if place else [("auroc", "p")]
    # variant -> gain -> seed -> list of (raw rejections per test, BH rejection)
    d = collections.defaultdict(lambda: collections.defaultdict(lambda: collections.defaultdict(list)))
    for r in rows:
        gain = float(r["gain"]) if place else float(r["state_gain"])
        if not place and float(r["speed_gain"]) != 0:
            continue
        raw = tuple(float(r[c]) < 0.05 for _, c in tests)
        bh = (not place) and float(r["padj"]) < 0.05
        d[r["variant"]][gain][r["seed"]].append((raw, bh))
    ref = next((d[v] for v in ONE_FRAME if v in d), None)
    print("==", path)
    for v, gains in d.items():
        line = [f"{v:11s}"]
        null = gains[0.0]
        for j, (name, _) in enumerate(tests):
            line.append(f"FPR {name} " + ci([mean(c[0][j] for c in cells) for cells in null.values()]))
            if ref is not None and v not in ONE_FRAME:
                diff = [
                    mean(c[0][j] for c in null[s]) - mean(c[0][j] for c in ref[0.0][s]) for s in null
                ]
                line.append("vs 1 frame " + ci(diff))
        if not place:
            for g in sorted(k for k in gains if k != 0):
                raw = mean(mean(c[0][0] for c in cells) for cells in gains[g].values())
                bh = mean(mean(c[1] for c in cells) for cells in gains[g].values())
                line.append(f"gain {g:g}: raw {raw:.3f} BH {bh:.3f}")
        print("  " + " | ".join(line))


if __name__ == "__main__":
    for p in sys.argv[1:]:
        summarize(p)

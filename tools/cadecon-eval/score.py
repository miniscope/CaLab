"""Scores kernel_loop.mjs runs against the simulated truth.

Usage:
  python3 score.py RUN.json ... [--cap 120] [--ship-cap 30] [--base main] [--json OUT.json]

A run named <cell>_s<seed>_<arm>.json groups by (cell, arm) and pairs by seed; any other name is
its own group. Each run needs `trueKernel` (kernel_loop.mjs --true-kernel). Per run:

- ship: the trail iterate at min(stopAt or SHIP_CAP, SHIP_CAP, trail length), what the app's stop
  rule ships when the loop is capped at SHIP_CAP iterations; end: the last iterate within CAP
  (the settle point when the loop settled).
- tp, fw: signed octave error of time to peak and FWHM against the true kernel.
- floor: tau_r at the solver's floor of one frame; kbound: tau_d / tau_r <= 1.02;
  ceil: tau_r or tau_d at the fit's upper bounds (0.5 s, 5 s); trapped: tp > +0.5 octave.
- cycle: a period-two cycle (see `cycle`); wander: unsettled and moving without one.
- lag, corr0 at the end iterate: the count lag (frames, positive = counts late) and the zero-lag
  correlation, both from the subset solves.
- final (when the run has a final pass): count lag, zero-lag and lag-tolerant correlation,
  count ratio (counts over true spikes; countRatio on the interior frames without the edge pads,
  countRatioAll on whole traces) and total counts, over every row.

Tables: median [min, max] over seeds per group, and paired differences against the --base arm.
Needs numpy (kernel_shape.py).
"""

import argparse
import json
import os
import re
import statistics as st

from kernel_shape import octave_errors

TAU_R_CEIL = 0.5
TAU_D_CEIL = 5.0


def cycle(tp, settled, start=30, min_len=12):
    """Period-two cycle detector over the time-to-peak octave trail tp (one value per iteration).

    Over iterations start..end of an unsettled loop: a cycle when the median step one iterate apart
    exceeds 0.1 octave and the median step two apart is below half of it. Returns cycle, wander
    (unsettled, median one-apart step > 0.1, no cycle), amp (median one-apart step), l2 (median
    two-apart step) and phases (the medians of the even and the odd iterates, low first).
    """
    out = dict(cycle=False, wander=False, amp=None, l2=None, phases=None)
    tt = tp[start - 1 :]
    if len(tt) < min_len:
        return out
    l1 = st.median(abs(tt[i + 1] - tt[i]) for i in range(len(tt) - 1))
    l2 = st.median(abs(tt[i + 2] - tt[i]) for i in range(len(tt) - 2))
    a, b = st.median(tt[0::2]), st.median(tt[1::2])
    is_cycle = (not settled) and l1 > 0.1 and l2 < 0.5 * l1
    return dict(
        cycle=is_cycle,
        wander=(not settled) and l1 > 0.1 and not is_cycle,
        amp=l1,
        l2=l2,
        phases=(min(a, b), max(a, b)),
    )


def score_run(d, cap=120, ship_cap=30):
    """Scores of one run (a kernel_loop.mjs JSON)."""
    tk = d.get("trueKernel")
    if not tk:
        raise ValueError("run has no trueKernel (pass --true-kernel to kernel_loop.mjs)")
    dt = 1.0 / d["fs"]

    def oct_(x):
        return octave_errors(x["tauRise"], x["tauDecay"], tk["tauRise"], tk["tauDecay"])

    out = dict(stop=d.get("stopAt"), settle=d.get("settleAt"))
    trail = d["trail"][:cap]
    if trail:
        si = min(d.get("stopAt") or ship_cap, ship_cap, len(trail))
        settled = d.get("settleAt") is not None and d["settleAt"] <= cap
        tp = [oct_(x)[0] for x in trail]
        for name, x in (("ship", trail[si - 1]), ("end", trail[-1])):
            p, f = oct_(x)
            out[name] = dict(
                iter=x["iteration"],
                tauRise=x["tauRise"],
                tauDecay=x["tauDecay"],
                tp=p,
                fw=f,
                floor=x["tauRise"] <= dt * 1.001,
                kbound=x["tauDecay"] / x["tauRise"] <= 1.02,
                ceil=x["tauRise"] >= 0.999 * TAU_R_CEIL or x["tauDecay"] >= 0.999 * TAU_D_CEIL,
                trapped=p > 0.5,
            )
        out["end"]["lag"] = trail[-1]["metrics"].get("lag")
        out["end"]["corr0"] = trail[-1]["metrics"].get("corr0")
        out["n"] = len(trail)
        out["settled"] = settled
        out.update(cycle(tp, settled))
    for key in ("final", "finalStop"):
        f = d.get(key)
        if f:
            out[key] = {
                k: f.get(k)
                for k in (
                    "lag",
                    "corr0",
                    "corrLagTol",
                    "countRatio",
                    "countRatioAll",
                    "totalCounts",
                )
            }
    return out


NAME = re.compile(r"^(?P<cell>.+)_s(?P<seed>\d+)_(?P<arm>[^_]+)$")


def group_of(path):
    """(cell, arm, seed) from <cell>_s<seed>_<arm>.json, else (stem, '', None)."""
    stem = os.path.basename(path)[: -len(".json")]
    m = NAME.match(stem)
    return (m["cell"], m["arm"], int(m["seed"])) if m else (stem, "", None)


def med(v, f="+.2f"):
    v = [x for x in v if x is not None]
    return f"{st.median(v):{f}} [{min(v):{f}}, {max(v):{f}}]" if v else "-"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    ap.add_argument("runs", nargs="+")
    ap.add_argument("--cap", type=int, default=120, help="iterations scored (default 120)")
    ap.add_argument("--ship-cap", type=int, default=30, help="the app's iteration cap (default 30)")
    ap.add_argument("--base", default="main", help="arm of the paired differences (default main)")
    ap.add_argument("--json", help="write per-run scores here")
    a = ap.parse_args()

    rows = {}
    for p in a.runs:
        if p.endswith(".twin.json"):
            continue
        with open(p) as fh:
            rows[group_of(p)] = score_run(json.load(fh), a.cap, a.ship_cap)
    if a.json:
        with open(a.json, "w") as fh:
            json.dump({"|".join(map(str, k)): v for k, v in rows.items()}, fh)

    groups = sorted({(c, arm) for c, arm, _ in rows})
    for cell in sorted({c for c, _ in groups}):
        print(f"== {cell}")
        for c, arm in groups:
            if c != cell:
                continue
            seeds = sorted((s for cc, aa, s in rows if cc == c and aa == arm), key=lambda s: s or 0)
            v = [rows[(c, arm, s)] for s in seeds]
            t = [x for x in v if "ship" in x]
            line = f"  {arm or '-':8s} n={len(v):2d}"
            if t:
                sh, en = [x["ship"] for x in t], [x["end"] for x in t]
                line += (
                    f" | ship@{med([x['iter'] for x in sh], '.0f')} tp {med([x['tp'] for x in sh])}"
                    f" fw {med([x['fw'] for x in sh])} floor {sum(x['floor'] for x in sh)}"
                    f" | end@{med([x['iter'] for x in en], '.0f')} settled {sum(x['settled'] for x in t)}"
                    f" tp {med([x['tp'] for x in en])} fw {med([x['fw'] for x in en])}"
                    f" floor {sum(x['floor'] for x in en)} kbound {sum(x['kbound'] for x in en)}"
                    f" ceil {sum(x['ceil'] for x in en)} trapped {sum(x['trapped'] for x in en)}"
                    f" cycle {sum(x['cycle'] for x in t)} wander {sum(x['wander'] for x in t)}"
                    f" | lag {med([x['lag'] for x in en])} corr0 {med([x['corr0'] for x in en], '.3f')}"
                )
            fin = [x["final"] for x in v if "final" in x]
            if fin:
                line += (
                    f" | final lag {med([x['lag'] for x in fin])}"
                    f" corr0 {med([x['corr0'] for x in fin], '.3f')}"
                    f" corrLagTol {med([x['corrLagTol'] for x in fin], '.3f')}"
                    f" countRatio {med([x['countRatio'] for x in fin], '.3f')}"
                    f" all {med([x['countRatioAll'] for x in fin], '.3f')}"
                )
            print(line)
            if arm == a.base or not t:
                continue
            paired = [s for s in seeds if (c, a.base, s) in rows and "ship" in rows[(c, a.base, s)]]
            if paired:
                d_ship = [
                    rows[(c, arm, s)]["ship"]["tp"] - rows[(c, a.base, s)]["ship"]["tp"]
                    for s in paired
                ]
                d_end = [
                    rows[(c, arm, s)]["end"]["tp"] - rows[(c, a.base, s)]["end"]["tp"]
                    for s in paired
                ]
                print(
                    f"  {'':8s} vs {a.base} (n={len(paired)}): ship tp {med(d_ship)}  end tp {med(d_end)}"
                )


if __name__ == "__main__":
    main()

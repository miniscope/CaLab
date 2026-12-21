"""Reads the one-step noise-reuse test (kernel_loop.mjs --twin-test-iters, PREFIX.twin.json).

Usage:
  python3 noise_reuse.py PREFIX.twin.json ... [--json OUT.json]

The question: does a free kernel fitted on the same trace the counts were solved on lose its
earliest lags (the counts absorbed that noise), and does fitting it on a fresh noise draw of the
same cells (the twin) bring them back? Per test state and arm (`same|loop`, `twin|loop`,
`same|truth`, `twin|truth`, `same|loop|shipAB`, `loopOwn`; see twinTest in kernel_loop.mjs):

- lags 0-5: each subset's free kernel over its maximum, then the median over subsets;
- tau_r, tau_d: medians over subsets of the crate's cold bi-exponential fit;
- count ratio: median over subsets of the loop's counts over the true spikes.

Readout per state, against same|truth: `deficit` when same|loop's lag 0 or lag 1 is below half
of same|truth's (the counts absorbed the early lags); `twin recovers` when twin|loop's lags 0 and
1 are both at least half of same|truth's; the `sum` forms compare lag 0 + lag 1 instead;
tau_r twin/truth = log2 of twin|loop's tau_r over same|truth's.
"""

import argparse
import json
import math
import os
import statistics as st

ARMS = ["same|loop", "twin|loop", "same|truth", "twin|truth", "same|loop|shipAB", "loopOwn"]
LAGS = 6


def arm_stats(dump, arm):
    """Median normalised lags 0-5, median fitted tau_r and tau_d, and fit modes of one arm."""
    lags, tr, td, modes = [], [], [], []
    for sub in dump["subsets"]:
        a = sub["arms"].get(arm)
        if not a:
            continue
        h = a["h"]
        m = max(h)
        if m <= 0:
            continue
        lags.append([v / m for v in h[:LAGS]])
        if "fit" in a:
            tr.append(a["fit"]["tauRise"])
            td.append(a["fit"]["tauDecay"])
            modes.append(a["fit"].get("fitMode"))
    if not lags:
        return None
    return {
        "lags": [st.median(x[i] for x in lags) for i in range(LAGS)],
        "tauR": st.median(tr) if tr else None,
        "tauD": st.median(td) if td else None,
        "modes": modes,
        "n": len(lags),
    }


def reading(d):
    """Deficit of the same-trace fit and recovery on the twin, against the true-count fit."""
    a, b, c = d.get("same|loop"), d.get("twin|loop"), d.get("same|truth")
    if not (a and b and c):
        return None
    la, lb, lc = a["lags"], b["lags"], c["lags"]
    oct_tr = math.log2(b["tauR"] / c["tauR"]) if b["tauR"] and c["tauR"] else None
    return {
        "deficit": la[0] < 0.5 * lc[0] or la[1] < 0.5 * lc[1],
        "twinRecovers": lb[0] >= 0.5 * lc[0] and lb[1] >= 0.5 * lc[1],
        "sumDeficit": la[0] + la[1] < 0.5 * (lc[0] + lc[1]),
        "sumTwinRecovers": lb[0] + lb[1] >= 0.5 * (lc[0] + lc[1]),
        "octTauRTwinVsTruth": oct_tr,
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    ap.add_argument("tests", nargs="+")
    ap.add_argument("--json", help="write the per-state statistics here")
    a = ap.parse_args()
    res = {}
    for p in a.tests:
        name = os.path.basename(p).removesuffix(".twin.json")
        with open(p) as fh:
            dumps = json.load(fh)
        for dump in dumps:
            d = {arm: arm_stats(dump, arm) for arm in ARMS}
            d["state"] = dump["state"]
            crs = [x["countRatio"] for x in dump["subsets"] if x["countRatio"] is not None]
            d["countRatio"] = st.median(crs) if crs else None
            d["reading"] = reading(d)
            res[f"{name}|{dump['iter']}"] = d
    if a.json:
        with open(a.json, "w") as fh:
            json.dump(res, fh)

    def ms(v):
        return "     -" if v is None else f"{v * 1000:6.1f}"

    for key, d in res.items():
        cr = "-" if d["countRatio"] is None else f"{d['countRatio']:.2f}"
        print(
            f"{key}: state tau_r {d['state'][0] * 1000:.0f} ms, tau_d {d['state'][1] * 1000:.0f} ms,"
            f" count ratio {cr}"
        )
        for arm in ARMS:
            x = d[arm]
            if not x:
                continue
            modes = "".join(str(m)[0] for m in x["modes"])
            print(
                f"   {arm:18s} lags0-5 {' '.join(f'{v:5.2f}' for v in x['lags'])}"
                f"   tau_r {ms(x['tauR'])} ms  tau_d {ms(x['tauD'])} ms  modes {modes}"
            )
        r = d["reading"]
        if r:
            o = "-" if r["octTauRTwinVsTruth"] is None else f"{r['octTauRTwinVsTruth']:+.2f}"
            print(
                f"   deficit {r['deficit']}  twin recovers {r['twinRecovers']}"
                f"  (sum: {r['sumDeficit']}, {r['sumTwinRecovers']})"
                f"  tau_r twin/truth {o} octave"
            )


if __name__ == "__main__":
    main()

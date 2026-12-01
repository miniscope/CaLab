"""The Final settle's visit hand-out from headed-Chrome runs (`memory-measure.mjs --single --lookback`, `?debug`).

usage: python3 settle_handout.py RUN_DIR TAG [TAG ...] [--tiles] [--orders K] [--agree]

Reads the `end.*` detail of each run's last work sample (`<tag>-work.json`):

* one row per run: visits handed out, cell-visits (the cells in each visit's zone, summed), the share of the visits
  on tiles with fewer than 10 cells in their zone, visits per tile with at least 100, MB per job, the visit workers'
  ms per visit, and the time-weighted mean of visit slots busy (`end.busy<n>`), with and without the time none is;
* `--tiles`: per tile (row-major, as the slow loop numbers them), the visits, the mean job MB and the mean cells in
  the zone;
* `--orders K`: one all-due sweep simulated on the zones logged at stretch K (`end.z<K>.*`) with 4 slots under the
  slow loop's rule (a visit goes out when its zone overlaps none out), for several hand-out orders, against the
  heaviest set of mutually overlapping zones found (a lower bound for any order). A visit's time is taken as
  proportional to its tile's mean job bytes;
* `--agree`: the median cosine of footprints matched one to one between each two runs' final libraries
  (`<tag>-final.json`; greedy by cosine, pairs of at least 0.5).
"""
import heapq
import json
import random
import re
import sys
from pathlib import Path


def detail(d, tag):
    """The last value of every `end.*` detail key of the run."""
    s = (d / f"{tag}-work.json").read_text()
    return {k: float(v) for k, v in re.findall(r'"(end\.[^"]+)"\s*:\s*([-0-9.e+]+)', s)}


def tiles(L):
    T = {}
    for k, v in L.items():
        m = re.match(r"end\.tile(\d+)\.(\w+)$", k)
        if m:
            T.setdefault(int(m.group(1)), {})[m.group(2)] = v
    return T


def row(tag, L):
    T = tiles(L)
    n = sum(t["n"] for t in T.values())
    if not n:
        return f"| `{tag}` | no hand-out detail |"
    cell_visits = sum(t["cells"] for t in T.values())
    sparse = sum(t["n"] for t in T.values() if t["cells"] / t["n"] < 10)
    dense = [t["n"] for t in T.values() if t["cells"] / t["n"] >= 100]
    busy = [L.get(f"end.busy{i}", 0.0) for i in range(9)]
    tot, out = sum(busy), sum(busy[1:])
    slots = sum(i * b for i, b in enumerate(busy))
    return (
        f"| `{tag}` | {n:.0f} | {cell_visits:.0f} | {100 * sparse / n:.0f} % | "
        f"{sum(dense) / max(1, len(dense)):.0f} ({len(dense)}) | "
        f"{L.get('end.visit.bytes', 0) / max(1, L.get('end.visit.bytes#', 1)) / 1e6:.2f} | "
        f"{L.get('end.visit.ms', 0) / max(1, L.get('end.visit.ms#', 1)):.1f} | "
        f"{slots / tot if tot else 0:.2f} | {slots / out if out else 0:.2f} | {busy[0] / 1000:.0f} | "
        f"{L.get('end.take.blocked', 0):.0f} |"
    )


def tile_tables(tag, L, width):
    T = tiles(L)
    if not T:
        return
    n = max(T) + 1
    for what, f in (
        ("visits", lambda t: t["n"]),
        ("job MB x 10", lambda t: t["bytes"] / t["n"] / 1e5),
        ("cells in zone", lambda t: t["cells"] / t["n"]),
    ):
        print(f"\n{tag}: {what} per tile")
        for r in range(0, n, width):
            print("  " + " ".join(f"{f(T[i]):5.0f}" if i in T else "    ." for i in range(r, min(n, r + width))))


def zones(L, k):
    Z = {}
    for key, v in L.items():
        m = re.match(rf"end\.z{k}\.(\d+)\.(\d)$", key)
        if m:
            Z.setdefault(int(m.group(1)), [0.0] * 4)[int(m.group(2))] = v
    return [Z[i] for i in sorted(Z)]


def overlap(a, b):
    return a[0] < b[0] + b[2] and b[0] < a[0] + a[2] and a[1] < b[1] + b[3] and b[1] < a[1] + a[3]


def sweep(order, dur, C, slots=4):
    """Makespan and mean slots busy of one sweep: each free slot takes the first tile in `order` free of those out."""
    left, out, t, area = list(order), [], 0.0, 0.0

    def fill():
        while len(out) < slots:
            pick = next((i for i in left if not any(C[i][j] for _, j in out)), None)
            if pick is None:
                return
            left.remove(pick)
            heapq.heappush(out, (t + dur[pick], pick))

    fill()
    while out:
        t1, _ = heapq.heappop(out)
        area += (len(out) + 1) * (t1 - t)
        t = t1
        fill()
    return t, area / t if t else 0.0


def orders(tag, L, k, width):
    zs = zones(L, k)
    if not zs:
        print(f"{tag}: no zones at stretch {k}")
        return
    T, n = tiles(L), len(zs)
    dur = [T[i]["bytes"] / T[i]["n"] / 1e6 if i in T else 3.0 for i in range(n)]
    C = [[overlap(zs[i], zs[j]) for j in range(n)] for i in range(n)]
    bound = 0.0
    for s0 in range(n):
        cl = [s0]
        for i in sorted(range(n), key=lambda i: -dur[i]):
            if i not in cl and all(C[i][j] for j in cl):
                cl.append(i)
        bound = max(bound, sum(dur[i] for i in cl))
    total = sum(dur)
    print(
        f"\n{tag}, zones at stretch {k}: {n} tiles, mean zone {sum(z[2] for z in zs) / n:.0f} x "
        f"{sum(z[3] for z in zs) / n:.0f} px, each overlaps {sum(map(sum, C)) / n - 1:.1f} others on average; "
        f"heaviest overlapping set {100 * bound / total:.0f} % of the sweep's work"
    )
    cand = {
        "tile index (the rule now)": list(range(n)),
        "longest first": sorted(range(n), key=lambda i: -dur[i]),
        "most overlaps first": sorted(range(n), key=lambda i: -sum(C[i])),
        "shortest first": sorted(range(n), key=lambda i: dur[i]),
    }
    for s in (3, 4, 5):
        cand[f"every {s}th tile in rows and columns"] = sorted(
            range(n), key=lambda i: ((i // width % s) * s + i % width % s, i)
        )
    rnd = list(range(n))
    random.Random(1).shuffle(rnd)
    cand["random"] = rnd
    print("| order | sweep time, share of serial | mean slots busy |\n|---|---:|---:|")
    for name, o in cand.items():
        t, b = sweep(o, dur, C)
        print(f"| {name} | {100 * t / total:.0f} % | {b:.2f} |")
    print(f"| lower bound (the heaviest overlapping set, one after another) | {100 * bound / total:.0f} % | |")


def agree(pa, pb):
    import numpy as np
    from scipy import sparse

    def load(p):
        d = json.loads(p.read_text())
        m = sparse.csr_matrix(
            (np.array(d["values"], dtype=np.float64), np.array(d["pixels"]), np.array(d["starts"])),
            shape=(len(d["ids"]), d["width"] * d["height"]),
        )
        nrm = np.sqrt(m.multiply(m).sum(axis=1)).A1
        nrm[nrm == 0] = 1
        return sparse.diags(1 / nrm) @ m

    A, B = load(pa), load(pb)
    C = (A @ B.T).tocoo()
    ua, ub, cs = set(), set(), []
    for k in np.argsort(-C.data):
        if C.data[k] < 0.5:
            break
        i, j = C.row[k], C.col[k]
        if i in ua or j in ub:
            continue
        ua.add(i)
        ub.add(j)
        cs.append(C.data[k])
    return float(np.median(cs)), len(cs), A.shape[0], B.shape[0]


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    flags = sys.argv[1:]
    d, tags = Path(args[0]), args[1:]
    k = flags[flags.index("--orders") + 1] if "--orders" in flags else None
    if k is not None:
        tags = [t for t in tags if t != k]
    width = int(flags[flags.index("--width") + 1]) if "--width" in flags else 9
    if "--width" in flags:
        tags = [t for t in tags if t != str(width)]
    D = {t: detail(d, t) for t in tags}
    print(
        "| run | visits | cell-visits | on tiles < 10 cells | per tile >= 100 cells (tiles) | MB per job | visit ms | "
        "slots busy | slots busy, a visit out | s with none out | blocked |\n"
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|"
    )
    for t in tags:
        print(row(t, D[t]))
    if "--tiles" in flags:
        for t in tags:
            tile_tables(t, D[t], width)
    if k is not None:
        for t in tags:
            orders(t, D[t], k, width)
    if "--agree" in flags:
        print("\n| pair | median cosine | matched | cells |\n|---|---:|---:|---:|")
        for i, a in enumerate(tags):
            for b in tags[i + 1 :]:
                m, n, na, nb = agree(d / f"{a}-final.json", d / f"{b}-final.json")
                print(f"| `{a}` vs `{b}` | {m:.4f} | {n} | {na}, {nb} |")


if __name__ == "__main__":
    main()

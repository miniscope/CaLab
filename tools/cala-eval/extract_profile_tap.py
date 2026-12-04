"""Extract (and Discover) stage costs from a memory-measure `--tap` run.

    python extract_profile_tap.py <dir> <tag>

Reads `<tag>-tap.json` (one row per `pipeline-step` batch answer) and `<tag>.json` (memory
samples) and prints, for Extract's batches (and Discover's for comparison): wall ms per frame
from the answers' arrival times, each stage's busy ms per frame (`stageBusyMs`: A read + front +
previews, B warp incl. a GPU readback wait, C back half + solve + projections), the split of A
and C from `timings`, and each stage's busy share of the wall time; then the peak memory per
thread kind in each stage. Writes `<tag>-tap-summary.json`.
"""

import json
import sys
from collections import defaultdict
from pathlib import Path


def stage_rows(rows, ext):
    r = [x for x in rows if (x["ext"] == "running") == ext and x["tm"]]
    if not ext:
        r = [x for x in r if x["pst"] == "running"]
    return r


def summarise(r):
    if len(r) < 10:
        return None
    r = r[5:]  # warm-up batches
    frames = sum(x["count"] for x in r)
    wall = r[-1]["t"] - r[0]["t"]
    per = lambda f: sum(f(x) for x in r) / frames
    out = {
        "batches": len(r),
        "frames": frames,
        "wall_ms_per_frame": wall / (frames - r[0]["count"]),
        "busy_ms_per_frame": [per(lambda x, i=i: x["busy"][i]) for i in range(3)],
        "read": per(lambda x: x["tm"]["readMs"]),
        "front": per(lambda x: x["tm"]["preprocessMs"]),
        "motion": per(lambda x: x["tm"]["motionMs"]),
        "other": per(lambda x: x["tm"]["otherMs"]),
        "trace": per(lambda x: x["tm"]["traceMs"]),
        "solve_fused": per(lambda x: x["solve"] or 0),
        "swap": per(lambda x: x["swap"] or 0),
        "forward": per(lambda x: x["fwd"] or 0),
        "cells": r[-1]["cells"],
    }
    out["busy_share"] = [b / out["wall_ms_per_frame"] for b in out["busy_ms_per_frame"]]
    # Busy share over time, 2 s bins (credited at arrival).
    bins = defaultdict(lambda: [0.0, 0.0, 0.0, 0])
    t0 = r[0]["t"]
    for x in r:
        k = int((x["t"] - t0) // 2000)
        for i in range(3):
            bins[k][i] += x["busy"][i]
        bins[k][3] += x["count"]
    out["bins"] = [
        {"t": k * 2.0, "a": v[0] / 2000, "b": v[1] / 2000, "c": v[2] / 2000, "fps": v[3] / 2}
        for k, v in sorted(bins.items())
    ]
    return out


def memory(samples):
    """Peak per stage: renderer footprint, GPU, and per worker kind WASM + JS + backing, MB."""
    peaks = {}
    for s in samples:
        st = s.get("st") or {}
        stage = "extract" if st.get("extract") == "running" else (
            "discover" if st.get("pst") == "running" else None)
        if not stage:
            continue
        p = peaks.setdefault(stage, {"renderer_foot": 0, "renderer_rss": 0, "gpu_foot": 0,
                                     "total_rss": 0, "workers": {}})
        p["renderer_foot"] = max(p["renderer_foot"], s["rendererFoot"])
        p["renderer_rss"] = max(p["renderer_rss"], s["rendererRss"])
        p["gpu_foot"] = max(p["gpu_foot"], s["gpuFoot"])
        p["total_rss"] = max(p["total_rss"], s["totalRss"])
        kinds = defaultdict(lambda: [0.0, 0.0, 0.0, 0])
        for w in s["workers"] + [{"url": "main", **s["main"]}]:
            k = w["url"].replace(".ts", "")
            kinds[k][0] += w.get("wasm") or 0
            kinds[k][1] += w.get("jsUsed") or 0
            kinds[k][2] += w.get("backing") or 0
            kinds[k][3] += 1
        for k, v in kinds.items():
            old = p["workers"].get(k, {"wasm": 0, "js": 0, "backing": 0, "n": 0})
            p["workers"][k] = {"wasm": max(old["wasm"], v[0]), "js": max(old["js"], v[1]),
                               "backing": max(old["backing"], v[2]), "n": max(old["n"], v[3])}
    return peaks


def main():
    d, tag = Path(sys.argv[1]), sys.argv[2]
    rows = json.loads((d / f"{tag}-tap.json").read_text())
    res = {"extract": summarise(stage_rows(rows, True)),
           "discover": summarise(stage_rows(rows, False))}
    mem_path = d / f"{tag}.json"
    if mem_path.exists():
        res["memory"] = memory(json.loads(mem_path.read_text()))
    for k in ("discover", "extract"):
        s = res[k]
        if not s:
            continue
        print(f"{k}: {s['frames']} frames, {s['cells']} cells, wall {s['wall_ms_per_frame']:.3f} ms/frame "
              f"({1000 / s['wall_ms_per_frame']:.0f} fps)")
        print("  busy ms/frame A {:.3f} B {:.3f} C {:.3f}; share A {:.2f} B {:.2f} C {:.2f}".format(
            *s["busy_ms_per_frame"], *s["busy_share"]))
        print("  read {read:.3f} front {front:.3f} motion {motion:.3f} other {other:.3f} trace {trace:.3f} "
              "solve(fused) {solve_fused:.3f} swap {swap:.3f} forward {forward:.3f}".format(**s))
    for stage, p in res.get("memory", {}).items():
        print(f"memory peak {stage}: renderer foot {p['renderer_foot']:.0f} MB rss {p['renderer_rss']:.0f}, "
              f"gpu {p['gpu_foot']:.0f}, total rss {p['total_rss']:.0f}")
        for k, v in sorted(p["workers"].items(), key=lambda kv: -kv[1]["wasm"]):
            print(f"   {k:28s} x{v['n']} wasm {v['wasm']:.0f} js {v['js']:.0f} backing {v['backing']:.0f}")
    (d / f"{tag}-tap-summary.json").write_text(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()

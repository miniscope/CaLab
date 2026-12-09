"""Extract's pace, per-worker busy shares and peak memory from a `memory-measure.mjs --tap` run.

    python tools/cala-eval/extract_busy.py <dir> <tag> [<tag> ...]

Reads `<tag>-tap.json` (one row per `pipeline-step` batch answer the page got) and `<tag>.json`
(the memory samples). For Extract's batches (the first 5 skipped as warm-up) it prints the wall ms
per frame from the answers' arrival times, each stage's busy ms per frame (`stageBusyMs`: frame
worker, motion worker, trace worker and, where they run, the solve worker and the front helper)
and its share of the wall time, and the peak memory of Discover and Extract: renderer and GPU
process footprint, and per worker kind the WASM heap, JS heap and ArrayBuffer backing, MB.
"""

import json
import sys
from collections import defaultdict
from pathlib import Path

WORKERS = ["frame", "motion", "trace", "solve", "front helper"]


def extract_pace(rows):
    r = [x for x in rows if x.get("ext") == "running" and x.get("busy")][5:]
    if len(r) < 10:
        return None
    frames = sum(x["count"] for x in r)
    wall = (r[-1]["t"] - r[0]["t"]) / (frames - r[0]["count"])
    n = max(len(x["busy"]) for x in r)
    busy = [sum(x["busy"][i] for x in r if len(x["busy"]) > i) / frames for i in range(n)]
    return {
        "frames": frames,
        "cells": r[-1]["cells"],
        "wall_ms_per_frame": wall,
        "busy_ms_per_frame": dict(zip(WORKERS, busy)),
        "busy_share": {w: b / wall for w, b in zip(WORKERS, busy)},
    }


def memory(samples):
    peaks = {}
    for s in samples:
        st = s.get("st") or {}
        stage = (
            "extract"
            if st.get("extract") == "running"
            else ("discover" if st.get("pst") == "running" else None)
        )
        if not stage:
            continue
        p = peaks.setdefault(stage, {"renderer_foot": 0, "gpu_foot": 0, "workers": {}})
        p["renderer_foot"] = max(p["renderer_foot"], s["rendererFoot"])
        p["gpu_foot"] = max(p["gpu_foot"], s["gpuFoot"])
        kinds = defaultdict(lambda: [0.0, 0.0, 0.0])
        for w in s["workers"] + [{"url": "main", **s["main"]}]:
            k = w["url"].replace(".ts", "")
            kinds[k][0] += w.get("wasm") or 0
            kinds[k][1] += w.get("jsUsed") or 0
            kinds[k][2] += w.get("backing") or 0
        for k, v in kinds.items():
            old = p["workers"].get(k, [0.0, 0.0, 0.0])
            p["workers"][k] = [max(a, b) for a, b in zip(old, v)]
    return peaks


def main():
    d = Path(sys.argv[1])
    for tag in sys.argv[2:]:
        rows = json.loads((d / f"{tag}-tap.json").read_text())
        pace = extract_pace(rows)
        print(f"== {tag}")
        if pace:
            print(
                f"  Extract: {pace['frames']} frames, {pace['cells']} cells, wall "
                f"{pace['wall_ms_per_frame']:.3f} ms/frame ({1000 / pace['wall_ms_per_frame']:.0f} fps)"
            )
            print(
                "  busy ms/frame "
                + ", ".join(
                    f"{w} {b:.3f} ({pace['busy_share'][w]:.0%})"
                    for w, b in pace["busy_ms_per_frame"].items()
                )
            )
        mem = d / f"{tag}.json"
        if mem.exists():
            for stage, p in memory(json.loads(mem.read_text())).items():
                print(
                    f"  peak {stage}: renderer {p['renderer_foot']:.0f} MB, gpu {p['gpu_foot']:.0f} MB"
                )
                for k, (wasm, js, backing) in sorted(p["workers"].items(), key=lambda kv: -kv[1][0]):
                    if wasm + js + backing >= 1:
                        print(f"    {k:26s} wasm {wasm:5.0f} js {js:4.0f} backing {backing:5.0f}")


if __name__ == "__main__":
    main()

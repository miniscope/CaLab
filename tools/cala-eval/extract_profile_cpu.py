"""Self time per function and per category from Chrome CPU profiles (`.cpuprofile`).

    python extract_profile_cpu.py <dir> <tag> [--top 25]

Reads `<tag>-x-<thread>.cpuprofile` (memory-measure `--profile-extract`), prints each thread's
idle share and its top functions by self time, and the categories below (wasm function names of
a build with a name section; first matching rule wins). Writes `<tag>-cpu-summary.json`.
"""

import json
import re
import sys
from collections import defaultdict
from pathlib import Path

RULES = [
    ("idle", r"^\(idle\)$"),
    ("gc", r"garbage collector"),
    ("program", r"^\(program\)$"),
    ("avi decode / read", r"avi|Avi|read_frames|readFrames|decode|FrameSource|slice|arrayBuffer"),
    ("flatten (glow)", r"flatten|Flatten|gaussian|Gaussian|blur"),
    ("hot pixels / lines", r"hot_pixel|HotPixel|lines::|LineCorr"),
    ("flicker replay / front", r"flicker|Flicker|front|Front|flat_field|flatfield|FlatField"),
    ("warp", r"warp|Warp|motion::|apply_f32|applyF32|GpuMotion|mapAsync|getMappedRange"),
    ("background", r"background::|RunningMin|BackgroundState|back_frames|back_masked"),
    ("noise map", r"noise::|NoiseEst|MedianTracker"),
    ("trace solve", r"trace::|solver|TraceEngine|solve|Csr|ring|gram|Gram"),
    ("projection / previews", r"projection|Projector|FovAccum|FovProjector|downsample|Downsample|preview"),
    ("opfs / trace file", r"opfs|Opfs|TraceFile|write|Write|drained|append"),
    ("memcpy / wasm glue", r"memcpy|memmove|memset|passArray|getArrayF32|__wbg|wasm-function|dlmalloc|alloc"),
    ("messaging", r"postMessage|onmessage|structuredClone|MessagePort"),
]


def analyse(path, top):
    p = json.loads(path.read_text())
    nodes = {n["id"]: n for n in p["nodes"]}
    dt = defaultdict(float)
    samples = p["samples"]
    deltas = p["timeDeltas"]
    for s, d in zip(samples, deltas[1:] + [0]):
        dt[s] += d / 1000.0
    total = sum(dt.values())
    by_fn = defaultdict(float)
    for nid, ms in dt.items():
        cf = nodes[nid]["callFrame"]
        name = cf["functionName"] or f"(anon {Path(cf['url']).name}:{cf['lineNumber']})"
        by_fn[name] += ms
    cats = defaultdict(float)
    for name, ms in by_fn.items():
        for cat, rx in RULES:
            if re.search(rx, name):
                cats[cat] += ms
                break
        else:
            cats["other"] += ms
    return total, by_fn, cats


def main():
    d, tag = Path(sys.argv[1]), sys.argv[2]
    top = int(sys.argv[sys.argv.index("--top") + 1]) if "--top" in sys.argv else 25
    res = {}
    for f in sorted(d.glob(f"{tag}-x-*.cpuprofile")):
        thread = f.stem.split("-x-")[1]
        total, by_fn, cats = analyse(f, top)
        res[thread] = {"total_ms": total, "categories": dict(cats),
                       "top": sorted(by_fn.items(), key=lambda kv: -kv[1])[:top]}
        print(f"== {thread}: {total / 1000:.1f} s profiled, idle {cats.get('idle', 0) / total:.2%}")
        for c, ms in sorted(cats.items(), key=lambda kv: -kv[1]):
            print(f"   {c:26s} {ms / total:6.1%}")
        for name, ms in res[thread]["top"]:
            print(f"      {ms / total:6.2%}  {name[:110]}")
    (d / f"{tag}-cpu-summary.json").write_text(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()

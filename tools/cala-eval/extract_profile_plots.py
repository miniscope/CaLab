"""Figures and the speed-up projection of the cala Extract profile (its notebook entry on the lab
wiki holds the results).

    python extract_profile_plots.py <run dir>

Reads, under <run dir>: chrome/joint4-tap-summary.json and chrome/single-replay-tap-summary.json
(extract_profile_tap.py), chrome/joint4prof-cpu-summary.json (extract_profile_cpu.py),
node/node-summary.json (extract_profile_node.mjs) and threads.log (extract_solver_threads.mjs).
Writes fig-*.png and projection.json into <run dir>.
"""

import json
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

D = Path(sys.argv[1])
BLUE, ORANGE, AQUA, YELLOW, MAGENTA, GREEN, VIOLET, RED = (
    "#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647")
GREY, TEXT, TEXT2 = "#d9d9d9", "#191919", "#666666"
plt.rcParams.update({"font.size": 10, "axes.edgecolor": TEXT2, "axes.labelcolor": TEXT,
                     "xtick.color": TEXT2, "ytick.color": TEXT2, "axes.spines.top": False,
                     "axes.spines.right": False})

joint = json.loads((D / "chrome/joint4-tap-summary.json").read_text())
single = json.loads((D / "chrome/single-replay-tap-summary.json").read_text())
cpu = json.loads((D / "chrome/joint4prof-cpu-summary.json").read_text())
node = json.loads((D / "node/node-summary.json").read_text())
threads = [json.loads(line) for line in (D / "threads.log").read_text().splitlines()
           if line.startswith("{")]
eff = {t["threads"]: threads[0]["msPerFrameMean"] / t["msPerFrameMean"] for t in threads}

ex = joint["extract"]
wall = ex["wall_ms_per_frame"]
busyA, busyB, busyC = ex["busy_ms_per_frame"]


def split(thread, busy, groups):
    """ms per frame of each group: the profile's share of busy time times the tap's busy ms."""
    c = cpu[thread]["categories"]
    tot = cpu[thread]["total_ms"]
    busy_share = 1 - c.get("idle", 0) / tot
    out = {g: sum(c.get(k, 0) for k in ks) / tot / busy_share * busy for g, ks in groups.items()}
    return out


G_FRONT = ["flatten (glow)", "hot pixels / lines", "avi decode / read", "flicker replay / front"]
frame = split("frame", busyA, {
    "front (decode, flatten, lines, flicker)": G_FRONT,
    "previews + projections": ["projection / previews"],
    "glue / other": ["memcpy / wasm glue", "other", "gc", "program", "messaging"],
})
motion_cpu_share = 1 - cpu["motion"]["categories"]["idle"] / cpu["motion"]["total_ms"]
motion_cpu = motion_cpu_share * wall
# The trace worker's FOV projections (fovaccumulator_*) fall in "other" by name: move them.
top = dict((n, ms) for n, ms in cpu["trace"]["top"])
tt = cpu["trace"]["total_ms"]
fov_ms = sum(ms for n, ms in top.items() if "fovaccumulator" in n)
trace = split("trace", busyC, {
    "trace solve": ["trace solve"],
    "back half (background, noise)": ["background", "noise map", "warp"],
    "previews + projections": ["projection / previews"],
    "glue / other": ["memcpy / wasm glue", "other", "gc", "program", "messaging",
                     "avi decode / read", "idle"],
})
trace_busy_share = 1 - cpu["trace"]["categories"].get("idle", 0) / tt
mv = fov_ms / tt / trace_busy_share * busyC
trace_previews = trace["previews + projections"]
trace_fov = mv
trace["previews + projections"] += mv
trace["glue / other"] -= mv
main_busy = (1 - cpu["main"]["categories"]["idle"] / cpu["main"]["total_ms"]) * wall

# ---- projection (ms per frame) ----
solve = trace["trace solve"]
back = trace["back half (background, noise)"]
proj_prev_c = trace["previews + projections"]
glue_c = trace["glue / other"]
front_prev = frame["previews + projections"]
edge_ms = node["coldStart"][0]["ms"] - node["warmMs"]  # once per block
BLOCK = 256
handoff = 0.05  # transfer + messages per frame to a solver (estimate)


def e(n):
    ks = sorted(eff)
    for k in ks:
        if k >= n:
            return eff[k]
    return eff[ks[-1]]


def proj_joint(n, t):
    s = solve / (n * e(n)) + edge_ms / BLOCK
    a2 = max(busyA, busyB, back + proj_prev_c + glue_c + handoff, s)
    # A3: no previews in Extract, two front workers (the replayed front is stateless), FOV
    # projections kept on the back worker.
    a3 = max((busyA - front_prev) / 2, busyB, back + trace_fov + glue_c + handoff, s)
    a1 = max(busyA + busyB + back + proj_prev_c + glue_c, s)  # one front worker does it all
    # B: a pre-pass (decode, front, warp, back half; today's pipeline without the solve, bound by
    # its frame worker), then n span pipelines like today's, ~2 busy cores each.
    b1 = busyA + t / (n * e(2 * n))
    b2 = t / (n * e(2 * n))  # if Extract-consistent checkpoints were free
    return {k: t / v for k, v in {"A1": a1, "A2": a2, "A3": a3, "B1": b1, "B2": b2}.items()}


sx = single["extract"]
s_wall = sx["wall_ms_per_frame"]
sA, sB, sC = sx["busy_ms_per_frame"]
s_back = back
s_solve = max(0.0, sx["solve_fused"] - s_back)


def proj_single(n, t=s_wall):
    s = s_solve / (n * e(n)) + edge_ms / BLOCK
    a2 = max(sA, sB, s_back + proj_prev_c + glue_c + handoff, s)
    a3 = max((sA - front_prev) / 2, sB, s_back + trace_fov + glue_c + handoff, s)
    a1 = max(sA + sB + s_back + proj_prev_c + glue_c, s)
    b1 = sA + t / (n * e(2 * n))
    b2 = t / (n * e(2 * n))
    return {k: t / v for k, v in {"A1": a1, "A2": a2, "A3": a3, "B1": b1, "B2": b2}.items()}


NS = [1, 2, 4, 8]
projection = {
    "inputs_ms_per_frame": {"wall_joint": wall, "frame_busy": busyA, "motion_busy": busyB,
                            "trace_busy": busyC, "frame": frame, "trace": trace,
                            "main_busy": main_busy, "motion_cpu": motion_cpu,
                            "single_wall": s_wall, "single_busy": [sA, sB, sC],
                            "single_solve_est": s_solve, "edge_ms": edge_ms,
                            "thread_eff": eff},
    "joint": {n: proj_joint(n, wall) for n in NS},
    "single": {n: proj_single(n) for n in NS},
}
(D / "projection.json").write_text(json.dumps(projection, indent=1))
print(json.dumps(projection, indent=1))

# ---- fig 1: where Extract's time goes ----
fig, ax = plt.subplots(figsize=(10, 3.6), dpi=150)
rows = [
    ("trace worker", [("trace solve", trace["trace solve"], BLUE),
                      ("back half (background, noise)", trace["back half (background, noise)"], ORANGE),
                      ("previews + FOV projections", trace["previews + projections"], YELLOW),
                      ("glue / other", trace["glue / other"], VIOLET)]),
    ("motion worker", [("warp (GPU) + previews, CPU side", motion_cpu, AQUA)]),
    ("frame worker", [("front: decode, flatten, lines, flicker", frame["front (decode, flatten, lines, flicker)"], MAGENTA),
                      ("previews + FOV projections", frame["previews + projections"], YELLOW),
                      ("glue / other", frame["glue / other"], VIOLET)]),
    ("main thread", [("UI, trace file", main_busy, GREEN)]),
]
seen = set()
for i, (name, segs) in enumerate(rows):
    x = 0
    for lab, ms, col in segs:
        ax.barh(i, ms, left=x, color=col, edgecolor="white", linewidth=2, height=0.6,
                label=None if lab in seen else lab)
        seen.add(lab)
        if ms > 0.25:
            ax.text(x + ms / 2, i, f"{ms:.2f}", ha="center", va="center", fontsize=8, color="white")
        x += ms
    ax.text(x + 0.04, i, f"{x:.2f} ms busy ({x / wall:.0%})", va="center", fontsize=8, color=TEXT2)
ax.axvline(wall, color=TEXT, linestyle="--", linewidth=1)
ax.text(wall, 3.55, f"wall {wall:.2f} ms/frame", ha="right", fontsize=8, color=TEXT)
ax.set_yticks(range(len(rows)), [r[0] for r in rows])
ax.set_xlabel("ms per frame (Joint of 4 sessions, 414 cells, 600x600, headed Chrome, M5 Max)")
ax.set_xlim(0, 4.6)
ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.25), ncol=4, frameon=False, fontsize=8)
ax.set_title("Extract: busy ms per frame by thread", loc="left", color=TEXT)
fig.tight_layout()
fig.savefig(D / "fig-extract-stage-ms.png")

# ---- fig 2: utilisation over time ----
fig, ax = plt.subplots(figsize=(10, 3.4), dpi=150)
b = ex["bins"]
t = [x["t"] for x in b]
for key, lab, col in (("c", "trace worker", BLUE), ("a", "frame worker", MAGENTA),
                      ("b", "motion worker (incl. GPU readback wait)", AQUA)):
    ax.plot(t, [min(x[key], 1.2) for x in b], color=col, linewidth=2, label=lab)
ax.axhline(1, color=TEXT2, linewidth=0.8, linestyle=":")
ax.set_ylim(0, 1.2)
ax.set_xlabel("seconds into Extract")
ax.set_ylabel("busy share of wall time")
ax.set_title("Extract: busy share per worker, 2 s bins (main thread 90 % idle in the profile)",
             loc="left", color=TEXT)
ax.legend(loc="lower right", frameon=False, fontsize=8)
fig.tight_layout()
fig.savefig(D / "fig-extract-utilisation.png")

# ---- fig 3: projected speed-up ----
fig, axs = plt.subplots(1, 2, figsize=(10, 3.8), dpi=150, sharey=True)
labels = {"A3": "A + 2 front workers, no Extract previews", "A2": "A, today's front stages pipelined",
          "A1": "A, one worker does the whole front", "B1": "B with a sequential pre-pass",
          "B2": "B if checkpoints were free (not possible today)"}
cols = {"A3": BLUE, "A2": AQUA, "A1": VIOLET, "B1": ORANGE, "B2": ORANGE}
for ax, key, title in ((axs[0], "joint", "Joint of 4 sessions (414 cells)"),
                       (axs[1], "single", "Single session, replay route (328 cells)")):
    for k in ("A3", "A2", "A1", "B1", "B2"):
        ys = [projection[key][n][k] for n in NS]
        ax.plot(NS, ys, marker="o", markersize=5, linewidth=2, color=cols[k],
                linestyle="--" if k == "B2" else "-", label=labels[k])
    ax.axhline(1, color=TEXT2, linewidth=0.8, linestyle=":")
    ax.set_xscale("log", base=2)
    ax.set_xticks(NS, [str(n) for n in NS])
    ax.set_xlabel("solver workers (A) / spans (B)")
    ax.set_title(title, loc="left", color=TEXT, fontsize=10)
axs[0].set_ylabel("projected Extract speed-up")
axs[1].text(1.05, 4.9, "factor route (the default for a\nsingle session): 8.0x measured",
            fontsize=8, color=TEXT2, va="top")
axs[0].legend(loc="upper left", frameon=False, fontsize=7.5)
fig.tight_layout()
fig.savefig(D / "fig-extract-speedup.png")

# ---- fig 4: memory ----
mem_d = joint["memory"]["discover"]
mem_x = joint["memory"]["extract"]
per_solver = node["solverHeapMB"] if "solverHeapMB" in node else 28.5
per_worker = per_solver + 35 + 10  # WASM heap + one 3-batch buffer pool + isolate (estimate)
cats = ["Discover", "Extract", "A, N=2", "A, N=4", "A, N=8"]
rend = [mem_d["renderer_foot"], mem_x["renderer_foot"]] + [mem_x["renderer_foot"]] * 3
add = [0, 0] + [n * per_worker for n in (2, 4, 8)]
gpu = [mem_d["gpu_foot"], mem_x["gpu_foot"]] + [mem_x["gpu_foot"]] * 3
fig, ax = plt.subplots(figsize=(8, 3.8), dpi=150)
x = range(len(cats))
ax.bar(x, rend, color=BLUE, edgecolor="white", linewidth=2, label="renderer footprint (measured)")
ax.bar(x, add, bottom=rend, color=YELLOW, edgecolor="white", linewidth=2,
       label=f"added solver workers, ~{per_worker:.0f} MB each (estimate)")
ax.bar(x, gpu, bottom=[r + a for r, a in zip(rend, add)], color=AQUA, edgecolor="white",
       linewidth=2, label="GPU process footprint (measured)")
for i in x:
    tot = rend[i] + add[i] + gpu[i]
    ax.text(i, tot + 60, f"{tot / 1024:.1f} GB", ha="center", fontsize=8, color=TEXT)
ax.set_xticks(list(x), cats)
ax.set_ylabel("peak MB")
ax.set_ylim(0, 5500)
ax.set_title("Peak memory: Discover vs Extract, and Extract with N extra solvers (Joint of 4)",
             loc="left", color=TEXT, fontsize=10)
ax.legend(loc="upper right", frameon=False, fontsize=8)
fig.tight_layout()
fig.savefig(D / "fig-extract-memory.png")
print("per solver worker MB", per_worker)

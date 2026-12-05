"""Figures of results/2026-12-04-qc-noise-from-map.md. usage: qc_noise_plots.py TSV_DIR PLOT_DIR"""
import glob
import os
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

O = sys.argv[1]
dst = sys.argv[2]
REP, FAC, INK, MUTED = "#257de0", "#f47230", "#1f1f1f", "#8a8a8a"
plt.rcParams.update({"font.size": 9, "axes.edgecolor": MUTED, "axes.labelcolor": INK, "xtick.color": INK,
                     "ytick.color": INK, "axes.spines.top": False, "axes.spines.right": False})

# 1. σ / truth on sims, per rule and route
arms = {"ctl": [f"{O}/ctl_s{s}.tsv" for s in range(5, 10)],
        "gt110 motion": sorted(glob.glob(f"{O}/gt110_motion_s?.tsv")),
        "gt110 static": sorted(glob.glob(f"{O}/gt110_static_s?.tsv"))}
fig, axs = plt.subplots(1, 3, figsize=(10, 3.2), sharey=True)
for ax, (arm, paths) in zip(axs, arms.items()):
    d = pd.concat([pd.read_csv(p, sep="\t") for p in paths])
    d = d[(d.span == "all") & d.matched.astype(bool)]
    t = d.sigma_truth_replay
    series = [("MAD, replay", d[d.route == "replay"].sigma_mad / t[d.route == "replay"], REP),
              ("MAD, factors", d[d.route == "factor"].sigma_mad / t[d.route == "factor"], FAC),
              ("map", d[d.route == "replay"].model_sigma / t[d.route == "replay"], MUTED)]
    bp = ax.boxplot([s[1].dropna() for s in series], widths=0.5, showfliers=False, patch_artist=True)
    for b, s in zip(bp["boxes"], series):
        b.set_facecolor(s[2])
        b.set_alpha(0.8)
    for m in bp["medians"]:
        m.set_color(INK)
    ax.set_xticks([1, 2, 3], [s[0] for s in series])
    ax.axhline(1, color=MUTED, lw=1, ls=":")
    ax.set_title(arm, fontsize=9)
axs[0].set_ylabel("σ estimate / truth-derived trace σ")
fig.suptitle("QC noise σ against the truth-derived trace noise (matched cells, whole run)", fontsize=10)
fig.tight_layout()
fig.savefig(f"{dst}/sigma_vs_truth.png", dpi=150)

# 2. Paired replay vs factor peak SNR, Samara Joint of 4, sessions 1 and 4
c = pd.read_csv(f"{O}/samara_s1_cand.tsv", sep="\t")
cands = [("c_today", "today: σ = MAD of the trace"), ("c_map", "σ = noise map"),
         ("c_std_map", "σ = noise map, noise-standardised top")]
fig, axs = plt.subplots(2, 3, figsize=(10, 6.4))
for i, span in enumerate(["s1", "s4"]):
    for j, (k, title) in enumerate(cands):
        ax = axs[i, j]
        d = c[c.span == span]
        r = d[d.route == "replay"].set_index("id")[k]
        f = d[d.route == "factor"].set_index("id")[k].loc[r.index]
        flips = int(((r >= 5) != (f >= 5)).sum())
        ax.scatter(r.clip(0.5), f.clip(0.5), s=8, color=INK, alpha=0.5, lw=0)
        ax.set_xscale("log")
        ax.set_yscale("log")
        ax.plot([0.5, 300], [0.5, 300], color=MUTED, lw=1)
        ax.axvline(5, color=REP, lw=1, ls="--")
        ax.axhline(5, color=FAC, lw=1, ls="--")
        ax.set_xlim(0.5, 300)
        ax.set_ylim(0.5, 300)
        ax.set_title(f"{title}\nsession {span[1]}: {flips} cells flip at 5", fontsize=8)
        if j == 0:
            ax.set_ylabel("peak SNR, Extract on factors")
        if i == 1:
            ax.set_xlabel("peak SNR, Extract on the file")
fig.suptitle("Same cells, same library, two Extract routes (Samara, Joint of 4, slow seed 1)", fontsize=10)
fig.tight_layout()
fig.savefig(f"{dst}/route_pairs_samara.png", dpi=150)

# 3. AUC per candidate (sims) and Minian agreement (workshop)
runs = {"ctl (seed mean)": [f"{O}/ctl_s{s}_cand_summary.tsv" for s in range(5, 10)],
        "gt110 motion (seed mean)": sorted(glob.glob(f"{O}/gt110_motion_s?_cand_summary.tsv")),
        "gt110 static (seed mean)": sorted(glob.glob(f"{O}/gt110_static_s?_cand_summary.tsv"))}

if os.path.exists(f"{O}/workshop_cand_summary.tsv"):
    runs["workshop (Minian)"] = [f"{O}/workshop_cand_summary.tsv"]
order = ["c_today", "c_map", "c_mapvif", "c_disc", "c_std_map", "c_std_disc"]
fig, axs = plt.subplots(1, len(runs), figsize=(3.2 * len(runs), 3.2), sharey=True)
for ax, (arm, paths) in zip(np.atleast_1d(axs), runs.items()):
    d = pd.concat([pd.read_csv(p, sep="\t") for p in paths])
    d = d[d.span == "all"].groupby("cand").mean(numeric_only=True).loc[order]
    kr, kf = ("auc_minian_rep", "auc_minian_fac") if "minian" in arm.lower() else ("auc_rep", "auc_fac")
    x = np.arange(len(order))
    ax.bar(x - 0.2, d[kr], 0.38, color=REP, label="Extract on the file")
    ax.bar(x + 0.2, d[kf], 0.38, color=FAC, label="Extract on factors")
    ax.axhline(d.loc["c_today", kr], color=REP, lw=1, ls=":")
    ax.set_xticks(x, [o[2:] for o in order], rotation=45, ha="right")
    ax.set_ylim(0.5, 1.0)
    ax.set_title(arm, fontsize=9)
np.atleast_1d(axs)[0].set_ylabel("AUC of peak SNR")
fig.legend(*np.atleast_1d(axs)[0].get_legend_handles_labels(), frameon=False, fontsize=8, loc="lower center", ncol=2)
fig.suptitle("How well each candidate's peak SNR ranks reference cells above the rest", fontsize=10)
fig.tight_layout()
fig.subplots_adjust(bottom=0.3)
fig.savefig(f"{dst}/auc_candidates.png", dpi=150)
print("ok")

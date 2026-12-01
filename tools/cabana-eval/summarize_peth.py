"""Paired multi-seed report of `peth_eval` runs (standard library only).

Reads one or more TSVs written by `crates/cabana/examples/peth_eval.rs` and
prints Markdown:

- calibration: per arm (regime, activity, duration, base rate, events, drift,
  variant),
  on untuned cells (gain 0), the rate of raw response p < ALPHA (`fpr_resp`),
  of the plain mean difference's p < ALPHA (`fpr_meandiff`, the replaced statistic),
  of corrected calls (`fpr_call`), of Wilcoxon p < ALPHA (`fpr_wilcoxon`)
  and of a latency (`fpr_latency`: the curve left the simultaneous band);
  plus the events kept per session;
- power: per planted gain, the same four rates on the planted cells
  (`resp`, `call`, `wilcoxon`, `latency`), the share of called cells with the
  planted sign (`sign_ok`), and the mean latency error of cells with a
  latency of the planted sign (`lat_err_s`, s);
- the false discovery proportion among called cells (`fdp`);
- paired differences of each variant against `default` on the same seeds.

Every interval is over seeds (one value per seed): cells of one session share
the events and the shifts, so they are not independent samples.

Usage: python3 summarize_peth.py RUN.tsv [RUN.tsv ...] [--alpha 0.05]
"""

import argparse
import math
import statistics
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from summarize import fmt, mean_ci, read_rows  # noqa: E402


def arm_of(r: dict) -> tuple:
    return (
        r["regime"],
        r["activity"],
        float(r["duration_s"]),
        float(r["base_rate_hz"]),
        r["events"],
        r["drift"],
        r["variant"],
    )


def rate(cells: list[dict], test) -> float:
    return sum(1 for c in cells if test(c)) / len(cells) if cells else math.nan


def per_seed(rows: list[dict], alpha: float) -> dict:
    """{arm: {seed: {metric: value}}}."""
    cells = defaultdict(lambda: defaultdict(list))
    for r in rows:
        cells[arm_of(r)][int(r["seed"])].append(r)

    def p_lt(key):
        return lambda c: float(c[key]) < alpha

    def has_latency(c):
        return not math.isnan(float(c["latency_s"]))

    out = {}
    for arm, seeds in cells.items():
        out[arm] = {}
        for seed, cs in seeds.items():
            m = {"n_events": float(cs[0]["n_events"])}
            null = [c for c in cs if float(c["gain"]) == 0.0]
            if null:
                m["fpr_resp"] = rate(null, p_lt("p_response"))
                m["fpr_meandiff"] = rate(null, p_lt("p_meandiff"))
                m["fpr_call"] = rate(null, lambda c: c["responsive"] == "1")
                m["fpr_wilcoxon"] = rate(null, p_lt("wilcoxon_p"))
                m["fpr_latency"] = rate(null, has_latency)
            called = [c for c in cs if c["responsive"] == "1"]
            m["fdp"] = rate(called, lambda c: float(c["gain"]) == 0.0) if called else math.nan
            for g in sorted({float(c["gain"]) for c in cs if float(c["gain"]) != 0.0}):
                gc = [c for c in cs if float(c["gain"]) == g]
                sign = 1.0 if g > 0 else -1.0
                m[f"resp_g{g:g}"] = rate(gc, p_lt("p_response"))
                m[f"meandiff_g{g:g}"] = rate(gc, p_lt("p_meandiff"))
                m[f"call_g{g:g}"] = rate(gc, lambda c: c["responsive"] == "1")
                m[f"wilcoxon_g{g:g}"] = rate(gc, p_lt("wilcoxon_p"))
                m[f"latency_g{g:g}"] = rate(gc, lambda c: int(c["latency_sign"]) == sign)
                hit = [c for c in gc if c["responsive"] == "1"]
                m[f"sign_ok_g{g:g}"] = (
                    rate(hit, lambda c: float(c["response"]) * sign > 0) if hit else math.nan
                )
                errs = [
                    float(c["latency_s"]) - float(c["planted_latency_s"])
                    for c in gc
                    if int(c["latency_sign"]) == sign
                ]
                m[f"lat_err_s_g{g:g}"] = statistics.fmean(errs) if errs else math.nan
            out[arm][seed] = m
    return out


def cell(values: list[float]) -> str:
    m, lo, hi, n = mean_ci(values)
    return f"{fmt(m)} [{fmt(lo)}, {fmt(hi)}]"


def arm_cols(arm: tuple) -> list[str]:
    return [arm[0], arm[1], f"{arm[2]:g}", f"{arm[3]:g}", arm[4], arm[5], arm[6]]


ARM_HEAD = "| regime | activity | duration s | base Hz | events | drift | variant |"
ARM_RULE = "| --- | --- | ---: | ---: | --- | --- | --- |"


def report(stats: dict, alpha: float) -> str:
    out = [f"alpha = {alpha}; mean over seeds [95 % t interval over seeds].", ""]
    arms = sorted(stats)
    calib = ["n_events", "fpr_resp", "fpr_meandiff", "fpr_call", "fpr_wilcoxon", "fpr_latency", "fdp"]
    out += ["## Calibration (untuned cells)", ""]
    out.append(ARM_HEAD + " seeds | " + " | ".join(calib) + " |")
    out.append(ARM_RULE + " ---: | " + " | ".join("---" for _ in calib) + " |")
    for arm in arms:
        seeds = stats[arm]
        row = arm_cols(arm) + [str(len(seeds))]
        row += [cell([s.get(k, math.nan) for s in seeds.values()]) for k in calib]
        out.append("| " + " | ".join(row) + " |")
    out.append("")
    kinds = ["resp", "meandiff", "call", "wilcoxon", "latency", "sign_ok", "lat_err_s"]
    gains = sorted(
        {
            float(k.split("_g")[-1])
            for a in arms
            for s in stats[a].values()
            for k in s
            if k.startswith("resp_g")
        }
    )
    out += ["## Power (planted cells)", ""]
    for g in gains:
        keys = [f"{k}_g{g:g}" for k in kinds]
        out += [f"### gain {g:g}", ""]
        out.append(ARM_HEAD + " " + " | ".join(kinds) + " |")
        out.append(ARM_RULE + " " + " | ".join("---" for _ in kinds) + " |")
        for arm in arms:
            seeds = stats[arm]
            if not any(keys[0] in s for s in seeds.values()):
                continue
            row = arm_cols(arm) + [cell([s.get(k, math.nan) for s in seeds.values()]) for k in keys]
            out.append("| " + " | ".join(row) + " |")
        out.append("")
    out += ["## Paired against `default` (variant − default, same seeds)", ""]
    out.append(ARM_HEAD + " metric | diff [95 % CI] | excludes 0 |")
    out.append(ARM_RULE + " --- | --- | --- |")
    for arm in arms:
        base = stats.get(arm[:6] + ("default",))
        if arm[6] == "default" or base is None:
            continue
        keys = ["fpr_resp", "fpr_wilcoxon", "fpr_latency"] + [
            f"{k}_g{g:g}" for g in gains for k in ("resp", "wilcoxon", "latency")
        ]
        for k in keys:
            d = [
                stats[arm][s][k] - base[s][k]
                for s in stats[arm]
                if s in base and k in stats[arm][s] and k in base[s]
            ]
            m, lo, hi, n = mean_ci(d)
            if n == 0 or math.isnan(m):
                continue
            excl = "yes" if (lo > 0 or hi < 0) else "no"
            out.append(
                "| " + " | ".join(arm_cols(arm)) + f" | {k} | {fmt(m)} [{fmt(lo)}, {fmt(hi)}] | {excl} |"
            )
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

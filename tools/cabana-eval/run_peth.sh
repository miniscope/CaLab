#!/bin/bash
# run_peth.sh OUTDIR: the runs behind results/2026-12-01-peth.md.
# Builds peth_eval and writes one TSV per arm into OUTDIR; then
#   python3 tools/cabana-eval/summarize_peth.py OUTDIR/*.tsv
# Each run uses 4 threads and well under 1 GB.
set -euo pipefail
out=${1:?usage: run_peth.sh OUTDIR}
mkdir -p "$out"
here=$(cd "$(dirname "$0")" && pwd)
crate="$here/../../crates/cabana"
(cd "$crate" && cargo build --release --quiet --example peth_eval)
bin="$crate/target/release/examples/peth_eval"
# 60 untuned cells; excited at 2x, 4x and 10x the rate; inhibited to 0.5x and
# 0.1x; every response 0.3 s after the event for 1 s.
common=(--seeds 20-39 --shuffles 500 --threads 4 --latency-s 0.3 --response-s 1.0
  --groups 0:60,1:20,3:20,9:20,-0.5:20,-0.9:20)

# Event count (session length) and regime; spike counts.
for regime in markov poisson; do
  for d in 300 600 1200; do
    variants=default,unequal,null_seed
    [ "$d" = 600 ] && variants=default,unequal,null_seed,bin0.25,hold0.5
    "$bin" "${common[@]}" --regime "$regime" --activity events --duration-s "$d" \
      --events random:20:10 --variants "$variants" --out "$out/${regime}_events_${d}.tsv"
  done
  # Calcium, at the default and a higher base rate (inhibition needs a rate to suppress).
  for rate in 0.5 2; do
    "$bin" "${common[@]}" --regime "$regime" --activity calcium --duration-s 600 \
      --base-rate-hz "$rate" --events random:20:10 --variants default,unequal,bin0.25 \
      --out "$out/${regime}_calcium_600_rate${rate}.tsv"
  done
  # Dense events (mean 8 s, at least 2 s apart): overlapping 10 s windows.
  "$bin" "${common[@]}" --regime "$regime" --activity events --duration-s 600 \
    --events random:8:2 --variants default,keep,unequal --out "$out/${regime}_events_600_dense.tsv"
done

# TTL-like trains: every 20 s exactly, or with 2 s of jitter.
for ev in periodic:20:0 periodic:20:2; do
  "$bin" "${common[@]}" --regime markov --activity events --duration-s 600 \
    --events "$ev" --variants default --out "$out/markov_events_600_${ev//:/_}.tsv"
done

# A slow drift of every cell's rate (log amplitude 1) that also drives the
# event rate (log amplitude 2), swept from shorter than the 10 s window to
# longer than the session.
for regime in markov poisson; do
  for period in 5 10 30 120 600; do
    "$bin" "${common[@]}" --regime "$regime" --activity calcium --duration-s 600 \
      --events random:20:5 --drift "$period:1:2" --variants default,unequal \
      --out "$out/${regime}_calcium_600_drift${period}.tsv"
  done
done
# Controls of the drift arm: the cells' drift alone, and the events' alone.
for regime in markov poisson; do
  for d in 120:1:0 120:0:2; do
    "$bin" "${common[@]}" --regime "$regime" --activity calcium --duration-s 600 \
      --events random:20:5 --drift "$d" --variants default \
      --out "$out/${regime}_calcium_600_control${d//:/_}.tsv"
  done
done

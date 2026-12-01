#!/bin/bash
# run_auroc.sh OUTDIR: the runs behind results/2026-12-01-auroc.md.
# Builds auroc_eval and writes one TSV per arm into OUTDIR; then
#   python3 tools/cabana-eval/summarize_auroc.py OUTDIR/*.tsv
# Each run uses 4 threads and well under 1 GB.
set -euo pipefail
out=${1:?usage: run_auroc.sh OUTDIR}
mkdir -p "$out"
here=$(cd "$(dirname "$0")" && pwd)
crate="$here/../../crates/cabana"
(cd "$crate" && cargo build --release --quiet --example auroc_eval)
bin="$crate/target/release/examples/auroc_eval"
common=(--seeds 0-19 --shuffles 1000 --threads 4 --duration-s 1200)

# No confound: untuned, excited and suppressed cells.
sel=(--speeds 5,5 --groups 0:0:60,0.5:0:20,1:0:20,2:0:20,-0.5:0:20)
for regime in markov poisson; do
  "$bin" "${common[@]}" "${sel[@]}" --regime "$regime" --activity events \
    --variants plain,seed1,s2,b1,bm1,m0.1 --out "$out/sel_${regime}_events.tsv"
  "$bin" "${common[@]}" "${sel[@]}" --regime "$regime" --activity calcium \
    --variants plain,b2_s2 --out "$out/sel_${regime}_calcium.tsv"
done
"$bin" --seeds 0-19 --shuffles 1000 --threads 4 --duration-s 600 "${sel[@]}" --regime markov \
  --activity events --variants plain --out "$out/sel_markov_events_600.tsv"
# State 1 vs state 2 of three.
"$bin" "${common[@]}" --speeds 5,5,5 --pair --groups 0:0:60,1:0:20,2:0:20 --regime markov \
  --activity events --variants plain,s2 --out "$out/pair_markov_events.tsv"

# Speed confound: speed-only cells are the null; state+speed cells give the power.
conf=(--groups 0:0:30,0:10:60,1:10:20,2:10:20)
for speeds in 4,6 3,7; do
  tag=${speeds/,/-}
  "$bin" "${common[@]}" "${conf[@]}" --speeds "$speeds" --regime markov --activity events \
    --variants plain,s1,s2,s4,m0.05,m0.1,m0.15,m0.2 --out "$out/conf${tag}_markov_events.tsv"
  "$bin" "${common[@]}" "${conf[@]}" --speeds "$speeds" --regime poisson --activity events \
    --variants plain,s2 --out "$out/conf${tag}_poisson_events.tsv"
  "$bin" "${common[@]}" "${conf[@]}" --speeds "$speeds" --regime markov --activity calcium \
    --variants plain,s2,b1_s2,b2_s2,b4_s2,m0.1 --out "$out/conf${tag}_markov_calcium.tsv"
done

#!/bin/bash
# run_place.sh OUTDIR: the runs behind results/2026-12-01-place-cells.md.
# Builds cabana_eval and writes one TSV per arm into OUTDIR; then
#   python3 tools/cabana-eval/summarize.py OUTDIR/*.tsv
# Each run uses 4 threads and well under 1 GB.
set -euo pipefail
out=${1:?usage: run_place.sh OUTDIR}
mkdir -p "$out"
here=$(cd "$(dirname "$0")" && pwd)
crate="$here/../../crates/cabana"
(cd "$crate" && cargo build --release --quiet --example cabana_eval)
bin="$crate/target/release/examples/cabana_eval"
common=(--seeds 0-19 --shuffles 500 --threads 4 --groups 0:60,5:20,10:20,20:20)
for regime in markov poisson; do
  for d in 300 600 1200; do
    variants=default,halves,cv
    [ "$d" = 600 ] && variants=default,halves,cv,nosmooth,null_seed,minp
    "$bin" "${common[@]}" --regime "$regime" --activity events --duration-s "$d" \
      --variants "$variants" --out "$out/${regime}_events_${d}.tsv"
  done
  "$bin" "${common[@]}" --regime "$regime" --activity calcium --duration-s 600 \
    --variants default,halves,cv --out "$out/${regime}_calcium_600.tsv"
done
# The smallest shift: 0.1 s (3 frames) and 60 s against the default 20 s.
for regime in markov poisson; do
  "$bin" "${common[@]}" --regime "$regime" --activity calcium --duration-s 600 \
    --variants default,shift0.1,shift60 --out "$out/${regime}_calcium_600_shift.tsv"
done

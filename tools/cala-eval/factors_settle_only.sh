#!/bin/bash
# Headed-Chrome runs of results/2026-12-05-factors-for-settle-only.md: where the time that factors save goes.
#
#   factors_settle_only.sh TREE OUT PORT DATASET ARM TAG
#
# TREE: a CaLab worktree with node_modules and a release WASM build (`npm run build:wasm`).
# DATASET: `samara` (the Joint of 4 from the verdict's APFS clones, one Joint step) or `workshop` (one
# recording, read in place). ARM: `file` (`?factors=0`: settle and Extract read the file) or `factors` (no
# factor flag: the default GPU factor run, settle and Extract on factors). Every run: defaults at Max,
# look-back on, the history review at its default (off).
#
# Run the queue under `caffeinate -dims`. One run at a time: waits until no qc_eval at normal priority, Playwright test or Chrome
# for Testing runs (a niced qc_eval is logged per 5 s tick to <tag>-niced-qc_eval.txt, not waited for), then holds a heavy
# slot and UI.lock (the lab's shared lock scripts), and another agent's `memory-measure.mjs` counts as busy. A 5 s ticker logs wall-clock gaps (laptop sleep) and other
# heavy jobs seen during the run to <tag>-disturb.txt; a run with lines there is excluded.
set -u
TREE=$1 OUT=$2 PORT=$3 DATASET=$4 ARM=$5 TAG=$6
LOCKS=$HOME/Projects/cala-data/runs/cleanup-2026-11-27
case $DATASET in
  samara) DATA=$HOME/Projects/cala-data/runs/joint-factors-measure/data/joint4 MODE=(--project --mode joint) ;;
  workshop) DATA=$HOME/Projects/workshop-processing-and-analysis/data/sessions/prerecorded/raw MODE=(--single --extract) ;;
  *) echo "dataset samara or workshop"; exit 2 ;;
esac
case $ARM in file) Q='&factors=0' ;; factors) Q='' ;; *) echo "arm file or factors"; exit 2 ;; esac
mkdir -p "$OUT"
[ -f "$OUT/$TAG.log" ] && { echo "$TAG exists"; exit 0; }

(cd "$TREE/apps/cala" && exec node "$TREE/node_modules/.bin/vite" --port "$PORT" --strictPort) > "$OUT/vite-$TAG.log" 2>&1 &
VITE=$!
trap 'kill $VITE 2>/dev/null' EXIT
for _ in $(seq 1 60); do curl -s -o /dev/null "http://localhost:$PORT/" && break; sleep 1; done
curl -s -o /dev/null "http://localhost:$PORT/?debug"

export TREE OUT PORT DATA Q TAG ARM
export MODE_ARGS="${MODE[*]}"
"$LOCKS/heavy.sh" "$LOCKS/../compress-contention/locked.sh" bash -c '
  busy() {
    ps -axo ni=,comm= | awk '"'"'$1 <= 0 && $2 ~ /qc_eval/ {f = 1} END {exit !f}'"'"' && return 0
    ps -axo command= | grep -vE "^(/bin/)?(zsh|bash|sh) " | grep -qE "[p]laywright test|[C]hrome for Testing" && return 0
    ps -axo command= | grep -E "^[^ ]*node[^ ]* [^ ]*memory-measure" | grep -vq -- "--tag $TAG " && return 0
    return 1
  }
  while busy; do echo "$(date "+%F %T") waiting: other heavy job" >> "$OUT/runs.log"; sleep 30; done
  echo "$(date "+%F %T") start $TAG ($ARM) wasm $(md5 -q "$TREE/crates/cala/pkg/calab_cala_bg.wasm") commit $(git -C "$TREE" rev-parse --short HEAD) load $(sysctl -n vm.loadavg)" >> "$OUT/runs.log"
  ( last=$(date +%s)
    while sleep 5; do
      now=$(date +%s)
      [ $((now - last)) -gt 30 ] && echo "$(date "+%F %T") wall-clock gap $((now - last)) s (sleep?)" >> "$OUT/$TAG-disturb.txt"
      busy && echo "$(date "+%F %T") other heavy job running" >> "$OUT/$TAG-disturb.txt"
      ps -axo ni=,comm= | awk '"'"'$1 > 0 && $2 ~ /qc_eval/ {n++} END {exit !n}'"'"' && echo "$(date "+%T")" >> "$OUT/$TAG-niced-qc_eval.txt"
      echo "$(date "+%T") $(sysctl -n vm.loadavg)" >> "$OUT/$TAG-load.txt"
      du -sk "$OUT/udd-$TAG" 2>/dev/null | cut -f1 >> "$OUT/$TAG-udd-kb.txt"
      last=$now
    done ) & TICK=$!
  node "$TREE/apps/cala/scripts/memory-measure.mjs" --url "http://localhost:$PORT/" --data "$DATA" --out "$OUT" \
    --tag "$TAG" --cdp 9377 $MODE_ARGS --lookback --headed --every 2 --query "$Q" > "$OUT/$TAG.stdout" 2>&1
  RC=$?; kill $TICK
  echo "$(date "+%F %T") end $TAG exit $RC load $(sysctl -n vm.loadavg) peak udd $(sort -n "$OUT/$TAG-udd-kb.txt" 2>/dev/null | tail -1) KB" >> "$OUT/runs.log"
'

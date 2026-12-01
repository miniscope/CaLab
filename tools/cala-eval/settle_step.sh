#!/bin/bash
# The Final settle in window-sized steps: settle batch x observe mode, one Discover per recording and seed
# (plan and rule: results/2026-11-30-settle-step.md).
#
#   settle_step.sh run QC_EVAL sim|real RECORDING OUT SEED FRAMES ROT [FLAGS...]
#       One Discover, compressed to factors (`--factors-out`, offset grids), then one `--branch-after drain` child
#       per arm, each settling on those factors: OUT/<arm>/. The arm order is rotated by ROT. Discover's library
#       at the settle's start must be the same bytes in every arm (OUT/pairing.txt). The factors are deleted after.
#   settle_step.sh hold QC_EVAL RECORDING RUN FRAMES [FLAGS...]
#       RUN/hold: RUN's final library, fixed, over FRAMES frames of a real recording (`settle_size.proxies`).
#
# FLAGS go to every run (`--motion`, `--fps 30`). RUNNER (optional) is put in front of every qc_eval call, e.g.
# the machine's heavy-slot wrapper. ARMS (optional) overrides the arm list (names as below).
set -eu

# The shipped app arm (results/2026-11-29-factors-default.md) without its settle batch.
BASE="--budget 249600000 --visit-rate fixed --batch 8 --passes 1 --joint-update all --joint-sign all --lookback 2
  --merge-guard-sep 0.6 --csettle 0.667 --csettle-mode frames --lookback-drain 0 --settle-steps 0.0625
  --no-heldout --settle-libs --dump"

# Branch flags of arm bB-MODE. `frozen` and `stats` make no tile due by new reservoir slots, and `stats` does not
# advance the frame counter that publishes, so they mark every tile due (and `stats` publishes) once per batch,
# at most every 64 (100) frames.
arm_flags() {
  # `window`: the `b600-stats` arm on the window engine (results/2026-11-30-settle-window.md); `window-crop`: the
  # same with the settle crop (section 8 of that note). `window-sweeps2`: `window-crop` with the app's visit rule
  # (the params' sweeps per window, 2 at `settle.on_factors.window_refines` 1); `window-sweeps2-lag`: the same with
  # the app's pipelined library, one window older (results/2026-11-30-settle-window-app.md, part 5).
  if [ "$1" = window-crop ]; then
    echo "$(arm_flags window) --settle-crop"
    return
  fi
  if [ "$1" = window-sweeps2 ]; then
    echo "$(arm_flags window-crop) --settle-sweeps"
    return
  fi
  if [ "$1" = window-sweeps2-lag ]; then
    echo "$(arm_flags window-sweeps2) --settle-lag"
    return
  fi
  [ "$1" = window ] && set -- b600-window
  local b=${1%%-*} mode=${1#*-}
  b=${b#b}
  local due=$((b > 64 ? b : 64)) pub=$((b > 100 ? b : 100))
  case $mode in
  full) echo "--settle-observe full --settle-batch $b" ;;
  frozen) echo "--settle-observe frozen --settle-batch $b --settle-due $due" ;;
  stats) echo "--settle-observe stats --settle-batch $b --settle-due $due --settle-publish $pub" ;;
  window) echo "--settle-observe stats --settle-batch 600 --settle-due 600 --settle-publish 600 --settle-engine window" ;;
  *) echo "unknown arm $1" >&2; exit 2 ;;
  esac
}

ALL="b16-full b600-full b600-frozen b600-stats"

case ${1:-} in
run)
  BIN=$2 KIND=$3 REC=$4 OUT=$5 SEED=$6 FRAMES=$7 ROT=$8
  shift 8
  read -r -a arms <<< "${ARMS:-$ALL}"
  n=${#arms[@]}
  branches=()
  for ((k = 0; k < n; k++)); do
    a=${arms[$(((k + ROT) % n))]}
    branches+=(--branch "$a:$(arm_flags "$a")")
  done
  mkdir -p "$OUT"
  # shellcheck disable=SC2086
  ${RUNNER:-} "$BIN" "$KIND" "$REC" "$OUT" $BASE --frames "$FRAMES" --settle-frames "$FRAMES" --slow-seed "$SEED" \
    "$@" --factors-out "$OUT/factors" --factors-tiling offset --settle-source factors --branch-after drain \
    "${branches[@]}" > "$OUT/run.log" 2>&1
  rm -rf "$OUT/factors"
  # Each child's lines, from its `branch NAME:` line to the next one: OUT/<arm>/settle.txt.
  awk -v out="$OUT" '/^branch [^ ]+:/ { name = $2; sub(/:$/, "", name); f = out "/" name "/settle.txt" }
    f { print > f }' "$OUT/run.log"
  ref=${arms[0]}
  : > "$OUT/pairing.txt"
  for a in "${arms[@]}"; do
    if cmp -s "$OUT/$ref/footprints_settle0.bin" "$OUT/$a/footprints_settle0.bin"; then
      echo "$a same" >> "$OUT/pairing.txt"
    else
      echo "$a DIFFERENT" >> "$OUT/pairing.txt"
    fi
  done
  ;;
hold)
  BIN=$2 REC=$3 RUN=$4 FRAMES=$5
  shift 5
  mkdir -p "$RUN/hold"
  ${RUNNER:-} "$BIN" real "$REC" "$RUN/hold" --batch 8 --frames "$FRAMES" --library "$RUN/footprints.bin" --dump \
    --no-signed "$@" > "$RUN/hold/run.log" 2>&1
  ;;
*)
  sed -n 2,13p "$0"
  exit 2
  ;;
esac

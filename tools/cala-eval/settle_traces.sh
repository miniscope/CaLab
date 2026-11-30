#!/bin/bash
# The Final settle's traces on factors, rebuilt frames against projection, as paired qc_eval runs
# (plan and rule: results/2026-11-29-settle-traces-project.md).
#
#   settle_traces.sh pair QC_EVAL sim|real RECORDING OUT SEED FRAMES [FLAGS...]
#       OUT/F-sSEED: `--settle-traces project`; OUT/R-sSEED: `--settle-traces rebuild`. Both settle on Discover's
#       factors and extract on them and on the file (`factors_default_score.py sims` reads both as its F and R).
#       The two runs go in parallel; each deletes its factors when done.
#       OUT/pair-sSEED.txt: whether Discover's library at the settle's start is the same bytes in both.
#
# RUNNER (optional) is put in front of every qc_eval call, e.g. the machine's heavy-slot wrapper (each pair runs two
# qc_eval at once).
set -eu

# The shipped app arm (results/2026-11-29-factors-default.md), settle and Extract on factors.
ARM="--budget 249600000 --visit-rate fixed --batch 8 --passes 1 --joint-update all --joint-sign all --lookback 2
  --merge-guard-sep 0.6 --csettle 0.667 --csettle-mode frames --lookback-drain 0 --settle-batch 16
  --settle-steps 0.0625 --no-heldout --settle-libs --dump --factors-tiling offset --settle-source factors"

case ${1:-} in
pair)
  BIN=$2 KIND=$3 REC=$4 OUT=$5 SEED=$6 FRAMES=$7
  shift 7
  EXTRA=("$@")
  run() { # DIR TRACES
    mkdir -p "$1"
    # shellcheck disable=SC2086
    ${RUNNER:-} "$BIN" "$KIND" "$REC" "$1" $ARM --frames "$FRAMES" --settle-frames "$FRAMES" --slow-seed "$SEED" \
      --factors-out "$1/factors" --extract-factors "$1/factors" --settle-traces "$2" ${EXTRA[@]+"${EXTRA[@]}"} > "$1/run.log" 2>&1
    rm -rf "$1/factors"
  }
  F=$OUT/F-s$SEED R=$OUT/R-s$SEED
  run "$F" project "$@" &
  run "$R" rebuild "$@"
  wait
  if cmp -s "$F/footprints_settle0.bin" "$R/footprints_settle0.bin"; then
    echo "same Discover" > "$OUT/pair-s$SEED.txt"
  else
    echo "DIFFERENT Discover" > "$OUT/pair-s$SEED.txt"
  fi
  ;;
*)
  sed -n 2,11p "$0"
  exit 2
  ;;
esac

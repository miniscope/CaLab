#!/bin/bash
# Final settle and Extract on factors against the file, as paired qc_eval runs
# (plan and rule: results/2026-11-29-factors-default.md).
#
#   factors_default.sh pair QC_EVAL sim|real RECORDING OUT SEED FRAMES [FLAGS...]
#       OUT/F-sSEED: settle and Extract on Discover's factors (the app's default for a recording).
#       OUT/R-sSEED: settle and Extract on the file (`?factors=0`), plus an Extract of its library on F's factors.
#       OUT/pair-sSEED.txt: whether Discover's library at the settle's start is the same bytes in both.
#       F's factors are deleted once R has read them. FLAGS go to both runs (`--motion`, `--fps 30`).
#   factors_default.sh hold QC_EVAL RECORDING RUN FRAMES [FLAGS...]
#       RUN/hold: RUN's final library, fixed, over FRAMES frames of a real recording (`settle_size.proxies`).
#
# RUNNER (optional) is put in front of every qc_eval call, e.g. the machine's heavy-slot wrapper.
set -eu

# The shipped app arm (results/2026-11-29-factors-default.md), with the library at the settle's start
# and Extract on the file written.
ARM="--budget 249600000 --visit-rate fixed --batch 8 --passes 1 --joint-update all --joint-sign all --lookback 2
  --merge-guard-sep 0.6 --csettle 0.667 --csettle-mode frames --lookback-drain 0 --settle-batch 16
  --settle-steps 0.0625 --no-heldout --settle-libs --dump"

case ${1:-} in
pair)
  BIN=$2 KIND=$3 REC=$4 OUT=$5 SEED=$6 FRAMES=$7
  shift 7
  F=$OUT/F-s$SEED R=$OUT/R-s$SEED
  mkdir -p "$F" "$R"
  # shellcheck disable=SC2086
  ${RUNNER:-} "$BIN" "$KIND" "$REC" "$F" $ARM --frames "$FRAMES" --settle-frames "$FRAMES" --slow-seed "$SEED" "$@" \
    --factors-out "$F/factors" --factors-tiling offset --settle-source factors --extract-factors "$F/factors" \
    > "$F/run.log" 2>&1
  # shellcheck disable=SC2086
  ${RUNNER:-} "$BIN" "$KIND" "$REC" "$R" $ARM --frames "$FRAMES" --settle-frames "$FRAMES" --slow-seed "$SEED" "$@" \
    --extract-factors "$F/factors" > "$R/run.log" 2>&1
  rm -rf "$F/factors"
  if cmp -s "$F/footprints_settle0.bin" "$R/footprints_settle0.bin"; then
    echo "same Discover" > "$OUT/pair-s$SEED.txt"
  else
    echo "DIFFERENT Discover" > "$OUT/pair-s$SEED.txt"
  fi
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

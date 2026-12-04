#!/bin/bash
# Joint runs on factors against the file, as paired qc_eval runs
# (plan and rule: results/2026-12-03-joint-factors-plan.md; results: results/2026-12-04-joint-factors-verdict.md).
#
#   joint_factors.sh pair QC_EVAL sim|real RECORDING OUT SEED FRAMES SESSIONS [FLAGS...]
#       OUT/F-sSEED: Final settle on Discover's factors with the window engine and its crop, Extract on factors.
#       OUT/R-sSEED: Final settle on the file with the frame engine (`b16-full`), Extract on the file, plus an
#       Extract of its library on F's factors. SESSIONS is the `--sessions` list (first frames of sessions 2..).
#       OUT/pair-sSEED.txt: whether Discover's library at the settle's start is the same bytes in both.
#       F's factors are deleted once R has read them, unless KEEP_FACTORS=1. FLAGS go to both runs.
#   joint_factors.sh hold QC_EVAL RECORDING RUN FRAMES SESSIONS [FLAGS...]
#       RUN/hold: RUN's final library, fixed, over FRAMES frames of a real recording, with the boundary fixes
#       (`settle_size.proxies`).
#
# RUNNER (optional) is put in front of every qc_eval call, e.g. the machine's heavy-slot wrapper.
set -eu

# The shipped app arm of results/2026-11-29-factors-default.md without its settle batch (the arms set it),
# with the app's rigid motion and boundary fixes, the library at the settle's start and Extract on the file.
ARM="--budget 249600000 --visit-rate fixed --batch 8 --passes 1 --joint-update all --joint-sign all --lookback 2
  --merge-guard-sep 0.6 --csettle 0.667 --csettle-mode frames --lookback-drain 0
  --settle-steps 0.0625 --no-heldout --settle-libs --dump --motion --session-fix all"
SETTLE_R="--settle-observe full --settle-batch 16"
SETTLE_F="--settle-source factors --settle-observe stats --settle-batch 600 --settle-due 600 --settle-publish 600
  --settle-engine window --settle-crop"

case ${1:-} in
pair)
  BIN=$2 KIND=$3 REC=$4 OUT=$5 SEED=$6 FRAMES=$7 SESSIONS=$8
  shift 8
  F=$OUT/F-s$SEED R=$OUT/R-s$SEED
  mkdir -p "$F" "$R"
  if [ ! -f "$F/footprints.bin" ]; then
    # shellcheck disable=SC2086
    ${RUNNER:-} "$BIN" "$KIND" "$REC" "$F" $ARM --frames "$FRAMES" --settle-frames "$FRAMES" --slow-seed "$SEED" \
      --sessions "$SESSIONS" "$@" --factors-out "$F/factors" --factors-tiling offset $SETTLE_F \
      --extract-factors "$F/factors" > "$F/run.log" 2>&1
  fi
  if [ ! -f "$R/footprints.bin" ]; then
    # shellcheck disable=SC2086
    ${RUNNER:-} "$BIN" "$KIND" "$REC" "$R" $ARM --frames "$FRAMES" --settle-frames "$FRAMES" --slow-seed "$SEED" \
      --sessions "$SESSIONS" "$@" $SETTLE_R --extract-factors "$F/factors" > "$R/run.log" 2>&1
  fi
  ls "$F/factors" > "$F/factor-windows.txt"
  [ "${KEEP_FACTORS:-0}" = 1 ] || rm -rf "$F/factors"
  if cmp -s "$F/footprints_settle0.bin" "$R/footprints_settle0.bin"; then
    echo "same Discover" > "$OUT/pair-s$SEED.txt"
  else
    echo "DIFFERENT Discover" > "$OUT/pair-s$SEED.txt"
  fi
  ;;
hold)
  BIN=$2 REC=$3 RUN=$4 FRAMES=$5 SESSIONS=$6
  shift 6
  mkdir -p "$RUN/hold"
  ${RUNNER:-} "$BIN" real "$REC" "$RUN/hold" --batch 8 --frames "$FRAMES" --library "$RUN/footprints.bin" --dump \
    --no-signed --motion --sessions "$SESSIONS" --session-fix all "$@" > "$RUN/hold/run.log" 2>&1
  ;;
*)
  sed -n 2,16p "$0"
  exit 2
  ;;
esac

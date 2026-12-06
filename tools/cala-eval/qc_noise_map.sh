#!/bin/bash
# QC noise σ from the noise map against σ from the trace (results/2026-12-04-qc-noise-from-map.md):
# one qc_eval run per arm, Extract on the file (--dump) and Extract on Discover's factors
# (--factors-out + --extract-factors) of the same final library, with the shipped app arm and the Final settle
# on the file.
#
#   qc_noise_map.sh QC_EVAL OUT ARM...
#       ARM: motion_sN | static_sN (a minisim recording in $CALA_SIMS_GT110) | workshop (the workshop CA1
#       recording, $WORKSHOP_RAW, first 18,000 frames at 20 fps). Writes OUT/<arm>/ (`done` when finished);
#       the factors are deleted after the run.
#
# Then per run: qc_noise_map.py (per-cell statistics, both routes), qc_noise_candidates.py (the σ and numerator
# candidates against the references), qc_noise_agg.py and qc_noise_plots.py.
# RUNNER (optional) is put in front of every qc_eval call, e.g. the machine's heavy-slot wrapper.
set -u
BIN=$1 OUT=$2
shift 2
ARM="--budget 249600000 --visit-rate fixed --batch 8 --passes 1 --joint-update all --joint-sign all --lookback 2
  --merge-guard-sep 0.6 --csettle 0.667 --csettle-mode frames --lookback-drain 0 --settle-batch 16
  --settle-steps 0.0625 --no-heldout --dump --slow-seed 1 --factors-tiling offset"
run() { # name kind rec frames flags...
  local name=$1 kind=$2 rec=$3 frames=$4
  shift 4
  local out=$OUT/$name
  [ -f "$out/done" ] && return
  mkdir -p "$out"
  echo "$(date '+%F %T') start $name"
  # shellcheck disable=SC2086
  ${RUNNER:-} "$BIN" "$kind" "$rec" "$out" $ARM --frames "$frames" --settle-frames "$frames" "$@" \
    --factors-out "$out/factors" --extract-factors "$out/factors" > "$out/run.log" 2>&1 && touch "$out/done"
  rm -rf "$out/factors"
  echo "$(date '+%F %T') end $name $(ls "$out/done" 2>/dev/null)"
}
for a in "$@"; do
  case $a in
  motion_s*) run "$a" sim "$CALA_SIMS_GT110/$a" 9600 --motion ;;
  static_s*) run "$a" sim "$CALA_SIMS_GT110/$a" 9600 ;;
  workshop) run workshop real "$WORKSHOP_RAW" 18000 --motion --fps 20 ;;
  *) echo "unknown arm $a" >&2 ;;
  esac
done

#!/bin/bash
# Footprint retention and the projected Gram on Extract on factors
# (results/2026-12-05-factor-footprint-retention.md).
#
#   factor_retention.sh run NAME...      NAME: static_sN, motion_sN, ctl_sN
#       Each NAME's final library fixed (`--library`, no slow loop), Extract on the file and on factors written
#       by the same run (offset tiling, 600-frame windows, today's rank cut), in $RUNS/NAME. BIN must be the
#       probe qc_eval (the patch in the note): with PROBE_PG set it also writes the projected-Gram arms
#       `dump_signed_factors_pg{0,1,2}.f32` (guard λ 0.001, 0.1, 1), `retention.tsv`, `pairs.tsv` and
#       `pg_check.txt`. The factors are deleted afterwards unless KEEP_FACTORS=1.
#   factor_retention.sh score OUT_DIR
#       `factor_retention.py events`, `cells` and `pairs` over every finished run, then `report` and its figure.
#
# Environment: sims.env (CALA_SIMS_GT110, CALA_DATA, MINISIM_PY); PLOT_PY (a Python with matplotlib for the
# report, default MINISIM_PY); RUNS (default
# ~/Projects/cala-data/runs/factor-footprint-retention/runs); QC_ROOT, JOINT_ROOT (the runs whose libraries are
# reused); RUNNER (optional heavy-slot wrapper in front of qc_eval).
set -eu
source ~/Projects/cala-data/sims.env
T=$(cd "$(dirname "$0")" && pwd)
RUNS=${RUNS:-$CALA_DATA/runs/factor-footprint-retention/runs}
QC_ROOT=${QC_ROOT:-$CALA_DATA/runs/qc-noise-from-map/runs/base}
JOINT_ROOT=${JOINT_ROOT:-$CALA_DATA/runs/joint-factors-measure/sims}
SEEDS=${SEEDS:-5 6 7 8 9}

src_of() { # NAME -> "SOURCE_RUN RECORDING QC_EVAL_FLAGS"
  case $1 in
  static_s*) echo "$QC_ROOT/$1 $CALA_SIMS_GT110/$1" ;;
  motion_s*) echo "$QC_ROOT/$1 $CALA_SIMS_GT110/$1 --motion" ;;
  ctl_s*) echo "$JOINT_ROOT/$1/R-s1 $CALA_DATA/sims-joint/$1 --motion --sessions 5000 --session-fix all" ;;
  esac
}

label_of() { case $1 in ctl_s*) echo "$1" ;; *) echo "gt110_$1" ;; esac; }

case ${1:-} in
run)
  shift
  for n in "$@"; do
    read -r run rec flags <<< "$(src_of "$n")"
    out=$RUNS/$n
    [ -f "$out/done" ] && continue
    mkdir -p "$out"
    # shellcheck disable=SC2086
    PROBE_PG=1 ${RUNNER:-} "$BIN" sim "$rec" "$out" --batch 8 --frames 9600 --library "$run/footprints.bin" \
      --dump --no-heldout --factors-tiling offset $flags --factors-out "$out/factors" \
      --extract-factors "$out/factors" > "$out/run.log" 2>&1
    [ "${KEEP_FACTORS:-0}" = 1 ] || rm -rf "$out/factors"
    rm -f "$out"/dump_pre.f32 "$out"/dump_post.f32 "$out"/dump_ring.f32
    touch "$out/done"
  done
  ;;
score)
  OUT=$2
  mkdir -p "$OUT"
  args=()
  for s in $SEEDS; do
    for n in static_s$s motion_s$s ctl_s$s; do
      [ -f "$RUNS/$n/done" ] || continue
      read -r _ rec _ <<< "$(src_of "$n")"
      args+=("$(label_of "$n")=$RUNS/$n=$rec")
    done
  done
  "$MINISIM_PY" "$T/factor_retention.py" events "$OUT/events.tsv" "${args[@]}"
  "$MINISIM_PY" "$T/factor_retention.py" cells "$OUT/cells.tsv" "${args[@]}"
  "$MINISIM_PY" "$T/factor_retention.py" pairs "$OUT/pairs.md" "${args[@]}"
  "${PLOT_PY:-$MINISIM_PY}" "$T/factor_retention.py" report "$OUT" --pairs "$OUT/pairs.md" --plot "$OUT/event_ratio.png" > "$OUT/report.md"
  ;;
*)
  sed -n 2,20p "$0"
  exit 2
  ;;
esac

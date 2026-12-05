#!/bin/bash
# Extract on factors against Extract on the file, scored against ground truth
# (results/2026-12-04-factor-trace-error.md).
#
#   factor_trace_error.sh score OUT.tsv [ROOT] [cells flags...]
#       Scores the reused runs: gt110 static and motion seeds 5-9 from ROOT/static_s*, ROOT/motion_s*
#       (default: the QC-noise study's runs, `qc_noise_map.sh`) and the ctl `R` runs of `joint_factors.sh`.
#   factor_trace_error.sh rerun TAG RHO_MIN NAME...   (PROBE_Z in the environment: the cut's z, default 4)
#       Each NAME's final library fixed (`--library`), Extract on the file and on factors written by this run
#       (offset tiling), in $RUNS/TAG/NAME; the factor tiles' ranks go to ranks.tsv and tiles.tsv
#       (`factor_tile_ranks.py`), then the factors are deleted. NAME: static_sN, motion_sN, ctl_sN.
#       BIN must be a qc_eval whose `--factors-out` reads the rank cut max(z/√T, rho_min) from PROBE_Z and
#       PROBE_RHO_MIN (the probe patch in the note); z 4 and RHO_MIN 0.2 are today's cut.
#   factor_trace_error.sh rescore TAG OUT.tsv
#       Scores the runs of `rerun TAG`, with their ranks.
#
# Environment: sims.env (CALA_SIMS_GT110, CALA_DATA, MINISIM_PY); RUNS (default
# ~/Projects/cala-data/runs/factor-trace-error/runs); QC_ROOT, JOINT_ROOT (the reused runs); RUNNER (optional
# heavy-slot wrapper in front of qc_eval).
set -eu
source ~/Projects/cala-data/sims.env
T=$(cd "$(dirname "$0")" && pwd)
RUNS=${RUNS:-$CALA_DATA/runs/factor-trace-error/runs}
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
score)
  OUT=$2
  QC_ROOT=${3:-$QC_ROOT}
  shift $(($# < 3 ? 2 : 3))
  args=()
  for s in $SEEDS; do
    for n in static_s$s motion_s$s ctl_s$s; do
      read -r run rec _ <<< "$(src_of "$n")"
      args+=("$(label_of "$n")=$run=$rec")
    done
  done
  "$MINISIM_PY" "$T/factor_trace_error.py" cells "$OUT" "${args[@]}" "$@"
  ;;
rerun)
  TAG=$2 RHO=$3
  shift 3
  for n in "$@"; do
    read -r run rec flags <<< "$(src_of "$n")"
    out=$RUNS/$TAG/$n
    [ -f "$out/done" ] && continue
    mkdir -p "$out"
    # shellcheck disable=SC2086
    PROBE_Z=${PROBE_Z:-4} PROBE_RHO_MIN=$RHO ${RUNNER:-} "$BIN" sim "$rec" "$out" --batch 8 --frames 9600 --library "$run/footprints.bin" \
      --dump --no-heldout --factors-tiling offset $flags --factors-out "$out/factors" \
      --extract-factors "$out/factors" > "$out/run.log" 2>&1
    "$MINISIM_PY" "$T/factor_tile_ranks.py" "$out/ranks.tsv" "$TAG/$n=$out/factors=$run/footprints.bin" \
      --tiles "$out/tiles.tsv"
    rm -rf "$out/factors" "$out"/dump_pre.f32 "$out"/dump_post.f32 "$out"/dump_ring.f32
    touch "$out/done"
  done
  ;;
rescore)
  TAG=$2 OUT=$3
  args=()
  ranks=$RUNS/$TAG/ranks_all.tsv
  first=1
  for s in $SEEDS; do
    for n in static_s$s motion_s$s ctl_s$s; do
      [ -f "$RUNS/$TAG/$n/done" ] && [ -f "$RUNS/$TAG/$n/ranks.tsv" ] || continue
      read -r _ rec _ <<< "$(src_of "$n")"
      args+=("$(label_of "$n")=$RUNS/$TAG/$n=$rec")
      # ranks.tsv labels are TAG/NAME; the cells labels are label_of NAME.
      if [ $first = 1 ]; then head -1 "$RUNS/$TAG/$n/ranks.tsv" > "$ranks"; first=0; fi
      awk -F'\t' -v OFS='\t' -v l="$(label_of "$n")" 'NR > 1 { $1 = l; print }' "$RUNS/$TAG/$n/ranks.tsv" >> "$ranks"
    done
  done
  "$MINISIM_PY" "$T/factor_trace_error.py" cells "$OUT" "${args[@]}" --ranks "$ranks"
  ;;
*)
  sed -n 2,22p "$0"
  exit 2
  ;;
esac

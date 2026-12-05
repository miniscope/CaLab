#!/bin/bash
# Spatial binning before cala: K x K binned sims against the full-resolution run, one qc_eval at a time
# (results/2026-12-05-spatial-binning-explore.md).
#
#   spatial_binning.sh prep
#       Binned video and ground truth for every recording and K (bin_sim.py) in $OUT/sims/<name>_b<K>. The runs
#       read the binned AVIs as ordinary recordings, so binning costs nothing per read (`qc_eval --bin K` would
#       decode the full-resolution frame and bin it on every read, look-back and settle re-reads included).
#   spatial_binning.sh run ARM...
#       ARM = <name>:<variant>, e.g. static_s5:b2. Variants:
#         b1     full resolution
#         b2     2 x 2, cell size from the optics (--scope miniscope-v4 derives binning 2 from the 300 px frame),
#                slow-loop tile and margin halved (32 / 12 px: the same tissue per tile, the same tile count)
#         b2t64  2 x 2 with the default 64 / 24 px tiles (4x the tissue per tile, a quarter of the tiles)
#         b3     3 x 3; the optics give a 3.3 px footprint, below the engine's 4 px floor, so the diameter is
#                pinned at 4 px and the PSF at 0.6 px (both the engine's floors); tile and margin 21 / 8 px
#       Writes $OUT/runs/<name>_<variant>/ (`done` when finished, `time.txt` from /usr/bin/time -l).
#   Then: binning_score.py.
#
# Environment: sims.env (CALA_SIMS_GT110, CALA_SIMS_V3, MINISIM_PY); BIN (a qc_eval with --bin on sims);
# OUT (default ~/Projects/cala-data/runs/spatial-binning).
set -eu
source ~/Projects/cala-data/sims.env
T=$(cd "$(dirname "$0")" && pwd)
OUT=${OUT:-$CALA_DATA/runs/spatial-binning}
BIN=${BIN:-$OUT/bin/qc_eval-binning}
NAMES="static_s5 static_s6 motion_s5 v3_static_s5"
# The shipped app arm of qc_noise_map.sh with Extract on the file (no factors).
ARM="--budget 249600000 --visit-rate fixed --batch 8 --passes 1 --joint-update all --joint-sign all --lookback 2
  --merge-guard-sep 0.6 --csettle 0.667 --csettle-mode frames --lookback-drain 0 --settle-batch 16
  --settle-steps 0.0625 --no-heldout --dump --slow-seed 1 --frames 9600 --settle-frames 9600 --scope miniscope-v4"

src_of() { case $1 in v3_*) echo "$CALA_SIMS_V3/$1" ;; *) echo "$CALA_SIMS_GT110/$1" ;; esac; }

case ${1:-} in
prep)
  for n in $NAMES; do
    for k in 1 2 3; do "$MINISIM_PY" "$T/bin_sim.py" "$(src_of "$n")" "$OUT/sims/${n}_b$k" "$k"; done
  done
  ;;
run)
  shift
  for a in "$@"; do
    n=${a%%:*} v=${a#*:}
    case $v in
    b1) k=1 extra="" ;;
    b2) k=2 extra="--tile-px 32 --margin-px 12" ;;
    b2t64) k=2 extra="" ;;
    b3) k=3 extra="--cell-diameter 4 --psf-sigma 0.6 --tile-px 21 --margin-px 8" ;;
    *) echo "unknown variant $v" >&2; exit 2 ;;
    esac
    case $n in motion_*) extra="$extra --motion" ;; esac
    out=$OUT/runs/${n}_$v
    [ -f "$out/done" ] && continue
    mkdir -p "$out"
    echo "$(date '+%F %T') start ${n}_$v"
    # shellcheck disable=SC2086
    /usr/bin/time -l nice -n 10 "$BIN" sim "$OUT/sims/${n}_b$k" "$out" $ARM $extra \
      > "$out/run.log" 2> "$out/time.txt" && touch "$out/done"
    rm -f "$out"/dump_pre.f32 "$out"/dump_post.f32 "$out"/dump_ring.f32
    echo "$(date '+%F %T') end ${n}_$v $(ls "$out/done" 2>/dev/null)"
  done
  ;;
*)
  sed -n 2,20p "$0"
  exit 2
  ;;
esac

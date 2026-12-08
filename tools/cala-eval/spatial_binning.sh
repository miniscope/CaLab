#!/bin/bash
# Spatial binning before cala: K x K binned recordings against the full-resolution run, one qc_eval at a time
# (results/2026-12-05-spatial-binning-explore.md, results/2026-12-05-spatial-binning-eval.md,
# results/2026-12-05-binning-trace-noise.md).
#
#   spatial_binning.sh prep [NAME...]
#       Binned video and ground truth of each sim NAME for K = 1, 2 (bin_sim.py) in $OUT/sims/<name>_b<K>
#       (K = 3 too with B3=1). With no NAME: the exploration's recordings (static_s5, static_s6, motion_s5,
#       v3_static_s5) for K = 1, 2, 3. The runs read the binned AVIs as ordinary recordings, so binning costs nothing per
#       read (`qc_eval --bin K` would decode the full-resolution frame and bin it on every read, look-back and
#       settle re-reads included). The binned AVIs hold the block means rounded to u8; the app and `qc_eval --bin K`
#       keep them in f32 (bin_sim.py). With D2=1 also $OUT/sims/<name>_d2, the recording 2 x 2 subsampled
#       (`bin_sim.py --skip`).
#   spatial_binning.sh run ARM...
#       ARM = <name>:<variant>, e.g. v3_static_s5:b2. NAME is a sim (where it lives and its microscope preset
#       follow from its prefix, see src_of and scope_of; `*motion*` runs with --motion) or `workshop` (the
#       workshop CA1 recording, $WORKSHOP_RAW, first 18,000 frames at 20 fps, --motion, binned on read with
#       `--bin K`). Variants:
#         b1       full resolution
#         b2       2 x 2, cell size from the optics (the preset derives binning 2 from the half-width frame),
#                  slow-loop tile and margin halved (the same tissue per tile, the same tile count)
#         b2t64    2 x 2 with the default tiles (4x the tissue per tile, a quarter of the tiles)
#         b2ff     b2 with the flat-field estimator's px scales halved (--ff-radius 2 --ff-highpass-sigma 4:
#                  the same shift range and high-pass length in tissue as at 1 x 1)
#         b1ffoff, b2ffoff   b1, b2 with the flat field off
#         b2dog    b2 with the registration band-pass high-cut halved (--motion-dog-small 0.75: the same σ in tissue
#                  as at 1 x 1)
#         b2reg    b2dog with the registration's 3 x 3 median prefilter off
#         b1s2, b2s2         b1, b2 with slow seed 2 (the slow-seed null)
#         o1, o2   the fast loop and Extract alone on the ground-truth footprints (`qc_eval oracle`, none perturbed)
#                  at 1 x 1 and 2 x 2: the trace noise binning leaves when the footprints are exact
#         <o1|o2|b1|b2>nh   that variant with the hot-pixel stage off (`--hot-pixels off`)
#         <o1|o2|b1|b2>psf  that variant with the hot-pixel test bounded by the optics (`--hot-pixels psf`). That
#                  test is qc_eval's only detector from results/2026-12-05-hot-pixel-psf-default.md on, so with a later
#                  binary the variants without `psf` run it too; the plain test of the binning notes runs only with
#                  a binary built at or before commit a41eebff
#         o1nhl, o2nhl, o1nhf, o2nhf   o1nh, o2nh with the line correction (l) or the flicker correction (f) off
#         o2nhr, o2nhg      o2nh with the oracle ring at 6 / 10 px (r) or the flatten σ at 20 px (g)
#         d2, od2  b2, o2 on the 2 x 2 subsampled recording (<name>_d2); also d2nh, d2psf, od2nh, od2psf
#         h1, h2, hd2       400 frames of o1, o2, od2 with 400 injected hot pixels (`--inject-hot`), for the map's
#                  counts in run.log; h1psf, h2psf, hd2psf the same with the bounded test
#         b1i, b2i          b1, b2 with 400 injected hot pixels; b1inh, b2inh with the stage off as well (the defects
#                  stay in the frames); b1ipsf, b2ipsf with the bounded test
#       Every run writes its hot-pixel map (`--hot-dump`, hot_flags.u8).
#         b3       3 x 3 (V4 sims only); the optics give a 3.3 px footprint, below the engine's 4 px floor, so the
#                  diameter is pinned at 4 px and the PSF at 0.6 px (both the engine's floors); tile and margin
#                  21 / 8 px
#       Writes $OUT/runs/<name>_<variant>/ (`done` when finished, `time.txt` from /usr/bin/time -l).
#   spatial_binning.sh score
#       binning_score.py score for every finished sim run not yet scored ($OUT/score). Then
#       `binning_score.py paired` and, for the workshop runs, `binning_score.py workshop`.
#
# Environment: sims.env (CALA_SIMS_GT110, CALA_SIMS_V3, MINISIM_PY); BIN (qc_eval with --bin on sims and
# --ff-radius / --ff-highpass-sigma / --motion-dog-small / --motion-median / --hot-pixels / --inject-hot /
# --oracle-ring); OUT (default ~/Projects/cala-data/runs/spatial-binning); WORKSHOP_RAW.
set -eu
source ~/Projects/cala-data/sims.env
T=$(cd "$(dirname "$0")" && pwd)
OUT=${OUT:-$CALA_DATA/runs/spatial-binning}
BIN=${BIN:-$OUT/bin/qc_eval-eval2}
WORKSHOP_RAW=${WORKSHOP_RAW:-$HOME/Projects/workshop-processing-and-analysis/data/sessions/prerecorded/raw}
# The shipped app arm of qc_noise_map.sh with Extract on the file (no factors).
ARM="--budget 249600000 --visit-rate fixed --batch 8 --passes 1 --joint-update all --joint-sign all --lookback 2
  --merge-guard-sep 0.6 --csettle 0.667 --csettle-mode frames --lookback-drain 0 --settle-batch 16
  --settle-steps 0.0625 --no-heldout --dump"

src_of() {
  case $1 in
  v3_* | size6_* | size16_*) echo "$CALA_SIMS_V3/$1" ;;
  msv3_*) echo "$CALA_DATA/sims-msv3/$1" ;;
  *) echo "$CALA_SIMS_GT110/$1" ;;
  esac
}
# msv3_* sims have Miniscope V3 optics (752 x 480 px, 1.0 µm/px); every other sim is V4-like (600 px, 1.655 µm/px).
scope_of() { case $1 in msv3_*) echo miniscope-v3 ;; *) echo miniscope-v4 ;; esac; }
# Slow-loop margin at 2 x 2: half the full-resolution margin, max(24, ceil(2.4 d)) px (d = 10 px on V4, 16 on V3).
margin2_of() { case $1 in msv3_*) echo 20 ;; *) echo 12 ;; esac; }
# Smallest injected hot-pixel excess, grey levels of the frames read: 3 on the sensor's pixels (levels 3, 6, 12, 24),
# a quarter of it when the frames are the mean of 2 x 2 blocks.
hot_of() { case $1 in 2) echo 0.75 ;; *) echo 3 ;; esac; }
# A params file that sets preprocess.<key> to "<value>" (qc_eval --params).
pfile() {
  mkdir -p "$OUT/params"
  printf '{"preprocess": {"%s": "%s"}}\n' "$1" "$2" > "$OUT/params/$1-$2.json"
  echo "$OUT/params/$1-$2.json"
}

case ${1:-} in
prep)
  shift
  if [ $# -eq 0 ]; then
    set -- static_s5 static_s6 motion_s5 v3_static_s5
    B3=1
  fi
  for n in "$@"; do
    for k in 1 2 ${B3:+3}; do "$MINISIM_PY" "$T/bin_sim.py" "$(src_of "$n")" "$OUT/sims/${n}_b$k" "$k"; done
    if [ -n "${D2:-}" ]; then "$MINISIM_PY" "$T/bin_sim.py" "$(src_of "$n")" "$OUT/sims/${n}_d2" 2 --skip; fi
  done
  ;;
run)
  shift
  for a in "$@"; do
    n=${a%%:*} v=${a#*:}
    m2=$(margin2_of "$n")
    seed=1 mode=sim sfx= nf=9600
    case $v in
    o1) k=1 extra="--perturb-frac 0" mode=oracle ;;
    o2) k=2 extra="--perturb-frac 0" mode=oracle ;;
    o1nh) k=1 extra="--perturb-frac 0 --hot-pixels off" mode=oracle ;;
    o2nh) k=2 extra="--perturb-frac 0 --hot-pixels off" mode=oracle ;;
    o1psf) k=1 extra="--perturb-frac 0 --hot-pixels psf" mode=oracle ;;
    o2psf) k=2 extra="--perturb-frac 0 --hot-pixels psf" mode=oracle ;;
    o1nhl | o2nhl) k=${v:1:1} extra="--perturb-frac 0 --hot-pixels off --params $(pfile lines off)" mode=oracle ;;
    o1nhf | o2nhf) k=${v:1:1} extra="--perturb-frac 0 --hot-pixels off --params $(pfile flicker off)" mode=oracle ;;
    o2nhr) k=2 extra="--perturb-frac 0 --hot-pixels off --oracle-ring 6:10" mode=oracle ;;
    o2nhg) k=2 extra="--perturb-frac 0 --hot-pixels off --flatten-sigma 20" mode=oracle ;;
    h1 | h2) k=${v:1:1} nf=400 extra="--perturb-frac 0 --inject-hot 400:$(hot_of "$k")" mode=oracle ;;
    h1psf | h2psf) k=${v:1:1} nf=400 extra="--perturb-frac 0 --inject-hot 400:$(hot_of "$k") --hot-pixels psf" mode=oracle ;;
    hd2) k=2 sfx=d2 nf=400 extra="--perturb-frac 0 --inject-hot 400:3" mode=oracle ;;
    hd2psf) k=2 sfx=d2 nf=400 extra="--perturb-frac 0 --inject-hot 400:3 --hot-pixels psf" mode=oracle ;;
    od2) k=2 sfx=d2 extra="--perturb-frac 0" mode=oracle ;;
    od2nh) k=2 sfx=d2 extra="--perturb-frac 0 --hot-pixels off" mode=oracle ;;
    od2psf) k=2 sfx=d2 extra="--perturb-frac 0 --hot-pixels psf" mode=oracle ;;
    b1) k=1 extra="" ;;
    b1s2) k=1 extra="" seed=2 ;;
    b1ffoff) k=1 extra="--flat-field off" ;;
    b1nh) k=1 extra="--hot-pixels off" ;;
    b2nh) k=2 extra="--tile-px 32 --margin-px $m2 --hot-pixels off" ;;
    b1i | b1inh | b1ipsf | b2i | b2inh | b2ipsf)
      k=${v:1:1} extra="--inject-hot 400:$(hot_of "$k")"
      case $v in *nh) extra="$extra --hot-pixels off" ;; *psf) extra="$extra --hot-pixels psf" ;; esac
      [ "$k" = 2 ] && extra="$extra --tile-px 32 --margin-px $m2"
      ;;
    b1psf) k=1 extra="--hot-pixels psf" ;;
    b2psf) k=2 extra="--tile-px 32 --margin-px $m2 --hot-pixels psf" ;;
    d2) k=2 sfx=d2 extra="--tile-px 32 --margin-px $m2" ;;
    d2nh) k=2 sfx=d2 extra="--tile-px 32 --margin-px $m2 --hot-pixels off" ;;
    d2psf) k=2 sfx=d2 extra="--tile-px 32 --margin-px $m2 --hot-pixels psf" ;;
    b2) k=2 extra="--tile-px 32 --margin-px $m2" ;;
    b2s2) k=2 extra="--tile-px 32 --margin-px $m2" seed=2 ;;
    b2t64) k=2 extra="" ;;
    b2ff) k=2 extra="--tile-px 32 --margin-px $m2 --ff-radius 2 --ff-highpass-sigma 4" ;;
    b2dog) k=2 extra="--tile-px 32 --margin-px $m2 --motion-dog-small 0.75" ;;
    b2reg) k=2 extra="--tile-px 32 --margin-px $m2 --motion-dog-small 0.75 --motion-median off" ;;
    b2ffoff) k=2 extra="--tile-px 32 --margin-px $m2 --flat-field off" ;;
    b3) k=3 extra="--cell-diameter 4 --psf-sigma 0.6 --tile-px 21 --margin-px 8" ;;
    *) echo "unknown variant $v" >&2; exit 2 ;;
    esac
    out=$OUT/runs/${n}_$v
    [ -f "$out/done" ] && continue
    mkdir -p "$out"
    echo "$(date '+%F %T') start ${n}_$v"
    if [ "$n" = workshop ]; then
      cmd=(real "$WORKSHOP_RAW" "$out" --frames 18000 --settle-frames 18000 --fps 20 --motion --bin "$k" --scope miniscope-v4)
    else
      case $n in *motion*) extra="$extra --motion" ;; esac
      cmd=("$mode" "$OUT/sims/${n}_${sfx:-b$k}" "$out" --frames $nf --settle-frames $nf --scope "$(scope_of "$n")")
    fi
    # shellcheck disable=SC2086
    /usr/bin/time -l nice -n 10 "$BIN" "${cmd[@]}" $ARM --slow-seed $seed --hot-dump $extra \
      > "$out/run.log" 2> "$out/time.txt" && touch "$out/done"
    rm -f "$out"/dump_pre.f32 "$out"/dump_post.f32 "$out"/dump_ring.f32
    echo "$(date '+%F %T') end ${n}_$v $(ls "$out/done" 2>/dev/null)"
  done
  ;;
score)
  # Every finished sim run not yet scored, into $OUT/score (binning_score.py score).
  for d in "$OUT"/runs/*/; do
    lab=$(basename "$d") n=${lab%_*} v=${lab##*_}
    [ "$n" = workshop ] && continue
    [ -f "$d/done" ] && [ ! -f "$OUT/score/$lab.run.json" ] || continue
    case $v in *d2*) sim=${n}_d2 ;; *) sim=${n}_b${v:1:1} ;; esac
    nice -n 10 "$MINISIM_PY" "$T/binning_score.py" score "$OUT/score" "$lab=$d=$OUT/sims/$sim"
  done
  ;;
*)
  sed -n 2,49p "$0"
  exit 2
  ;;
esac

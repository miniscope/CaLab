# cadecon-eval: CaDecon's kernel loop on simulated data

Runs CaDecon's kernel loop (seed, per-subset trace solves, free kernel, bi-exponential fit, median
merge, stop rule) outside the app, on any wasm-pack build of `crates/solver`, over simulated
recordings with known spikes and kernel, and scores the kernel it finds and the spikes it counts.
Modelled on `tools/cala-eval`. A run is deterministic: the same sim, build and flags give the same
kernel trail bit for bit, whatever the number of workers.

What it answers: how far from the true kernel the loop goes (and where it would ship), whether it
settles, sticks at a bound or cycles, and how the counts at that kernel compare with the true
spikes. It also runs the one-step noise-reuse test: does the free kernel lose its earliest lags
because it is fitted on the same noisy trace the counts were solved on?

## Files

- `presets.mjs`: the simulation presets (below): indicator kinetics, Markov bursty firing regimes,
  sizes, and the simulator config of one sim.
- `gen_sims.mjs`: writes the sims with the solver's own simulator (`simulate_traces`, the one
  CaDecon's demo uses); `--twin` also writes each sim's twin: the same spikes, amplitudes and drift
  with a fresh noise draw at the same SNR.
- `kernel_loop.mjs`: the loop. It mirrors `apps/cadecon/src/lib/iteration-manager.ts` and the
  subset tiling of `apps/cadecon/src/lib/subset-store.ts`, and imports `packages/compute` for the
  kernel shape and the stop rule's RMSE. All flags are in its header comment.
- `metrics.mjs`: truth metrics of counts (count lag, zero-lag and lag-tolerant correlation, count
  ratio, onset lags) and free-kernel shape statistics, used by `kernel_loop.mjs`.
- `run_arms.mjs`: runs cells x seeds x arms one at a time and skips finished runs.
- `score.py`: scores runs against the truth and prints per-arm tables with paired differences.
- `noise_reuse.py`: reads the noise-reuse test.
- `kernel_shape.py`: time to peak and FWHM of a bi-exponential kernel.
- `test_score.py`: `python3 -m unittest discover tools/cadecon-eval`.
- `twin-noise.patch`: a simulator option (`noise_reseed`) the twin needs. It is not on `main`;
  apply it only to the build that generates twins (below).

Needs Node 22.18 or later (the loop imports two `.ts` files by path; on Node 22.6 to 22.17 set
`NODE_OPTIONS=--experimental-strip-types`), Rust with the `wasm32-unknown-unknown` target and
wasm-pack, and Python 3.9 or later with numpy for the scorers.

## Presets

A cell is `IND_REGIME_SNR`, e.g. `slow_dense_6`, and a sim is `<cell>_s<seed>` at one size.

| Indicator | tau_rise | tau_decay |
| --------- | -------- | --------- |
| `fast`    | 50 ms    | 0.5 s     |
| `mid`     | 100 ms   | 1.0 s     |
| `slow`    | 175 ms   | 1.75 s    |

- Regimes: `sparse` and `dense`, the simulator's Markov bursty model (switching between a silent
  and an active state); `presets.mjs` holds the probabilities.
- SNR: the simulator's measured peak SNR (`reference: measured_snr`); 6 and 25 are the usual pair.
- Amplitude (alpha) mean 1, CV 0.3 across cells; random-walk drift; no shot noise, bleaching or
  saturation; spikes simulated at 300 Hz.
- Sizes, all at 30 Hz: `S` 150 cells x 12000 frames (400 s), `M` 380 x 18000 (600 s), `L` 600 x
  36000 (1200 s).
- Loop: the app's defaults (8 subsets, coverage 0.25, aspect 1, subset seed 42, 300 Hz maximum
  firing rate, stop at kernel-shape RMSE < 0.005 for 3 iterations, at most 30 iterations). The
  harness runs past the stop (`--run-to 120`) and exits once the shape change stayed below 0.0005
  for 10 iterations (`--settle 0.0005,10`); `score.py` reads both the iterate the app would ship
  and the last one.

## Builds

Every command below runs from the repository root. The loop and the plain sims need only the
solver as `main` builds it:

```bash
(cd crates/solver && wasm-pack build --target web --release)   # -> crates/solver/pkg
```

The twin needs a build with `twin-noise.patch`. Build it in a separate worktree so that your
checkout stays clean:

```bash
git worktree add ../calab-twin origin/main
git -C ../calab-twin apply "$PWD/tools/cadecon-eval/twin-noise.patch"
(cd ../calab-twin/crates/solver && wasm-pack build --target web --release --out-dir pkg-twin)
```

`gen_sims.mjs --twin-pkg ../calab-twin/crates/solver/pkg-twin` then uses it for the twins only;
the data sims and every loop run use the unpatched build. The patch changes nothing when
`noise_reseed` is 0, so the twin build's data sims are byte-identical to `main`'s.

To run the loop on another branch (a pull request, say), build that branch's solver in its own
worktree and pass it as `--alt-pkg` (or `kernel_loop.mjs --pkg`). For example, the branch
`feat/kernel-realign`, whose bi-exponential fit takes a realign flag:

```bash
git fetch origin feat/kernel-realign
git worktree add ../calab-realign origin/feat/kernel-realign
(cd ../calab-realign/crates/solver && wasm-pack build --target web --release)
```

Use the harness from your own checkout: `kernel_loop.mjs` imports `packages/compute` from the
repository it sits in. If the other branch also changes `packages/compute`, run that branch's copy
of the tool instead.

## Reproducing

Sims are large (an M sim is about 27 MB per file; L about 86 MB) and regenerate in seconds, so
keep them outside the repository and delete them after use. The examples write to `$EVAL`
(e.g. `EVAL=$HOME/cadecon-eval`) and use 4 workers; each run is one Node process with that many
worker threads, well under 1 GB of memory. An S loop takes under a minute and an M loop a few
minutes.

```bash
T=tools/cadecon-eval; PKG=crates/solver/pkg; TWIN=../calab-twin/crates/solver/pkg-twin
ALT=../calab-realign/crates/solver/pkg
```

**The loop on `main`, by size.** The three sizes on the same cells and seeds:

```bash
for z in S M L; do
  node $T/gen_sims.mjs --pkg $PKG --out-dir $EVAL/sims --size $z \
    --cells "slow_sparse_6 slow_dense_6 fast_dense_25" --seeds 1-10
  node $T/run_arms.mjs --pkg $PKG --sims $EVAL/sims --out-dir $EVAL/runs --size $z \
    --cells "slow_sparse_6 slow_dense_6 fast_dense_25" --seeds 1-10 --arms main --run-to 300
done
python3 $T/score.py $EVAL/runs/S/*.json --cap 120    # likewise M, L
```

**Main against another branch.** Same sims, the branch build as `--alt-pkg`; `realign` turns its
realign flag on (use `alt` for a branch without one). `score.py` prints the paired differences
against `main`:

```bash
node $T/run_arms.mjs --pkg $PKG --alt-pkg $ALT --sims $EVAL/sims --out-dir $EVAL/runs --size M \
  --cells "slow_sparse_6 slow_dense_6 mid_sparse_6 slow_dense_25 fast_sparse_25 fast_dense_25" \
  --seeds 1-10 --arms main,realign
python3 $T/score.py $EVAL/runs/M/*.json
```

**The noise-reuse one-step test.** Needs the twins. `test-true` runs one iteration from the true
kernel; `test-seed` runs 8 iterations from the seed and tests each:

```bash
node $T/gen_sims.mjs --pkg $PKG --twin --twin-pkg $TWIN --out-dir $EVAL/sims --size M \
  --cells "slow_sparse_6 slow_dense_6 mid_sparse_6" --seeds 1-3
node $T/run_arms.mjs --pkg $PKG --sims $EVAL/sims --out-dir $EVAL/runs --size M \
  --cells "slow_sparse_6 slow_dense_6 mid_sparse_6" --seeds 1-3 --arms test-true,test-seed
python3 $T/noise_reuse.py $EVAL/runs/M/*_test-*.twin.json
```

In each test state the free kernel is refitted, cold and to convergence, for four pairings of
working trace and counts: the data's trace with the loop's counts (`same|loop`, what the loop
does), the twin's trace with the loop's counts (`twin|loop`: same cells, independent noise), and
both traces with the true spikes (`same|truth`, `twin|truth`, the references). `noise_reuse.py`
prints lags 0 to 5 of each and flags a `deficit` (the same-trace fit has lost its early lags) and
whether the twin recovers them.

**The twin loop arm.** The whole loop with the kernel fitted on the twin's working trace, the
counts still solved on the data (`twin`; `refit` is its control, the same alpha and baseline refit
on the data's own trace; `twinrl` combines the twin with the other branch's realign):

```bash
node $T/gen_sims.mjs --pkg $PKG --twin --twin-pkg $TWIN --out-dir $EVAL/sims --size M \
  --cells "slow_sparse_6 slow_dense_6 slow_dense_25 fast_sparse_25 fast_dense_25" --seeds 1-10
node $T/run_arms.mjs --pkg $PKG --alt-pkg $ALT --sims $EVAL/sims --out-dir $EVAL/runs --size M \
  --cells "slow_sparse_6 slow_dense_6 slow_dense_25 fast_sparse_25 fast_dense_25" --seeds 1-10 \
  --arms main,twin,refit,twinrl
python3 $T/score.py $EVAL/runs/M/*.json
```

The twin is a measurement device, not a fix: real recordings have no second noise draw.

**Downstream scores.** `--final` adds the final pass (every row solved at the loop's kernel, and
at the kernel the stop rule alone would ship); `truek` solves every row at the true kernel, the
reference for the counts. `--run-to app` stops where the app stops:

```bash
node $T/run_arms.mjs --pkg $PKG --alt-pkg $ALT --sims $EVAL/sims --out-dir $EVAL/final --size S \
  --cells "fast_dense_25 slow_dense_6" --seeds 11-20 --arms main,realign,truek --run-to app --final
python3 $T/score.py $EVAL/final/S/*.json
```

## Scores

`score.py` (details in its docstring), per run:

- `ship`: the iterate the app would ship (the stop, or iteration 30); `end`: the last iterate
  within `--cap` (120 by default), i.e. the settle point when the loop settled.
- `tp`, `fw`: signed octave error of the kernel's time to peak and FWHM against the true kernel
  (+1 = twice as long).
- `floor`: tau_rise at the solver's floor of one frame. `kbound`: tau_decay / tau_rise <= 1.02.
  `ceil`: tau_rise at 0.5 s or tau_decay at 5 s, the fit's upper bounds. `trapped`: tp > +0.5.
- `cycle`: from iteration 30 on, an unsettled loop whose median step one iterate apart exceeds
  0.1 octave while the median step two apart is below half of that (a period-two cycle; its
  amplitude and two phases are reported). `wander`: unsettled and moving without a cycle.
- `lag`: the count lag in frames, the sub-frame peak of the pooled cross-correlation of counts and
  true spikes (positive = counts late). `corr0`: median over cells of the zero-lag correlation of
  both trains smoothed at sigma 50 ms. `corrLagTol`: the best correlation within +-5 frames,
  smoothed at sigma 1.5 frames (final pass only).
- `countRatio`: counts over true spikes on the interior frames (edge pads excluded);
  `countRatioAll`: the same over whole traces (final pass only).

Runs write JSON only. `args` in a run records the paths it was given, so keep outputs out of the
repository.

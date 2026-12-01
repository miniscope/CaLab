# cabana-eval: calibration and power of CaBaNA's analyses

Simulated sessions with planted effects, one row per cell, seed and variant, and a paired multi-seed
report. Modelled on `tools/cala-eval`.

- `crates/cabana/examples/cabana_eval.rs`: simulates a session per seed (`crates/cabana/src/simulate.rs`)
  and runs the place-cell analysis under each variant on that same session, so variants pair by seed.
  Arguments and variants are in its doc comment; `--drift`, `--speed-mod` and `--modulated` add rate
  drift or speed modulation to the untuned (or all) cells, and are columns of every row.
- `run_place.sh OUTDIR`: the runs behind `results/2026-12-01-place-cells.md`. Run it through the
  machine's heavy-run wrapper; each run uses 4 threads and well under 1 GB (the whole script takes about
  9 min).
- `summarize.py RUN.tsv ...`: per arm (regime, activity, length, modulation, variant), false-positive rates on untuned cells, power per planted gain, false
  discovery proportion, and paired differences against `default`, each a mean over seeds with a 95 % t
  interval over seeds (cells of one session share the trajectory and the shifts, so they are not
  independent samples). Standard library only.
- `test_summarize.py`: `python3 -m unittest discover tools/cabana-eval`.
- `crates/cabana/examples/auroc_eval.rs`, `run_auroc.sh OUTDIR` and `summarize_auroc.py`: the same for
  the auROC (`crates/cabana/src/sim_states.rs`: planted states, a speed that may differ between them,
  state-tuned, speed-following and untuned cells), behind `results/2026-12-01-auroc.md`. The report
  splits the false-positive rate into untuned cells and cells that follow speed only (the null of the
  speed-confounded arms) and reports the speed confound (KS distance between the groups' speeds).
- PETH: `crates/cabana/examples/peth_eval.rs` (event sessions from `crates/cabana/src/simulate_events.rs`,
  one row per cell, seed and variant), `run_peth.sh OUTDIR` (the runs behind
  `results/2026-12-01-peth.md`), `summarize_peth.py RUN.tsv ...` (false-positive rates of the response
  test, the BH call, the Wilcoxon test and the latency on unresponsive cells; power, sign and latency
  error per planted gain; paired differences against `default`). It imports the interval helpers of
  `summarize.py`.

- `shift_orbit.py`, `shift_calibrated.py` (need numpy) and `summarize_shift.py`: the smallest shift of
  the circular-shift null, its false-positive excess and a calibrated p-value, behind
  `results/2026-12-01-shift-null-bursts.md`.
- `results/2026-12-01-calibrated-p.md`: the calibrated p-value of that note, measured in the Rust
  engine and not shipped; the plain test's false-positive rates by session length and activity.

Results notes go in `results/`, one per question, named by date, stating the primary metric before
the numbers.

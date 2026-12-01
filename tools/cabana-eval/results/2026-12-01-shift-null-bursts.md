# Circular-shift null: the excess false positives on untuned Markov-burst cells (1 Dec 2026)

Question: the auROC eval (branch `feat/cabana-c1-auroc`, note `2026-12-01-auroc.md` there) found that
the plain circular-shift null rejected 6–7 % of untuned Markov-burst cells at α = 0.05, in both tails.
In one arm the interval was above α (speeds 4/6: 0.072 [0.052, 0.091]; 20 seeds, 1200 s, 1000
shuffles), while Poisson cells sat near 0.05. The place-cell note shows a smaller, non-significant
excess. This note asks:

- What causes the excess?
- Does the fix belong in a default?
- Do place cells need it?

**Primary metric, declared before the runs:** the false-positive rate (FPR) of the raw p-value at
α = 0.05 on untuned cells, as a mean over seeds with a 95 % t interval over seeds. Added after the
first runs: its paired difference against the same sessions analysed with a one-frame smallest shift. Seeds: 100
(200 in the numpy model), so that an interval separates 0.05 from 0.06.

## Answer

1. **Most of the reported excess is the luck of seeds 0–19, and it is not specific to bursts.**
   - On 100 seeds at 1200 s, the shipped plan gives 0.052 [0.048, 0.056] on Markov-burst cells and
     0.055 [0.050, 0.060] on Poisson cells.
   - Seeds 0–19 (cells 0–59) reproduce the reported 0.065 [0.049, 0.081] exactly. Seeds 20–39 give
     0.045 [0.036, 0.054].
   - The speeds 4/6 arm is not an independent finding. Its untuned cells and states are the same draws
     as the arm without the confound: the state chain and each cell's stream do not depend on the speed
     means, and all 3000 of its 3000 p-values are identical. On 100 seeds it gives 0.056 [0.049, 0.063].
2. **A smaller excess is real, and the smallest shift causes it.**
   - Under the null (activity independent of the behaviour, both stationary), the observed alignment is
     exchangeable with every circular shift. A test that uses every shift is therefore exact: with a
     one-frame smallest shift the FPR is 0.041–0.054 in every arm here.
   - A smallest shift of m excludes exactly the observed value's own neighbours (the shifts within m
     of it), and those are correlated with it. When the observed value is in a tail, its neighbours tend
     to be beyond it as well, so excluding them lowers the count and the p-value. This happens in both
     tails.
   - The excess grows with m. When m is small against the session it levels off past about the
     correlation time of the shift statistic (1200 s: flat from 20 to 120 s); in short sessions it keeps
     growing (300 s: 0.068 at 20 s, 0.075 at 60 s). It never shrinks with a longer m. It grows with the
     behaviour's correlation time (the state bouts) and shrinks with session length. The paired excess
     does not depend on the firing regime or the burst length.
   - At the shipped 20 s, with 10 s bouts (Rust, Markov events), the shipped plan's FPR is about 0.005
     above the one-frame test's at 20 min and about 0.02 above it at 5 min (FPR 0.061–0.068).
   - Calcium traces at 5 min have the highest rate measured, 0.078 [0.067, 0.089], but the same paired
     excess as events (+0.024 against +0.021): their one-frame test sits at 0.054, not 0.044, because
     continuous traces have no ties to make it conservative.
3. **Neither direction of the smallest shift fixes it.**
   - Near shifts carry a tuned cell's own signal, so a one-frame smallest shift collapses the
     BH-corrected power (5 min, events, gain 2: 0.025 against 0.516; calcium: 0.000 against 0.545).
   - A smallest shift tied to the autocorrelation makes the excess larger, not smaller (5 min, 60 s:
     0.075 against 0.068 on events, 0.088 against 0.078 on calcium).
4. **A second-level calibrated p-value at the shipped plan removes the excess and keeps most of the
   power** (numpy model, events, 5 min, 200 seeds):
   - FPR 0.047 [0.043, 0.052] against 0.065 [0.059, 0.070];
   - BH power at gain 2: 0.465 against 0.510.

   Each null shift gets its own p-value under the same exclusion rule, and the observed p-value is
   ranked among those p-values. This is a proposal; nothing shipped changes in this note.

5. **Place cells: the information test has the same, smaller excess in short sessions; stability does
   not.**
   - Markov events, 5 min: +0.0045 [0.0026, 0.0064] over the one-frame test, for an FPR of 0.058
     [0.053, 0.062].
   - 20 min, or Poisson: none.
   - The shipped place call needs both tests, so it is far below α. Place cells need nothing on their
     own. If the calibrated p-value is adopted, it belongs in the shared shift test, so both analyses
     get it.

## 1. Setup

- **auROC, Rust.** `crates/cabana/examples/auroc_eval.rs` from `feat/cabana-c1-auroc` at `7a3fb08c`,
  with a three-part patch, built in a scratch copy; the branch itself was not touched. The patch adds:
  - a variant token `z<S>` that sets `null.min_shift_s = S`;
  - a regime `markov:<burst_s>`;
  - the bout length from the environment variable `BOUT_S`.

  Every other setting is the eval's default: two states in bouts of mean 10 s; base rate 0.5 Hz,
  log-sd 0.5; Markov bursts of 0.3 s at 20 Hz; 1000 shuffles; state 1 vs rest; two-sided
  `2 (min(ge, le) + 1) / (n + 1)`. Calcium is the eval's (decay 0.6 s, noise sd 0.2). The untuned-only
  runs use `--groups 0:0:100`, so cells 0–59 are the cells of the original arms. `z0.034` is one frame
  at 30 Hz.

- **Place cells, Rust.** `crates/cabana/examples/cabana_eval.rs` on main (`215e1b42`), unmodified:
  `--groups 0:100`, events, 1000 shuffles, variants `default` (20 s), `shift0.034`, `shift5` and
  `shift60`. Upper-tailed information and stability tests.
- **numpy model.** `tools/cabana-eval/shift_orbit.py` is the auROC simulator for events in numpy. It
  computes the auROC at every circular shift (one FFT per count level), so the shipped plan (1000
  distinct random shifts in [m, T − m]) and the plan of every admissible shift are read from the same
  orbit. `shift_calibrated.py` adds state-tuned cells, BH correction per session and the calibrated
  p-value.
  - The model checks out against `scipy.stats.mannwhitneyu` at single shifts.
  - Its FPRs agree with the Rust runs within their intervals (1200 s, 20 s: 0.056 against 0.052;
    5 min: 0.065–0.067 against 0.068).
  - It is used for the sweeps the Rust eval does not expose, and for the calibrated p-value.
- Every interval is a 95 % t interval over seeds. Cells of one session share the states and the plan.

## 2. The reported excess is mostly seed luck

| Arm (1200 s, 20 s)                     | Seeds 0–19, cells 0–59 (reported) | Seeds 20–39          | Seeds 0–99, 100 cells |
| -------------------------------------- | --------------------------------- | -------------------- | --------------------- |
| Markov events, speeds 5/5              | 0.065 [0.049, 0.081]              | 0.045 [0.036, 0.054] | 0.052 [0.048, 0.056]  |
| Markov events, speeds 4/6 (cells 0–29) | 0.072 [0.052, 0.091]              |                      | 0.056 [0.049, 0.063]  |
| Poisson events, speeds 5/5             | 0.051 [0.037, 0.065]              | 0.059 [0.045, 0.073] | 0.055 [0.050, 0.060]  |

- Seeds 0–19 are high even with a one-frame smallest shift (0.062 [0.045, 0.078]), so their excess
  is the sessions drawn, not the plan.
- In Rust, Poisson is at or above Markov. The regime difference reported in the auROC note does not
  hold up.

## 3. The smallest shift drives the remaining excess

Rust auROC, events, 100 seeds × 100 untuned cells:

| Regime  | Length | Bouts | 1 frame              | 20 s (shipped)       | 20 s − 1 frame, paired | 60 s                 |
| ------- | -----: | ----: | -------------------- | -------------------- | ---------------------- | -------------------- |
| Markov  | 1200 s |  10 s | 0.047 [0.042, 0.051] | 0.052 [0.048, 0.056] | +0.005 [0.003, 0.007]  | 0.053 [0.048, 0.057] |
| Poisson | 1200 s |  10 s | 0.049 [0.045, 0.054] | 0.055 [0.050, 0.060] | +0.006 [0.003, 0.008]  | 0.054 [0.050, 0.059] |
| Markov  |  300 s |  10 s | 0.049 [0.045, 0.053] | 0.068 [0.063, 0.072] | +0.019 [0.016, 0.022]  | 0.075 [0.069, 0.080] |
| Poisson |  300 s |  10 s | 0.047 [0.042, 0.051] | 0.061 [0.056, 0.067] | +0.015 [0.012, 0.018]  | 0.067 [0.061, 0.074] |
| Markov  | 1200 s |  30 s | 0.051 [0.047, 0.055] | 0.060 [0.056, 0.065] | +0.009 [0.007, 0.012]  | 0.063 [0.058, 0.069] |
| Poisson | 1200 s |  30 s | 0.044 [0.041, 0.048] | 0.057 [0.053, 0.061] | +0.013 [0.010, 0.015]  | 0.060 [0.056, 0.064] |

- The excess is split evenly between the tails in every arm (for example 300 s Markov, 20 s: 0.035
  upper, 0.033 lower).
- Calcium traces (Rust, Markov, 300 s, 40 seeds × 60 untuned cells): 1 frame 0.054 [0.045, 0.062];
  20 s 0.078 [0.067, 0.089] (+0.024 [0.017, 0.031] paired); 60 s 0.088 [0.076, 0.100].
  The paired excess matches events at the same length (+0.021 [0.015, 0.027] on the same 40 seeds);
  the higher rate is the one-frame baseline, which has no tie cushion on continuous traces.

numpy model, 200 seeds × 100 untuned cells, Markov events unless stated (intervals about ±0.003):

| Length | Bouts | Burst   | 1 frame |   1 s |   5 s |  20 s |  60 s | 100–120 s |
| -----: | ----: | ------- | ------: | ----: | ----: | ----: | ----: | --------: |
|  300 s |  10 s | 0.3 s   |   0.047 |       |       | 0.067 |       |           |
|  600 s |  10 s | 0.3 s   |   0.048 |       |       | 0.058 |       |           |
| 1200 s |  10 s | 0.3 s   |   0.050 | 0.052 | 0.054 | 0.056 | 0.056 |     0.056 |
| 2400 s |  10 s | 0.3 s   |   0.048 |       |       | 0.050 |       |           |
| 1200 s |   3 s | 0.3 s   |   0.051 | 0.052 | 0.052 | 0.053 | 0.052 |           |
| 1200 s |  30 s | 0.3 s   |   0.050 | 0.052 | 0.054 | 0.059 | 0.062 |           |
| 1200 s |  10 s | 1 s     |   0.047 | 0.049 | 0.051 | 0.052 | 0.052 |           |
| 1200 s |  10 s | 3 s     |   0.045 | 0.047 | 0.050 | 0.051 | 0.052 |           |
|  360 s |   3 s | 0.3 s   |   0.051 |       |       | 0.054 | 0.056 |     0.059 |
| 3600 s |  30 s | 0.3 s   |   0.048 |       |       | 0.052 | 0.051 |     0.052 |
|  300 s |  10 s | Poisson |   0.041 | 0.045 | 0.052 | 0.059 | 0.067 |           |
| 1200 s |  10 s | Poisson |   0.047 | 0.049 | 0.050 | 0.051 | 0.052 |     0.052 |

- The 1000-shift random plan and the plan of every admissible shift agree within ±0.001 at every m.
  The number of shifts and near-duplicate shifts are therefore not the cause.
- At equal bout-to-length ratio the excess is similar but not identical. For example, 3 s bouts at
  360 s give 0.054 and 30 s bouts at 3600 s give 0.052, against 0.056 for 10 s bouts at 1200 s. Treat
  "bout length / session length" as the direction, not as a formula.
- Burst length moves the one-frame baseline, not the excess: 20 s − 1 frame is +0.005 to +0.006 at
  bursts of 0.3, 1 and 3 s.

## 4. The hypotheses of the brief

| Hypothesis                                        | Verdict                                                                                                                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Smallest shift shorter than the autocorrelation   | **Reversed.** The excess comes from the exclusion window and grows with m; the exact test is m = 1 frame.                                                          |
| Non-stationary behaviour; the wrap breaks state   | Not testable with a stationary simulator, and not needed: the excess appears without any non-stationarity. The place-cell drift arms (rate ramps) stay calibrated. |
| Too few or near-duplicate shifts                  | No: 1000 random distinct shifts and every admissible shift give the same FPR.                                                                                      |
| Discreteness or ties (many zero frames)           | No: ties count on both sides, which makes the test conservative (the one-frame FPR is 0.041–0.049 on events), and Poisson shows the same excess.                   |
| Simulator artefact (burst rate tied to the state) | No: an untuned cell's rate and burst chain read neither the state nor the speed, and Poisson cells show the same excess.                                           |

## 5. What to do about it: power decides

Rust auROC, Markov, 300 s, 40 seeds; cells per seed: 60 untuned and 20 each at state gain 0.5, 1 and 2.
Power is the mean rate of raw p < 0.05, and of BH < 0.05 across the session's cells:

| Activity | Smallest shift | Untuned FPR          | Gain 0.5, raw / BH | Gain 1, raw / BH | Gain 2, raw / BH |
| -------- | -------------- | -------------------- | ------------------ | ---------------- | ---------------- |
| events   | 1 frame        | 0.044 [0.035, 0.053] | 0.145 / 0.004      | 0.333 / 0.004    | 0.676 / 0.025    |
| events   | 1 s            | 0.052 [0.043, 0.061] | 0.154 / 0.028      | 0.341 / 0.115    | 0.685 / 0.321    |
| events   | 5 s            | 0.057 [0.048, 0.067] | 0.174 / 0.056      | 0.367 / 0.191    | 0.716 / 0.494    |
| events   | 20 s (shipped) | 0.065 [0.054, 0.076] | 0.181 / 0.070      | 0.369 / 0.204    | 0.718 / 0.516    |
| events   | 60 s           | 0.065 [0.055, 0.075] | 0.185 / 0.074      | 0.379 / 0.215    | 0.713 / 0.559    |
| calcium  | 1 frame        | 0.054 [0.045, 0.062] | 0.144 / 0.000      | 0.289 / 0.000    | 0.646 / 0.000    |
| calcium  | 1 s            | 0.056 [0.048, 0.065] | 0.147 / 0.024      | 0.294 / 0.045    | 0.662 / 0.130    |
| calcium  | 5 s            | 0.070 [0.060, 0.079] | 0.171 / 0.075      | 0.331 / 0.158    | 0.699 / 0.506    |
| calcium  | 20 s (shipped) | 0.078 [0.067, 0.089] | 0.182 / 0.091      | 0.355 / 0.179    | 0.708 / 0.545    |
| calcium  | 60 s           | 0.088 [0.076, 0.100] | 0.194 / 0.113      | 0.372 / 0.231    | 0.731 / 0.599    |

The same arm at 1200 s, events:

| Smallest shift | Untuned FPR          | Gain 0.5, raw / BH | Gain 1, raw / BH | Gain 2, raw / BH |
| -------------- | -------------------- | ------------------ | ---------------- | ---------------- |
| 1 frame        | 0.052 [0.043, 0.062] | 0.347 / 0.184      | 0.757 / 0.579    | 0.981 / 0.930    |
| 1 s            | 0.054 [0.044, 0.064] | 0.356 / 0.223      | 0.761 / 0.621    | 0.980 / 0.951    |
| 5 s            | 0.053 [0.043, 0.063] | 0.369 / 0.216      | 0.764 / 0.624    | 0.981 / 0.950    |
| 20 s (shipped) | 0.055 [0.046, 0.064] | 0.365 / 0.226      | 0.766 / 0.629    | 0.979 / 0.951    |
| 60 s           | 0.059 [0.049, 0.070] | 0.364 / 0.226      | 0.775 / 0.639    | 0.980 / 0.950    |

- A short smallest shift puts the tuned cell's own signal into its null. Its p-values then cannot get
  small, so BH-corrected power collapses at 5 min, even though raw power changes little. At 20 min the
  loss is smaller (gain 1: 0.579 against 0.629): the shifts that carry the signal are a smaller share
  of a longer session. A smallest shift of 1 s already recovers it there.
- The smallest shift exists for power, and it cannot be lowered to remove the excess.
- Part of the extra power at longer smallest shifts is the extra false-positive rate itself.

**The calibrated p-value** (numpy model, events):

| Measure                   | 1 frame              | 20 s, shipped        | 20 s, calibrated     |
| ------------------------- | -------------------- | -------------------- | -------------------- |
| 300 s, untuned FPR        | 0.041 [0.037, 0.046] | 0.065 [0.059, 0.070] | 0.047 [0.043, 0.052] |
| 300 s, BH power, gain 1   | 0.021                | 0.178                | 0.151                |
| 300 s, BH power, gain 2   | 0.068                | 0.510                | 0.465                |
| 1200 s, untuned FPR       | 0.050 [0.043, 0.057] | 0.054 [0.047, 0.061] | 0.050 [0.043, 0.056] |
| 1200 s, raw power, gain 1 | 0.748                | 0.760                | 0.753                |

Here 300 s uses 200 seeds and 1200 s uses 100 seeds; cells per seed: 40 untuned and 20 each at gain
0.5, 1 and 2.

The calibrated p-value is computed as follows:

- Give each of the plan's n null shifts k_i its own p-value p_i, by the shipped rule, against the other
  null shifts at least m away from k_i plus the observed value.
- Report (1 + #{p_i ≤ p_obs}) / (n + 1).

Why it works and what it costs:

- Each null shift is treated exactly like the observed alignment, its neighbours excluded, so the
  observed p-value is again close to exchangeable with the null p-values.
- It costs O(n · log n + n · neighbours) per cell over null values the engine already computes; it
  needs no extra shifts.
- Part of its power loss against the shipped plan is the shipped plan's own excess, which it removes.
- Its floor is (1 + the number of null shifts at their own floor) / (n + 1), about 3 / (n + 1), rather
  than the one-frame test's floor of about (2 × correlation time / session length) × n / (n + 1).

## 6. Place cells

Rust place eval on main, events, 100 seeds × 100 untuned cells; paired difference of the shipped 20 s
against one frame:

| Regime  | Length | Information FPR (20 s) | Information, 20 s − 1 frame | Stability FPR (20 s) | Stability, 20 s − 1 frame |
| ------- | -----: | ---------------------- | --------------------------- | -------------------- | ------------------------- |
| Markov  |  300 s | 0.058 [0.053, 0.062]   | +0.0045 [0.0026, 0.0064]    | 0.046 [0.042, 0.050] | +0.0017 [−0.0003, 0.0037] |
| Poisson |  300 s | 0.056 [0.051, 0.061]   | +0.0008 [−0.0009, 0.0025]   | 0.051 [0.047, 0.055] | −0.0012 [−0.0031, 0.0007] |
| Markov  | 1200 s | 0.048 [0.044, 0.053]   | +0.0008 [−0.0011, 0.0027]   | 0.052 [0.048, 0.056] | +0.0005 [−0.0014, 0.0024] |
| Poisson | 1200 s | 0.054 [0.050, 0.058]   | +0.0012 [−0.0007, 0.0031]   | 0.052 [0.048, 0.056] | +0.0004 [−0.0015, 0.0023] |

- The `shift5` and `shift60` variants match the shipped 20 s within ±0.002.
- The 5-minute information excess has the same sign and mechanism as the auROC excess, at about a
  quarter of its size. Position in the 50 cm arena decorrelates within a few seconds, so the place
  statistics decorrelate across shifts faster than the auROC does over 10 s state bouts.
- The shipped place call (both tests corrected) is far below α on untuned cells in every arm of the
  place-cell note. Nothing to change for place cells now.

## 7. Recommendation

- **Do not change the smallest-shift default.**
  - Lowering it removes the excess but collapses BH power.
  - Raising it, or tying it to the measured autocorrelation, increases the excess.
- **Document the bound** in the auROC docs. The shipped plan's raw FPR on untuned cells, 10 s states:
  - 20 min, events: 0.052–0.055, inside its interval around α;
  - 5 min, events: 0.061–0.068;
  - 5 min, calcium traces: 0.078 [0.067, 0.089];
  - 20 min with 30 s states, events: 0.057–0.060.

  Calcium at 20 min was not measured: dense traces cost about 3 CPU-hours for that arm, and the run was
  stopped.

- **Measure the calibrated p-value in Rust** in the shared shift engine, as an option on both analyses
  (auROC and place cells), with this note's arms as the gate:
  - the FPR interval covers α at 5 min, on events and on calcium;
  - BH power stays within 0.05 of the shipped plan's at 20 min.

  If it passes, make it the only p-value and delete the plain one. If it does not, drop it and keep the
  documented bound. This is a decision for whoever owns the shift engine, not a user setting.

- Place cells need no change on their own. They get the calibrated p-value if it is adopted, because it
  lives in the shared engine.

## Reproduce

```bash
H=~/Projects/cala-data/runs/cleanup-2026-11-27/heavy.sh
# numpy model (each run under 1 GB, 1–5 min); needs numpy
$H python3 tools/cabana-eval/shift_orbit.py --seeds 200 --cells 100 --duration-s 1200  # also --bout-s, --burst-s, --regime poisson
$H python3 tools/cabana-eval/shift_calibrated.py --seeds 200 --duration-s 300
# place cells (main), about 2 min per run on 4 threads
(cd crates/cabana && cargo build --release --example cabana_eval)
$H crates/cabana/target/release/examples/cabana_eval --seeds 0-99 --shuffles 1000 --threads 4 \
  --duration-s 300 --groups 0:100 --regime markov --activity events \
  --variants default,shift0.034,shift5,shift60 --out place_markov_300.tsv
# auROC: feat/cabana-c1-auroc at 7a3fb08c plus the patch in section 1, for example
$H auroc_eval --seeds 0-99 --shuffles 1000 --threads 4 --duration-s 300 --speeds 5,5 \
  --groups 0:0:100 --regime markov --activity events --variants z0.034,plain,z60 --out rs_markov_300.tsv
$H auroc_eval --seeds 0-39 --shuffles 1000 --threads 4 --duration-s 300 --speeds 5,5 \
  --groups 0:0:60,0.5:0:20,1:0:20,2:0:20 --regime markov --activity calcium \
  --variants z0.034,z1,z5,plain,z60 --out pow_calcium_300.tsv
python3 tools/cabana-eval/summarize_shift.py *.tsv
```

## The auROC eval patch

Applied to `crates/cabana/examples/auroc_eval.rs` of `feat/cabana-c1-auroc` at `7a3fb08c`:

```diff
--- a/crates/cabana/examples/auroc_eval.rs
+++ b/crates/cabana/examples/auroc_eval.rs
@@ -122,6 +122,10 @@
 fn spec(a: &Args, seed: u64) -> Result<StateSimSpec, String> {
     let regime = match a.regime.as_str() {
         "markov" => StateSimSpec::default().regime,
+        r if r.starts_with("markov:") => {
+            let b: f64 = r[7..].parse().map_err(|e| format!("regime: {e}"))?;
+            Regime::MarkovBursts { burst_s: b, burst_rate_hz: 20.0 }
+        }
         "poisson" => Regime::Poisson,
         r => return Err(format!("unknown regime {r}")),
     };
@@ -141,6 +145,7 @@
         groups: a.groups.clone(),
         regime,
         activity,
+        bout_s: std::env::var("BOUT_S").ok().and_then(|v| v.parse().ok()).unwrap_or(10.0),
         ..StateSimSpec::default()
     })
 }
@@ -153,7 +158,9 @@
     }
     for tok in variant.split('_') {
         let num = |s: &str| s.parse::<f64>().map_err(|e| format!("{variant}: {e}"));
-        if let Some(v) = tok.strip_prefix("seed") {
+        if let Some(v) = tok.strip_prefix('z') {
+            p.null.min_shift_s = num(v)?;
+        } else if let Some(v) = tok.strip_prefix("seed") {
             p.null.seed = v.parse().map_err(|e| format!("{variant}: {e}"))?;
         } else if let Some(v) = tok.strip_prefix("bm") {
             p.auroc.time_bin_s = num(v)?;
```

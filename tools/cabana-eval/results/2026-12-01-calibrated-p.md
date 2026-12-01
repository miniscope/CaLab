# The calibrated p-value of the circular-shift test: measured, not shipped (1 Dec 2026)

Question: does the second-level calibrated p-value proposed in `2026-12-01-shift-null-bursts.md`
remove the excess false positives of the shipped circular-shift test on short sessions, without
costing power on long ones, when it is computed in the shared Rust shift engine? If it does, it
replaces the plain p-value in every analysis (place cells, auROC, PETH), with no option.

## Answer

- **The calibrated p-value passes the gate the PI set** (below), on every arm. At 5 min the false-positive rate drops to 0.052
  (auROC events and calcium) and 0.055 (place information). At 20 min it loses at most 0.023 of
  BH power.
- **It does not ship.** The gate measured raw p < α. It did not measure BH, and BH is how the
  analyses call cells. On short sessions where every cell is untuned, the calibrated p-value
  raises the share of sessions with a false BH discovery from 0.01 to 0.35 (auROC, events) and
  from 0.19 to 0.63 (auROC, calcium).
- **The cause is shared by both p-values.** On untuned cells the observed value lies beyond every
  null value far more often than 2 / (n + 1): in 1.2 % of auROC event cells and 2.3 % of calcium
  cells at 5 min. The calibrated p-value gives those cells half the plain two-sided floor.
- **A variant that removes the floor event** (rule B below) loses all BH power at 5 min.
- **What stays.** The plain p-value stays. Its measured false-positive rates are documented in the
  analyses' docs (see Decision).

## Gate (set by the PI; written before any run)

Every run analyses the same simulated sessions as the shipped plan, and reports the plain and the
calibrated p-value of each cell from the same shuffles, so every comparison is paired.

- Settings: 1000 shuffles, smallest shift 20 s (the default), α = 0.05, Markov-burst firing, 10 s
  states (auROC), default parameters otherwise.
- A rate is the mean over seeds of the per-seed fraction of cells with p < 0.05. Its interval is
  the 95 % t interval over seeds.

**Calibration.** 5-minute sessions (300 s), 100 seeds × 100 untuned cells, four arms:

| Arm                        | Eval                                                          |
| -------------------------- | ------------------------------------------------------------- |
| auROC, events              | `auroc_eval --groups 0:0:100 --speeds 5,5 --activity events`  |
| auROC, calcium             | `auroc_eval --groups 0:0:100 --speeds 5,5 --activity calcium` |
| place information, events  | `cabana_eval --groups 0:100 --activity events`                |
| place information, calcium | `cabana_eval --groups 0:100 --activity calcium`               |

Pass: in each of the four arms, the interval of the calibrated p-value's FPR contains 0.05.
Read literally: an interval entirely below 0.05 (a conservative test) does not contain α and
fails the gate. Such a result is reported as a failure, not reinterpreted.

**Power.** 20-minute sessions (1200 s), 100 seeds, BH correction across the cells of a session:

| Arm                 | Cells per seed                                 | Power measure                                                           |
| ------------------- | ---------------------------------------------- | ----------------------------------------------------------------------- |
| auROC, events       | 40 untuned; 20 each at state gain 0.5, 1 and 2 | BH-corrected p < 0.05, per gain                                         |
| auROC, calcium      | the same                                       | the same                                                                |
| place cells, events | 60 untuned; 20 each at place gain 5, 10 and 20 | the place call (information and stability, each BH-corrected), per gain |

Pass: in every arm and gain, the calibrated test's mean BH power is at least the plain test's
minus 0.05.

**Outcome.**

- Both parts pass: the calibrated p-value replaces the plain one in every analysis.
- Either part fails: nothing ships. The measured bound goes into the analyses' docs and this note.

**Reported, not gated:**

- stability FPR at 5 min;
- the Poisson arms;
- the place information and stability powers, separately;
- the plain column against `2026-12-01-shift-null-bursts.md` (auROC events at 5 min 0.068,
  calcium 0.078; place information 0.058), as a check that the runs reproduce it.

## 1. Setup

- **The rules.** The runs used a prototype on main `89557ae1`. From the same shuffles, it computes
  three p-values for every cell and statistic:
  - **plain:** the shipped p-value, `(count + 1) / (n + 1)`, two-sided `2 (min + 1) / (n + 1)`.
  - **rule A:** the calibrated p-value as `shift_calibrated.py` defines it.
    - Each null shift k_i gets the plain p-value p_i against the null shifts at least the
      smallest shift m from k_i (circular distance), plus the observed value.
    - The observed p-value p_obs is the plain p-value.
    - The result is `(1 + #{i : p_i ≤ p_obs}) / (n + 1)`.
  - **rule B:** chosen after the BH numbers of section 3 were seen.
    - A null shift's reference set leaves out the observed value.
    - The p-values are compared as proportions, without the + 1.
- **The computation** (both rules) is exact and costs O(n log n) per cell and statistic, whatever
  the smallest shift.
  - The plan's shifts are sorted once. Per cell, the null values are sorted, and one sweep in
    shift order keeps each shift's neighbours in a Fenwick tree over value ranks.
  - Every count is an integer, and p_i ≤ p_obs is compared by cross-multiplication. The result
    is therefore the same on every target.
  - A brute-force O(n²) reference agrees with it bit for bit (property test).
  - It agrees with `shift_calibrated.py` on an integer series.
- **Measured cost** at 100 cells × 1000 shuffles × 20 min, on one thread:
  - auROC: 19 ms per comparison, against 0.67 s (events) and 38 s (calcium) for the whole run;
  - place cells: 39 ms for both statistics, against 4.6 s for the whole run (calcium).
- **Memory.** The engine must keep every null value, cells × statistics × shuffles × 8 bytes.
- **Not in the repository.** The prototype (the engine code and the extra p-value columns of
  `auroc_eval` and `cabana_eval`) was not merged, because nothing ships.

## 2. The declared gate: rule A passes both parts

Calibration, 5 min, untuned cells, rate of p < 0.05, 100 seeds × 100 cells:

| Arm                        | Plain                | Rule A               | Rule B               |
| -------------------------- | -------------------- | -------------------- | -------------------- |
| auROC, events              | 0.068 [0.063, 0.072] | 0.052 [0.048, 0.056] | 0.051 [0.047, 0.055] |
| auROC, calcium             | 0.076 [0.071, 0.081] | 0.052 [0.048, 0.056] | 0.050 [0.045, 0.054] |
| place information, events  | 0.058 [0.053, 0.062] | 0.055 [0.051, 0.060] | 0.054 [0.050, 0.059] |
| place information, calcium | 0.059 [0.055, 0.063] | 0.055 [0.052, 0.059] | 0.054 [0.050, 0.058] |

The plain column reproduces `2026-12-01-shift-null-bursts.md`: 0.068; 0.078 there on 40 seeds; 0.058.

Not gated, 5 min:

| Arm                        | Plain                | Rule A               |
| -------------------------- | -------------------- | -------------------- |
| auROC, Poisson events      | 0.061 [0.056, 0.066] | 0.053 [0.048, 0.058] |
| place stability, events    | 0.046 [0.042, 0.050] | 0.044 [0.040, 0.048] |
| place stability, calcium   | 0.054 [0.050, 0.059] | 0.051 [0.047, 0.055] |
| place information, Poisson | 0.056 [0.051, 0.061] | 0.055 [0.050, 0.060] |

Power, 20 min, BH-corrected; the rule columns give rule − plain, paired:

| Arm            | Gain | Plain BH | Rule A                  | Rule B                  |
| -------------- | ---: | -------: | ----------------------- | ----------------------- |
| auROC, events  |  0.5 |    0.250 | −0.015 [−0.021, −0.009] | −0.017 [−0.023, −0.011] |
| auROC, events  |    1 |    0.659 | −0.016 [−0.022, −0.009] | −0.020 [−0.027, −0.013] |
| auROC, events  |    2 |    0.963 | −0.004 [−0.007, −0.001] | −0.008 [−0.012, −0.004] |
| auROC, calcium |  0.5 |    0.285 | −0.023 [−0.030, −0.016] | −0.029 [−0.037, −0.021] |
| auROC, calcium |    1 |    0.746 | −0.023 [−0.031, −0.015] | −0.032 [−0.040, −0.024] |
| auROC, calcium |    2 |    0.980 | −0.004 [−0.007, −0.001] | −0.007 [−0.011, −0.003] |
| place call     |    5 |    0.326 | −0.003 [−0.005, −0.000] | −0.008 [−0.012, −0.004] |
| place call     |   10 |    0.798 | −0.001 [−0.002, +0.001] | −0.007 [−0.011, −0.002] |
| place call     |   20 |    0.982 | 0.000                   | 0.000                   |

- In the same runs, the untuned cells at 20 min have these plain FPRs:
  - auROC events: 0.051 [0.045, 0.057];
  - auROC calcium: 0.054 [0.048, 0.060];
  - place information: 0.048 [0.043, 0.054].
- The 20-minute calcium auROC rate was not measured in `2026-12-01-shift-null-bursts.md`. This is
  its first measurement.

## 3. Not gated: the floor event and BH

**The floor event.** On untuned cells, the observed value lies beyond every null value more often
than 2 / (n + 1) = 0.002 (rate of plain p at its floor, 5 min):

- auROC events: 0.012;
- auROC calcium: 0.023;
- place information: 0.004 (events and calcium).

Why:

- The shift statistic is correlated over shifts closer than its correlation time. The null values
  therefore come in clusters.
- The observed value has no neighbours in the plan, so it competes with a few clusters rather
  than with n values.
- The event is common to both rules. Rule A and plain put the same cells at their floors (119 of
  10 000 auROC event cells, 232 of 10 000 calcium cells).

Rule A's floor is 1 / (n + 1), half the plain two-sided floor. With 100 cells, BH then needs two
such cells for a discovery instead of four.

Share of sessions with at least one BH discovery, 5 min, 100 cells per session:

| Sessions                    | Activity | Plain | Rule A | Rule B |
| --------------------------- | -------- | ----: | -----: | -----: |
| auROC, all cells untuned    | events   |  0.01 |   0.35 |   0.00 |
| auROC, all cells untuned    | calcium  |  0.19 |   0.63 |   0.00 |
| auROC, Poisson, all untuned | events   |  0.01 |   0.24 |   0.00 |
| place information, untuned  | events   |  0.01 |   0.01 |   0.00 |
| place information, untuned  | calcium  |  0.02 |   0.02 |   0.00 |

- Place cells do not change. Their test is upper-tailed, so both rules have the same floor,
  1 / (n + 1).
- In sessions with tuned cells, the untuned cells' BH rate goes down under rule A. auROC at
  5 min (40 untuned cells per session): events 0.018 → 0.014, calcium 0.031 → 0.026.
- The plain test's own floor event already gives 0.19 on calcium. BH discoveries in short sessions
  where all cells may be untuned are unreliable on calcium, with either rule.

**Rule B** removes the floor event: a null cluster on top of the observed value ties with it.
Its floor is then about the size of the top cluster over n, and BH power at 5 min collapses
(BH power, plain → rule B):

| Arm, 5 min     | Gain | Plain | Rule B |
| -------------- | ---: | ----: | -----: |
| auROC, events  |    2 | 0.512 |  0.000 |
| auROC, calcium |    2 | 0.573 |  0.000 |
| place call     |   20 | 0.289 |  0.105 |

Rule A at 5 min, BH power − plain:

- auROC events, gain 2: −0.044 [−0.054, −0.034];
- auROC calcium, gain 2: −0.026 [−0.034, −0.017];
- place call, gain 20: −0.022 [−0.031, −0.014].

## Decision

**Neither rule ships**, because the BH call is what users act on:

- Rule A passes the declared gate, but it makes BH discoveries worse on exactly the short,
  two-sided sessions it was meant to help.
- Rule B removes the false discoveries but loses the power of short sessions.

What changes now:

- The plain p-value stays.
- The auROC and place-cell docs (Python README and the analysis modules) state:
  - the plain test's measured false-positive rates by session length and activity type;
  - that BH discoveries in short sessions where all cells may be untuned are unreliable on calcium.
- The PETH docs get the same statement once the PETH core is on main.

Next steps:

1. **A correlation-aware p-value floor.** The p-value floor of a shift test should be tied to the
   statistic's correlation time over shifts, not to the number of shuffles. Design task after the
   beta.
2. **A short-session warning** in the auROC and PETH workspaces.

## Reproduce

- The prototype is not in the repository.
- The sessions, plans and plain p-values are those of `auroc_eval` and `cabana_eval` on main, with
  the arguments of the tables and `--seeds 0-99 --shuffles 1000 --threads 4`. For example:

```bash
H=~/Projects/cala-data/runs/cleanup-2026-11-27/heavy.sh
(cd crates/cabana && cargo build --release --example auroc_eval --example cabana_eval)
B=crates/cabana/target/release/examples
$H $B/auroc_eval --seeds 0-99 --shuffles 1000 --threads 4 --duration-s 300 --speeds 5,5 \
  --groups 0:0:100 --regime markov --activity calcium --variants plain --out au_ca_300.tsv
$H $B/cabana_eval --seeds 0-99 --shuffles 1000 --threads 4 --duration-s 1200 \
  --groups 0:60,5:20,10:20,20:20 --regime markov --activity events --variants default \
  --out pl_ev_1200_pow.tsv
```

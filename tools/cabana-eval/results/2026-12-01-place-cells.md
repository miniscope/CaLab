# Place cells: calibration and power on simulated sessions (1 Dec 2026)

Question: is the place-cell analysis of `crates/cabana` (`place::analyze`) calibrated, and what power does
it have against field gain and session length, in the Markov-burst regime (closer to real data) and the
Poisson regime (robustness)? And, paired on the same sessions: interleaved-block stability against first
vs second half (D10), fixed against cross-validated smoothing, the smallest shift, and the min-p correction.

**Primary metric, declared before the runs:** the false-positive rate of each raw test (spatial information,
stability) on untuned cells at α = 0.05, as a mean over seeds with a 95 % t interval over seeds. Gate: the
interval covers α or sits below it, in every arm. Secondary: the rate at which planted cells are called
place cells (power), per gain and length.

Answer: **calibrated in every arm and variant** (both tests, both regimes, events
and calcium, 5 to 20 min). Power depends mostly on the regime: at the same mean rate, Markov bursts
need about four times the gain or session length of Poisson firing. The conjunction rule
(information and stability, each BH-corrected across cells) is limited by stability. Interleaved blocks
and first vs second half are equivalent on this simulator (it has no drift). Cross-validated smoothing
picks wide kernels on bursty data and costs power. Min-p across cells has no power at 500 shuffles.

## 1. Setup

Reproduce with `tools/cabana-eval/run_place.sh OUTDIR` (through the heavy-run wrapper; 3.6 min on 4
threads), then `python3 tools/cabana-eval/summarize.py OUTDIR/*.tsv`. Branch `feat/cabana-b1-place-cells`.

- **Session** (`simulate::SimSpec` defaults): 50 × 50 cm arena, 30 Hz, Ornstein-Uhlenbeck velocity
  (10 cm/s per axis, τ 1 s), reflecting walls, pauses (mean run 10 s, pause 2 s).
- **Cells** per seed: 60 untuned (gain 0) and 20 each at gains 5, 10, 20 (peak rate at the field centre =
  base × (1 + gain)); Gaussian fields of sd 6 cm, centres uniform; base rate log-normal around 0.5 Hz
  (log sd 0.5).
- **Regimes:** Markov bursts (0.3 s mean burst, 20 Hz inside, so 6 spikes per burst; the same mean rate
  as Poisson) and Poisson. **Activity:** spike counts per frame, or calcium (exponential decay 0.6 s,
  Gaussian noise sd 0.2 of one spike).
- **Analysis** (shipped defaults): 2.5 cm bins, speed ≥ 2 cm/s, occupancy ≥ 0.2 s per bin, Gaussian
  smoothing 3 cm, interleaved stability blocks of 30 s, smallest shift 20 s, BH across cells for each
  test, place cell = both corrected p < 0.05. 500 shuffles.
- 20 seeds per arm; every variant of a seed analyses the same session, so variants pair by seed.
  Intervals are over seeds: cells of one session share the trajectory and the shifts.

## 2. Metric definitions

- **Spatial information**: Skaggs, in **bits per unit of activity** (bits per event for event counts),
  `Σ p_i (λ_i/λ̄) log2(λ_i/λ̄)` over valid bins. Chosen over bits per second (`× λ̄`) because it does not
  change when the activity is scaled, so event counts, deconvolved amplitudes and ΔF/F give the same value,
  and it does not grow with the mean rate.
- **Stability**: Pearson correlation of the two halves' rate maps over bins valid in both (each half
  needs the minimum occupancy). Halves are interleaved blocks of 30 s by default (D10), or first vs second
  half. Both maps come from one shifted pass (the full map is the sum of the halves' sums).
- **Null**: circular shift of the activity against the behaviour, one plan shared by all cells; upper tail;
  p = (count ≥ observed + 1) / (n + 1).
- **Activity contract**: negative samples count as 0 (the calcium arm's noise below baseline), for the
  observed and every null map alike; Skaggs information is undefined for negative rates.

## 3. Calibration (untuned cells, raw p < 0.05, default variant)

| regime  | activity | length | information          | stability            | both raw             | place call (BH)       |
| ------- | -------- | -----: | -------------------- | -------------------- | -------------------- | --------------------- |
| Markov  | events   |  5 min | 0.053 [0.041, 0.066] | 0.046 [0.036, 0.055] | 0.015 [0.008, 0.022] | 0.001 [−0.001, 0.003] |
| Markov  | events   | 10 min | 0.038 [0.022, 0.055] | 0.054 [0.040, 0.068] | 0.010 [0.003, 0.017] | 0.002 [−0.001, 0.004] |
| Markov  | events   | 20 min | 0.056 [0.037, 0.075] | 0.046 [0.036, 0.056] | 0.017 [0.011, 0.022] | 0.005 [0.001, 0.009]  |
| Markov  | calcium  | 10 min | 0.050 [0.041, 0.059] | 0.049 [0.039, 0.059] | 0.014 [0.009, 0.019] | 0.003 [−0.000, 0.005] |
| Poisson | events   |  5 min | 0.053 [0.040, 0.065] | 0.048 [0.037, 0.060] | 0.014 [0.008, 0.021] | 0.005 [0.001, 0.009]  |
| Poisson | events   | 10 min | 0.045 [0.034, 0.056] | 0.048 [0.034, 0.063] | 0.013 [0.006, 0.020] | 0.007 [0.003, 0.012]  |
| Poisson | events   | 20 min | 0.057 [0.041, 0.074] | 0.048 [0.037, 0.058] | 0.022 [0.015, 0.028] | 0.008 [0.003, 0.014]  |
| Poisson | calcium  | 10 min | 0.051 [0.034, 0.068] | 0.042 [0.031, 0.054] | 0.015 [0.008, 0.022] | 0.007 [0.003, 0.011]  |

Every information and stability interval covers 0.05, here and in every other variant of the grid
(halves, cross-validated, no smoothing, other null seed, min-p, smallest shift 0.1 s and 60 s), except
one that sits below it (Poisson events, 5 min, halves, stability: 0.036 [0.022, 0.049]). No interval
lies above α. Under the
null the two tests are positively dependent: both pass on 1–2 % of untuned cells, not the 0.25 % of
independent tests. The conjunction is still below α (it is an intersection-union test). The false
discovery proportion among called cells is at most 0.008 in every default arm.

## 4. Power (planted cells called place cells, default variant)

| regime  | activity | length | info, gain 5 | info, gain 10 | info, gain 20 | place, gain 5 | place, gain 10 | place, gain 20 |
| ------- | -------- | -----: | -----------: | ------------: | ------------: | ------------: | -------------: | -------------: |
| Markov  | events   |  5 min |         0.21 |          0.48 |          0.77 |          0.00 |           0.08 |           0.21 |
| Markov  | events   | 10 min |         0.40 |          0.80 |          0.96 |          0.09 |           0.40 |           0.83 |
| Markov  | events   | 20 min |         0.69 |          0.96 |          1.00 |          0.34 |           0.82 |           0.99 |
| Markov  | calcium  | 10 min |         0.33 |          0.68 |          0.96 |          0.06 |           0.25 |           0.72 |
| Poisson | events   |  5 min |         0.89 |          0.98 |          1.00 |          0.63 |           0.89 |           0.95 |
| Poisson | events   | 10 min |         0.99 |          1.00 |          1.00 |          0.94 |           0.99 |           1.00 |
| Poisson | events   | 20 min |         1.00 |          1.00 |          1.00 |          1.00 |           1.00 |           1.00 |
| Poisson | calcium  | 10 min |         0.99 |          1.00 |          1.00 |          0.95 |           0.99 |           1.00 |

"info" is the raw information test at 0.05; "place" is the shipped call. Intervals are in the summary
output; half-widths are 0.02–0.08. Bursts carry about one sixth as many independent events as Poisson
spikes at the same rate, which is why the Markov arm needs a longer session for the same power.
The stability test, not information, limits the call.

## 5. Paired comparisons (variant − default, same seeds)

- **Stability split (D10).** First vs second half against interleaved 30 s blocks: false-positive rates
  equal (all intervals cover 0). Place-call power is equal or slightly lower for halves (Markov 5 min,
  gain 10: −0.033 [−0.064, −0.001]; Markov 20 min, gain 20: −0.025 [−0.039, −0.011]; Poisson 5 min,
  gain 5: −0.050 [−0.097, −0.003]; the other 21 of 24 place-power comparisons cover 0). The simulator has no drift, so this does not measure what the halves split is
  for (detecting maps that change over the session). Interleaved stays the default.
- **Cross-validated smoothing** picks the widest candidate (8 cm) on Markov events at 5 min and on
  Markov calcium, 6.8 cm on average at 10 min and 6 cm at 20 min, against field sd 6 cm, and loses power there (Markov calcium, gain 20: −0.18
  [−0.25, −0.11]; Markov events 10 min, gain 20: −0.05 [−0.09, −0.01]). On Poisson it picks 2–4 cm and
  changes nothing measurable. It predicts held-out activity, which is not the same goal as detecting
  tuning. Fixed 3 cm stays the default; cross-validation is an option.
- **No smoothing** loses most of the power (Markov events 10 min, gain 20: −0.67 [−0.75, −0.59]).
- **Smallest shift.** 0.1 s against 20 s keeps the calibration and costs power on Markov calcium (gain
  20: −0.18 [−0.29, −0.08]); 60 s changes nothing (all intervals cover 0). The smallest shift is a
  power setting, not a validity setting, on these sessions.
- **Min-p across cells** has zero power at 500 shuffles with 120 cells: the smallest of 120 null
  p-values per shuffle is almost always the floor 1/501, so no observed p can beat it. It needs
  `n_shuffles ≫ n_cells / α`; its false-positive rate is 0.
- **Null check** (same analysis, null seed 1 against 0): 17 of 18 paired intervals cover 0; one
  (Markov 10 min, information power at gain 5: −0.013 [−0.023, −0.002]) does not, about what 18
  intervals at 95 % give by chance.

## 6. Decisions and open questions

- Kept defaults: bits per event; interleaved 30 s blocks; fixed 3 cm smoothing; smallest shift 20 s;
  BH across cells per test; conjunction rule.
- Not built: an automatic smallest shift from the autocorrelation time. On these sessions the smallest
  shift changes power only, and 20 s and 60 s agree; a rule would add settings (multiple, cap) without a
  measured benefit.
- Open: a drift arm (fields that move or fade over the session) to measure the halves split; the
  candidate grid of cross-validated smoothing (8 cm is its edge on Markov data); whether min-p should be
  offered across cells at all, or only within a cell (states) where families are small.

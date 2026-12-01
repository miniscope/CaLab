# Place cells: calibration and power on simulated sessions (1 Dec 2026)

Question: is the place-cell analysis of `crates/cabana` (`place::analyze`) calibrated, and what power does
it have against field gain and session length, in the Markov-burst regime (closer to real data) and the
Poisson regime (robustness)? Does it stay calibrated when untuned cells drift in rate over the session or
follow running speed? And, paired on the same sessions: interleaved-block stability against first vs
second half (D10), the place call on information and stability against information alone, smoothing and
the smallest shift.

**Primary metric, declared before the runs:** the false-positive rate of each raw test (spatial information,
stability) on untuned cells at α = 0.05, as a mean over seeds with a 95 % t interval over seeds. Gate: the
interval covers α or sits below it, in every arm, the drift and speed arms included. Secondary: the rate at which planted cells are called place cells (power), per gain and length. Added after the runs: the place call (BH across cells) is judged by the false
discovery proportion (FDP) among called cells against 0.05, since its rate on untuned cells grows with the
share of planted cells.

Answer:

- **Calibrated on stationary untuned cells and under rate drift**, in both regimes, events and calcium, 5
  to 20 min. A rate drift of ±50 % around the mean over the session changes neither test.
- **Not calibrated for cells that fire at rest.** With speed modulation k = −1 (rate falls with running
  speed), the raw information test rejects 0.245 [0.199, 0.291] of untuned cells on Markov events and
  0.230 [0.194, 0.266] on Poisson events, five times α; on calcium 0.089 [0.072, 0.106] (Markov) and
  0.060 [0.045, 0.075] (Poisson). The stability test stays calibrated (0.048–0.053), so the shipped call
  (information and stability) keeps the FDP at 0.023 [0.011, 0.035] at most, but the information-only call
  calls 0.132 [0.094, 0.170] (Markov events) and 0.158 [0.123, 0.194] (Poisson events) of the untuned
  cells place cells, an FDP of 0.162 [0.124, 0.200] and 0.134 [0.108, 0.161], against a BH target of 0.05. Cells that fire more while running (k = +1) make the information test conservative.
- **Halves and interleaved blocks are equivalent under rate drift.** A multiplicative drift does not change
  the shape of a map, and the stability correlation is blind to scale, so this arm cannot show the split
  failing; a field that moves or fades is the arm that could (not built).
- **Power** depends mostly on the regime: Markov bursts need about four times the session length of Poisson
  firing for the same power. The shipped call follows the corrected stability test, the weaker of the two.

## 1. Setup

Reproduce with `tools/cabana-eval/run_place.sh OUTDIR` (through the heavy-run wrapper; 8.7 min on 4
threads, under 300 MB), then `python3 tools/cabana-eval/summarize.py OUTDIR/*.tsv`. Rerunning the Markov
events k = −1 arm on one thread gives a byte-identical TSV.

- **Session** (`simulate::SimSpec` defaults): 50 × 50 cm arena, 30 Hz, Ornstein-Uhlenbeck velocity
  (10 cm/s per axis, τ 1 s), reflecting walls, pauses (mean run 10 s, pause 2 s).
- **Cells** per seed: 60 untuned (gain 0) and 20 each at gains 5, 10, 20 (peak rate at the field centre =
  base × (1 + gain)); Gaussian fields of sd 6 cm, centres uniform; base rate log-normal around 0.5 Hz
  (log sd 0.5).
- **Regimes:** Markov bursts (0.3 s mean burst, 20 Hz inside, so 6 spikes per burst; the same mean rate
  as Poisson) and Poisson. **Activity:** spike counts per frame, or calcium (exponential decay 0.6 s,
  Gaussian noise sd 0.2 of one spike).
- **Modulated arms** (10 min, untuned cells unless stated): rate drift `--drift 1`, a linear ramp of the
  rate from 0.5 to 1.5 of its mean over the session or the reverse (sign random per cell), on untuned
  cells and on every cell; speed modulation `--speed-mod ±1`, rate × `max(0, 1 + k (v / v̄ − 1))` with v̄
  the session's mean speed (pauses included), so k = −1 fires most at rest and not at all above twice the
  mean speed. Both factors average 1, so the mean rate matches the plain arm; neither depends on position.
  In this simulator speed does not depend on position, so the speed arms test the moving mask and the
  shift null, not a speed map that varies across the arena.
- **Analysis** (shipped defaults): 3 cm bins, speed ≥ 2 cm/s, occupancy ≥ 0.2 s per bin, Gaussian
  smoothing 3 cm, interleaved stability blocks of 30 s, smallest shift 20 s, BH across cells for each
  test, place cell = both corrected p < 0.05, negative activity read as 0. 500 shuffles.
- Variants per session: `default`, `halves` (first vs second half stability), `info_only` (place call on
  corrected information alone); at 10 min events also `nosmooth` and `null_seed`; on calcium 10 min
  also smallest shifts 0.1 s and 60 s.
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
  observed and every null map alike, and the run reports how many were clipped; Skaggs information is
  undefined for negative rates.
- **FDP**: untuned cells among called cells, per seed (seeds with no call are left out).

## 3. Calibration (untuned cells, raw p < 0.05, default variant)

| regime  | activity | length | information          | stability            | both raw             | place call (BH)       | FDP                   |
| ------- | -------- | -----: | -------------------- | -------------------- | -------------------- | --------------------- | --------------------- |
| Markov  | events   |  5 min | 0.053 [0.041, 0.065] | 0.044 [0.033, 0.056] | 0.011 [0.005, 0.017] | 0.002 [−0.001, 0.004] | 0.010 [−0.005, 0.026] |
| Markov  | events   | 10 min | 0.037 [0.021, 0.054] | 0.061 [0.044, 0.077] | 0.012 [0.004, 0.019] | 0.001 [−0.001, 0.003] | 0.002 [−0.002, 0.005] |
| Markov  | events   | 20 min | 0.053 [0.034, 0.071] | 0.041 [0.030, 0.052] | 0.014 [0.007, 0.021] | 0.004 [0.001, 0.008]  | 0.006 [0.001, 0.011]  |
| Markov  | calcium  | 10 min | 0.053 [0.043, 0.062] | 0.041 [0.031, 0.051] | 0.015 [0.009, 0.021] | 0.003 [−0.000, 0.005] | 0.007 [−0.001, 0.014] |
| Poisson | events   |  5 min | 0.056 [0.043, 0.069] | 0.056 [0.044, 0.068] | 0.018 [0.011, 0.026] | 0.007 [0.001, 0.013]  | 0.008 [0.001, 0.015]  |
| Poisson | events   | 10 min | 0.045 [0.032, 0.058] | 0.047 [0.033, 0.060] | 0.015 [0.007, 0.023] | 0.008 [0.002, 0.014]  | 0.008 [0.002, 0.014]  |
| Poisson | events   | 20 min | 0.050 [0.037, 0.063] | 0.049 [0.040, 0.059] | 0.018 [0.013, 0.024] | 0.008 [0.004, 0.012]  | 0.008 [0.004, 0.012]  |
| Poisson | calcium  | 10 min | 0.053 [0.037, 0.068] | 0.045 [0.034, 0.056] | 0.015 [0.007, 0.023] | 0.006 [0.002, 0.010]  | 0.006 [0.002, 0.010]  |

Every information and stability interval covers 0.05 in these arms and in their `halves`, `nosmooth`,
`null_seed` and smallest-shift variants. None lies above α. Under the null the two tests are positively
dependent: both pass on 1–2 % of untuned cells, not the 0.25 % of independent tests. The conjunction is
still below α (it is an intersection-union test). The information-only call names 0.012–0.030 of the
untuned cells place cells in these arms, an FDP of 0.020–0.032, below 0.05.

## 4. Drift and speed (untuned cells modulated, 10 min, default variant)

| regime  | activity | arm      | information              | stability            | place call (BH)       | FDP, shipped call     | FDP, information only    |
| ------- | -------- | -------- | ------------------------ | -------------------- | --------------------- | --------------------- | ------------------------ |
| Markov  | events   | drift 1  | 0.052 [0.036, 0.067]     | 0.049 [0.039, 0.059] | 0.002 [−0.001, 0.004] | 0.004 [−0.002, 0.010] | 0.025 [0.012, 0.037]     |
| Markov  | events   | speed +1 | 0.007 [0.002, 0.011]     | 0.051 [0.038, 0.063] | 0.000 [0.000, 0.000]  | 0.000 [0.000, 0.000]  | 0.000 [0.000, 0.000]     |
| Markov  | events   | speed −1 | **0.245 [0.199, 0.291]** | 0.053 [0.040, 0.065] | 0.011 [0.005, 0.017]  | 0.023 [0.011, 0.035]  | **0.162 [0.124, 0.200]** |
| Markov  | calcium  | drift 1  | 0.056 [0.044, 0.068]     | 0.057 [0.046, 0.067] | 0.003 [−0.000, 0.005] | 0.007 [−0.001, 0.015] | 0.034 [0.020, 0.048]     |
| Markov  | calcium  | speed +1 | 0.033 [0.021, 0.044]     | 0.053 [0.041, 0.064] | 0.000 [0.000, 0.000]  | 0.000 [0.000, 0.000]  | 0.020 [0.009, 0.030]     |
| Markov  | calcium  | speed −1 | **0.089 [0.072, 0.106]** | 0.048 [0.034, 0.061] | 0.003 [−0.000, 0.005] | 0.006 [−0.001, 0.013] | **0.051 [0.037, 0.065]** |
| Poisson | events   | drift 1  | 0.048 [0.034, 0.061]     | 0.056 [0.044, 0.068] | 0.004 [−0.000, 0.008] | 0.004 [−0.000, 0.008] | 0.025 [0.015, 0.035]     |
| Poisson | events   | speed +1 | 0.002 [−0.001, 0.004]    | 0.053 [0.037, 0.069] | 0.000 [0.000, 0.000]  | 0.000 [0.000, 0.000]  | 0.000 [0.000, 0.000]     |
| Poisson | events   | speed −1 | **0.230 [0.194, 0.266]** | 0.050 [0.031, 0.069] | 0.017 [0.009, 0.024]  | 0.017 [0.009, 0.024]  | **0.134 [0.108, 0.161]** |
| Poisson | calcium  | drift 1  | 0.060 [0.044, 0.076]     | 0.046 [0.029, 0.062] | 0.010 [0.003, 0.017]  | 0.010 [0.003, 0.017]  | 0.027 [0.017, 0.037]     |
| Poisson | calcium  | speed +1 | 0.004 [0.001, 0.008]     | 0.037 [0.025, 0.050] | 0.000 [0.000, 0.000]  | 0.000 [0.000, 0.000]  | 0.000 [0.000, 0.000]     |
| Poisson | calcium  | speed −1 | 0.060 [0.045, 0.075]     | 0.048 [0.034, 0.061] | 0.009 [0.003, 0.015]  | 0.009 [0.003, 0.015]  | 0.028 [0.019, 0.037]     |

- **Rate drift** leaves both tests calibrated, with `halves` as with interleaved blocks (halves stability
  0.042–0.054). Drift on every cell instead of untuned cells only gives the same untuned rows; on planted
  cells it costs some power (Markov events, gain 20: 0.78 against 0.84) equally for both splits
  (halves − default: −0.015 [−0.056, 0.026]).
- **Rest-active cells (k = −1) fail the gate** on the information test in three of four arms. The place
  call is protected only because the stability test is calibrated there and the call needs both. The
  information-only call names 0.132 [0.094, 0.170] (Markov events) and 0.158 [0.123, 0.194] (Poisson
  events) of the untuned cells place cells.
- A hypothesis for the cause, not tested: the observed map uses moving frames only, where such a cell fires
  at about 0.8 of its mean rate against 2 at rest, and zero above twice the mean speed, while each shift
  moves rest activity into moving frames, so the null maps hold more events, and less information per
  event, than the observed one. Speed dependence within moving frames could also contribute. The opposite
  sign (k = +1, more events in the observed map than in the null maps) makes the test conservative, which
  is consistent with the hypothesis but does not rule out the alternative.
- `info_only` is only safe on cells whose activity does not depend on the moving state; the shipped
  conjunction is the rule that holds in every arm here.

## 5. Power (planted cells, default variant)

Each test corrected across cells (BH), and the shipped call (both corrected p < 0.05):

| regime  | activity | length | info, g 5 | info, g 10 | info, g 20 | stab, g 5 | stab, g 10 | stab, g 20 | place, g 5 | place, g 10 | place, g 20 |
| ------- | -------- | -----: | --------: | ---------: | ---------: | --------: | ---------: | ---------: | ---------: | ----------: | ----------: |
| Markov  | events   |  5 min |      0.07 |       0.28 |       0.60 |      0.03 |       0.10 |       0.26 |       0.02 |        0.08 |        0.24 |
| Markov  | events   | 10 min |      0.27 |       0.68 |       0.94 |      0.11 |       0.43 |       0.85 |       0.09 |        0.41 |        0.84 |
| Markov  | events   | 20 min |      0.58 |       0.93 |       1.00 |      0.33 |       0.81 |       0.98 |       0.31 |        0.80 |        0.98 |
| Markov  | calcium  | 10 min |      0.19 |       0.55 |       0.92 |      0.08 |       0.26 |       0.74 |       0.06 |        0.24 |        0.73 |
| Poisson | events   |  5 min |      0.84 |       0.98 |       0.99 |      0.68 |       0.89 |       0.97 |       0.66 |        0.89 |        0.97 |
| Poisson | events   | 10 min |      0.98 |       0.99 |       1.00 |      0.94 |       0.99 |       1.00 |       0.94 |        0.99 |        1.00 |
| Poisson | events   | 20 min |      1.00 |       1.00 |       1.00 |      1.00 |       1.00 |       1.00 |       1.00 |        1.00 |        1.00 |
| Poisson | calcium  | 10 min |      0.98 |       1.00 |       1.00 |      0.96 |       0.99 |       1.00 |       0.95 |        0.99 |        1.00 |

Means over 20 seeds; the summary output has the intervals (half-widths up to 0.09 for the place call).
The information-only call has the power of the corrected information column. The call tracks the
corrected stability test, which passes fewer planted cells than the corrected information test in every
Markov arm (gain 10, 10 min: 0.43 against 0.68). At the same mean rate, Markov bursts need much more data
than Poisson: Markov at 20 min and gain 10 (0.80) is about where Poisson is at 5 min and gain 10 (0.89).
A likely reason, not tested here, is that a burst of six spikes is one event in time, so bursts carry
about a sixth as many independent samples. Speed modulation and drift of the untuned cells change the
power of the shipped call on planted cells by at most 0.02, and of the information-only call by at most
0.03.

## 6. Paired comparisons (variant − default, same seeds)

- **Stability split (D10).** First vs second half against interleaved 30 s blocks: 71 of the 72 paired
  false-positive-rate intervals (four rates in each of 18 arms, drift and speed arms included) cover 0; the
  other is lower for halves (Markov events 20 min, place call: −0.004 [−0.008, −0.001]). Place-call power is equal or slightly lower for
  halves (Markov events 10 min, gain 20: −0.045 [−0.085, −0.005]; 20 min, gain 20: −0.023 [−0.037,
  −0.008]; the other comparisons cover 0). Interleaved stays the default.
- **Information only against the conjunction.** Power rises to the corrected information column (Markov
  events 10 min, gain 10: 0.68 against 0.41) at an FDP of 0.020–0.034 on stationary or drifting cells, but
  0.13–0.16 on rest-active cells (section 4).
- **No smoothing** loses most of the power (Markov events 10 min, gain 20: −0.65 [−0.73, −0.57]).
- **Smallest shift.** 0.1 s against 20 s keeps the calibration and costs power on Markov calcium (gain
  20: −0.23 [−0.33, −0.13]); 60 s changes nothing (all intervals cover 0). The smallest shift is a power
  setting, not a validity setting, on these sessions.
- **Null check** (same analysis, null seed 1 against 0): no paired interval of the false-positive rates
  excludes 0.
- From the earlier core at 2.5 cm bins, not rerun (the options are removed): cross-validated smoothing
  picked the widest candidate (8 cm) on Markov data and lost power there (Markov calcium, gain 20: −0.18
  [−0.25, −0.11]); min-p across cells had no power at 500 shuffles with 120 cells (it needs
  `n_shuffles ≫ n_cells / α`).

## 7. Decisions and open questions

- Kept defaults: bits per event; interleaved 30 s blocks; fixed 3 cm smoothing; smallest shift 20 s;
  BH across cells per test; place call = information and stability.
- Problem found: the information test is anti-conservative for rest-active cells (activity that falls
  with running speed). The conjunction rule hides it at the call level. Before offering information-only
  calls, or reporting the information p-value on its own, the cause needs testing (section 4). A candidate
  fix, if the moving mask is the cause: shift the activity within moving frames only (concatenate the
  moving frames, shift there) so the observed and null maps hold the same events. To measure with the
  k = −1 arms above.
- Sample-size floor (D11): `min_occupancy_s` per bin, in seconds, applied to the full map and to each
  stability half separately; a correlation needs at least 3 bins valid in both halves.
- Negative samples are read as 0 and counted. The PI should confirm this contract for continuous traces;
  the alternative is to require non-negative input (CaDecon's events) and refuse traces.
- Not tested: fields that move or fade over the session (the arm that could separate halves from
  interleaved blocks), and speed that depends on position (an animal that runs along walls and rests in
  corners).
- Not built: an automatic smallest shift from the autocorrelation time. On these sessions the smallest
  shift changes power only, and 20 s and 60 s agree.

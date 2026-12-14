# Bout shuffle for auROC: calibration (2026-12-11)

`auroc_eval`, 20 seeds, 1000 shuffles, 1200 s unless noted. State 1 vs rest. `bs<G>`: the bout
shuffle with a gap of G s between moved bouts; `plain` / `b2`: the circular shift (calcium with a
2 s time bin); `s2`: speed bands of 2 cm/s. Rates are raw p < 0.05 over cells and seeds; columns
are cell groups by state gain `g` and speed gain `v` (g0/v0: untuned, the null).

No speed confound (equal mean speeds; cells: 60 untuned, 20 each at gains −0.5, 0.5, 1, 2):

| Arm                  | Null        | g0 (FPR)      | g−0.5      | g0.5        | g1          | g2    |
| -------------------- | ----------- | ------------- | ---------- | ----------- | ----------- | ----- |
| markov events        | plain       | 0.068         | 0.520      | 0.343       | 0.752       | 0.980 |
| markov events        | bs2         | 0.066         | 0.520      | 0.330       | 0.733       | 0.978 |
| markov events        | bs0 / bs5   | 0.068 / 0.066 | 0.51       | 0.34        | 0.74 / 0.73 | 0.98  |
| markov events, 600 s | plain       | 0.052         | 0.338      | 0.253       | 0.527       | 0.870 |
| markov events, 600 s | bs2         | 0.050         | 0.333      | 0.235       | 0.502       | 0.863 |
| poisson events       | plain / bs2 | 0.048 / 0.053 | 1.0        | 1.0         | 1.0         | 1.0   |
| markov calcium       | b2          | 0.057         | 0.438      | 0.375       | 0.735       | 0.975 |
| markov calcium       | b2_bs2      | 0.049         | 0.300      | 0.270       | 0.545       | 0.912 |
| poisson calcium      | b2 / b2_bs2 | 0.053 / 0.054 | 1.0 / 0.98 | 0.98 / 0.90 | 1.0         | 1.0   |

Speed confound (markov events; cells: 30 untuned, 60 speed-only, 20 + 20 state + speed):

| Speeds | Null   | g0/v0 | speed-only (FPR) | g1    | g2    |
| ------ | ------ | ----- | ---------------- | ----- | ----- |
| 4/6    | plain  | 0.075 | 0.217            | 0.945 | 0.995 |
| 4/6    | bs2    | 0.077 | 0.214            | 0.955 | 0.995 |
| 4/6    | s2     | 0.077 | 0.033            | 0.685 | 0.943 |
| 4/6    | bs2_s2 | 0.073 | 0.074            | 0.787 | 0.978 |
| 3/7    | plain  | 0.075 | 0.556            | 0.990 | 1.000 |
| 3/7    | bs2    | 0.077 | 0.539            | 0.990 | 1.000 |
| 3/7    | s2     | 0.062 | 0.040            | 0.627 | 0.930 |
| 3/7    | bs2_s2 | 0.082 | 0.113            | 0.833 | 0.975 |

## What this shows

- On untuned cells the bout shuffle is calibrated as well as the circular shift (0.05 to 0.08),
  and the gap between moved bouts changes nothing.
- On events it has the circular shift's power. On calcium in the markov regime it has less
  (0.55 against 0.74 at gain 1).
- Like the circular shift, it does not remove a speed confound: moved bouts leave their speeds
  behind. With speed bands it keeps more power than the circular shift with bands, but lets more
  speed-only cells through (0.07 to 0.11 against 0.03 to 0.04).
- The circular shift stays the default; the bout shuffle is the null for asking whether the
  timing of the bouts matters with each cell's own time course intact.

Runs: `--groups 0:0:60,0.5:0:20,1:0:20,2:0:20,-0.5:0:20 --speeds 5,5` with `--regime
{markov|poisson}`, events `--variants plain,bs2,bs0,bs5`, calcium `--variants b2,b2_bs2`, and
`--duration-s 600 --variants plain,bs2`; confound `--groups 0:0:30,0:10:60,1:10:20,2:10:20
--speeds {4,6|3,7} --variants plain,bs2,s2,bs2_s2`.

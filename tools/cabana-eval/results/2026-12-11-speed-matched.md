# Speed-matched null for auROC: tolerance calibration (2026-12-11)

`auroc_eval`, markov regime, 1200 s, 20 seeds, 1000 shuffles. Cells: 30 untuned, 60 that follow
speed only (the null), 20 + 20 tuned to state 1 with gain 1 and 2 (plus speed). State 1 vs rest.
Speed is the state's mean plus slow noise (SD 4 cm/s), so speed varies within states and the
confound is partial. Calcium runs use a 2 s time bin. `m<T>`: speed-matched, mean-difference
tolerance T (the framework recipe uses 0.5); `k<T>`: KS tolerance; `s2`: speed bands of 2 cm/s.

Raw p < 0.05 rates, averaged over the seeds where the comparison was tested.

| Data    | Speeds | Null             | Tested | FPR speed-only | FPR untuned | Power, gain 1 |
| ------- | ------ | ---------------- | ------ | -------------- | ----------- | ------------- |
| events  | 5/5    | plain            | 20/20  | 0.053          | 0.075       | 0.735         |
| events  | 5/5    | every m and k    | 20/20  | 0.053          | 0.072–0.075 | 0.73          |
| events  | 4/6    | plain            | 20/20  | 0.217          | 0.075       | 0.945         |
| events  | 4/6    | s2               | 20/20  | 0.033          | 0.077       | 0.685         |
| events  | 4/6    | m0.5             | 20/20  | 0.217          | 0.075       | 0.945         |
| events  | 4/6    | m0.25            | 20/20  | 0.184          | 0.095       | 0.932         |
| events  | 4/6    | m0.15            | 15/20  | 0.324          | 0.269       | 0.887         |
| events  | 4/6    | k0.05            | 7/20   | 0.493          | 0.471       | 0.893         |
| events  | 3/7    | plain            | 20/20  | 0.556          | 0.075       | 0.990         |
| events  | 3/7    | s2               | 20/20  | 0.040          | 0.062       | 0.627         |
| events  | 3/7    | m0.5             | 20/20  | 0.493          | 0.085       | 0.985         |
| events  | 3/7    | m0.35            | 15/20  | 0.562          | 0.331       | 0.983         |
| events  | 3/7    | m0.25 or tighter | ≤ 1/20 |                |             |               |
| calcium | 4/6    | b2               | 20/20  | 0.205          | 0.062       | 0.912         |
| calcium | 4/6    | b2_s2            | 20/20  | 0.065          | 0.057       | 0.742         |
| calcium | 4/6    | b2_m0.5          | 20/20  | 0.197          | 0.063       | 0.912         |
| calcium | 4/6    | b2_m0.25         | 20/20  | 0.314          | 0.252       | 0.905         |
| calcium | 3/7    | b2               | 20/20  | 0.525          | 0.062       | 0.972         |
| calcium | 3/7    | b2_s2            | 20/20  | 0.092          | 0.058       | 0.765         |
| calcium | 3/7    | b2_m0.5          | 20/20  | 0.565          | 0.253       | 0.965         |

## What this shows

- No tolerance controls the confound. At 0.5 the null keeps nearly every shift and is the plain
  circular shift. Tighter tolerances keep few shifts or none, and before they remove the speed
  false positives they stop testing the comparison.
- When few shifts pass, the null makes untuned cells false positives too (FPR up to 0.47 at
  4/6, k0.05). The likely cause: the kept shifts are few and are reused to fill the shuffles, so
  the null has a handful of distinct values and the p-values are not valid. The framework reuses
  them the same way (at random).
- A circular shift cannot carry a state's speed with it when speed is set by the state, so
  under this kind of confound there is little for the matching to find.
- Speed bands (`s2`) bring the speed-only FPR to 0.03–0.09 at a cost of 0.2–0.3 in power.

Runs: `auroc_eval --seeds 0-19 --shuffles 1000 --duration-s 1200 --regime markov
--groups 0:0:30,0:10:60,1:10:20,2:10:20 --speeds {5,5|4,6|3,7}` with `--activity events
--variants plain,s2,m0.5,m0.35,m0.25,m0.15,k0.15,k0.1,k0.05` and `--activity calcium
--variants b2,b2_s2,b2_m0.5,b2_m0.25,b2_m0.15,b2_k0.1`.

## With no shift reused

The tolerances that went wrong above kept 130 to 430 distinct shifts per seed and reused them to
fill 1000 shuffles; a seed whose kept shifts filled the shuffles without reuse called untuned
cells at 0.07. The same runs with no reuse allowed (`d1000`: while fewer distinct shifts than
the shuffles pass, the behavior that passes fewest is left out and not tested). Rerun 2026-12-14
after a fix: before it, a search that ran out of shifts tested nothing instead of leaving one
behavior out. The fix added m0.25 one seed, m0.15 four, and m0.35 at 3/7 two.

| Data    | Speeds      | Null                       | Tested | FPR speed-only | FPR untuned | Power, gain 1 |
| ------- | ----------- | -------------------------- | ------ | -------------- | ----------- | ------------- |
| events  | 4/6         | m0.35_d1000                | 20/20  | 0.207          | 0.078       | 0.948         |
| events  | 4/6         | m0.25_d1000                | 20/20  | 0.182          | 0.087       | 0.927         |
| events  | 4/6         | m0.15_d1000                | 7/20   | 0.169          | 0.133       | 0.843         |
| events  | 4/6         | k0.1_d1000                 | 20/20  | 0.182          | 0.093       | 0.930         |
| events  | 4/6         | k0.05_d1000                | 0/20   |                |             |               |
| events  | 3/7         | m0.35_d1000                | 8/20   | 0.427          | 0.129       | 0.969         |
| events  | 3/7         | m0.25 or tighter, any k    | 0/20   |                |             |               |
| calcium | 4/6 and 3/7 | b2 with m0.25, m0.15, k0.1 | 0/20   |                |             |               |

Without reuse the untuned FPR stays near the plain shift's (0.075) except where only a few
seeds pass (0.13 on 7 seeds, 0.13 on 8), where the kept shifts are likely close to one another.
`speed_match_min_distinct` therefore defaults to 1000, the default number of shuffles: no shift
is reused. The speed-only FPR is still not controlled.

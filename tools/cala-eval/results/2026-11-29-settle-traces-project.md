# Final settle on factors: traces by projection (29 Nov 2026)

Question: on a recording's factor run (the default since v2.23.0) the Final settle is 22 % slower than on the file
(197 s against 162 s on the workshop recording, `2026-11-29-factors-default.md`). Does taking the settle's trace
solve from the factors, as Extract does (`WindowProjector`), make it faster without changing results beyond
rounding?

Sections 1 and 2 were committed before any scored run.

## 1. Plan

### Where the settle's time goes (today's `main`, from the factors-default note's Chrome runs)

`settle_ports.py` on D1/D2 (factors) and R1/R2 (file) of `~/Projects/cala-data/runs/factors-default/chrome/`,
ms per settle frame:

| part                               |          D1 / D2, factors |             R1 / R2, file |
| ---------------------------------- | ------------------------: | ------------------------: |
| look-back: read                    |               0.05 / 0.05 |               0.18 / 0.17 |
| look-back: rebuild / preprocess    |               3.63 / 3.54 |               3.61 / 3.50 |
| look-back: trace solve             |               5.24 / 5.24 |               4.35 / 4.30 |
| look-back busy share               |             82.6 / 82.2 % |             90.7 / 88.7 % |
| slow worker busy (of it `observe`) | 7.55 / 7.41 (4.12 / 3.91) | 6.37 / 6.38 (3.56 / 3.46) |
| slow worker idle                   |               3.41 / 3.49 |               2.62 / 2.61 |
| wall                               |             10.96 / 10.91 |               8.99 / 8.99 |
| settle visit jobs per frame        |             0.402 / 0.403 |             0.406 / 0.402 |

- The look-back worker is the limit on factors: 9.0 ms busy per frame against the slow worker's 7.5. One request is
  out at a time (`settleNextFor`): the next goes out when the slow worker starts on an answer, so the two overlap
  but the slower one sets the pace.
- The settle's `observe` reads pixel frames (residual score, reservoir, footprint statistics), so the rebuild stays
  in this change; only the trace solve can come from the factors. If the solve drops from 5.2 ms to about 2 ms, the
  look-back worker falls below the slow worker, which becomes the limit (estimate: 7.5–8.5 ms per frame, a settle of
  about 135–155 s instead of 197 s).
- Visits are earned per settle frame (`SETTLE.visitRate` 0.4), so they do not fall when the settle runs faster.

### What changes

`settle.on_factors.traces: rebuild | project` (params, `x-level: internal`; `qc_eval --settle-traces`;
`?debug&settletraces=` over it for measurement).

- `rebuild` (main's path): the solve sums the rebuilt frame's pixels (`TraceEngine::process_into`).
- `project`: `SeededProjection` (`compress/project.rs`) projects the solve's sums from the window's factors with a
  `WindowProjector` built per window and library, and `TraceEngine::process_seeded` solves them. The frame is still
  rebuilt for `observe`.
- **Pixels without data.** On the workshop recording every factor window has a pixel without data under some cell's
  sums (registration borders; the factors-default note, section 5), so Extract's rule (a whole window on rebuilt
  frames) would leave nothing to project. `process_seeded` instead takes from the rebuilt frame only the sums such a
  pixel reaches (the cells `process_into` refills, every moat block, a basis model's sums) and the rest from the
  projections; the fill and its passes are `process_into`'s.
- The app's look-back worker builds a new engine per library in both arms (a cold start at each swap, as `main`),
  and `qc_eval` keeps one warm engine in both arms (as `main`).

### Arms and data

- `qc_eval` of this branch, the shipped app arm of the factors-default note (`factors_default.sh`'s `ARM`), settle
  and Extract on Discover's factors, `--settle-traces rebuild` (`R`) against `project` (`P`), same slow seed 1:
  `settle_traces.sh pair`. Discover is the same in both (`footprints_settle0.bin` byte-identical, checked).
- Sims `v3_static` and `v3_motion`, seeds 5–9, 9,600 frames (`--motion` on `v3_motion`).
- Scored with `factors_default_score.py sims`, whose `F` is `P` here and `R` is `R` (the script's "settle on
  factors" and "on the file" columns read "project" and "rebuild").
- Attribution and agreement on real data: the workshop recording, 4,800 frames, both arms (`probe.sh` in the raw
  folder).
- App: headed Chrome on the real GPU, workshop recording, Max, `memory-measure.mjs --single --headed --lookback
--extract`, `?debug&settletraces=rebuild` (A) and `=project` (B), order A B A B, the machine quiet (UI.lock and
  all four heavy slots held, as `chrome_quiet.sh`).

### Identity gate

`qc_eval` of `main` (`e39b0bcf`) and of this branch with the default (`rebuild`), `v3_motion_s6`, 2,400 frames, the
factor-settle command with `--extract-factors`: every output file identical after `cmp_runs.py`'s wall-time mask.

## 2. Decision rule (written before scoring)

1. **Agreement.** `qc_eval`'s `project` arm also solves every 25th settle frame on the pixels from the same engine
   state (a clone) and reports the largest `|Δ trace|` over the frame's cells divided by the frame's largest trace,
   maximised over the checked frames. Passes when that is at most **1e-4** in every `P` run (ten sims and the
   workshop probe).
2. **Paired sims.** For each of `v3_static` and `v3_motion` (five sims each), the 95 % t-CI of the paired difference
   `P − R` covers 0 on every settle-size measure of `settle_size.py`: light left out, excess on a neighbour's core,
   core shape error, footprint r, each on all matched cells and on the dim third (16 intervals), plus recall and the
   unmatched share (expected 0: the settle freezes the cell set). Trace r (Extract on the file after each settle) and
   close-pair crosstalk are reported, not gated.
   - Sixteen intervals at 95 % will exclude 0 by chance now and then even when the arms differ only by rounding (all
     cover with probability about 0.44 if they were independent). An interval that excludes 0 fails the rule as
     written; it is then reported against the margins of the factors-default note (section 2 there), and the PR
     stays a draft for the PI to judge.
3. **Speed.** Both `project` settles in headed Chrome are shorter than both `rebuild` settles (Final settle seconds
   from the in-page probe), with settle visit jobs per frame within 2 % between the arms.

All three pass: the default becomes `project` in this PR and a follow-up deletes `rebuild` (its engine path stays,
since Discover and Extract use it; the params choice, the `qc_eval` arm and `?debug&settletraces` go). Any fails:
`project` is deleted instead.

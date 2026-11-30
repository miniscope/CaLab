# The Final settle on factors: where the trace solve's time goes, and a faster fill of missing pixels (29 Nov 2026)

Question (SVD plan, PR C): on a recording's factor run the Final settle is 22 % slower than on the file (197 s
against 162 s on the workshop recording, `2026-11-29-factors-default.md`). Does taking the settle's trace solve
from the factors, as Extract does (`WindowProjector`), make it faster?

Answer: **not by projection.** On real recordings the trace solve's cost is the bookkeeping of pixels without data,
which both routes share; projecting the sums saves 7–10 %. A bit-identical change to that bookkeeping removes most
of the cost on every route that solves frames with missing pixels. This note's change is that, not projection.

Sections 1 and 2 were committed before the Chrome runs and the `qc_eval` identity runs. The probe, the profile and
the synthetic bench of section 1 were run first and are what the plan is built on.

## 1. What was measured before the change

### Attribution (today's `main`, the factors-default note's Chrome runs)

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

The look-back worker is the limit on factors (9.0 ms busy per frame against the slow worker's 7.5): one request is
out at a time, the next goes out when the slow worker starts on an answer, so the slower of the two sets the pace.
The rebuild must stay while the settle's `observe` reads pixel frames (PR B/D of the plan), so only the 5.2 ms solve
was in reach.

### Projection, built and measured (local branch `perf/settle-traces-project`, not shipped)

`settle.on_factors.traces: project` took the solve's sums from the factor window (`WindowProjector`) and, for the
sums a pixel without data reaches, from the rebuilt frame (a new `TraceEngine::process_seeded`): on the workshop
recording every factor window has such pixels (registration borders; factors-default note, section 5), so Extract's
rule of solving a whole window on rebuilt frames would have left nothing to project.

`qc_eval`, workshop recording, 4,800 frames, settle on factors, one run per arm on a loaded machine:

| arm       | solve, ms per frame (native) | frames with pixels without data | cells summed on pixels there | largest gap to the pixel solve (192 frames checked, same engine state) |
| --------- | ---------------------------: | ------------------------------: | ---------------------------: | ---------------------------------------------------------------------- |
| `rebuild` |                         1.61 |                               — |                            — | —                                                                      |
| `project` |                         1.49 |                  4,800 of 4,800 |                       10.0 % | 2.7e-5 of the frame's largest trace                                    |

The traces agree, but the solve is only 7 % cheaper. A synthetic bench (600 × 600 px, 800 cells, ring background, a
6 px band without data at the border, 14,256 px) showed why: the pixel solve took 9.3 ms per frame and the projected
one 9.0 ms. Both spend it in the fill of missing pixels (`TraceEngine::process_into`'s expectation-maximisation),
not in the sums:

- `mark_cells` tests every cell's box against every missing pixel: cells × missing pixels per frame (800 × 14,256);
- `predict_missing` walks the support of every active cell, although only cells whose box holds a missing pixel can
  write to one.

Neither depends on where the sums come from, and both are on every route that solves frames with missing pixels:
Discover's trace worker (registered frames), look-back, the Final settle on the file or on factors, and Extract on
rebuilt frames.

### The change

- `mark_cells` counts missing pixels per box from a summed-area table of the missing pixels (one pass over the frame,
  then four reads per cell). The test is the same boolean as before.
- `predict_missing` skips the support of a cell with no missing pixel in its box. Such a cell adds nothing to a
  missing pixel; the cells that do add in the same order as before.

Both are bit-identical by construction. Synthetic bench, ms per frame (native, one thread):

| band without data | missing px | pixel solve before | pixel solve after | projected, after |
| ----------------: | ---------: | -----------------: | ----------------: | ---------------: |
|              6 px |     14,256 |               9.26 |              2.62 |             2.36 |
|              2 px |      4,784 |                  — |              2.51 |             2.20 |
|             12 px |     28,224 |                  — |              3.33 |             3.04 |

With the change, projection would save a further 0.3 ms per frame natively, about 10 %. Once the solve is this cheap
the look-back worker should drop below the slow worker (rebuild 3.6 ms + solve), which then sets the pace, so a
further saving on the look-back side does not reach the wall. Projection is therefore not proposed; it becomes worth
revisiting only when PR B/D take the rebuild off the look-back worker.

## 2. Gates (written before the identity runs and the Chrome runs)

1. **Bit-identity.** `qc_eval` of `main` (`a16c23d0`) and of this branch, run side by side, `--slow-seed` fixed, the
   app's shipped arm (`factors_default.sh`'s `ARM`, `--motion`): `v3_motion_s6`, 2,400 frames, settle and Extract on
   factors; the same with the settle on the file; and the workshop recording, 6,000 frames, on factors (a wide border
   band and several hundred cells). Every output file identical after `cmp_runs.py`'s wall-time mask. The settle's wall
   time of each pair is reported (same load, not a gate).
2. **Speed, app.** Headed Chrome on the real GPU, workshop recording, Max, `memory-measure.mjs --single --headed
--lookback --extract`, the default (factors), fresh profile per run, the machine quiet (UI.lock and all four heavy
   slots held). Order A B A B, A = `main` (`a16c23d0`, its own worktree), B = this branch. Passes when both B Final
   settles are shorter than both A settles, with settle visit jobs per frame within 2 % between the arms. Discover's
   and Extract's seconds are reported (they run the same code), not gated.

## 3. Identity (gate 1)

`cmp_runs.py` on each pair (`main` `a16c23d0` against the change, same load): every output file is identical after the
wall-time mask; only `run.log` differs, in timings.

| case                                      | files compared | settle wall, `main` | settle wall, change |
| ----------------------------------------- | -------------: | ------------------: | ------------------: |
| `v3_motion_s6`, 2,400 frames, factors     |             32 |              27.2 s |              26.6 s |
| `v3_motion_s6`, 2,400 frames, file        |             29 |              32.2 s |              32.2 s |
| workshop recording, 6,000 frames, factors |             35 |              72.6 s |              73.3 s |

**Gate passes.** Natively the settle wall does not move: on real data the fill's bookkeeping is far smaller than in the
synthetic bench (the probe's whole solve was 1.6 ms per frame). The bench's 3.5x on the solve does not transfer to
`qc_eval`.

## 4. Chrome (gate 2)

Headed Chrome, real GPU, workshop recording, Max, factors, quiet machine (load 2.5-6), order A1 B1 A2 B2; A = `main`
(wasm `3191b0b8`), B = the change (wasm `41865193`). `settle_ports.py`:

| run | Discover s | settle s | settle fps | visit jobs per frame | cells | look-back solve, ms per frame | look-back rebuild, ms per frame | slow busy, ms per frame |
| --- | ---------: | -------: | ---------: | -------------------: | ----: | ----------------------------: | ------------------------------: | ----------------------: |
| A1  |        138 |      188 |       95.8 |                0.402 |   793 |                          5.02 |                            3.67 |                    7.13 |
| B1  |        139 |      179 |      100.3 |                0.404 |   776 |                          4.89 |                            3.48 |                    6.61 |
| A2  |        136 |      185 |       97.2 |                0.406 |   793 |                          5.13 |                            3.46 |                    6.80 |
| B2  |        140 |      175 |      103.0 |                0.404 |   792 |                          4.54 |                            3.53 |                    6.69 |

**Gate passes as written:** both B settles (179, 175 s) are shorter than both A settles (188, 185 s), about 5 %, and
visit jobs per frame are within 1 %. Discover is unchanged. The effect is small: the look-back solve went from 5.0-5.1
to 4.5-4.9 ms per frame. B1 ended Discover with 776 cells against 793 and Max runs do not repeat, so part of B1's gain
is confounded; B2 (792 cells) shows the same direction. Extract's seconds were not scored. The look-back worker is
still the limit (about 8.5 ms busy against the slow worker's 6.7).

## Verdict

- The change is bit-identical (three cases) and shortens the Final settle on factors by about 5 % in Chrome (four runs,
  two per arm). It is a small, safe win; the synthetic bench's 3.5x on the solve is a ceiling for borders much wider
  than the workshop recording's, not what the app sees.
- It replaces the planned "PR C: settle traces by projection". Projection was built and measured (2.7e-5 agreement,
  7 % cheaper solve) and dropped; branch `perf/settle-traces-project` is kept for the record, not for merge.
- What would move the settle further: PR B/D (frames only where `observe` needs them, taking the rebuild off the
  look-back worker) or a second look-back worker.

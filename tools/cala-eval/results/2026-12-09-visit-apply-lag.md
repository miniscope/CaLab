# The frame-indexed schedule's visit apply lag (9 Dec 2026)

## Question

On the frame-indexed schedule a recording's slow worker applies each visit result a fixed number of
frames after handing the visit out, and waits at that batch end if the result is late. At 16 frames
workshop CA1's Discover took 1.55x main's at Max. How long should the visit lag be for the best
speed with no loss of quality, and do more visit workers help?

## Setup

- App: PR branch `feat/cala-frame-indexed-schedule` with the visit lag split from the look-back lag
  (`VISIT_APPLY_LAG_FRAMES`; look-back stays at 16 frames) and `VISIT_SLOTS = lag / 2`. Main is
  `de8baf17`. Constants and the visit-worker cap were set per run in one measurement tree; at lag
  16 with 8 slots it reproduces the previous branch's libraries bit for bit.
- Headed Chrome, Metal GPU, an 18-core Mac, one run at a time, 4 visit workers unless stated.
  `apps/cala/scripts/memory-measure.mjs --single --headed [--extract]`, Look-back Off, Max.
  Niced `qc_eval` jobs (two) ran in the background during every run, both arms alike.
- No `--detlog` in timed runs: it hashes every 11.5 MB batch on the slow worker (about 15 s per
  workshop run), and on main that load changes how many batches are dropped and so the result.
- Recordings: workshop CA1 (23,711 frames, 600 x 600, 19.8 fps) and a hippocampal recording
  (17,879 frames, 600 x 600, 29.8 fps).
- Times from the run record: live Discover = Discover start to Final settle start. QC is Extract's
  (`qc_basis` extract) in runs with Extract. Determinism by digests of the final library and of
  Extract's output.

## Results

Workshop CA1:

| run                 |  live Discover s |   Final settle s | barrier wait s | visits / observed frame |         cells |         QC pass |
| ------------------- | ---------------: | ---------------: | -------------: | ----------------------: | ------------: | --------------: |
| main (3 runs)       | 97.3, 98.4, 99.7 | 62.4, 60.3, 67.1 |              - |                   0.199 | 752, 752, 783 | 713, 707, (721) |
| lag 16 (2 runs)     |     151.0, 150.2 |       65.7, 65.5 |             72 |                   0.150 |           749 |             715 |
| **lag 32** (2 runs) | **117.3, 118.2** |       68.1, 68.2 |             32 |                   0.150 |           768 |             728 |
| lag 48              |             96.7 |             60.5 |            7.5 |                   0.146 |           673 |             642 |
| lag 64              |              276 |             52.6 |            0.3 |                   0.130 |           627 |             594 |

Hippocampal recording:

| run                 |  live Discover s |   Final settle s | barrier wait s | visits / observed frame |         cells |       QC pass |
| ------------------- | ---------------: | ---------------: | -------------: | ----------------------: | ------------: | ------------: |
| main (3 runs)       | 56.0, 55.8, 56.9 | 23.2, 22.7, 24.0 |              - |                   0.200 | 351, 326, 341 | 345, 320, 335 |
| lag 16              |             62.8 |             26.5 |           13.6 |                   0.150 |           339 |           335 |
| **lag 32** (2 runs) |   **56.7, 58.7** |       22.8, 23.2 |            2.0 |                   0.150 |           326 |           321 |
| lag 64              |             58.7 |             18.4 |              0 |                   0.136 |           288 |           280 |

(Main's third workshop run had no Extract: its QC is on the live basis.)

- **Lag 32 is the choice.** It delivers the visit target exactly, the hippocampal Discover and Final
  settle match main, workshop goes from 1.55x main to 1.20x, and cells and QC are inside main's own
  spread on both recordings (workshop main 752 to 783, hippocampal main 326 to 351).
- **Past 32 frames visits are lost.** No visit goes out on a zone that overlaps one out, and the
  engine banks at most `VISIT_BANK_FRAMES` (16) frames of credit, so with about 0.15 x lag visits
  out a 600 x 600 field often has nothing free to hand out and the credit lapses: 0.146 visits per
  frame at 48, 0.130 at 64, with 12 % and 18 % fewer cells. At 64 the visit-rate governor also read
  the delayed applies as a shortfall and slowed the frame loop to its 2 fps floor (242 s held).
- **A lag in seconds would be worse:** a visit's cost does not depend on the frame rate, and at
  60 fps 1 s of recording is already 60 frames.

Determinism at lag 32 (workshop): two repeats, a 60 fps throttle, 2, 4, 6, 8 and 12 visit workers,
and a build with the stage timers all end with the same final library; the Extract digests of the
repeats match. The hippocampal repeats match too.

Visit workers at lag 32 (workshop, live Discover s): 2: 129.7; 4: 117.3, 118.2; 6: 115.9;
8: 120.2; 12: 117.3. Beyond 4 nothing changes: about 0.15 x 32 = 5 visits are out at once, so a
sixth worker and above sit idle, and the 31 s of barrier waits that remain are single visits
taking longer than 32 frames of the loop, not queueing.

Where the frame loop's time goes (workshop, lag 32): the trace worker's forward-buffer waits
(26 s) are the barrier waits (32 s) seen from the other side, since the slow worker acks no buffer
while it waits. The slow worker is busy about 75 s: `observe` 60.5 s (2.59 ms per frame), library
builds 7.9 s, visit hand-out 4.6 s, publish 1.4 s, visit apply 0.3 s. `observe` by stage (feature
`timing`, ms per frame): clusters 0.52, reservoir 0.48, fpstats 0.36, render 0.32, ledger 0.30,
scale 0.29, whiten 0.25, ncorr 0.05, probes 0.01. With no barrier waits Discover would be bound at
about 85 to 90 s by this and by the fast loop (about 265 fps).

Visit target (workshop, lag 32, Extract QC): 0.15: 768 cells, 728 pass; 0.16: 772, 737; 0.17: 732, 698. Main makes 0.157 to 0.168 visits per frame read (its cap is 4/3 of the target) without more
cells. The earlier "3.5 % fewer cells than main" compared against main runs with `--detlog`
(776, 778); main without it finds 752 to 783.

Look-back Standard with Extract (workshop, lag 32): live Discover 171.9 s (lag 16: 210 s), 777 cells,
744 pass.

## Conclusion

Set the visit apply lag to 32 frames with 16 visit slots; keep look-back at 16. Longer lags need an
engine change first (credit kept while due tiles are blocked by visits out), and more visit workers
help only once a longer lag puts more visits out at once.

Data and scripts: `~/Projects/cala-data/runs/frame-indexed` (`run2.sh`, `queue3.sh` to `queue5.sh`,
`summ2.py`, `slowprof.py`, `runs/`).

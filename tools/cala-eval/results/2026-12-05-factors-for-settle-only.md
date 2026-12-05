# Factors for the Final settle only: do they still pay for themselves? (5 Dec 2026)

Question: once Extract on a recording always reads the file (PR #746), factors serve only the Final settle (and
the optional History review). Do they still save more time than they cost? Factors cost Discover the per-frame
compression work and the run its factor files; they save the Final settle (the window engine over factors against
the frame engine over the file).

## Answer

Yes. On both datasets the planned route (Discover and the Final settle on factors, Extract on the file; PR #746)
is clearly shorter than the all-file route: **12–18 % shorter on Samara's Joint of 4** and **21–24.5 % shorter on
the workshop recording**. The lower end is what factors themselves buy: the Final settle's saving minus Discover's
cost. The upper end is measured on #746 itself and also includes an Extract on the file that ran faster there than
under `?factors=0` (section 3; not explained here), which a route without factors might not keep. Of what factors
save today, the Final settle's part is 97 s (Samara) and 92 s (workshop); Extract's part, which the planned route
gives up, is 208 s and 101 s.

| dataset                                      | all-file run, s |   settle saving | Extract saving (given up) |  Discover cost | planned, from arms 1 + 2 | planned, measured (arm 3) |
| -------------------------------------------- | --------------: | --------------: | ------------------------: | -------------: | -----------------------: | ------------------------: |
| Samara, Joint of 4 (71,508 frames, 29.8 fps) |           608.9 | 97.3 s (16.0 %) |          207.6 s (34.1 %) | 23.9 s (3.9 %) |         −73.4 s (12.1 %) |     **−109.5 s (18.0 %)** |
| workshop CA1 (23,711 frames, 19.8 fps)       |           402.1 | 91.6 s (22.8 %) |          100.6 s (25.0 %) |  8.9 s (2.2 %) |         −82.8 s (20.6 %) |      **−98.4 s (24.5 %)** |

Percentages are of the all-file whole run (Discover start to Extract end). Discover is 9.9 % (Samara) and 7.9 %
(workshop) longer on factors. "From arms 1 + 2" adds arm 2's Discover and settle to arm 1's Extract (settle saving minus Discover cost); arm 3
beats that estimate because its Extract on the file is 15–33 s faster than arm 1's (section 3). The
spread between runs of one arm (max − min of the whole run) is under 2 % of the all-file run on Samara and up to
8 % (31 s, the file arm) on the workshop recording, below the saving on both.

Costs besides time: about 2.8 GiB of factor files per Samara run and 1.5 GiB per workshop run (browser profile
3.1–3.2 and 1.7 GiB against 0.2–0.3 GiB on the file); about 0.3–0.7 GB more peak renderer memory (4.0–4.4 GB
against 3.6–3.8 GB, under the 6 GB budget); the Discover cost above; and a second Final settle engine (the window engine, its crop and its fallbacks)
to keep. Footprints from the settle on factors match the file's in count and in the Minian units they find, but
are slightly less repeatable (section 4).

**Recommendation: keep factors for recordings, for the Final settle.** They save 1.2–1.8 min per run (12–24.5 % of
the run) on both datasets for under 10 % on Discover, and the route stays a simple either/or: factors (default; settle on
factors, Extract on the file) or file (`?factors=0`; everything on the file), and Extract always reads the file.
Dropping factors for recordings would remove the window engine from the recording path and the storage, but
lengthen every recording's run by 12–25 %. It would become the better choice if the frame engine's Final
settle on the file got much faster (it is a quarter of the all-file run here), or if the settle-on-factors
repeatability gap of section 4 grew.

## 1. What ran

Code: main `8342f59d` (arms 1 and 2) and PR #746 at `53eb710a` (arm 3), each a worktree with
`npm run build:wasm` (release) and its own Vite dev server. Apple M5 Max (18 cores), 36 GB, Chrome 156, Metal
WebGPU, headed. Driver `tools/cala-eval/factors_settle_only.sh`, scorer `tools/cala-eval/factors_settle_only.py`.

- **Arm 1, all file:** `?factors=0`: Final settle (frame engine) and Extract read the file.
- **Arm 2, default today:** no factor flag: the GPU factor run, settle on the window engine over factors, Extract
  on factors.
- **Arm 3, planned:** PR #746 with no flag: settle on factors, Extract on the file.
- Every run: `memory-measure.mjs --lookback --headed`, defaults at Max, look-back on, Final settle Standard, the
  History review off (`config.resolved.factors.history_review: false` in every record; no `review` flag).
- **Samara:** the Joint of 4 (sessions `10_31_33`, `10_43_21`, `10_55_21`, `11_07_13`; 71,508 frames) from the
  verdict's APFS clones, one Joint step (`--project --mode joint`).
- **Workshop:** the prerecorded CA1 recording (23,711 frames, 600 × 600), read in place (`--single --extract`).
  It is the longest single recording at hand (the Minian demo is shorter).
- One discarded smoke run per dataset first (warm file cache). Arms alternate: Samara `file1 fac1 fac2 file2
file3 fac3`, workshop `fac1 file1 file2 fac2 fac3 file3`, then arm 3 and a replacement file run (below).

Stage times come from the export's `calab-run.json`: Discover = the `discover` stage's `started_at` to
`record.final_settle.started_at` (the stage record's end includes the settle); settle = `final_settle.started_at`
to `ended_at`; Extract = the `extract` stage record. The stages follow each other within 0.2 s. On the verdict's
stored runs this parser gives the verdict's numbers (settle within 3 s: the verdict timed the settle from 1 s
samples).

**Route checks (all runs passed):** arm 2 records say `settle_source: factors`, `final_settle.engine: window`,
Extract `source: factors`, and no `*_reason` (no fallback, the storage check passed); arm 1 records carry no source
and the frame engine. Arm 2's settle fed 26,400 frames (Samara, 44 windows, crop 112 px) and 17,400 (workshop,
29 windows, crop 86 px); arm 1's frame engine fed 26,816 and 17,792 frames.

**Exclusions.** A driver ticker checks every 5 s for laptop sleep (wall-clock gaps), other `qc_eval`, Playwright or
`memory-measure` jobs. `S-file1` ran while another agent's niced `qc_eval` (one thread) worked from 23:52 to the
run's end; its Discover is 11 s slower than the clean file runs. It is excluded and replaced by `S-file4` (run after
the queue, between the two Samara arm-3 runs). No run saw a sleep gap. The queue waited about 55 min for the
shared UI lock (another agent's check, itself waiting for the `qc_eval` job) before `S-fac1`.

## 2. Stage times

### Samara, Joint of 4

| run       | arm      | Discover s | settle s | Extract s | whole s | cells | profile GiB |
| --------- | -------- | ---------: | -------: | --------: | ------: | ----: | ----------: |
| `S-fac1`  | factors  |      266.3 |     55.2 |       9.5 |   331.2 |   419 |        3.16 |
| `S-fac2`  | factors  |      261.7 |     51.5 |       8.7 |   322.0 |   406 |        3.13 |
| `S-file2` | file     |      239.9 |    149.5 |     214.3 |   603.7 |   418 |        0.32 |
| `S-file3` | file     |      242.2 |    150.4 |     216.9 |   609.7 |   411 |        0.32 |
| `S-fac3`  | factors  |      268.3 |     52.9 |       9.0 |   330.2 |   415 |        3.17 |
| `S-file4` | file     |      242.5 |    151.7 |     218.9 |   613.2 |   408 |        0.29 |
| `S-file1` | file (x) |      252.8 |    149.4 |     222.9 |   625.2 |   399 |        0.29 |

| arm               | runs | Discover s          | settle s            | Extract s           | whole s             |
| ----------------- | ---: | ------------------- | ------------------- | ------------------- | ------------------- |
| all file          |    3 | 241.5 (239.9–242.5) | 150.6 (149.5–151.7) | 216.7 (214.3–218.9) | 608.9 (603.7–613.2) |
| factors (default) |    3 | 265.4 (261.7–268.3) | 53.2 (51.5–55.2)    | 9.1 (8.7–9.5)       | 327.8 (322.0–331.2) |

Mean (min–max); (x) excluded. The verdict's stored clean runs on main `ecfc1166` give the same split through this parser
(file: Discover 237.0, settle 148.3, Extract 211.3, whole 596.6 s; factors: 257.3, 50.9, 8.7, 317.0 s): settle
saving 97.3 s (16.3 %), Extract saving 202.6 s (34.0 %), Discover cost 20.3 s (3.4 %), net for the planned route
77.1 s (12.9 %).

### Workshop CA1

| run       | arm     | Discover s | settle s | Extract s | whole s | cells | profile GiB |
| --------- | ------- | ---------: | -------: | --------: | ------: | ----: | ----------: |
| `W-fac1`  | factors |      120.9 |     65.4 |      28.9 |   215.3 |   766 |        1.73 |
| `W-file1` | file    |      114.5 |    164.9 |     136.5 |   416.1 |   806 |        0.23 |
| `W-file2` | file    |      112.6 |    160.8 |     131.9 |   405.4 |   782 |        0.23 |
| `W-fac2`  | factors |      120.4 |     68.8 |      29.1 |   218.4 |   763 |        1.73 |
| `W-fac3`  | factors |      123.8 |     67.9 |      30.6 |   222.5 |   805 |        1.73 |
| `W-file3` | file    |      111.4 |    151.3 |     122.0 |   384.7 |   756 |        0.23 |

| arm               | runs | Discover s          | settle s            | Extract s           | whole s             |
| ----------------- | ---: | ------------------- | ------------------- | ------------------- | ------------------- |
| all file          |    3 | 112.8 (111.4–114.5) | 159.0 (151.3–164.9) | 130.1 (122.0–136.5) | 402.1 (384.7–416.1) |
| factors (default) |    3 | 121.7 (120.4–123.8) | 67.4 (65.4–68.8)    | 29.6 (28.9–30.6)    | 218.7 (215.3–222.5) |

## 3. Arm 3: the planned route (PR #746)

PR #746 at `53eb710a` (main `8342f59d` plus Extract on the file for recordings; no engine change), no flag. Every
record says `settle_source: factors`, `final_settle.engine: window` and Extract `source: file` with #746's
`source_reason`; the storage check passed.

| run      | Discover s | settle s | Extract s | whole s | cells | profile GiB |
| -------- | ---------: | -------: | --------: | ------: | ----: | ----------: |
| `S-a3-1` |      264.4 |     50.8 |     184.0 |   499.3 |   411 |        3.16 |
| `S-a3-2` |      266.4 |     50.6 |     182.6 |   499.6 |   400 |        3.13 |
| `W-a3-1` |      121.7 |     70.2 |     115.2 |   307.1 |   784 |        1.73 |
| `W-a3-2` |      119.7 |     66.4 |     114.2 |   300.4 |   765 |        1.73 |

Discover and the settle equal arm 2's (Samara 265.4 and 50.7 s against 265.4 and 53.2; workshop 120.7 and 68.3
against 121.7 and 67.4). Extract on the file is faster than arm 1's Extract on the file: 183.3 s against 216.7 s
on Samara, 114.7 s against 130.1 s on the workshop recording. Both replay the file on the same engine with the same
motion backend, and the code differs only in where Extract reads. On Samara the gap is clear: `S-file4`, run
between the two arm-3 runs, took 218.9 s at 408 cells against 184.0 and 182.6 s at 411 and 400. On the workshop
recording it is weaker: arm 3 ran last with no file run between, and the file arm's Extract follows its cell count
(806, 782, 756 cells: 136.5, 131.9, 122.0 s) while arm 3 had 784 and 765. It was not explained here. The records
differ in the slow-loop pool (`record.work.pool` 1 on `?factors=0`, 2 on the factor routes), and the page under
`?factors=0` runs no compress worker; either is a place to look. Whole run: Samara 499.4 s
(18.0 % shorter than all file), workshop 303.7 s (24.5 % shorter).

## 4. Quality: settle on factors against settle on the file

Extract does not change footprints, so comparing the final libraries of arms 1 and 2 compares the two settles.

**Same Discover (stored, the verdict's held-out runs on Samara):** `qc_eval` pairs that share Discover and differ
only in the settle's source, re-read from `~/Projects/cala-data/runs/joint-factors-measure/real/samara/`:
F against R median cosine 0.986 (402 matched, seed 1) and 0.984 (403, seed 2); repeatability between slow seeds
0.991 on the file and 0.980 on factors. These are the verdict's numbers (its R3 gate passed, −0.012 against a
0.02 margin). On the five stitched sims of each of three arms the verdict's footprint gates (recall, false cells,
light left out, excess on a neighbour's core, core shape) passed with room.

**App runs (this measurement):** runs do not share a Discover (cell counts vary by ±25 within an arm), so the
cross-arm agreement is judged against the agreement within each arm. One-to-one matching on whole-frame Pearson
r ≥ 0.7.

| dataset  | comparison           | pairs | matched share | median r of matches    |
| -------- | -------------------- | ----: | ------------: | ---------------------- |
| Samara   | within file          |     3 |         0.860 | 0.9814 (0.9798–0.9843) |
| Samara   | within factors       |    10 |         0.880 | 0.9736 (0.9698–0.9771) |
| Samara   | file against factors |    15 |         0.839 | 0.9708 (0.9665–0.9743) |
| workshop | within file          |     3 |         0.845 | 0.9779 (0.9767–0.9786) |
| workshop | within factors       |    10 |         0.829 | 0.9625 (0.9607–0.9647) |
| workshop | file against factors |    15 |         0.831 | 0.9645 (0.9611–0.9673) |

"Factors" pools the settles on factors of arms 2 and 3 (5 runs per dataset); "file" is arm 1 (3 runs).

Cells: Samara 408–418 (file) and 400–419 (factors); workshop 756–806 and 763–805.

**Agreement with Minian on the workshop recording** (708 Minian units; a reference with missing and wrong
cells, not ground truth, so agreement and not recall):

| arm     | cells (mean) | matched at r ≥ 0.5 | matched at r ≥ 0.7 | median r (≥ 0.5) |
| ------- | -----------: | -----------------: | -----------------: | ---------------: |
| file    |          781 |      566 (554–584) |      524 (519–532) |      0.945–0.946 |
| factors |          777 |      563 (556–569) |      513 (506–522) |      0.931–0.939 |

Reading: the settle on factors finds as many cells, and as many Minian units at r ≥ 0.5, as the settle on the file.
Its footprints agree slightly less: within-arm repeatability is 0.008 (Samara) and 0.015 (workshop) lower in
median r, the median r of the matches with Minian 0.01 lower, and 2 % fewer Minian units match at r ≥ 0.7 (513
against 524). The direction matches the verdict's R3 on stored same-Discover runs (−0.012, cosine), and it holds on
both datasets.

## 5. Storage and the History review

- Factor storage per run: peak size of the browser profile (which holds the OPFS factor files) Samara 3.13–3.17 GiB,
  workshop 1.73 GiB, against 0.23–0.32 GiB on the file arm, so about 2.8 GiB and 1.5 GiB of factors. The app's
  estimate (`FACTOR_BYTES_PER_PIXEL_FRAME` 0.2 B) gives 4.8 GiB for Samara and 1.6 GiB for the workshop recording:
  close for the workshop, about 70 % high for Samara.
- Peak renderer memory footprint: file arm 3.6–3.7 GB (Samara) and 3.6–3.8 GB (workshop); factor arms 4.0–4.1 GB
  and 4.3–4.4 GB (arm 3 alike). All under the 6 GB budget.
- The storage check passed in every factor run (no `settle_source_reason`, no fallback to the file).
- The History review was off in every run and nothing here uses it.

## 6. Caveats

- One machine, one GPU; dev server, all arms alike. Arm 3 has two runs per dataset.
- Load averages at run starts 2.5–7.6 (other agents' light work); the ticker saw no other heavy job in the counted
  runs.
- The settle saving depends on how many frames the Final settle reads (at Standard: 26,816 on Samara, 17,792 on
  the workshop recording on the file); a longer settle saves more.
- Factor quality was judged here by footprints only; Extract's trace quality on factors is the subject of #742 and
  #744, and is why #746 moves Extract to the file.

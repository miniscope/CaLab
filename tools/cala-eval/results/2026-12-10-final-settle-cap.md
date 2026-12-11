# Final settle cap and Quick order on long runs (2026-12-10)

**Question.** The Final settle reads at most `settle.final.max_s` (900 s by default) of a
recording, spread evenly; a level below Thorough then kept the first share of that plan in
order, so Quick (60 %) never read the last 40 % of a long run, nor the last session of a Joint
run. Does the cap cost quality, and should Quick read its share spread over the plan?

**Verdict.** Keep the cap. Make Quick read its share spread evenly over the plan (adopted in
`FINAL_SETTLE_LEVELS`). Standard (87 %, in order) was not measured and is unchanged.

## Setup

- Engine: `qc_eval` with the app's recording defaults (look-back Off, factor route, Final settle
  on factors, window engine), plus measurement-only flags that walk the app's `windowPlan`
  (`--settle-plan-cap`, `--settle-plan-level`, `--settle-plan-order in-order|strided`). With
  no cap the flags wrote byte-identical footprints to the normal run; the windows read matched
  the TypeScript `windowPlan` for every recording. One Discover per recording; every arm
  settles the same Discover library.
- Arms: **T900** (900 s cap, Thorough; the default), **Q900** (cap, Quick first 60 % in order),
  **Q900s** (cap, Quick 60 % of the windows spread), **Tall** (whole run, Thorough), **Qall**
  (whole run, Quick in order).
- Data: 5 sparse 30,000-frame sims with late-onset cells (seeds 5–9), one static long sim
  (control), sparse seeds 5–6 split into a Joint of four 7,500-frame sessions, and a real Joint
  of 4 sessions (71,508 frames, slow seeds 1 and 2; no truth).
- Score: each truth unit tied once to a Discover cell, every arm scored on that cell with no
  match threshold; strata: late-born, rarely active, active only in windows the cap skips.

## Results

Sims, 5 sparse seeds, paired differences in footprint r against truth, 95 % t intervals:

| contrast     | all                        | late-born                  | rare                       | cap-skipped                | trace r (all)              |
| ------------ | -------------------------- | -------------------------- | -------------------------- | -------------------------- | -------------------------- |
| Tall − T900  | −0.0012 [−0.0031, +0.0007] | −0.0044 [−0.0124, +0.0037] | −0.0029 [−0.0116, +0.0058] | +0.0030 [−0.0051, +0.0111] | −0.0012 [−0.0029, +0.0005] |
| Q900 − T900  | −0.0004 [−0.0014, +0.0006] | −0.0027 [−0.0062, +0.0008] | +0.0017 [−0.0015, +0.0048] | +0.0059 [+0.0011, +0.0107] | +0.0004 [−0.0002, +0.0010] |
| Q900s − Q900 | +0.0011 [+0.0002, +0.0020] | +0.0042 [+0.0005, +0.0078] | −0.0009 [−0.0043, +0.0025] | −0.0010 [−0.0037, +0.0016] | +0.0009 [−0.0000, +0.0018] |
| Qall − Q900  | −0.0011 [−0.0030, +0.0008] | −0.0057 [−0.0113, −0.0002] | −0.0048 [−0.0118, +0.0022] | −0.0021 [−0.0054, +0.0011] | −0.0012 [−0.0030, +0.0005] |

- Cells active only early (control stratum) and the static sim move by less than 0.001 in
  every contrast.
- Joint sims (n = 2; 122 cells per run mainly active in the last session): Tall − T900 on
  last-session cells −0.0078; Q900s − Q900 +0.0026 there, +0.0014 over all cells.
- Real Joint of 4: all arms within seed-to-seed spread (median cosine against the other seed's
  Tall 0.960–0.963; repeatability 0.962–0.968); only 3–4 cells mainly active in session 4,
  too few to test the last session. In-order Quick never reads session 4.
- Final settle time in `qc_eval` (T900 / Q900 / Q900s / Tall / Qall): sparse sims
  15 / 9 / 9 / 24 / 14 s; static sim 53 / 33 / 37 / 78 / 50 s; real Joint
  71 / 46 / 47 / 189 / 114 s.

## Caveats

- `qc_eval` makes about 0.4× the app's refining jobs per window (two sweeps per window in the
  app); directions should carry over, sizes may not.
- On cap-skipped cells a loss below about 0.005 from the cap is not excluded.
- On these sparse sims the settle on factors ends slightly below Discover's footprints
  (0.973 → about 0.970), so reading more does not help; not pursued.

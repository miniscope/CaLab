# Silence never removes a cell (8 Dec 2026)

Discover deleted a cell that showed no transient within `discover.probation_s` (240 s) of its birth. Cells can be
quiet for long stretches (minutes to hours, and whole sessions of a Joint run), so silence is not evidence against a
cell. This change removes that rule: a cell leaves the library only when its keep tests fail (unsupported) or a merge
folds it into a neighbour.

The same window also decided whether a merged-away cell was "young", and only a young merge entombed its spot
(nothing added there for 4^k cooldowns, and a re-add needs held-out events from after the removal). With the window
gone, every merge entombs the merged-away cell's spot, whatever its age. That is the variant an earlier screen
measured: a paired run of main at default params against main at `probation_s` 36000 (720000 frames, so no silent
delete and every merged-away cell in a 9600-frame run counts as young), with the same sims and flags as below; its
outputs are not in the repo.

## Answers

- **No worse than keeping the delete, within run-to-run noise.** Paired branch − main over seeds 5–9, mean ± 95 %
  t-CI (n = 5 per sim, 10 pooled):

  | group     | false cells  | matched cells | matched %    | trace r          | Discover time  |
  | --------- | ------------ | ------------- | ------------ | ---------------- | -------------- |
  | v3_static | +0.00 ± 1.76 | −0.60 ± 3.47  | −0.08 ± 0.48 | −0.0003 ± 0.0006 | −0.32 ± 0.43 % |
  | v3_motion | +0.20 ± 1.36 | −0.20 ± 0.56  | −0.03 ± 0.08 | +0.0001 ± 0.0001 | −0.12 ± 0.22 % |
  | pooled    | +0.10 ± 0.86 | −0.40 ± 1.36  | −0.05 ± 0.19 | −0.0001 ± 0.0003 | −0.22 ± 0.20 % |

  Runs have about 700–810 cells; the means are below one cell. The v3_static matched-cell CI (lower bound −0.56 %)
  comes from one seed (s6: −4 true cells after a chain of different edits following a single delete).

- **The branch is the screen's arm, byte for byte.** On all 10 runs the branch's `final.tsv`, `footprints.bin`,
  `removals.tsv` and `adds.tsv` are identical to the screen's `probation_s` 36000 arm, and main's to its default arm,
  so the table above equals the screen's (timings are new, paired runs).
- **Silent deletes were rare and mostly hit true cells.** In the screen's default arm: 2.0 per run on v3_static
  (2, 1, 0, 2, 5) and 0.2 on v3_motion (0, 0, 1, 0, 0), 11 in 10 runs; unsupported deletes 0.8 and 1.0 per run.
  Post hoc, 7 of the 11 silently deleted cells survive in the no-delete run as matched cells (footprint r 0.94–0.99,
  7–29 transients by the end): true cells quiet for their first 240 s. The other 4 end unmatched.
- **Entombing old merges does not show.** Main's runs have 5–9 (static) and 6–14 (motion) merges per run of cells at
  least 4800 frames old; the branch entombs those spots too, inside the differences above.

## Setup

- Binaries: `qc_eval` from origin/main b72c697e and from the branch (402510e8), default params; `--dump-params`
  differs only in `probation_s` / `probation_frames` and the fingerprint.
- Sims: v3_static and v3_motion seeds 5–9 (`$CALA_SIMS_V3`), 9600 frames. Flags (the app arm at the fixed 0.15
  visit rate): `--scope miniscope-v4 [--motion] --budget 249600000 --visit-rate 0.15 --batch 8 --passes 1
--joint-update all --joint-sign all --lookback 2 --merge-guard-sep 0.6 --csettle 0.667 --csettle-mode frames
--lookback-drain 0 --settle-frames 9600 --settle-batch 16 --settle-steps 0.0625 --no-heldout --slow-seed 1 --dump`.
  Each seed's two arms ran at the same time.
- Scores: false cells = the sum of `fp_classes.py`'s classes at its main thresholds (τ 0.2, θ 0.25, κ 0.5); matched
  cells = its `tp`; trace r = `binning_score.py`'s `d_r_common` (median Pearson r of the signed Extract trace with
  the true calcium, units matched in both arms); Discover time = the `pass 1 done … s` line (includes look-back and
  the Final settle).

## Limits

- The sims have no cells that stay silent for long, so the benefit (quiet cells kept across hours or sessions) is
  not measured here; only the cost on the sims is.
- 9600-frame runs only: repeated entombing at one spot over long recordings or Joint runs (the 4^k cooldown after
  each merge there) is not measured.
- A cell with no light of its own (a seeded fragment the neighbour's footprint explains) now stays, on probation with
  a zero trace, instead of being deleted after 240 s (`a_fragment_beside_its_cell_takes_none_of_its_light`).

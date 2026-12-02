# History review scan: Lanczos instead of power iterations (V4, 20 min)

Each spot's leading pattern (the top eigenvector of each half's patch covariance) came from 60 power iterations. It now
comes from Lanczos with full reorthogonalisation, the tridiagonal's top eigenpair by Sturm bisection and inverse
iteration, and the patch sums use four accumulators (`dot4`), which the compiler vectorises. Split out of #667.

**Gate:** `history_review --threads 1` (main `b241ad05` and this branch) on the same input: the plain-tile factors
and final library of `qc_eval real` on `real_v4/v4_dataverse_20min` (40 windows, 775 cells, d = 10), as in
`2026-11-30-history-review-offset-grids.md`. Run folders link to that run; nothing in it is rewritten:
`/Volumes/Extreme SSD/runs/review-scan-gate-20261201/`.

| build  | time (1 thread) |  spots | candidates |
| ------ | --------------: | -----: | ---------: |
| main   |         163.0 s | 13,673 |         11 |
| branch |         100.9 s | 13,673 |         11 |

- The same 11 candidates at the same positions; gain z within 0.11 and events z within 0.16 of main's (Lanczos
  converges further than 60 power iterations). The spot table's positions are identical.
- 1.6x faster here; 1.9-2.1x on the 30 Nov runs (plain 189 → 97 s, offset 354 → 169 s).
- Tests: `tridiagonal_top` against a known spectrum, `lanczos_leading` against 5,000 power iterations, `dot4`
  against the plain sum.

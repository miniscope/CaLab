# Position QC fixture

CaBaNA GUI position QC outputs: the position cases and the example sessions' position outputs of
gui/apps/cabana/src/__tests__/qc_reference.json in the CaBaNA repo (branch qc-fixtures, commit
6f4ae12), written by qc-reference.test.ts there (lib/qc.ts positionQc, lib/qc-segments.ts
positionSegments, lib/position-corrections.ts jumpRows). Copied, not regenerated here: CaBaNA is the
reference. NaN and missing values are null. Limits: 5% lost, 0.02% of steps over 60 cm/s, lost
stretch over 1 s. Segment first/last are row indices of the position table; firstFrame/lastFrame are
camera frame numbers. A session's inputs are the SHA-256 of the example_data files it was run on.

Layout: one JSON file per key of the original document, a subfolder for a key whose value would be
too long for one file (kept under 500 lines). Arrays of plain values and short records are written
on one line. The tests rebuild the document with a small loader (`common/fixture_tree.rs`, `fixture-
tree.mjs`, and `load_tree` in `python/tests/test_cabana_qc.py`).

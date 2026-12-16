# Behavior QC fixture

CaBaNA GUI behavior QC outputs: the limits, the annotations, frameLabels, markers and registry cases
and each example session's annotations, frameLabels and markers of
gui/apps/cabana/src/__tests__/qc_reference.json in the CaBaNA repo (branch qc-fixtures, commit
fc174d7, a child of 278c402 with the same outputs and the hand-made cases' inputs), written by qc-
reference.test.ts there (src/lib/behavior.ts, frame-labels.ts, markers.ts, labels.ts). Copied, not
regenerated here: CaBaNA is the reference. NaN and missing values are null. Added here, under
`input` of the annotations cases problems and tooManyErrors and under every `derived`: the already-
parsed inputs the Rust checks take (tables, frame-label columns, marker times, the neural time
span), written out from the test's source and from example_data at commit 278c402 (each file's
SHA-256 checked against `inputs`), then checked to read to the epochs and frame labels CaBaNA
recorded. The `limits` are CaBaNA's defaults.

Layout: one JSON file per key of the original document, a subfolder for a key whose value would be
too long for one file (kept under 500 lines). Arrays of plain values and short records are written
on one line. The tests rebuild the document with a small loader (`common/fixture_tree.rs`, `fixture-
tree.mjs`, and `load_tree` in `python/tests/test_cabana_qc.py`).

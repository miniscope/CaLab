# Microscope presets

Each file here is one preset on cala's setup page: a config file (`calab-config`, the same shape
as Save config writes) with a `preset` block naming it. Picking a preset fills its `params`; every
field stays editable, and the run file records each value's source as `preset:<id>`.

Adding a microscope is adding `<id>.json` here with `preset.id` equal to the file name, its
`optics`, its `scales.cell_body_diameter_um` and its `scales.psf_sigma_um` (the point-spread σ at the
sample, µm: the imaging's blur, optics and tissue together; say in `note` how it was found), and its entry in `PRESETS`
(`crates/cala/src/params/mod.rs`, which a test checks against this folder). Leave
`footprint_spread` out unless the microscope is known to spread more or less than the default
(1.6). To have recordings pick it, add the model strings its `metaData.json` uses to `RULES` in
`apps/cala/src/lib/scope-detect.ts`. The tests check that every preset loads, resolves, and that
its id matches its file name.

`miniscope-v4.json` is the assumed microscope (`ASSUMED_PRESET`, `x-assumed-preset` on the
schema's optics): with no optics set and nothing detected, the footprint is sized at its sensor
pixel ÷ magnification (1.6 µm per pixel, binning 1), and a run with no point-spread σ set takes its
2.4 µm (`DEFAULT_PSF_SIGMA_UM`, which a test checks against this file). Its values are what a run on unidentified
data uses: change them only with that in mind.

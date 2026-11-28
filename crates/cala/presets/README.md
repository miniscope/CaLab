# Microscope presets

Each file here is one preset on cala's setup page: a config file (`calab-config`, the same shape
as Save config writes) with a `preset` block naming it. Picking a preset fills its `params`; every
field stays editable, and the run file records each value's source as `preset:<id>`.

Adding a microscope is a data-only change: add `<id>.json` here with `preset.id` equal to the
file name, its `optics` and its `scales.cell_body_diameter_um`. Leave `footprint_spread` out unless
the microscope is known to spread more or less than the reference. The tests check that every
preset loads, resolves, and that its id matches its file name.

`miniscope-v4.json` is the reference: the default footprint spread is derived from it so that it
resolves to exactly the default footprint diameter (`DEFAULT_FOOTPRINT_PX`,
`crates/cala/src/params/mod.rs`). Change it only with that in mind.

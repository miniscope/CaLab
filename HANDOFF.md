# B3 handoff (branch feat/cabana-b3)

Done and tested (cargo, vitest, e2e):
- Rust `crates/cabana/src/qc` (position QC: lost, gaps, jumps, fast, dropped) + `qc` params block, WASM `positionQc`, `cameraToNeural`; tests incl. proptest vs `interpolate_gaps`. Schema and `cabana-params.d.ts` regenerated (generator parameterised per app).
- `@calab/project` `open-project.ts` (openProject, projectFile, dataFile, listDataFiles; CaDecon now re-exports it).
- App: `cabana-app.ts` (registers `cabana` and `behavior` apps), `resolve-inputs.ts` (+10 tests), `session-data.ts`, `prepare-behavior.ts`, worker + client, `project-store.ts`, `param-layers.ts`, `settings-store.ts` (+config save/load via calab-config), `behavior-run.ts`, example generator (planted: 8 scattered lost, 120-frame dropout, 5 jumps, 6 dropped frames), minimal App (session table), e2e opens example.

Not done (in order):
1. Components: session view with tabs; Timeline (canvas: heatmap with declared fixed range, traces, position, speed, epochs, markers on the neural clock; data from `project-store` `load`/`prepared`).
2. Position QC view (show `prepared().qc` flags/events; assert example counts: lost 128, bridged runs 8, gaps 1, dropped 1, jumps 5 once scale is set from project defaults).
3. Settings view: `ParamForm` with `CABANA_PARAMS_SCHEMA`, `include` preprocess/qc; add cm, cm/s, cm/px, cm2, deg to `UNIT_TEXT` in packages/ui ParamForm; config save/load buttons; round-trip test of `currentConfigText`/`loadConfigText` and `param-layers` unit tests.
4. Arena setup (scale from two clicks, outline, backdrop image).
5. Behaviour import: candidates via `listDataFiles`, ask event clock every time (no default), write via `projectRunSink`/`projectZipSink` + `behaviorRunFile`, register files, re-read project file before writing. Session B in the example is the test case.
6. Wasm test of `cabana-core` in Node; docs/analytics unaffected; screenshots to ~/Projects/cala-data/runs/cabana-port/b3-shots/.
Note: e2e fixtures must not import `packages/project/src/behavior.ts` (JSON schema import fails in Node loader).

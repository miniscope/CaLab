//! Drift tests of the params: Rust defaults, the checked-in schema and
//! golden files, the metadata vocabulary, migrations, and parity with the
//! values the engine uses.

use serde_json::{json, Map, Value};

use super::meta::{self, block_ref, params_schema, AFFECTS, LEVELS, REQUIRED, SCOPES, UNITS, WHEN};
use super::migrate::{migrate, migrate_with, MigrateError, Migration};
use super::resolve::{self, frames, resolve, Context, DiameterSource, EngineView};
use super::*;

fn crate_file(rel: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(rel);
    std::fs::read_to_string(&path).unwrap_or_else(|e| {
        panic!(
            "cannot read {}: {e}; run `npm run gen:params`",
            path.display()
        )
    })
}

fn parsed(rel: &str) -> Value {
    serde_json::from_str(&crate_file(rel)).unwrap_or_else(|e| panic!("{rel}: {e}"))
}

fn view(fps: f64) -> EngineView {
    resolve(
        &CalaParams::default(),
        Context {
            fps: Some(fps),
            frame: resolve::GOLDEN_FRAME,
        },
    )
    .unwrap()
}

// ---- checked-in files ----

/// Compared as parsed JSON, so formatting of the file does not matter.
#[test]
fn checked_in_schema_is_current() {
    assert!(
        parsed(meta::SCHEMA_PATH) == params_schema(),
        "{} is stale: run `npm run gen:params`",
        meta::SCHEMA_PATH
    );
}

#[test]
fn checked_in_goldens_are_current() {
    for fps in resolve::GOLDEN_FPS {
        let want: Value = serde_json::from_str(&resolve::golden_text(fps)).unwrap();
        assert!(
            parsed(&resolve::golden_path(fps)) == want,
            "{} is stale: an engine value changed. Run `npm run gen:params` only if the \
             change is intended",
            resolve::golden_path(fps)
        );
    }
}

// ---- metadata ----

/// Every leaf field of every block, as (JSON pointer, field schema).
fn leaves() -> Vec<(String, Value)> {
    let schema = params_schema();
    let defs = schema["$defs"].as_object().cloned().unwrap_or_default();
    let mut out = Vec::new();
    walk(&schema, "", &defs, &mut out);
    out
}

fn walk(block: &Value, at: &str, defs: &Map<String, Value>, out: &mut Vec<(String, Value)>) {
    for (name, prop) in block["properties"].as_object().unwrap() {
        let ptr = format!("{at}/{name}");
        match block_ref(prop, defs) {
            Some(def) if prop.get("x-unit").is_none() => {
                for k in ["title", "description", "default"] {
                    assert!(prop.get(k).is_some(), "block {ptr} has no `{k}`");
                }
                walk(&defs[&def], &ptr, defs, out);
            }
            _ => out.push((ptr, prop.clone())),
        }
    }
}

fn one_of(field: &str, key: &str, v: &Value, allowed: &[&str]) {
    let s = v
        .as_str()
        .unwrap_or_else(|| panic!("{field}: `{key}` is not a string"));
    assert!(
        allowed.contains(&s),
        "{field}: `{key}` = {s:?} is not one of {allowed:?}"
    );
}

/// The JSON types a field's value may take (`null` excluded).
fn value_types(f: &Value, defs: &Value) -> Vec<String> {
    let mut out = Vec::new();
    match &f["type"] {
        Value::String(t) => out.push(t.clone()),
        Value::Array(ts) => out.extend(ts.iter().filter_map(|t| t.as_str().map(String::from))),
        _ => {}
    }
    if let Some(r) = f.get("$ref").and_then(Value::as_str) {
        let def = &defs[r.trim_start_matches("#/$defs/")];
        out.extend(value_types(def, defs));
        if def.get("oneOf").is_some() || def.get("enum").is_some() {
            out.push("enum".into());
        }
    }
    if let Some(alts) = f.get("anyOf").and_then(Value::as_array) {
        for a in alts {
            out.extend(value_types(a, defs));
        }
    }
    out.retain(|t| t != "null");
    out
}

#[test]
fn every_field_has_its_metadata() {
    let schema = params_schema();
    let all = leaves();
    assert!(all.len() > 100, "only {} fields found", all.len());
    for (ptr, f) in &all {
        for k in REQUIRED {
            assert!(f.get(*k).is_some(), "{ptr} has no `{k}`");
        }
        assert!(
            !f["description"].as_str().unwrap().trim().is_empty(),
            "{ptr}: empty description"
        );
        one_of(ptr, "x-unit", &f["x-unit"], UNITS);
        one_of(ptr, "x-level", &f["x-level"], LEVELS);
        one_of(ptr, "x-scope", &f["x-scope"], SCOPES);
        one_of(ptr, "x-affects", &f["x-affects"], AFFECTS);
        if let Some(w) = f.get("x-when") {
            one_of(ptr, "x-when", w, WHEN);
        }
        // Every choice has a label: `x-enum-labels` beside an `enum`, a
        // `title` on each `oneOf` variant of an enum type.
        if let Some(values) = f.get("enum") {
            assert_eq!(
                values.as_array().map(Vec::len),
                f.get("x-enum-labels")
                    .and_then(Value::as_array)
                    .map(Vec::len),
                "{ptr}: one label per enum value"
            );
        }
        if let Some(r) = f.get("$ref").and_then(Value::as_str) {
            let def = &schema["$defs"][r.trim_start_matches("#/$defs/")];
            for v in def["oneOf"].as_array().into_iter().flatten() {
                assert!(
                    v.get("title").is_some(),
                    "{ptr}: choice {} has no title",
                    v["const"]
                );
            }
        }
        // Every number has a range (each end inclusive or exclusive) or a list of choices.
        let types = value_types(f, &schema["$defs"]);
        if types.iter().any(|t| t == "number" || t == "integer") {
            let has = |a: &str, b: &str| f.get(a).is_some() || f.get(b).is_some();
            assert!(
                f.get("enum").is_some()
                    || (has("minimum", "exclusiveMinimum") && has("maximum", "exclusiveMaximum")),
                "{ptr}: a number needs a lower and an upper bound, or `enum`"
            );
        }
    }
}

#[test]
fn field_names_match_their_units() {
    let rules = [
        ("_s", "s"),
        ("_px", "px"),
        ("_frames", "frames"),
        ("_per_d", "d"),
        ("_d", "d"),
        ("_um", "um"),
        ("_mb", "MB"),
    ];
    for (ptr, f) in leaves() {
        let unit = f["x-unit"].as_str().unwrap();
        for (suffix, want) in rules {
            if ptr.ends_with(suffix) {
                assert_eq!(unit, want, "{ptr}: a `{suffix}` field has x-unit {want}");
                break;
            }
        }
        if unit == "s" {
            assert!(ptr.ends_with("_s"), "{ptr}: a duration's name ends in `_s`");
        }
    }
}

#[test]
fn compute_only_fields_are_in_the_compute_block() {
    for (ptr, f) in leaves() {
        if f["x-affects"] == "compute" {
            assert!(ptr.starts_with("/compute/"), "{ptr}");
        }
    }
    let rep = leaves()
        .into_iter()
        .find(|(p, _)| p == "/compute/repeatable");
    assert_eq!(rep.unwrap().1["x-affects"], "results");
}

#[test]
fn schema_names_its_version() {
    assert_eq!(params_schema()["x-params-version"], json!(PARAMS_VERSION));
}

// ---- defaults ----

/// `CalaParams::default()` serialised equals the defaults the schema
/// states, at every depth.
#[test]
fn schema_defaults_are_the_rust_defaults() {
    let rust = serde_json::to_value(CalaParams::default()).unwrap();
    for (ptr, f) in leaves() {
        assert_eq!(
            rust.pointer(&ptr),
            Some(&f["default"]),
            "{ptr}: schema default differs from Default"
        );
    }
    // Block defaults too.
    let schema = params_schema();
    for (name, prop) in schema["properties"].as_object().unwrap() {
        assert_eq!(prop["default"], rust[name], "/{name}");
    }
}

#[test]
fn defaults_round_trip_through_json() {
    let p = CalaParams::default();
    let text = serde_json::to_string(&p).unwrap();
    assert_eq!(serde_json::from_str::<CalaParams>(&text).unwrap(), p);
}

#[test]
fn a_partial_object_fills_in_the_defaults() {
    let p: CalaParams = serde_json::from_value(json!({
        "discover": { "accept_z": 6.0, "merge": { "guard_min_sep_d": null } },
        "settle": { "final": { "level": "quick" } },
        "not_a_setting": 1
    }))
    .unwrap();
    let mut want = CalaParams::default();
    want.discover.accept_z = 6.0;
    want.discover.merge.guard_min_sep_d = None;
    want.settle.final_.level = FinalSettleLevel::Quick;
    assert_eq!(p, want);
    assert_eq!(
        serde_json::from_value::<CalaParams>(json!({})).unwrap(),
        CalaParams::default()
    );
}

// ---- migrations ----

/// A made-up layout change: v0 named the diameter `diameter` at the top
/// level.
fn v0_to_v1(mut v: Value) -> Result<Value, String> {
    let obj = v.as_object_mut().ok_or("params must be an object")?;
    if let Some(d) = obj.remove("diameter") {
        obj.insert("scales".into(), json!({ "cell_diameter_px": d }));
    }
    Ok(v)
}

#[test]
fn a_made_up_migration_runs_and_the_result_reads() {
    let steps = [Migration {
        from: 0,
        step: v0_to_v1,
    }];
    let v0 = json!({ "diameter": 12.0, "discover": { "accept_z": 6.0 } });
    let v1 = migrate_with(v0, 0, 1, &steps).unwrap();
    let p: CalaParams = serde_json::from_value(v1).unwrap();
    assert_eq!(p.scales.cell_diameter_px, Some(12.0));
    assert_eq!(p.discover.accept_z, 6.0);
    assert_eq!(
        migrate_with(json!(3), 0, 1, &steps),
        Err(MigrateError::Step {
            from: 0,
            message: "params must be an object".into()
        })
    );
}

#[test]
fn migration_refuses_newer_and_unknown_versions() {
    let p = json!({ "discover": {} });
    assert_eq!(migrate(p.clone(), PARAMS_VERSION), Ok(p.clone()));
    assert_eq!(
        migrate(p.clone(), PARAMS_VERSION + 1),
        Err(MigrateError::Newer {
            found: PARAMS_VERSION + 1,
            current: PARAMS_VERSION
        })
    );
    assert_eq!(
        migrate_with(p, 0, 2, &[]),
        Err(MigrateError::Missing { from: 0 })
    );
}

#[test]
fn v2_seed_from_string_becomes_an_object() {
    let p = json!({ "seed": { "from": "2026-11-28_09-14-03_cala", "select": "qc_pass" } });
    assert_eq!(
        migrate::v2_to_v3(p).unwrap(),
        json!({ "seed": { "from": { "run": "2026-11-28_09-14-03_cala" }, "select": "qc_pass" } })
    );
    let none = json!({ "seed": { "from": null } });
    assert_eq!(migrate::v2_to_v3(none.clone()).unwrap(), none);
    assert_eq!(migrate::v2_to_v3(json!({})).unwrap(), json!({}));
}

#[test]
fn v3_background_multiples_become_micrometres() {
    // Defaults: 10 µm × 1.6 = a 16 µm footprint.
    let p = json!({
        "scales": { "flatten_sigma_per_d": 2.0, "cell_diameter_px": 10.0 },
        "discover": { "ring": { "inner_per_d": 1.2, "outer_per_d": 2.0 }, "tile_px": 64 }
    });
    assert_eq!(
        migrate::v3_to_v4(p).unwrap(),
        json!({
            "scales": { "flatten_sigma_um": 32.0, "cell_diameter_px": 10.0 },
            "discover": { "ring": { "inner_um": 19.2, "outer_um": 32.0 }, "tile_px": 64 }
        })
    );
    // The layer's own body and spread: a 20 µm footprint.
    let p = json!({
        "scales": { "cell_body_diameter_um": 12.5, "footprint_spread": 1.6, "flatten_sigma_per_d": 3.0 },
        "discover": { "ring": { "outer_per_d": 2.5 } }
    });
    let v4 = migrate::v3_to_v4(p).unwrap();
    assert_eq!(v4["scales"]["flatten_sigma_um"], json!(60.0));
    assert_eq!(v4["discover"]["ring"], json!({ "outer_um": 50.0 }));
    assert!(layer::params_from_layer(&v4).is_ok());
    // Nothing to convert: unchanged.
    let plain = json!({ "scales": { "cell_diameter_px": 16.0 }, "discover": {} });
    assert_eq!(migrate::v3_to_v4(plain.clone()).unwrap(), plain);
    assert_eq!(migrate::v3_to_v4(json!({})).unwrap(), json!({}));
}

#[test]
fn every_migration_step_is_below_the_current_version() {
    for (i, m) in migrate::MIGRATIONS.iter().enumerate() {
        assert_eq!(
            m.from as usize + migrate::MIGRATIONS.len() - i,
            PARAMS_VERSION as usize
        );
    }
}

// ---- resolve ----

#[test]
fn frames_rounds_and_keeps_zero() {
    assert_eq!(frames(0.0, 20.0), 0);
    assert_eq!(frames(0.01, 20.0), 1);
    assert_eq!(frames(0.15, 20.0), 3);
    assert_eq!(frames(0.25, 30.0), 8);
    assert_eq!(frames(240.0, 30.0), 7200);
}

#[test]
fn without_optics_a_miniscope_v4_is_assumed() {
    let d = view(20.0).cell_diameter;
    assert_eq!(d.px, 10.0);
    assert_eq!(d.source, DiameterSource::Assumed);
    assert_eq!(d.um_per_px, Some(4.8 / 3.0));
    assert_eq!(
        serde_json::to_value(d.source).unwrap(),
        json!(format!("assumed:{ASSUMED_PRESET}"))
    );
    // Binning 1 whatever the frame width: a small or cropped frame is not
    // taken as binned.
    for w in [64, 128, 304, 600, 608, 752, 1200] {
        let d = footprint(&CalaParams::default(), w);
        assert_eq!(
            (d.px, d.source),
            (10.0, DiameterSource::Assumed),
            "width {w}"
        );
    }
}

#[test]
fn the_default_engine_equals_the_old_ten_pixels_set_directly() {
    // Version 1 shipped `cell_diameter_px: 10`; with no optics the engine
    // built from the defaults (an assumed Miniscope V4) must be the same,
    // field for field.
    let ctx = Context {
        fps: Some(30.0),
        frame: [608, 608],
    };
    let mut pinned = CalaParams::default();
    pinned.scales.cell_diameter_px = Some(10.0);
    let mut a = engine::Engine::build(&CalaParams::default(), ctx).unwrap();
    let mut b = engine::Engine::build(&pinned, ctx).unwrap();
    assert_eq!(a.view.cell_diameter.source, DiameterSource::Assumed);
    // The params' fingerprint (a hash of their JSON, checked between
    // workers) and the tag of where the diameter came from differ; every
    // engine value is the same.
    for e in [&mut a, &mut b] {
        e.fingerprint = [0; 32];
        e.slow_loop.fingerprint = 0;
        e.view.cell_diameter.source = DiameterSource::Px;
        e.view.cell_diameter.um_per_px = None;
    }
    assert_eq!(format!("{a:?}"), format!("{b:?}"));
}

/// The params of preset `id` (`crates/cala/presets/<id>.json`).
fn preset(id: &str) -> CalaParams {
    let file = parsed(&format!("presets/{id}.json"));
    assert_eq!(file["preset"]["id"], json!(id), "preset id = file name");
    assert_eq!(file["params_version"], json!(PARAMS_VERSION));
    layer::params_from_layer(&file["params"]).unwrap()
}

fn footprint(p: &CalaParams, width: u32) -> resolve::CellDiameter {
    resolve::cell_diameter(p, [width, width])
}

#[test]
fn the_defaults_are_physical() {
    let d = CalaParams::default();
    assert_eq!(d.scales.cell_body_diameter_um, 10.0);
    assert_eq!(d.scales.footprint_spread, 1.6);
    assert_eq!(d.scales.cell_diameter_px, None);
    assert_eq!(d.optics, Optics::default());
}

#[test]
fn every_preset_file_is_listed_and_the_assumed_one_exists() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("presets");
    let mut on_disk: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .filter_map(|e| {
            let n = e.unwrap().file_name().into_string().unwrap();
            n.strip_suffix(".json").map(str::to_owned)
        })
        .collect();
    on_disk.sort();
    let listed: Vec<String> = PRESETS.iter().map(|(id, _)| id.to_string()).collect();
    assert_eq!(
        listed, on_disk,
        "PRESETS lists every file in presets/, sorted"
    );
    for (id, text) in PRESETS {
        assert_eq!(*text, crate_file(&format!("presets/{id}.json")));
        assert!(preset_optics(id).unwrap().sensor_pixel_um.is_some(), "{id}");
    }
    assert!(preset_file(ASSUMED_PRESET).is_some());
    assert_eq!(assumed_um_per_px(), 4.8 / 3.0);
    assert_eq!(
        params_schema()["$defs"]["Optics"]["x-assumed-preset"],
        json!(ASSUMED_PRESET)
    );
}

#[test]
fn pixel_scale_turns_any_physical_length_into_pixels() {
    let s = resolve::pixel_scale(&CalaParams::default(), [600, 600]);
    assert_eq!((s.um_per_px, s.assumed), (4.8 / 3.0, true));
    assert_eq!((s.px(16.0), s.px(8.0), s.px(32.0)), (10.0, 5.0, 20.0));
    let s = resolve::pixel_scale(&preset("miniscope-v3"), [752, 480]);
    assert_eq!((s.um_per_px, s.assumed), (1.0, false));
    assert_eq!(s.px(16.0), 16.0);
    // V4 frames 2 × 2 subsampled: the binning follows the sensor width.
    let s = resolve::pixel_scale(&preset("miniscope-v4"), [304, 304]);
    assert_eq!((s.px(16.0), s.assumed), (5.0, false));
}

/// A frame is taken as binned only when the sensor width over its width is
/// within 3 % of a whole number of at least 2; a crop is binning 1.
#[test]
fn binning_follows_only_a_near_whole_width_ratio() {
    use resolve::derived_binning;
    assert_eq!(derived_binning(608, 304), Some(2));
    assert_eq!(derived_binning(608, 300), Some(2));
    assert_eq!(derived_binning(608, 152), Some(4));
    assert_eq!(derived_binning(752, 376), Some(2));
    // Crops, the full frame, a wider frame and an unknown width.
    for w in [400, 405, 290, 600, 608, 700, 0] {
        assert_eq!(derived_binning(608, w), None, "{w} px");
    }
    // A Miniscope V4 picked by hand for a 400 px crop: binning 1, 1.6 µm/px.
    let d = footprint(&preset("miniscope-v4"), 400);
    assert_eq!((d.um_per_px, d.px), (Some(4.8 / 3.0), 10.0));
    // A binning set by hand wins over the frame width.
    let mut p = preset("miniscope-v4");
    p.optics.binning = Some(2);
    assert_eq!(footprint(&p, 400).px, 5.0);
}

/// The point-spread σ: a pixel σ wins; else the µm σ, else the assumed
/// V4's 2.4 µm, through the pixel scale. With no optics it is 1.5 px, the
/// V4 preset gives the same at full frame, and the V3 preset its own.
#[test]
fn the_psf_sigma_is_micrometres_through_the_optics() {
    let ctx = |w: u32| Context {
        fps: Some(20.0),
        frame: [w, w],
    };
    let psf = |p: &CalaParams, w: u32| resolve(p, ctx(w)).unwrap().psf_sigma;
    assert_eq!(
        preset_psf_sigma_um(ASSUMED_PRESET),
        Some(DEFAULT_PSF_SIGMA_UM)
    );
    let d = psf(&CalaParams::default(), 600);
    assert_eq!(
        (d.px, d.um, d.source),
        (1.5, Some(2.4), resolve::PsfSource::Scaled)
    );
    let v4 = psf(&preset("miniscope-v4"), 608);
    assert_eq!((v4.px, v4.source), (1.5, resolve::PsfSource::Um));
    let v3 = preset("miniscope-v3");
    let s = psf(&v3, 752);
    assert_eq!(
        (s.px, s.um),
        (v3.scales.psf_sigma_um.unwrap(), v3.scales.psf_sigma_um)
    );
    // Optics set by hand without a σ: the V4's σ through them.
    let mut hand = v3.clone();
    hand.scales.psf_sigma_um = None;
    let s = psf(&hand, 752);
    assert_eq!((s.px, s.source), (2.4, resolve::PsfSource::Scaled));
    // A pixel σ (a version 6 file that set one) is kept whatever the optics.
    hand.scales.psf_sigma_px = Some(1.5);
    let s = psf(&hand, 752);
    assert_eq!((s.px, s.um, s.source), (1.5, None, resolve::PsfSource::Px));
    assert_eq!(
        resolve(&hand, ctx(752)).unwrap().slow_loop.psf_sigma_px,
        1.5
    );
}

/// A µm σ that comes to fewer pixels than the slow loop takes (a coarse
/// pixel) is an error at `/scales/psf_sigma_um`.
#[test]
fn a_psf_sigma_under_its_pixel_floor_is_an_error() {
    let ctx = Context {
        fps: Some(20.0),
        frame: [152, 152],
    };
    // A V4 binned 4 × 4: 6.4 µm per pixel, so 2.4 µm is 0.375 px.
    let mut p = preset("miniscope-v4");
    p.scales.cell_body_diameter_um = 20.0;
    assert_eq!(
        resolve(&p, ctx).unwrap_err().pointer,
        "/scales/psf_sigma_um"
    );
    p.scales.psf_sigma_um = Some(4.0);
    assert_eq!(resolve(&p, ctx).unwrap().psf_sigma.px, 0.625);
}

/// The motion searches are µm; one too small for the corrector at the
/// recording's pixel scale is an error at its pointer.
#[test]
fn a_motion_search_under_its_pixel_floor_is_an_error() {
    let ctx = Context {
        fps: Some(20.0),
        frame: [608, 608],
    };
    let mut p = CalaParams::default();
    p.motion.max_shift_um = 1.2;
    assert_eq!(
        resolve(&p, ctx).unwrap_err().pointer,
        "/motion/max_shift_um"
    );
    p.motion.max_shift_um = 1.6;
    assert_eq!(resolve(&p, ctx).unwrap().motion.max_shift, 1.0);
    p.motion.nonrigid.max_patch_shift_um = 0.4;
    assert!(
        resolve(&p, ctx).is_ok(),
        "rigid only: the patch search is unused"
    );
    p.motion.nonrigid.enabled = true;
    assert_eq!(
        resolve(&p, ctx).unwrap_err().pointer,
        "/motion/nonrigid/max_patch_shift_um"
    );
}

/// Version 5's px motion searches become µm at the layer's own optics,
/// else at the Miniscope V4's 1.6 µm per pixel, so they resolve to the
/// pixels version 5 ran with.
#[test]
fn version_5_motion_pixels_become_micrometres() {
    let v5 = json!({
        "motion": { "max_shift_px": 15.0, "nonrigid": { "enabled": true, "max_patch_shift_px": 3.0 } }
    });
    let v6 = migrate(v5, 5).unwrap();
    assert_eq!(
        v6["motion"],
        json!({ "max_shift_um": 24.0, "nonrigid": { "enabled": true, "max_patch_shift_um": 4.8 } })
    );
    // The layer's optics: a V3 (1.0 µm/px) keeps its pixels as µm; an
    // explicit binning counts.
    let v3 = json!({
        "optics": { "sensor_pixel_um": 6.0, "magnification": 6.0, "sensor_width_px": 752 },
        "motion": { "max_shift_px": 9.0 }
    });
    assert_eq!(
        migrate(v3, 5).unwrap()["motion"]["max_shift_um"],
        json!(9.0)
    );
    let binned = json!({
        "optics": { "sensor_pixel_um": 4.8, "magnification": 3.0, "binning": 2 },
        "motion": { "max_shift_px": 10.0 }
    });
    let v6 = migrate(binned, 5).unwrap();
    assert_eq!(v6["motion"]["max_shift_um"], json!(32.0));
    let p = layer::params_from_layer(&v6).unwrap();
    let ctx = Context {
        fps: Some(20.0),
        frame: [304, 304],
    };
    assert_eq!(resolve(&p, ctx).unwrap().motion.max_shift, 10.0);
    // Partial optics: the assumed V4.
    let partial = json!({ "optics": { "magnification": 6.0 }, "motion": { "max_shift_px": 5.0 } });
    assert_eq!(
        migrate(partial, 5).unwrap()["motion"]["max_shift_um"],
        json!(8.0)
    );
    // Null, absent and malformed.
    assert_eq!(
        migrate(json!({ "motion": { "max_shift_px": null } }), 5).unwrap(),
        json!({ "motion": {} })
    );
    assert_eq!(migrate(json!({}), 5).unwrap(), json!({}));
    assert!(migrate(json!({ "motion": { "max_shift_px": "x" } }), 5).is_err());
    assert!(migrate(json!({ "motion": { "nonrigid": 3 } }), 5).is_err());
    assert!(migrate(json!({ "optics": { "magnification": "x" } }), 5).is_err());
}

#[test]
fn miniscope_v4_resolves_like_the_assumed_microscope() {
    let p = preset("miniscope-v4");
    let d = footprint(&p, 608);
    assert_eq!(d.source, DiameterSource::Optics);
    assert_eq!(d.um_per_px, Some(4.8 / 3.0));
    assert_eq!(d.px, 10.0);
    // 2 × 2 subsampled frames: binning 2 from the sensor width, 3.2 µm/px.
    let d = footprint(&p, 304);
    assert_eq!(d.um_per_px, Some(4.8 * 2.0 / 3.0));
    assert_eq!(d.px, 5.0);
}

#[test]
fn miniscope_v3_is_one_micrometre_per_pixel() {
    let p = preset("miniscope-v3");
    let d = footprint(&p, 752);
    assert_eq!(d.source, DiameterSource::Optics);
    assert_eq!(d.um_per_px, Some(1.0));
    assert_eq!(d.px, 10.0 * DEFAULT_FOOTPRINT_SPREAD);
}

#[test]
fn the_snap_makes_v4_exact_at_other_spreads() {
    // The V4 round trip through `cell_diameter` at the spreads that give
    // 10, 12, 16 and 20 px, preset and assumed.
    for dpx in [10.0, 12.0, 16.0, 20.0] {
        let spread = (dpx * (4.8 / 3.0) / 10.0 * 1e4_f64).round() / 1e4;
        let mut p = preset("miniscope-v4");
        p.scales.footprint_spread = spread;
        assert_eq!(footprint(&p, 608).px, dpx, "default {dpx}");
        assert_eq!(footprint(&p, 304).px, dpx / 2.0, "default {dpx}, 304 px");
        let mut q = CalaParams::default();
        q.scales.footprint_spread = spread;
        assert_eq!(footprint(&q, 600).px, dpx, "assumed, default {dpx}");
    }
}

#[test]
fn the_pixel_override_wins_and_unknown_optics_assume_a_v4() {
    let mut p = preset("miniscope-v4");
    p.scales.cell_diameter_px = Some(12.0);
    let d = footprint(&p, 608);
    assert_eq!((d.px, d.source), (12.0, DiameterSource::Px));
    assert_eq!(d.um_per_px, Some(4.8 / 3.0));
    assert_eq!(
        resolve(
            &p,
            Context {
                fps: Some(20.0),
                frame: [608, 608]
            }
        )
        .unwrap()
        .slow_loop
        .cell_diameter_px,
        12.0
    );
    // The override without the optics: as set, no µm per pixel assumed.
    let mut q = CalaParams::default();
    q.scales.cell_diameter_px = Some(12.0);
    let d = footprint(&q, 752);
    assert_eq!(
        (d.px, d.source, d.um_per_px),
        (12.0, DiameterSource::Px, None)
    );

    // Body and spread follow the optics.
    p.scales.cell_diameter_px = None;
    p.scales.cell_body_diameter_um = 15.0;
    p.scales.footprint_spread = 2.0;
    p.optics = Optics {
        sensor_pixel_um: Some(2.2),
        magnification: Some(2.2),
        binning: None,
        sensor_width_px: Some(1200),
    };
    // Binning 2 from the sensor and frame widths: 2 µm per frame pixel.
    let d = footprint(&p, 600);
    assert_eq!((d.px, d.um_per_px), (15.0, Some(2.0)));

    // No magnification: the optics are not known, a Miniscope V4 at full
    // frame is assumed (the partial optics are not used), and the body and
    // spread still apply: 30 µm ÷ 1.6.
    p.optics.magnification = None;
    let d = footprint(&p, 600);
    assert_eq!(
        (d.px, d.source, d.um_per_px),
        (18.75, DiameterSource::Assumed, Some(4.8 / 3.0))
    );
}

#[test]
fn version_4_sample_counts_become_the_frames_they_ran_at() {
    let v4 = json!({
        "preprocess": { "warmup_s": 10.0, "background": { "boxcar_s": 0.25, "relax_s": 120.0 } },
        "motion": { "template_tau_s": 30.0, "template_refresh_s": 0.01, "warmup_s": 0.0, "max_shift_px": 9.0 },
        "discover": { "event_half_life_s": 150.0 },
        "factors": { "window_s": 30.0 },
        "time": { "fps_override": 30.0 }
    });
    assert_eq!(
        migrate(v4, 4).unwrap(),
        json!({
            "preprocess": { "warmup_frames": 200, "background": { "boxcar_frames": 5, "relax_s": 120.0 } },
            "motion": { "template_tau_s": 30.0, "template_refresh_frames": 1, "warmup_frames": 0, "max_shift_um": 14.4 },
            "discover": { "event_half_life_s": 150.0 },
            "factors": { "window_frames": 600 },
            "time": { "fps_override": 30.0 }
        })
    );
    // The defaults of version 4 are this version's defaults.
    let d4 = json!({
        "preprocess": { "warmup_s": 10.0, "background": { "boxcar_s": 0.25 } },
        "motion": { "template_tau_s": 20.0, "template_refresh_s": 1.0, "warmup_s": 10.0 },
        "factors": { "window_s": 30.0 }
    });
    let p = layer::params_from_layer(&migrate(d4, 4).unwrap()).unwrap();
    let d = CalaParams::default();
    assert_eq!(
        (p.preprocess, p.motion, p.factors),
        (d.preprocess, d.motion, d.factors)
    );
    assert!(migrate(json!({ "motion": { "warmup_s": "x" } }), 4).is_err());
    assert!(migrate(json!({ "preprocess": { "background": 3 } }), 4).is_err());
    // A layer without the block is unchanged.
    assert_eq!(
        migrate(json!({ "scales": {} }), 4).unwrap(),
        json!({ "scales": {} })
    );
}

#[test]
fn version_1_micrometres_keep_their_pixels() {
    let v1 = json!({
        "optics": { "sensor_pixel_um": 2.2, "magnification": 2.2, "sensor_width_px": 1200 },
        "scales": { "expected_cell_diameter_um": 15.0, "cell_diameter_px": null }
    });
    let v2 = migrate(v1, 1).unwrap();
    assert_eq!(
        v2["scales"],
        json!({ "cell_diameter_px": null, "cell_body_diameter_um": 15.0, "footprint_spread": 1.0 })
    );
    let p = layer::params_from_layer(&v2).unwrap();
    // As version 1 resolved it: 15 µm at 2 µm per pixel.
    assert_eq!(footprint(&p, 600).px, 7.5);
    // Nothing to rename: unchanged.
    let plain = json!({ "scales": { "cell_diameter_px": 16.0 }, "discover": {} });
    assert_eq!(migrate(plain.clone(), 1).unwrap(), plain);
    assert_eq!(migrate(json!({}), 1).unwrap(), json!({}));
}

#[test]
fn an_invalid_frame_rate_is_an_error() {
    let mut p = CalaParams::default();
    p.time.fps_override = Some(0.0);
    let ctx = Context {
        fps: Some(20.0),
        frame: [64, 64],
    };
    assert_eq!(resolve(&p, ctx).unwrap_err().pointer, "/time/fps_override");
}

/// A recording without a frame rate is an error unless the override is
/// set; the override wins over the file's rate.
#[test]
fn a_missing_frame_rate_is_an_error_until_overridden() {
    let mut p = CalaParams::default();
    let ctx = Context {
        fps: None,
        frame: [64, 64],
    };
    let e = resolve(&p, ctx).unwrap_err();
    assert_eq!(e.pointer, "/time/fps_override");
    assert!(e.message.contains("no frame rate"), "{}", e.message);
    p.time.fps_override = Some(30.0);
    assert_eq!(resolve(&p, ctx).unwrap().fps, 30.0);
    let file = Context {
        fps: Some(20.0),
        ..ctx
    };
    assert_eq!(resolve(&p, file).unwrap().fps, 30.0);
}

/// Every duration in seconds converts at the recording's frame rate, every
/// frame count (sample counts, compute blocks, per-frame sensor effects)
/// stays, and every per-frame rate follows its time constant.
#[test]
fn durations_and_rates_follow_the_frame_rate() {
    for fps in [10.0, 20.0, 30.0, 60.0] {
        let v = view(fps);
        let k = fps / 20.0;
        let at = |frames20: f64| (frames20 * k).round() as u64;
        // Frame counts at every rate.
        assert_eq!(v.preprocess.warmup_frames, 200, "{fps}");
        assert_eq!(v.preprocess.background_boxcar, 5, "{fps}");
        assert_eq!(v.motion.template_refresh, 20, "{fps}");
        assert_eq!(v.motion.warmup_frames, 200, "{fps}");
        assert_eq!(v.factors.window_frames, 600, "{fps}");
        assert_eq!(v.motion.template_tau, at(400.0) as f64, "{fps}");
        let s = &v.slow_loop;
        assert_eq!(s.event_half_life_frames, at(2000.0), "{fps}");
        assert_eq!(s.reject_cooldown_frames, at(400.0), "{fps}");
        assert_eq!(s.probation_frames, at(4800.0), "{fps}");
        assert_eq!(s.probe_gap_frames, at(100.0), "{fps}");
        assert_eq!(s.stats_half_life_frames, at(6000.0), "{fps}");
        assert_eq!(s.reservoir_refine_frames, at(2400.0), "{fps}");
        assert_eq!(s.churn_readd_window_frames, at(4800.0), "{fps}");
        assert_eq!(s.churn_frames, at(2400.0), "{fps}");
        assert_eq!(s.ledger_max_freeze_frames, at(100.0), "{fps}");
        assert_eq!(v.lookback.max_frames, at(3000.0), "{fps}");
        assert_eq!(v.settle.final_max_frames, at(18000.0), "{fps}");
        // A schedule, not a duration.
        assert_eq!(s.commit_interval_frames, 100, "{fps}");
        // Rates: per frame, inversely proportional to the frame rate.
        let r = |rate20: f64| (rate20 / k) as f32;
        assert_eq!(v.preprocess.noise_eta as f32, r(0.002), "{fps}");
        assert_eq!(v.motion.stats_rate as f32, r(0.02), "{fps}");
        assert_eq!(v.motion.weight_rate as f32, r(0.001), "{fps}");
        assert_eq!(s.ledger_base_rate as f32, r(0.02), "{fps}");
        assert_eq!(s.ledger_scale_rate as f32, r(0.01), "{fps}");
    }
    // The shortest event: 0.15 s, never fewer than 3 frames.
    let ev = |fps| view(fps).slow_loop.event_frames;
    assert_eq!([ev(10.0), ev(20.0), ev(40.0), ev(60.0)], [3, 3, 6, 9]);
    // The non-rigid smoother keeps a 50 ms half-life.
    let mut p = CalaParams::default();
    p.motion.nonrigid.enabled = true;
    for (fps, alpha) in [(20.0, 0.5f32), (10.0, 0.75)] {
        let v = resolve(
            &p,
            Context {
                fps: Some(fps),
                frame: [600, 600],
            },
        )
        .unwrap();
        let nr = v.motion.nonrigid.unwrap();
        assert_eq!(nr.temporal_alpha as f32, alpha, "{fps}");
        assert_eq!(nr.shrink_rate as f32, (0.05 * 20.0 / fps) as f32, "{fps}");
    }
}

/// At 20 fps every per-frame rate is bit for bit the engine's own constant
/// (`frames_f32` and the rates are f32 expressions; 20 fps must not move a
/// single bit).
#[test]
fn rates_at_20_fps_are_the_engines_constants() {
    use crate::discover::SlowLoopConfig;
    use crate::motion::{MotionConfig, NonRigidConfig};
    use crate::preprocess::noise::{NoiseConfig, NoiseEstimator};
    let bits = |x: f64| (x as f32).to_bits();
    let mut p = CalaParams::default();
    p.motion.nonrigid.enabled = true;
    let v = resolve(
        &p,
        Context {
            fps: Some(20.0),
            frame: [600, 600],
        },
    )
    .unwrap();
    let NoiseEstimator::MedianTracker { eta } = NoiseConfig::default().estimator else {
        panic!("the default noise estimator is the median tracker");
    };
    assert_eq!(bits(v.preprocess.noise_eta), eta.to_bits());
    assert_eq!(eta, 0.002);
    let (m, nr) = (MotionConfig::default(), NonRigidConfig::default());
    assert_eq!(bits(v.motion.stats_rate), m.stats_rate.to_bits());
    assert_eq!(bits(v.motion.weight_rate), m.weight_rate.to_bits());
    let nv = v.motion.nonrigid.unwrap();
    assert_eq!(bits(nv.temporal_alpha), nr.temporal_alpha.to_bits());
    assert_eq!(bits(nv.shrink_rate), nr.shrink_rate.to_bits());
    let s = SlowLoopConfig::default();
    assert_eq!(
        bits(v.slow_loop.ledger_base_rate),
        s.ledger_base_rate.to_bits()
    );
    assert_eq!(
        bits(v.slow_loop.ledger_scale_rate),
        s.ledger_scale_rate.to_bits()
    );
    assert_eq!(
        v.slow_loop.ledger_max_freeze_frames,
        u64::from(s.ledger_max_freeze_frames)
    );
    // The ledger's scale steps were literals 1.01 and 0.99.
    let r = v.slow_loop.ledger_scale_rate as f32;
    assert_eq!((1.0 + r).to_bits(), 1.01f32.to_bits());
    assert_eq!((1.0 - r).to_bits(), 0.99f32.to_bits());
    // And the constants the defaults hold are the literals they replaced.
    assert_eq!(m.stats_rate, 0.02);
    assert_eq!(nr.shrink_rate, 0.05);
    assert_eq!(nr.temporal_alpha, 0.5);
}

// ---- parity with the engine ----

/// The default params, resolved, give the values the engine uses: the
/// engine's own defaults, except where the app ships other values
/// (look-back's cluster replay and merge guard), which the TS drift test
/// checks against the app's constants.
#[test]
fn defaults_resolve_to_the_engines_values() {
    use crate::discover::{
        ChurnConfig, JointSign, JointUpdate, MergeRule as EMerge, RefineGate as EGate,
        SlowLoopConfig, VisitSchedule,
    };
    use crate::motion::{MotionConfig, NonRigidConfig};
    use crate::preprocess::flatfield::OnlineFlatFieldConfig;
    use crate::preprocess::flicker::FlickerMode;
    use crate::preprocess::lines::LineMode;
    use crate::preprocess::PreprocessConfig;
    use crate::qc::QcConfig;
    use crate::trace::{BackgroundModel as EBg, SolverConfig};

    {
        // At 20 fps, the rate the engine's frame counts were tuned at.
        let fps = 20.0f32;
        let v = view(f64::from(fps));
        // The engine holds f32: each value converts to the engine's exactly.

        // Preprocessing (background relaxation at the recording's fps).
        let pre = PreprocessConfig::for_fps(fps);
        let pv = &v.preprocess;
        assert_eq!(pv.warmup_frames, pre.warmup_frames as u64);
        assert_eq!(pv.flicker, Flicker::Both);
        assert_eq!(pre.flicker.mode, FlickerMode::Both);
        assert_eq!(pv.lines, Lines::Both);
        assert_eq!(pre.lines, LineMode::Both);
        assert_eq!(pv.fov_rel_threshold as f32, pre.fov.rel_threshold);
        assert_eq!(pv.fov_fit_disk, pre.fov.fit_disk);
        assert_eq!(pv.fov_margin_px as usize, pre.fov.margin_px);
        assert_eq!(pv.hot_pixel_k_sigma as f32, pre.hot.k_sigma);
        assert_eq!(pv.background_boxcar as usize, pre.background.boxcar);
        assert_eq!(
            pv.background_relax_frames as f32,
            pre.background.relax_frames
        );
        assert_eq!(
            pv.flatten_cell_diameter_px as f32,
            pre.flatten.cell_diameter_px
        );
        // At the default diameter the flattener's own default σ (2 d) and
        // the default length in µm give the same pixels.
        assert_eq!(pv.flatten_sigma_px as f32, pre.flatten.sigma());

        // Motion (the app's motion warm-up equals the calibration's).
        let mo = MotionConfig::default();
        let nr = NonRigidConfig::default();
        assert_eq!(v.motion.max_shift as f32, mo.max_shift);
        assert_eq!(v.motion.template_tau as f32, mo.template_tau);
        assert_eq!(v.motion.template_refresh as usize, mo.template_refresh);
        assert_eq!(v.motion.warmup_frames, 200);
        assert_eq!(mo.nonrigid, None);
        assert_eq!(v.motion.nonrigid, None);
        let mut p = CalaParams::default();
        p.motion.nonrigid.enabled = true;
        let on = resolve(
            &p,
            Context {
                fps: Some(f64::from(fps)),
                frame: [600, 600],
            },
        )
        .unwrap();
        let nv = on.motion.nonrigid.unwrap();
        assert_eq!((nv.grid[0] as usize, nv.grid[1] as usize), nr.grid);
        assert_eq!(nv.max_patch_shift as f32, nr.max_patch_shift);

        // Flat field, at the recording's fps.
        let ff = OnlineFlatFieldConfig::for_fps(fps);
        assert_eq!(
            v.flat_field.half_life_frames as f64,
            ff.estimator.half_life_frames
        );
        assert_eq!(
            v.flat_field.offset_half_life_frames as f64,
            ff.estimator.offset_half_life_frames
        );
        assert_eq!(v.flat_field.first_frames, ff.first_frames);
        assert_eq!(v.flat_field.refine_every_frames, ff.refine_every_frames);

        // Slow loop.
        let s = SlowLoopConfig::default();
        let sv = &v.slow_loop;
        assert_eq!(sv.cell_diameter_px as f32, s.cell_diameter_px);
        assert_eq!(sv.psf_sigma_px as f32, s.psf_sigma_px);
        assert_eq!(sv.tile_px as usize, s.tile_px);
        assert_eq!(sv.margin_px as usize, s.margin_px);
        assert_eq!(sv.frames_per_tile as usize, s.frames_per_tile);
        assert_eq!(sv.reservoir_max_bytes as usize, s.reservoir_max_bytes);
        assert_eq!(sv.event_half_life_frames as f32, s.event_half_life_frames);
        assert_eq!(sv.accept_z as f32, s.accept_z);
        assert_eq!(sv.event_z as f32, s.event_z);
        assert_eq!(sv.min_events, s.min_events);
        assert_eq!(sv.merge_corr as f32, s.merge_corr);
        assert_eq!(
            u64::from(sv.commit_interval_frames),
            s.commit_interval_frames
        );
        assert_eq!(sv.reject_cooldown_frames, s.reject_cooldown_frames);
        assert_eq!(sv.event_frames, u64::from(s.event_frames));
        assert_eq!(sv.probation_frames, s.probation_frames);
        assert_eq!(sv.probe_gap_frames, s.probe_gap_frames);
        assert_eq!(sv.stats_half_life_frames as f32, s.stats_half_life_frames);
        assert_eq!(sv.support_alpha as f32, s.support_alpha);
        assert_eq!(sv.refine_z as f32, s.refine_z);
        assert_eq!(s.refine_gate, EGate::SplitHalf);
        assert_eq!(sv.refine_gate, RefineGate::SplitHalf);
        assert_eq!(s.merge_rule, EMerge::SplitHalf);
        assert_eq!(sv.merge_rule, MergeRule::SplitHalf);
        assert_eq!(sv.reservoir_refine_frames, s.reservoir_refine_frames);
        assert_eq!(sv.merge_z as f32, s.merge_z);
        assert_eq!(sv.merge_guard_max_ovl as f32, s.merge_guard_max_ovl);
        assert_eq!(sv.merge_refit_max_ovl as f32, s.merge_refit_max_ovl);
        assert_eq!(sv.warm_start, s.warm_start);
        assert_eq!(sv.joint_neighbours, s.joint_neighbours);
        assert_eq!(sv.cluster_rho_min as f32, s.cluster_rho_min);
        assert_eq!(sv.cluster_max as usize, s.cluster_max);
        assert_eq!(s.joint_sign_rule, JointSign::All);
        assert_eq!(sv.joint_sign_rule, ClusterSign::All);
        assert_eq!(sv.joint_l1 as f32, s.joint_l1);
        let ch = ChurnConfig::default();
        assert_eq!(s.churn, ch);
        assert_eq!(sv.churn_readd_window_frames, ch.readd_window_frames);
        assert_eq!(sv.churn_frames, ch.churn_frames);
        assert_eq!(sv.background, BackgroundModel::Ring);
        assert_eq!(
            s.background,
            EBg::Ring {
                inner_px: sv.ring_px[0] as f32,
                outer_px: sv.ring_px[1] as f32
            }
        );
        assert_eq!(u64::from(sv.seed), s.seed);
        // Shipped by the app's look-back (`LOOKBACK` in slow-runner.ts),
        // not by the engine's Default.
        assert_eq!(s.joint_update, JointUpdate::Off);
        assert_eq!(sv.joint_update, ClusterUpdate::All);
        assert!(s.merge_guard_min_sep.is_infinite());
        assert_eq!(sv.merge_guard_min_sep, Some(0.6));

        // Visit rate: the fixed schedule.
        let vs = VisitSchedule::fixed();
        assert_eq!(v.visit.auto, vs.auto);
        assert_eq!(v.visit.target, vs.target);

        // Trace solve and QC pass rule.
        let so = SolverConfig::default();
        assert_eq!(v.trace.tol as f32, so.tol);
        assert_eq!(v.trace.max_sweeps, so.max_sweeps);
        let qc = QcConfig::for_fps(fps);
        assert_eq!(v.qc.min_snr as f32, qc.pass.min_snr);
        assert_eq!(v.qc.pair_r as f32, qc.pass.pair_r);
        assert_eq!(v.qc.motion_r2_flag as f32, qc.motion_r2_flag);
    }
}

// ---- engine configs built from params ----

/// Frame rates the builders are checked at: integer and non-integer.
const BUILD_FPS: [f32; 6] = [19.98, 20.0, 23.976, 29.97, 30.0, 60.0];

/// The engine's preprocessing config at `fps` with its flattener σ given
/// explicitly, as params give it (the same pixels as its derived 2 d).
fn engine_preprocess(fps: f32) -> crate::preprocess::PreprocessConfig {
    let mut c = crate::preprocess::PreprocessConfig::for_fps(fps);
    c.flatten.sigma_px = Some(c.flatten.sigma());
    c
}

fn engine_at(p: &CalaParams, fps: f32) -> super::engine::Engine {
    super::engine::Engine::build(
        p,
        Context {
            fps: Some(f64::from(fps)),
            frame: [600, 600],
        },
    )
    .unwrap()
}

/// The engine's own configuration, as params, builds at 20 fps exactly the
/// configs the engine's `Default` and `for_fps` give; at any frame rate,
/// the durations the engine has always converted (`for_fps`) match.
#[test]
fn engine_params_build_the_engines_configs() {
    use super::loose::engine_params;
    use crate::discover::{LookbackConfig, SlowLoopConfig, VisitSchedule};
    use crate::motion::{MotionConfig, NonRigidConfig};
    use crate::preprocess::flatfield::OnlineFlatFieldConfig;
    use crate::qc::QcConfig;
    use crate::trace::SolverConfig;

    for fps in BUILD_FPS {
        let e = engine_at(&engine_params(), fps);
        let pre = engine_preprocess(fps);
        assert_eq!(
            e.preprocess.background.relax_frames,
            pre.background.relax_frames
        );
        assert_eq!(e.preprocess.flicker, pre.flicker, "{fps}");
        assert_eq!(e.preprocess.noise, pre.noise, "{fps}");
        assert_eq!(e.preprocess.flatten, pre.flatten, "{fps}");
        assert_eq!(e.flat_field, OnlineFlatFieldConfig::for_fps(fps), "{fps}");
        assert_eq!(e.qc, QcConfig::for_fps(fps), "{fps}");
        assert_eq!(e.solver, SolverConfig::default());
        assert_eq!(e.visit, VisitSchedule::fixed());
        assert!(e.lookback.is_none());
        assert_ne!(e.slow_loop.fingerprint, 0);
    }
    let e = engine_at(&engine_params(), 20.0);
    assert_eq!(e.preprocess, engine_preprocess(20.0));
    assert_eq!(e.qc_at(20.0), QcConfig::for_fps(20.0));
    assert_eq!(e.motion, MotionConfig::default());
    assert_eq!(e.motion_warmup_frames, 200);
    assert_eq!(
        e.slow_loop,
        SlowLoopConfig {
            fingerprint: e.slow_loop.fingerprint,
            ..SlowLoopConfig::default()
        }
    );
    let mut p = engine_params();
    p.motion.nonrigid.enabled = true;
    p.lookback.enabled = true;
    let e = engine_at(&p, 20.0);
    assert_eq!(
        e.motion,
        MotionConfig {
            nonrigid: Some(NonRigidConfig::default()),
            ..MotionConfig::default()
        }
    );
    let lb = e.lookback.unwrap();
    let d = LookbackConfig::default();
    assert_eq!(
        (lb.rate, lb.max_frames, lb.order, lb.target),
        (d.rate, d.max_frames, d.order, d.target)
    );
}

/// The default params differ from the engine's configuration only in the
/// cluster replay, the merge guard and look-back.
#[test]
fn default_params_are_the_engine_params_plus_the_apps_look_back() {
    use crate::discover::{JointUpdate, SlowLoopConfig};
    let e = engine_at(&CalaParams::default(), 20.0);
    assert_eq!(e.slow_loop.joint_update, JointUpdate::All);
    assert_eq!(e.slow_loop.merge_guard_min_sep, 0.6);
    assert_eq!(
        e.slow_loop,
        SlowLoopConfig {
            joint_update: JointUpdate::All,
            merge_guard_min_sep: 0.6,
            fingerprint: e.slow_loop.fingerprint,
            ..SlowLoopConfig::default()
        }
    );
    let lb = e.lookback.unwrap();
    assert_eq!((lb.rate, lb.max_frames), (2.0, 3000));
}

/// The loose-argument entry points keep the ring and the margin at their
/// pixel sizes at any diameter in range and any pixel scale, exactly.
#[test]
fn a_fixed_ring_is_exact_at_any_diameter() {
    use super::loose::{engine_params, set_diameter_fixed_ring};
    use crate::trace::BackgroundModel as EBg;
    // Every diameter in the schema's range of `scales.cell_diameter_px`.
    let mut ds: Vec<f64> = (4..=64).map(f64::from).collect();
    ds.extend([4.5, 6.4, 7.3, 9.99, 10.5, 12.7, 14.5, 15.9, 33.3]);
    ds.extend((1..190).map(|k| 4.0 + f64::from(k) * 0.317));
    for (k, d) in ds.into_iter().enumerate() {
        let mut p = engine_params();
        if k % 2 == 1 {
            // A Miniscope V3's optics (1.0 µm/px) instead of the assumed V4.
            p.optics.sensor_pixel_um = Some(6.0);
            p.optics.magnification = Some(6.0 + 0.01 * (k % 7) as f64);
        }
        set_diameter_fixed_ring(&mut p, f64::from(d as f32), [0, 0]);
        let s = engine_at(&p, 20.0).slow_loop;
        assert_eq!(s.cell_diameter_px, d as f32);
        assert_eq!(s.margin_px, 24, "{d}");
        assert_eq!(
            s.background,
            EBg::Ring {
                inner_px: 12.0,
                outer_px: 20.0
            },
            "{d}"
        );
    }
}

/// The flattener σ, the ring and the footprint smoothing are lengths in µm
/// through the optics: the cell diameter does not move them, a pixel σ
/// overrides the flattener's.
#[test]
fn background_lengths_do_not_follow_the_diameter() {
    let lengths = |p: &CalaParams| {
        let e = engine_at(p, 20.0);
        (
            e.preprocess.flatten.sigma_px,
            e.slow_loop.background,
            e.slow_loop.smooth_sigma_px,
            e.slow_loop.margin_px,
        )
    };
    let mut p = CalaParams::default();
    let at_default = lengths(&p);
    assert_eq!(
        at_default,
        (
            Some(20.0),
            crate::trace::BackgroundModel::Ring {
                inner_px: 12.0,
                outer_px: 20.0
            },
            1.0,
            24
        )
    );
    for d in [6.0, 13.0, 16.0, 20.0, 40.0] {
        p.scales.cell_diameter_px = Some(d);
        assert_eq!(lengths(&p), at_default, "{d}");
    }
    p.scales.flatten_sigma_um = 48.0;
    assert_eq!(lengths(&p).0, Some(30.0));
    p.scales.flatten_sigma_px = Some(25.0);
    assert_eq!(lengths(&p).0, Some(25.0));
    // A Miniscope V3 (1.0 µm/px): the same µm, more pixels; the margin
    // covers the 32 px ring with the same slack.
    let mut v3 = CalaParams::default();
    v3.optics.sensor_pixel_um = Some(6.0);
    v3.optics.magnification = Some(6.0);
    assert_eq!(
        lengths(&v3),
        (
            Some(32.0),
            crate::trace::BackgroundModel::Ring {
                inner_px: 19.2,
                outer_px: 32.0
            },
            1.6,
            39
        )
    );
}

/// The fingerprint covers what changes results and nothing else.
#[test]
fn the_fingerprint_follows_the_results_fields_only() {
    use super::engine::{fingerprint, fingerprint_hex};
    let a = CalaParams::default();
    assert_eq!(fingerprint(&a), fingerprint(&a.clone()));
    assert_eq!(fingerprint_hex(&a).len(), 64);
    let mut b = a.clone();
    b.discover.merge.guard_min_sep_d = None;
    assert_ne!(fingerprint(&a), fingerprint(&b));
    let mut c = a.clone();
    c.compute.repeatable = !c.compute.repeatable;
    assert_ne!(fingerprint(&a), fingerprint(&c));
    // The target speed decides whether Background settle runs.
    let mut fixed = a.clone();
    fixed.compute.speed.mode = SpeedMode::Fixed;
    assert_ne!(fingerprint(&a), fingerprint(&fixed));
    let mut faster = fixed.clone();
    faster.compute.speed.fps += 10.0;
    assert_ne!(fingerprint(&fixed), fingerprint(&faster));
    // What the chosen mode does not read, the worker counts and the export
    // block leave it alone.
    let mut d = a.clone();
    d.compute.speed.fps += 10.0;
    d.compute.speed.curve = SpeedCurve::StepDown;
    d.compute.speed.auto_budget = 2.0;
    d.compute.visit_workers = Some(3);
    d.compute.settle_pool = Some(1);
    d.export.pass_qc_only = !d.export.pass_qc_only;
    assert_eq!(fingerprint(&a), fingerprint(&d));
    let mut fixed_other = fixed.clone();
    fixed_other.compute.speed.curve = SpeedCurve::StepDown;
    assert_eq!(fingerprint(&fixed), fingerprint(&fixed_other));
}

// ---- the app's configurations (the wasm bindings) ----
//
// The app sends one params layer per run (`apps/cala/src/lib/run-params.ts`);
// the bindings build every engine object from it. Each shape the app sends
// builds, at 20 fps, the configs the engine's own `Default` and `for_fps`
// give, plus the options of that shape.

/// The layers the app sends: look-back on (the defaults), look-back off,
/// and a live stream with factors (the Final settle on factors).
const APP_LOOKBACK_ON: &str = "{}";
const APP_LOOKBACK_OFF: &str = r#"{"lookback": {"enabled": false},
    "discover": {"cluster": {"update": "off"}, "merge": {"guard_min_sep_d": null}}}"#;
const APP_FACTOR_SETTLE: &str = r#"{"lookback": {"enabled": false},
    "discover": {"cluster": {"update": "refine"}, "merge": {"guard_min_sep_d": null}}}"#;

fn app_params(layer: &str) -> CalaParams {
    super::layer::params_from_layer(&serde_json::from_str(layer).unwrap()).unwrap()
}

#[test]
fn the_apps_slow_loop_shapes_build_the_engines_configs() {
    use crate::discover::{JointUpdate, SlowLoopConfig};
    use crate::preprocess::flatten::FlattenConfig;
    // At 20 fps, where the engine's frame counts and rates are its defaults.
    {
        let fps = 20.0f32;
        for (layer, update, guard, lookback) in [
            (APP_LOOKBACK_ON, JointUpdate::All, 0.6, true),
            (APP_LOOKBACK_OFF, JointUpdate::Off, f32::INFINITY, false),
            (APP_FACTOR_SETTLE, JointUpdate::Refine, f32::INFINITY, false),
        ] {
            let e = engine_at(&app_params(layer), fps);
            assert_eq!(
                e.slow_loop,
                SlowLoopConfig {
                    joint_update: update,
                    merge_guard_min_sep: guard,
                    fingerprint: e.slow_loop.fingerprint,
                    ..SlowLoopConfig::default()
                },
                "{layer} {fps}"
            );
            assert_eq!(
                e.preprocess.flatten,
                FlattenConfig {
                    cell_diameter_px: 10.0,
                    sigma_px: Some(20.0),
                    ..FlattenConfig::default()
                }
            );
            let lb = e.lookback.map(|l| (l.rate, l.max_frames));
            assert_eq!(lb, lookback.then_some((2.0, 3000)), "{layer}");
        }
    }
}

#[test]
fn the_apps_other_configs_are_the_engines() {
    use crate::discover::VisitSchedule;
    use crate::motion::MotionConfig;
    use crate::preprocess::flatfield::OnlineFlatFieldConfig;
    use crate::qc::QcConfig;
    use crate::trace::SolverConfig;
    {
        let fps = 20.0f32;
        let e = engine_at(&app_params(APP_LOOKBACK_ON), fps);
        assert_eq!(e.preprocess, engine_preprocess(fps), "{fps}");
        assert_eq!(e.flat_field, OnlineFlatFieldConfig::for_fps(fps), "{fps}");
        assert_eq!(e.qc, QcConfig::for_fps(fps), "{fps}");
        assert_eq!(e.solver, SolverConfig::default());
        assert_eq!(e.motion, MotionConfig::default());
        assert_eq!(e.motion_warmup_frames, 200);
        assert_eq!(e.visit, VisitSchedule::fixed());
    }
    let auto = app_params(r#"{"discover": {"visit": {"mode": "auto"}}}"#);
    assert_eq!(engine_at(&auto, 20.0).visit, VisitSchedule::auto());
}

#[test]
fn a_layer_names_its_unknown_keys() {
    use super::layer::params_from_layer;
    let e = params_from_layer(&json!({"discover": {"acept_z": 4}})).unwrap_err();
    assert_eq!(e.pointer, "/discover/acept_z");
    assert!(params_from_layer(&json!({"discover": {"accept_z": "x"}})).is_err());
    assert!(params_from_layer(&json!([1])).is_err());
    let p = params_from_layer(&json!({"scales": {"cell_diameter_px": 16.0}})).unwrap();
    assert_eq!(p.scales.cell_diameter_px, Some(16.0));
    assert_eq!(p.discover, Discover::default());
}

/// `resolve` refuses a field outside its schema range or numeric choices, a
/// non-finite value and a derived footprint outside the range of
/// `scales.cell_diameter_px`, naming the field; nullable fields and the
/// defaults pass.
#[test]
fn resolve_refuses_values_outside_the_schema_ranges() {
    use super::layer::params_from_layer;
    let ctx = Context {
        fps: Some(20.0),
        frame: [600, 600],
    };
    let refused = |layer: Value| {
        let p = params_from_layer(&layer).unwrap();
        let e = resolve(&p, ctx).unwrap_err();
        (e.pointer, e.message)
    };
    assert!(resolve(&CalaParams::default(), ctx).is_ok());
    assert_eq!(
        refused(json!({"scales": {"cell_body_diameter_um": 0.0}})),
        (
            "/scales/cell_body_diameter_um".into(),
            "must be at least 1".into()
        )
    );
    assert_eq!(
        refused(json!({"discover": {"tile_px": 0}})).0,
        "/discover/tile_px"
    );
    assert_eq!(
        refused(json!({"scales": {"cell_diameter_px": 65.0}})).1,
        "must be at most 64"
    );
    // An open interval: the engine refuses both ends, so `resolve` does first.
    assert_eq!(
        refused(json!({"preprocess": {"fov": {"rel_threshold": 0.0}}})),
        (
            "/preprocess/fov/rel_threshold".into(),
            "must be greater than 0".into()
        )
    );
    assert_eq!(
        refused(json!({"preprocess": {"fov": {"rel_threshold": 1.0}}})).1,
        "must be less than 1"
    );
    assert!(
        params_from_layer(&json!({"preprocess": {"fov": {"rel_threshold": 0.001}}}))
            .map(|p| resolve(&p, ctx).is_ok())
            .unwrap()
    );
    assert_eq!(
        refused(json!({"compute": {"visit_workers": 65}})).0,
        "/compute/visit_workers"
    );
    assert_eq!(
        refused(json!({"settle": {"background": {"cap": 0.667}}})),
        (
            "/settle/background/cap".into(),
            "must be one of 0, 0.5, 1, 2".into()
        )
    );
    assert!(
        params_from_layer(&json!({"compute": {"visit_workers": null}}))
            .map(|p| resolve(&p, ctx).is_ok())
            .unwrap()
    );
    let mut nan = CalaParams::default();
    nan.discover.accept_z = f64::NAN;
    let e = resolve(&nan, ctx).unwrap_err();
    assert_eq!(
        (e.pointer.as_str(), e.message.as_str()),
        ("/discover/accept_z", "must be a finite number")
    );
    // A cell body in range whose footprint is not: 2 µm × 1.6 at 1.6 µm/px.
    let (ptr, msg) = refused(json!({"scales": {"cell_body_diameter_um": 2.0}}));
    assert_eq!(ptr, "/scales/cell_body_diameter_um");
    assert!(msg.contains("it must be 4–64 px"), "{msg}");
}

/// Every config the engine validates, built from `p`; the first refusal.
fn engine_refusal(p: &CalaParams) -> Option<String> {
    let e = super::engine::Engine::build(
        p,
        Context {
            fps: Some(20.0),
            frame: [600, 600],
        },
    )
    .map_err(|e| format!("{}: {}", e.pointer, e.message))
    .ok()?;
    e.preprocess
        .validate()
        .map_err(|e| e.to_string())
        .and_then(|()| e.slow_loop.validate().map_err(|e| e.to_string()))
        .and_then(|()| e.solver.validate().map_err(|e| e.to_string()))
        .and_then(|()| e.qc.validate().map_err(|e| e.to_string()))
        .and_then(|()| {
            crate::motion::corrector::MotionCorrector::new(600, 600, e.motion.clone())
                .map(|_| ())
                .map_err(|e| e.to_string())
        })
        .err()
}

/// `p` with the field at `pointer` set to `x`.
fn with_field(pointer: &str, x: f64) -> Result<CalaParams, super::resolve::ResolveError> {
    let mut layer = json!(x);
    for key in pointer
        .split('/')
        .skip(1)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
    {
        layer = json!({ key: layer });
    }
    super::layer::params_from_layer(&layer)
}

/// A schema end the engine does not accept is a schema bug: at each inclusive
/// bound of every number the engine builds and validates its configs, and
/// at each exclusive bound `resolve` refuses the value before the engine
/// runs.
#[test]
fn the_schema_bounds_are_the_engines() {
    let ctx = Context {
        fps: Some(20.0),
        frame: [600, 600],
    };
    // Fields whose bound is met only through another field or the optics,
    // which `resolve` states in its own message.
    let in_px_by_resolve = [
        "/scales/cell_body_diameter_um",
        "/scales/psf_sigma_um",
        "/scales/psf_sigma_px",
        "/scales/cell_diameter_px",
        "/scales/footprint_spread",
        "/motion/max_shift_um",
        "/motion/nonrigid/max_patch_shift_um",
        "/discover/ring/inner_um",
        "/discover/ring/outer_um",
        "/discover/margin_px",
        "/optics/sensor_pixel_um",
        "/optics/magnification",
        "/optics/binning",
        "/optics/sensor_width_px",
    ];
    let mut failures = Vec::new();
    for (ptr, f) in leaves() {
        if in_px_by_resolve.contains(&ptr.as_str()) {
            continue;
        }
        for (key, exclusive) in [
            ("minimum", false),
            ("maximum", false),
            ("exclusiveMinimum", true),
            ("exclusiveMaximum", true),
        ] {
            let Some(x) = f.get(key).and_then(Value::as_f64) else {
                continue;
            };
            let Ok(p) = with_field(&ptr, x) else {
                continue;
            };
            let refused = resolve(&p, ctx).err().map(|e| e.message);
            if exclusive {
                if refused.is_none() {
                    failures.push(format!("{ptr} = {x} ({key}) is not refused by resolve"));
                }
            } else if let Some(why) = refused.or_else(|| engine_refusal(&p)) {
                failures.push(format!("{ptr} = {x} ({key}): {why}"));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// A slow loop and its visit workers built from the same params share a
/// fingerprint; other results params give another one.
#[test]
fn the_same_params_give_the_same_fingerprint() {
    let fp = |layer: &str| engine_at(&app_params(layer), 20.0).slow_loop.fingerprint;
    assert_eq!(fp(APP_LOOKBACK_ON), fp(APP_LOOKBACK_ON));
    assert_ne!(fp(APP_LOOKBACK_ON), fp(APP_LOOKBACK_OFF));
    assert_ne!(fp(APP_LOOKBACK_OFF), fp(APP_FACTOR_SETTLE));
}

/// What a worker rebuilds from the resolved JSON is what was resolved.
#[cfg(feature = "jsbindings")]
#[test]
fn resolved_params_round_trip_through_json() {
    use super::js::ResolvedParams;
    let mut p = CalaParams::default();
    p.scales.cell_diameter_px = Some(16.0);
    let ctx = Context {
        fps: Some(29.97),
        frame: [608, 608],
    };
    let r = ResolvedParams::new(p, ctx).unwrap();
    let json = r.to_json();
    let back = ResolvedParams::from_json(&json).unwrap();
    assert_eq!(back.to_json(), json);
    assert_eq!(back.engine().slow_loop, r.engine().slow_loop);
    assert_eq!(back.engine().preprocess, r.engine().preprocess);
    assert_eq!(back.engine().slow_loop.cell_diameter_px, 16.0);
    let v: Value = serde_json::from_str(&json).unwrap();
    assert_eq!(v["engine"]["cell_diameter"]["px"], 16.0);
    assert_eq!(v["fingerprint"].as_str().unwrap().len(), 64);
}

/// The default margin covers the ring at every outer radius, with the
/// same slack: exactly 24 px for the default ring at the assumed V4 and
/// 39 px at a V3's 1.0 µm/px, as when both followed the default diameter.
#[test]
fn the_default_margin_covers_the_ring() {
    use crate::trace::BackgroundModel as EBg;
    let at = |outer_um: f64, v3: bool| {
        let mut p = CalaParams::default();
        p.discover.ring.inner_um = 0.6 * outer_um;
        p.discover.ring.outer_um = outer_um;
        if v3 {
            p.optics.sensor_pixel_um = Some(6.0);
            p.optics.magnification = Some(6.0);
        }
        let s = engine_at(&p, 20.0).slow_loop;
        let EBg::Ring { inner_px, outer_px } = s.background else {
            panic!("ring");
        };
        (inner_px, outer_px, s.margin_px)
    };
    assert_eq!(at(32.0, false), (12.0, 20.0, 24));
    assert_eq!(at(32.0, true), (19.2, 32.0, 39));
    assert_eq!(at(50.0, true), (30.0, 50.0, 60));
    for k in 0..=600 {
        for v3 in [false, true] {
            let outer_um = 4.0 + f64::from(k) * 0.33;
            let (inner, outer, margin) = at(outer_um, v3);
            assert!(outer > inner, "{outer_um}");
            assert!(margin as f32 >= outer.ceil(), "{outer_um}");
        }
    }
}

/// A margin that does not cover the ring, or a ring whose outer radius is
/// not past its inner one, is refused at the field that causes it.
#[test]
fn a_margin_that_misses_the_ring_is_an_error() {
    let ctx = Context {
        fps: Some(20.0),
        frame: [600, 600],
    };
    let mut p = CalaParams::default();
    p.discover.margin_px = Some(19);
    assert_eq!(resolve(&p, ctx).unwrap_err().pointer, "/discover/margin_px");
    p.discover.margin_px = Some(20);
    assert!(resolve(&p, ctx).is_ok());
    p.discover.margin_px = None;
    p.discover.ring.outer_um = 48.0;
    assert!(
        resolve(&p, ctx).is_ok(),
        "the default margin follows the ring"
    );
    p.discover.margin_px = Some(24);
    assert_eq!(resolve(&p, ctx).unwrap_err().pointer, "/discover/margin_px");
    p.discover.margin_px = None;
    p.discover.ring.outer_um = 16.0;
    assert_eq!(
        resolve(&p, ctx).unwrap_err().pointer,
        "/discover/ring/outer_um"
    );
    // Without a ring there is nothing to cover.
    p.discover.background = super::BackgroundModel::None;
    p.discover.margin_px = Some(0);
    assert!(resolve(&p, ctx).is_ok());
}

/// The smallest seed support follows the point-spread σ, not the
/// diameter: 6 px at the default σ of 1.5 px, at any diameter.
#[test]
fn the_support_floor_follows_the_psf() {
    use crate::trace::{LibraryConfig, MIN_SUPPORT_PER_PSF_SIGMA};
    let floor = |d: f64, psf: f64| {
        let mut p = CalaParams::default();
        p.scales.cell_diameter_px = Some(d);
        p.scales.psf_sigma_px = Some(psf);
        engine_at(&p, 20.0).slow_loop.library.min_support_px
    };
    assert_eq!(
        LibraryConfig::default().min_support_px,
        MIN_SUPPORT_PER_PSF_SIGMA * crate::discover::PSF_SIGMA_PX
    );
    for d in [4.0, 6.0, 10.0, 16.0, 40.0] {
        assert_eq!(floor(d, 1.5), 6.0, "{d}");
    }
    assert_eq!(floor(10.0, 0.75), 3.0);
    assert_eq!(floor(10.0, 3.0), 12.0);
}

/// The held-out score's placebo step is the run's diameter.
#[test]
fn the_held_out_diameter_is_the_runs() {
    let mut p = CalaParams::default();
    assert_eq!(engine_at(&p, 20.0).heldout.cell_diameter_px, 10.0);
    p.scales.cell_diameter_px = Some(16.0);
    assert_eq!(engine_at(&p, 20.0).heldout.cell_diameter_px, 16.0);
}

/// The engine's internal tissue lengths and the motion searches are µm: at
/// the assumed Miniscope V4 they are exactly the configs' `Default`s, on a
/// V3 (1.0 µm/px) they are 1.6 times as many pixels. The session step
/// leaves to the corrector two thirds of the corrector's own rigid search.
#[test]
fn internal_lengths_follow_the_pixel_size() {
    use crate::motion::{MotionConfig, NonRigidConfig, SessionAlignConfig};
    use crate::qc::heldout::HeldOutConfig;
    let mut v4 = CalaParams::default();
    v4.motion.nonrigid.enabled = true;
    let e = engine_at(&v4, 20.0);
    let (m, nr) = (MotionConfig::default(), NonRigidConfig::default());
    assert_eq!(
        (
            e.motion.dog_sigma_large,
            e.motion.drift_search,
            e.motion.max_shift
        ),
        (m.dog_sigma_large, m.drift_search, m.max_shift)
    );
    let n = e.motion.nonrigid.unwrap();
    assert_eq!(
        (n.outlier_px, n.max_patch_shift),
        (nr.outlier_px, nr.max_patch_shift)
    );
    assert_eq!(e.session_align, SessionAlignConfig::default());
    assert_eq!(e.session_align.min_translation_px, 10.0);
    assert_eq!(e.heldout.tile_px, HeldOutConfig::default().tile_px);

    let mut v3 = preset("miniscope-v3");
    v3.motion.nonrigid.enabled = true;
    let e = super::engine::Engine::build(
        &v3,
        Context {
            fps: Some(20.0),
            frame: [752, 480],
        },
    )
    .unwrap();
    assert_eq!(
        (
            e.motion.dog_sigma_large,
            e.motion.drift_search,
            e.motion.max_shift
        ),
        (24.0, 6.4, 24.0)
    );
    let n = e.motion.nonrigid.unwrap();
    assert_eq!((n.outlier_px, n.max_patch_shift), (1.6, 4.8));
    assert_eq!(
        (
            e.session_align.max_shift,
            e.session_align.dog_sigma_large,
            e.session_align.min_translation_px
        ),
        (64.0, 24.0, 16.0)
    );
    assert_eq!(e.heldout.tile_px, 205);
}

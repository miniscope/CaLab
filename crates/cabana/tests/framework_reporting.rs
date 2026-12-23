//! The port's reporting against the CaBaNA framework (`tests/fixtures/framework.json`, written
//! by the framework's `scripts/export_calab_fixture.py`): the bias-corrected place statistics
//! with the frames and events behind them (`place_reporting`), and the corrected auROC
//! magnitude with its null mean and SD (`auroc_reporting`), and the PETH modulation index
//! (`peth_reporting`). The method cases are in
//! `tests/framework_parity.rs`.

use calab_cabana::auroc::corrected_magnitude;
use calab_cabana::kernels::grid::Arena;
use calab_cabana::params::peth::Peth;
use calab_cabana::params::Place;
use calab_cabana::peth::{Geometry, PethStatistic, STAT_CURVE, STAT_RESPONSE};
use calab_cabana::place::{events_used, PlaceInput, PlaceStatistic, STAT_INFORMATION};
use calab_cabana::shuffle::{run, Control, PlanSlice, RunOptions, ShiftStatistic};
use calab_cabana::stats::NullMoments;
use serde_json::Value;

fn fixture() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/framework.json");
    serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture is checked in"))
        .expect("the fixture is JSON")
}

fn floats(v: &Value) -> Vec<f64> {
    let a = v.as_array().expect("an array");
    a.iter().map(|x| x.as_f64().unwrap_or(f64::NAN)).collect()
}

fn ints(v: &Value) -> Vec<i64> {
    let a = v.as_array().expect("an array");
    a.iter().map(|x| x.as_i64().unwrap()).collect()
}

/// Equal to `tol` relative, `NaN` (JSON `null`) only where the other is `NaN`.
fn assert_close(what: &str, got: &[f64], want: &[f64], tol: f64) {
    assert_eq!(got.len(), want.len(), "{what}: length");
    for (i, (&g, &w)) in got.iter().zip(want).enumerate() {
        let ok = if w.is_nan() {
            g.is_nan()
        } else {
            (g - w).abs() <= tol * w.abs().max(1.0)
        };
        assert!(ok, "{what}[{i}]: port {g}, framework {w}");
    }
}

/// Information, its null mean under the framework's shifts, the bias-corrected value, and the
/// frames and events used, on the `place_session` walk (1 cm bins, smoothed by one bin).
#[test]
fn place_reporting_reproduces_the_framework() {
    let f = fixture();
    let (c, want) = (&f["place_session"], &f["place_reporting"]);
    let nx = c["nx"].as_u64().unwrap() as usize;
    let ny = c["ny"].as_u64().unwrap() as usize;
    let labels = ints(&c["labels"]);
    let moving: Vec<u8> = ints(&c["moving"]).iter().map(|&v| v as u8).collect();
    let rows: Vec<Vec<f64>> = c["activity"]
        .as_array()
        .unwrap()
        .iter()
        .map(floats)
        .collect();
    let centre = |l: i64, along_x: bool| {
        let l = l as usize;
        (if along_x { l % nx } else { l / nx }) as f64 + 0.5
    };
    let x: Vec<f64> = labels.iter().map(|&l| centre(l, true)).collect();
    let y: Vec<f64> = labels.iter().map(|&l| centre(l, false)).collect();
    let activity = rows.concat();
    let input = PlaceInput {
        activity: &activity,
        n_cells: rows.len(),
        fs_hz: c["fs_hz"].as_f64().unwrap(),
        x_cm: &x,
        y_cm: &y,
        moving: &moving,
        arena: Arena {
            x_min_cm: 0.0,
            x_max_cm: nx as f64,
            y_min_cm: 0.0,
            y_max_cm: ny as f64,
        },
    };
    let place = Place {
        min_occupancy_s: want["min_occupancy_s"].as_f64().unwrap(),
        ..Place::default()
    };
    // 1 cm bins: a sigma in bins is the same number of cm.
    let sigma = want["smooth_sigma_bins"].as_f64().unwrap();
    let stat = PlaceStatistic::new(&input, &place, 1.0, sigma).unwrap();
    let shifts: Vec<u32> = ints(&want["shifts"]).iter().map(|&v| v as u32).collect();
    let options = RunOptions {
        batch: 50,
        keep_null: false,
    };
    let slice = PlanSlice {
        shifts: &shifts,
        first: 0,
    };
    let r = run(&stat, 0..rows.len(), slice, options, &mut |_| {
        Control::Continue
    })
    .unwrap();
    let observed = r.observed_of(STAT_INFORMATION);
    let null_mean = r.null_mean(STAT_INFORMATION);
    let corrected: Vec<f64> = observed
        .iter()
        .zip(&null_mean)
        .map(|(o, m)| o - m)
        .collect();
    assert_close("information", &observed, &floats(&want["observed"]), 1e-12);
    assert_close("null mean", &null_mean, &floats(&want["null_mean"]), 1e-12);
    assert_close(
        "bias corrected",
        &corrected,
        &floats(&want["bias_corrected"]),
        1e-12,
    );

    let counted: Vec<i32> = labels
        .iter()
        .zip(&moving)
        .map(|(&l, &m)| if m == 1 { l as i32 } else { -1 })
        .collect();
    let (frames, events) = events_used(&activity, &counted);
    assert_eq!(i64::from(frames), want["n_frames_used"].as_i64().unwrap());
    let events: Vec<i64> = events.into_iter().map(i64::from).collect();
    assert_eq!(events, ints(&want["n_events_used"]));
}

/// The null mean and SD (`n − 1`) of the `bins` case of `auroc_state_masks`, under the
/// framework's own null auROCs, and the corrected magnitude from them and `tied_pairs`.
#[test]
fn corrected_auroc_magnitude_reproduces_the_framework() {
    let f = fixture();
    let want = &f["auroc_reporting"];
    let cases = f["auroc_state_masks"]["cases"].as_array().unwrap();
    let case = cases
        .iter()
        .find(|c| c["name"] == want["from_case"])
        .expect("the case the reporting names");
    for (j, null) in case["null"].as_array().unwrap().iter().enumerate() {
        let auroc = floats(&case["auroc"][j]);
        let tied = floats(&case["tied_pairs"][j]);
        let mut moments = vec![NullMoments::default(); auroc.len()];
        for draw in null.as_array().unwrap() {
            for (m, v) in moments.iter_mut().zip(floats(draw)) {
                m.push(v);
            }
        }
        let mean: Vec<f64> = moments.iter().map(NullMoments::mean).collect();
        let sd: Vec<f64> = moments.iter().map(NullMoments::sd).collect();
        let magnitude: Vec<f64> = (0..auroc.len())
            .map(|c| corrected_magnitude(auroc[c], mean[c], sd[c], tied[c]))
            .collect();
        assert_close("null mean", &mean, &floats(&want["null_mean"][j]), 1e-12);
        assert_close("null sd", &sd, &floats(&want["null_sd"][j]), 1e-12);
        let cm = floats(&want["corrected_magnitude"][j]);
        assert_close("corrected magnitude", &magnitude, &cm, 1e-12);
    }
}

/// The response (mean over events of response minus baseline) and the modulation index of an
/// excited, a suppressed and an untuned cell, with the framework's default windows.
#[test]
fn peth_modulation_index_reproduces_the_framework() {
    let f = fixture();
    let c = &f["peth_reporting"];
    let fs = c["fs_hz"].as_f64().unwrap();
    let rows: Vec<Vec<f64>> = c["activity"]
        .as_array()
        .unwrap()
        .iter()
        .map(floats)
        .collect();
    let activity = rows.concat();
    let geom = Geometry::new(&Peth::default(), fs).unwrap();
    let onsets: Vec<u32> = ints(&c["onsets"]).iter().map(|&v| v as u32).collect();
    let stat = PethStatistic::new(&activity, rows.len(), onsets, geom).unwrap();
    let mut s = stat.scratch();
    let mut out = vec![0.0; STAT_CURVE + 2 * geom.n_bins()];
    let mut response = Vec::new();
    for cell in 0..rows.len() {
        stat.eval(cell, 0, &mut s, &mut out);
        response.push(out[STAT_RESPONSE]);
    }
    let index: Vec<f64> = (0..rows.len()).map(|c| stat.modulation_index(c)).collect();
    assert_close("difference", &response, &floats(&c["difference"]), 1e-12);
    assert_close(
        "modulation index",
        &index,
        &floats(&c["modulation_index"]),
        1e-12,
    );
}

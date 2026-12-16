//! The port against the CaBaNA framework, the reference for its methods:
//! `tests/fixtures/framework.json` is written by the framework's
//! `scripts/export_calab_fixture.py` (repo, branch and commit in its `source`).
//! It holds the framework defaults the port mirrors (place, auROC, PETH, the minimum-shift rule,
//! the corrections) and seeded cases with the framework's outputs: split-half stability (rate maps
//! and correlations), autocorrelation times, the max-statistic correction, smoothed rate maps,
//! held-out smoothing scores, the place-field ratio and auROC on per-behavior masks (time bins,
//! the guard, both together, and A against B) with its `tied_pairs`.

use calab_cabana::auroc::{
    analyze, comparison_left_out, leave_out, samples, tied_pairs, AurocInput, AurocStatistic,
    AUROC_ANALYSIS_ID,
};
use calab_cabana::kernels::grid::{Arena, Grid};
use calab_cabana::kernels::rank::Grouping;
use calab_cabana::kernels::ratemap::OccupancyMap;
use calab_cabana::kernels::smooth::Kernel;
use calab_cabana::nullplan::bouts::{dilate, free_starts};
use calab_cabana::nullplan::matched::{balance, Balance};
use calab_cabana::nullplan::timescale::{autocorrelation_time, neural_time, state_time};
use calab_cabana::params::peth::Peth;
use calab_cabana::params::{CabanaParams, Place, StabilitySplit};
use calab_cabana::peth::{
    band, label_events, Edge, Geometry, PethStatistic, STAT_CURVE, STAT_STUDENT,
};
use calab_cabana::place::{PlaceInput, PlaceStatistic, STAT_FIELDS, STAT_STABILITY};
use calab_cabana::shuffle::{Control, ShiftStatistic};
use calab_cabana::smoothing::{heldout_scores, CANDIDATES_BINS};
use calab_cabana::states::{groups, Comparison, Overlap, States};
use calab_cabana::stats::{max_stat_p, Tail};
use serde_json::Value;

fn fixture() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/framework.json");
    serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture is checked in"))
        .expect("the fixture is JSON")
}

fn floats(v: &Value) -> Vec<f64> {
    v.as_array()
        .expect("an array")
        .iter()
        .map(|x| x.as_f64().unwrap_or(f64::NAN))
        .collect()
}

/// Equal to 1e-12 relative, `NaN` (JSON `null`) only where the other is `NaN`.
fn assert_close(what: &str, got: &[f64], want: &[f64]) {
    assert_eq!(got.len(), want.len(), "{what}: length");
    for (i, (&g, &w)) in got.iter().zip(want).enumerate() {
        let ok = if w.is_nan() {
            g.is_nan()
        } else {
            (g - w).abs() <= 1e-12 * w.abs().max(1.0)
        };
        assert!(ok, "{what}[{i}]: port {g}, framework {w}");
    }
}

/// Framework defaults the port does not have yet, with where they are due.
const PENDING: [&str; 0] = [];

#[test]
fn defaults_match_the_framework() {
    let f = fixture();
    let port = serde_json::to_value(CabanaParams::default()).unwrap();
    for (key, want) in f["defaults"].as_object().expect("defaults") {
        let got = key.split('.').fold(&port, |v, k| &v[k]);
        if PENDING.contains(&key.as_str()) {
            assert!(
                got.is_null(),
                "{key} is in the port now: take it off PENDING"
            );
            continue;
        }
        let same = match (got.as_f64(), want.as_f64()) {
            (Some(g), Some(w)) => g == w,
            _ => got == want,
        };
        assert!(same, "{key}: port {got}, framework {want}");
    }
}

/// The case's frames placed at bin centres of 1 cm bins: label `-1` (no
/// bin) is a lost position, and the framework's mask is the moving mask.
#[test]
fn split_half_stability_reproduces_the_framework() {
    let f = fixture();
    let cases = f["stability"].as_array().expect("cases");
    assert!(cases.len() >= 2);
    for c in cases {
        let name = c["name"].as_str().unwrap();
        let (nx, ny) = (c["nx"].as_u64().unwrap(), c["ny"].as_u64().unwrap());
        let labels: Vec<i64> = c["labels"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_i64().unwrap())
            .collect();
        let centre = |l: i64, axis: u64| {
            if l < 0 {
                f64::NAN
            } else if axis == 0 {
                (l as u64 % nx) as f64 + 0.5
            } else {
                (l as u64 / nx) as f64 + 0.5
            }
        };
        let x: Vec<f64> = labels.iter().map(|&l| centre(l, 0)).collect();
        let y: Vec<f64> = labels.iter().map(|&l| centre(l, 1)).collect();
        let moving: Vec<u8> = c["moving"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_u64().unwrap() as u8)
            .collect();
        let rows: Vec<Vec<f64>> = c["activity"]
            .as_array()
            .unwrap()
            .iter()
            .map(floats)
            .collect();
        let activity: Vec<f64> = rows.concat();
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
            stability_split: StabilitySplit::FirstSecondHalf,
            ..Place::default()
        };
        let stat = PlaceStatistic::new(&input, &place, 1.0, 0.0).unwrap();
        let want_r = floats(&c["stability"]);
        let mut s = stat.scratch();
        let mut out = [0.0; 3];
        for cell in 0..rows.len() {
            let (_, a, b) = stat.rate_maps(cell);
            assert_close(
                &format!("{name}: map A of cell {cell}"),
                &a,
                &floats(&c["rate_map_a"][cell]),
            );
            assert_close(
                &format!("{name}: map B of cell {cell}"),
                &b,
                &floats(&c["rate_map_b"][cell]),
            );
            stat.eval(cell, 0, &mut s, &mut out);
            assert_close(
                &format!("{name}: stability of cell {cell}"),
                &[out[STAT_STABILITY]],
                &[want_r[cell]],
            );
        }
    }
}

fn flags(v: &Value) -> Vec<bool> {
    v.as_array()
        .expect("an array")
        .iter()
        .map(|x| x.as_u64() == Some(1))
        .collect()
}

/// Times are whole frames, so they agree exactly unless an autocorrelation
/// lies within round-off of `1/e` (the framework sums by FFT).
#[test]
fn autocorrelation_times_reproduce_the_framework() {
    let f = fixture();
    let a = &f["autocorrelation"];
    for c in a["series"].as_array().expect("series") {
        let name = c["name"].as_str().unwrap();
        let tau = autocorrelation_time(
            &floats(&c["x"]),
            &flags(&c["valid"]),
            c["fs_hz"].as_f64().unwrap(),
        )
        .expect("a time");
        assert_close(name, &[tau.s], &[c["tau_s"].as_f64().unwrap()]);
    }
    let st = &a["states"];
    let member: Vec<Vec<bool>> = st["member"].as_array().unwrap().iter().map(flags).collect();
    let tau = state_time(
        member.len(),
        |s, t| member[s][t],
        &flags(&st["valid"]),
        st["fs_hz"].as_f64().unwrap(),
    )
    .expect("a time");
    assert_close("states", &[tau.s], &[st["tau_s"].as_f64().unwrap()]);
    let ne = &a["neural"];
    let rows: Vec<Vec<f64>> = ne["activity"]
        .as_array()
        .unwrap()
        .iter()
        .map(floats)
        .collect();
    let tau = neural_time(
        &rows.concat(),
        rows.len(),
        &flags(&ne["valid"]),
        ne["fs_hz"].as_f64().unwrap(),
    )
    .expect("a time");
    assert_close("neural median", &[tau.s], &[ne["tau_s"].as_f64().unwrap()]);
}

#[test]
fn max_stat_reproduces_the_framework() {
    let f = fixture();
    for case in f["max_stat"].as_array().expect("cases") {
        let tail = match case["tail"].as_str().unwrap() {
            "upper" => Tail::Upper,
            "two" => Tail::Two,
            t => panic!("tail {t}"),
        };
        for (c, cell) in case["null"].as_array().unwrap().iter().enumerate() {
            let nulls: Vec<Vec<f64>> = cell.as_array().unwrap().iter().map(floats).collect();
            let refs: Vec<&[f64]> = nulls.iter().map(Vec::as_slice).collect();
            let got = max_stat_p(&refs, &floats(&case["p"][c]), tail);
            assert_close(
                &format!("{tail:?} tail, cell {c}"),
                &got,
                &floats(&case["p_adj"][c]),
            );
        }
    }
}

fn ints(v: &Value) -> Vec<i64> {
    v.as_array()
        .expect("an array")
        .iter()
        .map(|x| x.as_i64().unwrap())
        .collect()
}

/// Smoothing spreads the sums and occupancy of every bin, below the minimum
/// occupancy too, before the division.
#[test]
fn smoothed_rate_maps_reproduce_the_framework() {
    let f = fixture();
    let c = &f["rate_maps"];
    let (nx, ny) = (
        c["nx"].as_u64().unwrap() as usize,
        c["ny"].as_u64().unwrap() as usize,
    );
    let occ: Vec<u32> = ints(&c["occupancy_frames"])
        .iter()
        .map(|&v| v as u32)
        .collect();
    let fs = c["fs_hz"].as_f64().unwrap();
    for m in c["maps"].as_array().unwrap() {
        let sigma = m["sigma_bins"].as_f64().unwrap();
        let k = Kernel::gaussian(sigma);
        let map = OccupancyMap::new(
            &occ,
            1.0 / fs,
            c["min_occupancy_s"].as_f64().unwrap(),
            k.as_ref(),
            nx,
            ny,
        );
        for (cell, sums) in c["sums"].as_array().unwrap().iter().enumerate() {
            let (mut tmp, mut out) = (vec![0.0; nx * ny], vec![0.0; nx * ny]);
            map.rate_map(&floats(sums), k.as_ref(), &mut tmp, &mut out);
            assert_close(
                &format!("sigma {sigma} bins, cell {cell}"),
                &out,
                &floats(&m["rate"][cell]),
            );
        }
    }
}

/// The `place_session` case: a walk on a grid of 1 cm bins, with its moving
/// mask and cells.
struct PlaceSession {
    nx: usize,
    ny: usize,
    fs: f64,
    labels: Vec<i64>,
    moving: Vec<u8>,
    rows: Vec<Vec<f64>>,
}

impl PlaceSession {
    fn read(c: &Value) -> Self {
        Self {
            nx: c["nx"].as_u64().unwrap() as usize,
            ny: c["ny"].as_u64().unwrap() as usize,
            fs: c["fs_hz"].as_f64().unwrap(),
            labels: ints(&c["labels"]),
            moving: ints(&c["moving"]).iter().map(|&v| v as u8).collect(),
            rows: c["activity"]
                .as_array()
                .unwrap()
                .iter()
                .map(floats)
                .collect(),
        }
    }

    fn arena(&self) -> Arena {
        Arena {
            x_min_cm: 0.0,
            x_max_cm: self.nx as f64,
            y_min_cm: 0.0,
            y_max_cm: self.ny as f64,
        }
    }
}

/// The scores add thousands of terms in another order, so they agree to
/// 1e-9; the chosen width agrees exactly.
#[test]
fn heldout_smoothing_reproduces_the_framework() {
    let f = fixture();
    let c = &f["place_session"];
    let p = PlaceSession::read(c);
    assert_eq!(floats(&c["candidates_bins"]), CANDIDATES_BINS.to_vec());
    let grid = Grid::new(p.arena(), 1.0).unwrap();
    let counted: Vec<i32> = p
        .labels
        .iter()
        .zip(&p.moving)
        .map(|(&l, &m)| if m == 1 { l as i32 } else { -1 })
        .collect();
    let h = heldout_scores(
        &p.rows.concat(),
        p.rows.len(),
        &counted,
        &grid,
        p.fs,
        0.05,
        &CANDIDATES_BINS,
    )
    .unwrap();
    for (what, got, want) in [
        ("mean", &h.mean, floats(&c["heldout_mean"])),
        ("se", &h.se, floats(&c["heldout_se"])),
    ] {
        for (j, (g, w)) in got.iter().zip(&want).enumerate() {
            assert!(
                (g - w).abs() <= 1e-9 * w.abs(),
                "{what}[{j}]: port {g}, framework {w}"
            );
        }
    }
    assert_eq!(h.one_se() as u64, c["pick"].as_u64().unwrap());
}

/// The field ratio of each cell, unsmoothed and smoothed by one bin.
#[test]
fn field_ratio_reproduces_the_framework() {
    let f = fixture();
    let c = &f["place_session"];
    let p = PlaceSession::read(c);
    let centre = |l: i64, along_x: bool| {
        let l = l as usize;
        (if along_x { l % p.nx } else { l / p.nx }) as f64 + 0.5
    };
    let x: Vec<f64> = p.labels.iter().map(|&l| centre(l, true)).collect();
    let y: Vec<f64> = p.labels.iter().map(|&l| centre(l, false)).collect();
    let activity = p.rows.concat();
    let input = PlaceInput {
        activity: &activity,
        n_cells: p.rows.len(),
        fs_hz: p.fs,
        x_cm: &x,
        y_cm: &y,
        moving: &p.moving,
        arena: p.arena(),
    };
    let place = Place {
        field_min_occupancy_s: c["field_min_occupancy_s"].as_f64().unwrap(),
        // 1 cm bins: the framework's smallest field in bins is this many cm².
        min_field_area_cm2: c["min_field_bins"].as_f64().unwrap(),
        ..Place::default()
    };
    for (sigma, want) in c["field_ratio"].as_object().unwrap() {
        let stat = PlaceStatistic::new(&input, &place, 1.0, sigma.parse().unwrap()).unwrap();
        let (mut s, mut out) = (stat.scratch(), [0.0; 3]);
        let got: Vec<f64> = (0..p.rows.len())
            .map(|cell| {
                stat.eval(cell, 0, &mut s, &mut out);
                out[STAT_FIELDS]
            })
            .collect();
        assert_close(
            &format!("field ratio, sigma {sigma} bins"),
            &got,
            &floats(want),
        );
    }
}

/// Onsets of label runs under the shortest-epoch and gap rules, as frames.
#[test]
fn event_onsets_reproduce_the_framework() {
    let f = fixture();
    for c in f["event_onsets"].as_array().unwrap() {
        let fs = c["fs_hz"].as_f64().unwrap();
        let on: Vec<u8> = ints(&c["on"]).iter().map(|&v| v as u8).collect();
        let t: Vec<f64> = (0..on.len()).map(|i| i as f64 / fs).collect();
        let (min_epoch_s, min_gap_s) = (
            c["min_epoch_s"].as_f64().unwrap(),
            c["min_gap_s"].as_f64().unwrap(),
        );
        let found = label_events(&on, &t, Edge::Onset, min_epoch_s, min_gap_s).unwrap();
        let frames: Vec<i64> = found
            .times_s
            .iter()
            .map(|&s| (s * fs).round() as i64)
            .collect();
        assert_eq!(
            frames,
            ints(&c["onsets"]),
            "min_epoch_s {min_epoch_s}, min_gap_s {min_gap_s}"
        );
    }
}

/// The studentised response under each of the framework's shifts, and the
/// simultaneous band's threshold and latency from them.
#[test]
fn peth_statistic_and_simultaneous_band_reproduce_the_framework() {
    let f = fixture();
    let c = &f["peth_band"];
    let fs = c["fs_hz"].as_f64().unwrap();
    let rows: Vec<Vec<f64>> = c["activity"]
        .as_array()
        .unwrap()
        .iter()
        .map(floats)
        .collect();
    let activity = rows.concat();
    let p = Peth {
        bin_s: c["bin_s"].as_f64().unwrap(),
        latency_hold_s: c["latency_hold_s"].as_f64().unwrap(),
        ..Peth::default()
    };
    let geom = Geometry::new(&p, fs).unwrap();
    let onsets: Vec<u32> = ints(&c["onsets"]).iter().map(|&v| v as u32).collect();
    let shifts: Vec<u32> = ints(&c["shifts"]).iter().map(|&v| v as u32).collect();
    let stat = PethStatistic::new(&activity, rows.len(), onsets, geom).unwrap();
    let (nb, mut s) = (geom.n_bins(), stat.scratch());
    let mut eval = |cell: usize, shift: u32| {
        let mut out = vec![0.0; STAT_CURVE + 2 * nb];
        stat.eval(cell, shift, &mut s, &mut out);
        out
    };
    let null_t_want: Vec<Vec<f64>> = c["null_t"].as_array().unwrap().iter().map(floats).collect();
    let (t_want, q_want) = (floats(&c["t"]), floats(&c["sim_threshold"]));
    let latency_want: Vec<Option<f64>> = c["latency_s"]
        .as_array()
        .unwrap()
        .iter()
        .map(Value::as_f64)
        .collect();
    for cell in 0..rows.len() {
        let observed = eval(cell, 0);
        let nulls: Vec<Vec<f64>> = shifts.iter().map(|&k| eval(cell, k)).collect();
        let null_t: Vec<f64> = nulls.iter().map(|o| o[STAT_STUDENT]).collect();
        assert_close(
            &format!("cell {cell} t"),
            &[observed[STAT_STUDENT]],
            &[t_want[cell]],
        );
        assert_close(
            &format!("cell {cell} shifted t"),
            &null_t,
            &null_t_want[cell],
        );
        let per_bin = |k: usize| -> Vec<f64> { nulls.iter().map(|o| o[k]).collect() };
        let null_curve: Vec<Vec<f64>> = (0..nb).map(|b| per_bin(STAT_CURVE + b)).collect();
        let null_bt: Vec<Vec<f64>> = (0..nb).map(|b| per_bin(STAT_CURVE + nb + b)).collect();
        let bs = band(
            &observed[STAT_CURVE + nb..],
            &null_curve.iter().map(Vec::as_slice).collect::<Vec<_>>(),
            &null_bt.iter().map(Vec::as_slice).collect::<Vec<_>>(),
            &geom,
            fs,
            &p,
            0.05,
        );
        assert_close(&format!("cell {cell} threshold"), &[bs.q], &[q_want[cell]]);
        match latency_want[cell] {
            Some(l) => assert!(
                (bs.latency_s - l).abs() < 1e-9,
                "cell {cell}: latency {} s, framework {l} s",
                bs.latency_s
            ),
            None => assert!(
                bs.latency_s.is_nan(),
                "cell {cell}: latency {} s, framework none",
                bs.latency_s
            ),
        }
    }
}

/// The speed balance of each candidate shift and behavior, under both
/// statistics of the framework's `covariate_matched_shift`.
#[test]
fn speed_balance_reproduces_the_framework() {
    let f = fixture();
    let c = &f["speed_balance"];
    let speed = floats(&c["speed"]);
    let groups: Vec<Vec<usize>> = c["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| ints(g).iter().map(|&t| t as usize).collect())
        .collect();
    let shifts = ints(&c["shifts"]);
    for (name, kind) in [("mean", Balance::Mean), ("ks", Balance::Ks)] {
        let want: Vec<Vec<f64>> = c[name].as_array().unwrap().iter().map(floats).collect();
        for (g, group) in groups.iter().enumerate() {
            let mut observed: Vec<f64> = group.iter().map(|&t| speed[t]).collect();
            observed.sort_by(f64::total_cmp);
            let got: Vec<f64> = shifts
                .iter()
                .map(|&k| balance(&speed, group, &observed, k as u32, kind))
                .collect();
            let col: Vec<f64> = want.iter().map(|row| row[g]).collect();
            assert_close(&format!("{name} balance, behavior {g}"), &got, &col);
        }
    }
}

/// The onsets a bout of the bout shuffle chooses from: scored frames outside
/// the occupied ones grown by the gap, as the framework's `_dilate` and
/// `_free_starts`.
#[test]
fn bout_shuffle_free_onsets_reproduce_the_framework() {
    let f = fixture();
    for (i, c) in f["free_onsets"].as_array().unwrap().iter().enumerate() {
        let flags = |k: &str| -> Vec<bool> { ints(&c[k]).iter().map(|&v| v != 0).collect() };
        let (occupied, scored) = (flags("occupied"), flags("scored"));
        let mut grown = Vec::new();
        dilate(&occupied, c["gap"].as_u64().unwrap() as usize, &mut grown);
        assert_eq!(grown, flags("dilated"), "case {i}: dilation");
        let free: Vec<bool> = grown.iter().zip(&scored).map(|(&o, &m)| !o && m).collect();
        let mut starts = Vec::new();
        free_starts(&free, c["length"].as_u64().unwrap() as usize, &mut starts);
        let want: Vec<u32> = ints(&c["starts"]).iter().map(|&v| v as u32).collect();
        assert_eq!(starts, want, "case {i}: onsets");
    }
}

/// auROC on per-behavior masks: a time bin partly in a behavior and, with the
/// guard, frames near its own edges leave that behavior's comparison only; a
/// pair compares A with B on A's mask. Group sizes, the auROC of every cell
/// under the framework's own shifts, and `tied_pairs`, through the statistic
/// and through `analyze`.
#[test]
fn auroc_state_masks_reproduce_the_framework() {
    let f = fixture();
    let c = &f["auroc_state_masks"];
    let fs = c["fs_hz"].as_f64().unwrap();
    let a = ints(&c["a"]);
    let n = a.len();
    let member: Vec<u8> = a.iter().chain(&ints(&c["b"])).map(|&v| v as u8).collect();
    let states = States::new(2, member, vec![1; n]).unwrap();
    let activity: Vec<f64> = c["activity"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(floats)
        .collect();
    let n_cells = activity.len() / n;
    let names = vec!["A".to_string(), "B".to_string()];
    let input = AurocInput {
        activity: &activity,
        n_cells,
        fs_hz: fs,
        states: &states,
        state_names: &names,
        speed: None,
    };
    for case in c["cases"].as_array().unwrap() {
        let what = case["name"].as_str().unwrap();
        let mut p = CabanaParams::default();
        p.auroc.min_group_s = c["min_group_s"].as_f64().unwrap();
        p.auroc.guard_s = case["guard_s"].as_f64().unwrap();
        p.auroc.time_bin_s = case["time_bin_s"].as_f64().unwrap();
        let comparisons = if case["pair"].as_bool().unwrap() {
            p.auroc.each_vs_rest = false;
            p.auroc.pairs = vec![["A".into(), "B".into()]];
            vec![Comparison::Pair(0, 1)]
        } else {
            vec![Comparison::VsRest(0), Comparison::VsRest(1)]
        };
        let smp = samples(&input, &p.auroc).unwrap();
        let ns = smp.states.n_frames;
        let min = p.auroc.min_group_s * fs / smp.k as f64;
        let (mut grouped, mut defined) = (Vec::new(), Vec::new());
        for (j, &cmp) in comparisons.iter().enumerate() {
            let (mut code, _, _) = groups(&smp.states, cmp, Overlap::Allow).unwrap();
            let left = comparison_left_out(&smp.left_out, smp.pair_overlap, &states, smp.k, cmp);
            leave_out(&mut code, &left);
            let g = Grouping::plain(code);
            let sizes = (i64::from(g.total_pos()), i64::from(g.total_neg()));
            let want = (ints(&case["n_pos"])[j], ints(&case["n_neg"])[j]);
            assert_eq!(sizes, want, "{what}, comparison {j}: group sizes");
            let tied: Vec<f64> = smp
                .activity
                .chunks_exact(ns)
                .map(|x| tied_pairs(x, &g))
                .collect();
            assert_close(
                &format!("{what} {j} tied_pairs"),
                &tied,
                &floats(&case["tied_pairs"][j]),
            );
            defined.push(f64::from(g.total_pos()) >= min && f64::from(g.total_neg()) >= min);
            grouped.push(g);
        }
        let stat = AurocStatistic::new(&smp.activity, n_cells, grouped, defined);
        let mut s = stat.scratch();
        let mut at = |shift: u32| -> Vec<Vec<f64>> {
            let mut by_cell = vec![vec![0.0; comparisons.len()]; n_cells];
            for (cell, out) in by_cell.iter_mut().enumerate() {
                stat.eval(cell, shift, &mut s, out);
            }
            (0..comparisons.len())
                .map(|j| by_cell.iter().map(|v| v[j]).collect())
                .collect()
        };
        let observed = at(0);
        let shifts: Vec<u32> = ints(&case["shifts"]).iter().map(|&v| v as u32).collect();
        for (j, want) in case["auroc"].as_array().unwrap().iter().enumerate() {
            assert_close(&format!("{what} {j} auroc"), &observed[j], &floats(want));
        }
        for (i, &k) in shifts.iter().enumerate() {
            let got = at(k);
            for (j, want) in case["null"].as_array().unwrap().iter().enumerate() {
                let want = floats(&want[i]);
                assert_close(&format!("{what} {j} shift {k}"), &got[j], &want);
            }
        }
        let r = analyze(&input, &comparisons, &p, AUROC_ANALYSIS_ID, &mut |_| {
            Control::Continue
        })
        .unwrap();
        for (j, cr) in r.comparisons.iter().enumerate() {
            assert_close(&format!("{what} {j} analyze"), &cr.auroc, &observed[j]);
            let want = floats(&case["tied_pairs"][j]);
            assert_close(&format!("{what} {j} analyze tied"), &cr.tied_pairs, &want);
            assert_eq!(i64::from(cr.n_pos), ints(&case["n_pos"])[j], "{what}");
        }
    }
}

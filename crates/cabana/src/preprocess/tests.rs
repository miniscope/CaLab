//! End-to-end tests of [`preprocess_behavior`] on planted paths.

use super::*;
use crate::params::preprocess::{Preprocess, Smoothing};

/// Neural frames at 30 Hz.
fn neural(n: usize) -> Vec<f64> {
    (0..n).map(|i| i as f64 / 30.0).collect()
}

/// A camera at 20 Hz whose clock reads `offset` seconds ahead and runs
/// `1 / scale` times as fast, so that `scale × (t − offset)` is neural time.
fn camera(n: usize, offset: f64, scale: f64) -> Vec<f64> {
    (0..n).map(|i| i as f64 / 20.0 / scale + offset).collect()
}

/// No smoothing, in an arena of `width × height` cm.
fn no_smoothing(width: f64, height: f64) -> Preprocess {
    let mut p = Preprocess::default();
    p.tracking.smoothing = Smoothing::None;
    p.arena.width_cm = Some(width);
    p.arena.height_cm = Some(height);
    p
}

#[test]
fn a_constant_velocity_path_in_pixels_comes_out_in_cm_and_cm_per_s() {
    // 5 s at 20 Hz, 12 cm/s along x and 16 cm/s along y at 0.1 cm per pixel
    // with image rows downward: 120 px/s and 160 px/s (y decreasing).
    let n = 101;
    let cam_t = camera(n, 0.0, 1.0);
    let x: Vec<f64> = cam_t.iter().map(|t| 50.0 + 120.0 * t).collect();
    let y: Vec<f64> = cam_t.iter().map(|t| 600.0 - 160.0 * t).collect();
    let nt = neural(200);
    let mut p = no_smoothing(100.0, 100.0);
    p.arena.cm_per_px = Some(0.1);
    p.arena.origin_y_px = 600.0;
    p.arena.flip_y = true;
    p.speed.min_cm_s = 2.0;
    let out = preprocess_behavior(
        &BehaviorInput {
            neural_t: &nt,
            camera_t: &cam_t,
            x: &x,
            y: &y,
            units: PositionUnits::Px,
            frames: None,
        },
        &p,
    )
    .unwrap();
    for (i, &t) in nt.iter().enumerate() {
        if t <= 5.0 {
            assert!((out.x_cm[i] - (5.0 + 12.0 * t)).abs() < 1e-9, "x {t}");
            assert!((out.y_cm[i] - 16.0 * t).abs() < 1e-9, "y {t}");
            if t < 4.7 {
                assert!((out.speed_cm_s[i] - 20.0).abs() < 1e-9, "speed {t}");
            }
        }
    }
    assert!(out.moving[10] == 1);
    assert_eq!(out.info.fs_hz.round(), 30.0);
    // Frames after the camera stopped are not positioned.
    assert!(out.x_cm[190].is_nan());
    assert_eq!(out.tracked[190], 0);
}

#[test]
fn the_clock_offset_and_scale_align_a_drifting_camera() {
    // The 0.35 s late, 0.04 % off camera of the clock-drift example.
    let (offset, scale) = (0.35, 1.0004);
    let n = 300;
    let cam_t = camera(n, offset, scale);
    // The truth is a function of neural time: x = 2 t.
    let x: Vec<f64> = cam_t
        .iter()
        .map(|&t| 2.0 * (scale * (t - offset)))
        .collect();
    let y = vec![1.0; n];
    let nt = neural(400);
    let mut p = no_smoothing(40.0, 10.0);
    p.clock.offset_s = offset;
    p.clock.scale = scale;
    let input = BehaviorInput {
        neural_t: &nt,
        camera_t: &cam_t,
        x: &x,
        y: &y,
        units: PositionUnits::Cm,
        frames: None,
    };
    let out = preprocess_behavior(&input, &p).unwrap();
    for (i, &t) in nt.iter().enumerate().take(380) {
        if t < 14.9 {
            assert!((out.x_cm[i] - 2.0 * t).abs() < 1e-9, "{t}");
        }
    }
    // Without the correction the same data lands 0.7 cm away.
    let raw = preprocess_behavior(&input, &no_smoothing(40.0, 10.0)).unwrap();
    let i = 150;
    assert!((raw.x_cm[i] - 2.0 * nt[i]).abs() > 0.5);
}

#[test]
fn lost_tracking_is_bridged_up_to_the_max_gap_and_never_beyond() {
    let n = 200;
    let cam_t = camera(n, 0.0, 1.0);
    let mut x: Vec<f64> = cam_t.iter().map(|t| 3.0 * t).collect();
    let mut y = vec![5.0; n];
    // 0.2 s lost, then 1.5 s in which only x is lost.
    x[20..24].fill(f64::NAN);
    y[20..24].fill(f64::NAN);
    x[100..130].fill(f64::NAN);
    let nt = neural(290);
    let mut p = no_smoothing(40.0, 10.0);
    p.tracking.max_gap_s = 0.5;
    let out = preprocess_behavior(
        &BehaviorInput {
            neural_t: &nt,
            camera_t: &cam_t,
            x: &x,
            y: &y,
            units: PositionUnits::Cm,
            frames: None,
        },
        &p,
    )
    .unwrap();
    for (i, &t) in nt.iter().enumerate() {
        if (1.0..1.2).contains(&t) {
            assert!((out.x_cm[i] - 3.0 * t).abs() < 1e-9, "{t}");
        }
        if (5.0..6.5).contains(&t) && !(5.0..5.05).contains(&t) && !(6.45..6.5).contains(&t) {
            assert!(out.x_cm[i].is_nan() && out.y_cm[i].is_nan(), "{t}");
            assert_eq!(out.tracked[i], 0);
        }
    }
    assert!(out.info.n_bridged > 0);
    // A wider maximum bridges the long stretch too.
    p.tracking.max_gap_s = 2.0;
    let wide = preprocess_behavior(
        &BehaviorInput {
            neural_t: &nt,
            camera_t: &cam_t,
            x: &x,
            y: &y,
            units: PositionUnits::Cm,
            frames: None,
        },
        &p,
    )
    .unwrap();
    let i = nt.iter().position(|&t| t >= 5.75).unwrap();
    assert!((wide.x_cm[i] - 3.0 * nt[i]).abs() < 1e-9);
}

#[test]
fn smoothing_does_not_move_a_line_and_speed_stays_the_same() {
    let n = 200;
    let cam_t = camera(n, 0.0, 1.0);
    let x: Vec<f64> = cam_t.iter().map(|t| 4.0 * t).collect();
    let y = vec![0.0; n];
    let nt = neural(280);
    for smoothing in [Smoothing::Median, Smoothing::Gaussian] {
        let mut p = no_smoothing(50.0, 10.0);
        p.tracking.smoothing = smoothing;
        let out = preprocess_behavior(
            &BehaviorInput {
                neural_t: &nt,
                camera_t: &cam_t,
                x: &x,
                y: &y,
                units: PositionUnits::Cm,
                frames: None,
            },
            &p,
        )
        .unwrap();
        for (i, s) in out.speed_cm_s.iter().enumerate().take(250).skip(20) {
            assert!((s - 4.0).abs() < 1e-8, "{smoothing:?} {i}");
        }
    }
}

#[test]
fn bins_use_the_arena_extent_and_masks_follow() {
    let n = 100;
    let cam_t = camera(n, 0.0, 1.0);
    // Walks from 1 cm to 11 cm: leaves a 10 cm wide arena at the end.
    let x: Vec<f64> = cam_t.iter().map(|t| 1.0 + 2.0 * t).collect();
    let y = vec![2.0; n];
    let nt = neural(140);
    let mut p = no_smoothing(10.0, 5.0);
    p.grid.bin_cm = 2.0;
    let out = preprocess_behavior(
        &BehaviorInput {
            neural_t: &nt,
            camera_t: &cam_t,
            x: &x,
            y: &y,
            units: PositionUnits::Cm,
            frames: None,
        },
        &p,
    )
    .unwrap();
    assert_eq!((out.info.bins_x, out.info.bins_y), (5, 3));
    // x = 1 cm is column 0 and y = 2 cm is row 1 of 5 columns: 1 × 5 + 0.
    assert_eq!(out.bin[0], 5);
    assert_eq!(
        (
            out.info.smoothing_window_frames,
            out.info.speed_window_frames
        ),
        (1, 8)
    );
    assert_eq!(out.info.extent_cm, [0.0, 10.0, 0.0, 5.0]);
    let outside = nt
        .iter()
        .position(|&t| 1.0 + 2.0 * t > 10.0 && t < 4.9)
        .unwrap();
    assert_eq!(out.bin[outside], NO_BIN);
    assert_eq!(out.tracked[outside], 0);
    assert!(out.x_cm[outside].is_finite());
}

#[test]
fn the_speed_mask_marks_standing_and_jumping_frames() {
    let n = 100;
    let cam_t = camera(n, 0.0, 1.0);
    // Still for 2.5 s, then 10 cm/s, with one tracking jump.
    let mut x: Vec<f64> = cam_t
        .iter()
        .map(|&t| if t < 2.5 { 0.0 } else { (t - 2.5) * 10.0 })
        .collect();
    x[80] += 100.0;
    let y = vec![0.0; n];
    let nt = neural(140);
    let mut p = no_smoothing(200.0, 10.0);
    p.speed.min_cm_s = 2.0;
    p.speed.max_cm_s = Some(50.0);
    let out = preprocess_behavior(
        &BehaviorInput {
            neural_t: &nt,
            camera_t: &cam_t,
            x: &x,
            y: &y,
            units: PositionUnits::Cm,
            frames: None,
        },
        &p,
    )
    .unwrap();
    assert_eq!(out.moving[30], 0);
    assert_eq!(out.moving[100], 1);
    let jump = nt.iter().position(|&t| t >= 4.0).unwrap();
    assert!(out.moving[jump - 3..jump + 4].contains(&0));
    assert_eq!(
        out.info.n_moving,
        out.moving.iter().filter(|&&m| m == 1).count()
    );
}

#[test]
fn refusals_are_errors_not_panics() {
    let nt = neural(30);
    let cam_t = camera(20, 0.0, 1.0);
    let v = vec![1.0; 20];
    let input = |units| BehaviorInput {
        neural_t: &nt,
        camera_t: &cam_t,
        x: &v,
        y: &v,
        units,
        frames: None,
    };
    assert_eq!(
        preprocess_behavior(&input(PositionUnits::Px), &Preprocess::default()),
        Err(PreprocessError::PixelsNeedScale)
    );
    let mut bad = Preprocess::default();
    bad.clock.scale = 0.0;
    assert!(matches!(
        preprocess_behavior(&input(PositionUnits::Cm), &bad),
        Err(PreprocessError::BadParam(_))
    ));
    let short = BehaviorInput {
        x: &v[..5],
        ..input(PositionUnits::Cm)
    };
    assert!(preprocess_behavior(&short, &Preprocess::default()).is_err());
    let lost = vec![f64::NAN; 20];
    let none = BehaviorInput {
        x: &lost,
        y: &lost,
        ..input(PositionUnits::Cm)
    };
    assert_eq!(
        preprocess_behavior(&none, &Preprocess::default()),
        Err(PreprocessError::NoTrackedFrames)
    );
    let one = BehaviorInput {
        neural_t: &nt[..1],
        ..input(PositionUnits::Cm)
    };
    assert!(preprocess_behavior(&one, &Preprocess::default()).is_err());
}

#[test]
fn the_defaults_check() {
    assert_eq!(Preprocess::default().check(), Ok(()));
}

#[test]
fn excluded_frames_are_lost_by_camera_frame_number_and_bridged_by_the_gap_setting() {
    let n = 100;
    let cam_t = camera(n, 0.0, 1.0);
    let x: Vec<f64> = cam_t.iter().map(|t| 3.0 * t).collect();
    let y = vec![5.0; n];
    // The file skips frame numbers: sample i is frame 100 + 2i.
    let frames: Vec<i64> = (0..n as i64).map(|i| 100 + 2 * i).collect();
    let nt = neural(140);
    let run = |frames: Option<&[i64]>, exclude: &[i64], max_gap_s: f64| {
        let mut p = no_smoothing(40.0, 10.0);
        p.tracking.max_gap_s = max_gap_s;
        p.tracking.exclude_frames = exclude.to_vec();
        let input = BehaviorInput {
            neural_t: &nt,
            camera_t: &cam_t,
            x: &x,
            y: &y,
            units: PositionUnits::Cm,
            frames,
        };
        preprocess_behavior(&input, &p).unwrap()
    };
    // Samples 40..43 (0.15 s) are left out, and 3 is not a frame number there.
    let out_frames = [180, 182, 184, 3];
    let bridged = run(Some(&frames), &out_frames, 0.5);
    assert!(bridged.info.n_bridged > 0);
    for (i, &t) in nt.iter().enumerate().take(130) {
        assert!((bridged.x_cm[i] - 3.0 * t).abs() < 1e-9, "{t}");
    }
    let open = run(Some(&frames), &out_frames, 0.05);
    assert_eq!(open.info.n_bridged, 0);
    let t_in = nt.iter().position(|&t| t > 2.05).unwrap();
    assert!(open.x_cm[t_in].is_nan());
    // Without frame numbers a sample's index is its frame number.
    let by_index = run(None, &[40, 41, 42], 0.05);
    assert_eq!(by_index.x_cm[t_in].is_nan(), open.x_cm[t_in].is_nan());
    let untouched = run(Some(&frames), &[3, 5], 0.05);
    assert!(untouched.x_cm.iter().all(|v| v.is_finite()));
    let bad = BehaviorInput {
        neural_t: &nt,
        camera_t: &cam_t,
        x: &x,
        y: &y,
        units: PositionUnits::Cm,
        frames: Some(&frames[..5]),
    };
    assert!(preprocess_behavior(&bad, &Preprocess::default()).is_err());
}

//! Calibration and power of the place-cell analysis on simulated sessions:
//! one row per cell, seed and variant, for `tools/cabana-eval/summarize.py`.
//!
//! Every variant of a seed analyses the same simulated session, so variants
//! compare paired by seed. Seeds run in parallel threads; each seed's output
//! depends only on its seed.
//!
//! ```text
//! cargo run --release --example cabana_eval -- \
//!   --regime markov --activity events --duration-s 600 --seeds 0-9 \
//!   --groups 0:60,0.5:15,1:15,2:15,4:15 --shuffles 500 \
//!   --variants default,halves,cv,null_seed --threads 4 --out runs/x.tsv
//! ```
//!
//! Variants: `default` (the shipped parameters), `halves` (first vs second
//! half stability), `block<S>` (interleaved blocks of S seconds), `cv`
//! (cross-validated smoothing), `nosmooth` (no smoothing), `null_seed` (the
//! default with another null seed: paired against `default`, its
//! differences must cover zero), `minp` (Westfall-Young min-p correction),
//! `shift<S>` (smallest shift of S seconds).

use std::io::Write;

use calab_cabana::params::{CabanaParams, Correction, Smoothing, StabilitySplit};
use calab_cabana::place::{analyze, PlaceInput};
use calab_cabana::shuffle::Control;
use calab_cabana::simulate::{simulate, ActivityKind, CellGroup, Regime, SimSpec};

struct Args {
    regime: String,
    activity: String,
    duration_s: f64,
    seeds: Vec<u64>,
    groups: Vec<CellGroup>,
    shuffles: u32,
    variants: Vec<String>,
    threads: usize,
    out: String,
}

fn parse() -> Result<Args, String> {
    let mut a = Args {
        regime: "markov".into(),
        activity: "events".into(),
        duration_s: 600.0,
        seeds: (0..10).collect(),
        groups: vec![
            CellGroup { n: 60, gain: 0.0 },
            CellGroup { n: 15, gain: 1.0 },
            CellGroup { n: 15, gain: 2.0 },
            CellGroup { n: 15, gain: 4.0 },
        ],
        shuffles: 500,
        variants: vec!["default".into()],
        threads: 4,
        out: "-".into(),
    };
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let mut i = 0;
    while i < argv.len() {
        let key = argv[i].as_str();
        let val = argv
            .get(i + 1)
            .ok_or_else(|| format!("{key} needs a value"))?
            .clone();
        let num = |v: &str| v.parse::<f64>().map_err(|e| format!("{key}: {e}"));
        match key {
            "--regime" => a.regime = val,
            "--activity" => a.activity = val,
            "--duration-s" => a.duration_s = num(&val)?,
            "--seeds" => {
                let (lo, hi) = val.split_once('-').ok_or("--seeds is LO-HI")?;
                let lo: u64 = lo.parse().map_err(|e| format!("--seeds: {e}"))?;
                let hi: u64 = hi.parse().map_err(|e| format!("--seeds: {e}"))?;
                a.seeds = (lo..=hi).collect();
            }
            "--groups" => {
                a.groups = val
                    .split(',')
                    .map(|g| {
                        let (gain, n) = g.split_once(':').ok_or("--groups is GAIN:N,...")?;
                        Ok(CellGroup {
                            gain: num(gain)?,
                            n: n.parse().map_err(|e| format!("--groups: {e}"))?,
                        })
                    })
                    .collect::<Result<_, String>>()?
            }
            "--shuffles" => a.shuffles = val.parse().map_err(|e| format!("{key}: {e}"))?,
            "--variants" => a.variants = val.split(',').map(String::from).collect(),
            "--threads" => a.threads = val.parse().map_err(|e| format!("{key}: {e}"))?,
            "--out" => a.out = val,
            _ => return Err(format!("unknown argument {key}")),
        }
        i += 2;
    }
    Ok(a)
}

fn spec(a: &Args, seed: u64) -> Result<SimSpec, String> {
    let regime = match a.regime.as_str() {
        "markov" => SimSpec::default().regime,
        "poisson" => Regime::Poisson,
        r => return Err(format!("unknown regime {r}")),
    };
    let activity = match a.activity.as_str() {
        "events" => ActivityKind::Events,
        // GCaMP6f-like decay; noise of a fifth of one spike's amplitude.
        "calcium" => ActivityKind::Calcium {
            decay_s: 0.6,
            noise_sd: 0.2,
        },
        k => return Err(format!("unknown activity {k}")),
    };
    Ok(SimSpec {
        seed,
        duration_s: a.duration_s,
        groups: a.groups.clone(),
        regime,
        activity,
        ..SimSpec::default()
    })
}

fn params(a: &Args, variant: &str) -> Result<CabanaParams, String> {
    let mut p = CabanaParams::default();
    p.null.n_shuffles = a.shuffles;
    match variant {
        "default" => {}
        "halves" => p.place.stability_split = StabilitySplit::FirstSecondHalf,
        "cv" => p.place.smoothing = Smoothing::CrossValidated,
        "nosmooth" => p.place.smooth_sigma_cm = 0.0,
        "null_seed" => p.null.seed = 1,
        "minp" => p.inference.correction = Correction::MinP,
        v if v.starts_with("shift") => {
            p.null.min_shift_s = v[5..].parse().map_err(|e| format!("{v}: {e}"))?
        }
        v if v.starts_with("block") => {
            p.place.stability_block_s = v[5..].parse().map_err(|e| format!("{v}: {e}"))?
        }
        v => return Err(format!("unknown variant {v}")),
    }
    Ok(p)
}

const HEADER: &str = "regime\tactivity\tduration_s\tseed\tvariant\tcell\tgain\tsigma_cm\t\
information\tp_information\tpadj_information\tstability\tp_stability\tpadj_stability\tis_place";

fn rows_of_seed(a: &Args, seed: u64) -> Result<String, String> {
    let s = simulate(&spec(a, seed)?);
    let input = PlaceInput {
        activity: &s.activity,
        n_cells: s.n_cells,
        fs_hz: s.fs_hz,
        x_cm: &s.x_cm,
        y_cm: &s.y_cm,
        speed_cm_s: &s.speed_cm_s,
        arena: s.arena,
    };
    let mut out = String::new();
    for v in &a.variants {
        let r = analyze(&input, &params(a, v)?, 1, &mut |_| Control::Continue)
            .map_err(|e| e.to_string())?;
        for c in 0..s.n_cells {
            out.push_str(&format!(
                "{}\t{}\t{}\t{seed}\t{v}\t{c}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
                a.regime,
                a.activity,
                a.duration_s,
                s.gain[c],
                r.sigma_cm,
                r.information[c],
                r.information_p[c],
                r.information_p_adj[c],
                r.stability[c],
                r.stability_p[c],
                r.stability_p_adj[c],
                u8::from(r.is_place[c]),
            ));
        }
    }
    Ok(out)
}

fn main() {
    let a = match parse() {
        Ok(a) => a,
        Err(e) => {
            eprintln!("cabana_eval: {e}");
            std::process::exit(2);
        }
    };
    let next = std::sync::atomic::AtomicUsize::new(0);
    let mut results: Vec<(usize, Result<String, String>)> = std::thread::scope(|sc| {
        let handles: Vec<_> = (0..a.threads.max(1))
            .map(|_| {
                sc.spawn(|| {
                    let mut mine = Vec::new();
                    loop {
                        let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let Some(&seed) = a.seeds.get(i) else { break };
                        mine.push((i, rows_of_seed(&a, seed)));
                    }
                    mine
                })
            })
            .collect();
        handles
            .into_iter()
            .flat_map(|h| h.join().expect("a seed thread panicked"))
            .collect()
    });
    results.sort_by_key(|r| r.0);
    let mut text = format!("{HEADER}\n");
    for (_, r) in results {
        match r {
            Ok(rows) => text.push_str(&rows),
            Err(e) => {
                eprintln!("cabana_eval: {e}");
                std::process::exit(1);
            }
        }
    }
    if a.out == "-" {
        std::io::stdout()
            .write_all(text.as_bytes())
            .expect("write stdout");
    } else {
        std::fs::write(&a.out, text).expect("write the output");
    }
}

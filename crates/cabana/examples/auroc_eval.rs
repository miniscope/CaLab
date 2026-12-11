//! Calibration and power of the auROC analysis on simulated sessions: one
//! row per cell, seed and variant, for `tools/cabana-eval/summarize_auroc.py`.
//!
//! Every variant of a seed analyses the same simulated session, so variants
//! compare paired by seed. Seeds run in parallel threads; each seed's output
//! depends only on its seed.
//!
//! ```text
//! cargo run --release --example auroc_eval -- \
//!   --regime markov --activity events --duration-s 1200 --seeds 0-19 \
//!   --speeds 3,7 --groups 0:0:40,0:10:40,1:10:20,2:10:20 --shuffles 500 \
//!   --variants plain,s2,b2_s2 --threads 4 --out runs/x.tsv
//! ```
//!
//! `--speeds` gives the mean speed of each state (cm/s): equal speeds make
//! a session without a speed confound. `--groups` lists cell groups as
//! `STATE_GAIN:SPEED_GAIN:N` (tuned to state 1). `--pair` compares state 1
//! with state 2 (three or more states) instead of state 1 with the rest.
//!
//! A variant is `plain` or tokens joined by `_`: `s<W>` the speed-stratified
//! auROC with bands of W cm/s, `b<S>` a time bin of S
//! seconds with mixed bins left out, `bm<S>` the same by majority,
//! `seed<N>` another null seed, `z<S>` a fixed smallest shift of S seconds
//! (the default is the autocorrelation rule), `m<T>` the speed-matched null
//! with a mean-difference tolerance of T, `k<T>` the same with a KS-distance
//! tolerance of T, `d<N>` its fewest distinct shifts, `bs<G>` the bout
//! shuffle with a gap of G seconds between moved bouts. Every other setting is the default. A comparison the
//! speed-matched null could not match has `NaN` p-values (not tested).

use std::io::Write;

use calab_cabana::auroc::{analyze, AurocInput, AUROC_ANALYSIS_ID};
use calab_cabana::params::auroc::{AurocNull, MixedBinsPolicy, SpeedBalance};
use calab_cabana::params::{CabanaParams, MinShiftRule};
use calab_cabana::shuffle::Control;
use calab_cabana::sim_states::{simulate_states, StateCellGroup, StateSimSpec};
use calab_cabana::simulate::{ActivityKind, Regime};
use calab_cabana::states::Comparison;

struct Args {
    regime: String,
    activity: String,
    duration_s: f64,
    seeds: Vec<u64>,
    speeds: Vec<f64>,
    groups: Vec<StateCellGroup>,
    pair: bool,
    shuffles: u32,
    variants: Vec<String>,
    threads: usize,
    out: String,
}

fn parse() -> Result<Args, String> {
    let mut a = Args {
        regime: "markov".into(),
        activity: "events".into(),
        duration_s: 1200.0,
        seeds: (0..10).collect(),
        speeds: vec![5.0, 5.0],
        groups: Vec::new(),
        pair: false,
        shuffles: 500,
        variants: vec!["plain".into()],
        threads: 4,
        out: "-".into(),
    };
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let mut i = 0;
    while i < argv.len() {
        let key = argv[i].as_str();
        if key == "--pair" {
            a.pair = true;
            i += 1;
            continue;
        }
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
            "--speeds" => a.speeds = val.split(',').map(num).collect::<Result<_, _>>()?,
            "--groups" => {
                a.groups = val
                    .split(',')
                    .map(|g| {
                        let f: Vec<&str> = g.split(':').collect();
                        let [sg, vg, n] = f[..] else {
                            return Err("--groups is STATE_GAIN:SPEED_GAIN:N,...".to_string());
                        };
                        Ok(StateCellGroup {
                            n: n.parse().map_err(|e| format!("--groups: {e}"))?,
                            state: 1,
                            state_gain: num(sg)?,
                            speed_gain: num(vg)?,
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
    if a.groups.is_empty() {
        return Err("--groups is required".into());
    }
    if a.pair && a.speeds.len() < 3 {
        return Err("--pair needs three or more states (--speeds)".into());
    }
    Ok(a)
}

fn spec(a: &Args, seed: u64) -> Result<StateSimSpec, String> {
    let regime = match a.regime.as_str() {
        "markov" => StateSimSpec::default().regime,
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
    Ok(StateSimSpec {
        seed,
        duration_s: a.duration_s,
        speed_mean_cm_s: a.speeds.clone(),
        groups: a.groups.clone(),
        regime,
        activity,
        ..StateSimSpec::default()
    })
}

fn params(a: &Args, variant: &str) -> Result<CabanaParams, String> {
    let mut p = CabanaParams::default();
    p.null.n_shuffles = a.shuffles;
    if variant == "plain" {
        return Ok(p);
    }
    for tok in variant.split('_') {
        let num = |s: &str| s.parse::<f64>().map_err(|e| format!("{variant}: {e}"));
        if let Some(v) = tok.strip_prefix("seed") {
            p.null.seed = v.parse().map_err(|e| format!("{variant}: {e}"))?;
        } else if let Some(v) = tok.strip_prefix('z') {
            p.null.min_shift_rule = MinShiftRule::Fixed;
            p.null.min_shift_s = num(v)?;
        } else if let Some(v) = tok.strip_prefix("bs") {
            p.auroc.null = AurocNull::BoutShuffle;
            p.auroc.bout_gap_s = num(v)?;
        } else if let Some(v) = tok.strip_prefix("bm") {
            p.auroc.time_bin_s = num(v)?;
            p.auroc.mixed_bins = MixedBinsPolicy::Majority;
        } else if let Some(v) = tok.strip_prefix('b') {
            p.auroc.time_bin_s = num(v)?;
        } else if let Some(v) = tok.strip_prefix('m') {
            p.auroc.null = AurocNull::SpeedMatched;
            p.auroc.speed_balance = SpeedBalance::Mean;
            p.auroc.speed_balance_tolerance = num(v)?;
        } else if let Some(v) = tok.strip_prefix('d') {
            p.auroc.speed_match_min_distinct = v.parse().map_err(|e| format!("{variant}: {e}"))?;
        } else if let Some(v) = tok.strip_prefix('k') {
            p.auroc.null = AurocNull::SpeedMatched;
            p.auroc.speed_balance = SpeedBalance::Ks;
            p.auroc.speed_balance_tolerance = num(v)?;
        } else if let Some(v) = tok.strip_prefix('s') {
            p.auroc.speed_strata = true;
            p.auroc.speed_stratum_cm_s = num(v)?;
        } else {
            return Err(format!("unknown variant token {tok}"));
        }
    }
    Ok(p)
}

const HEADER: &str = "regime\tactivity\tduration_s\tspeeds\tcomparison\tseed\tvariant\tcell\t\
state_gain\tspeed_gain\tauroc\tp\tpadj\tn_shuffles\tgroups_ks\twarn";

fn rows_of_seed(a: &Args, seed: u64) -> Result<String, String> {
    let s = simulate_states(&spec(a, seed)?);
    let names: Vec<String> = (0..s.states.n_states).map(|i| format!("s{i}")).collect();
    let input = AurocInput {
        activity: &s.activity,
        n_cells: s.n_cells,
        fs_hz: s.fs_hz,
        states: &s.states,
        state_names: &names,
        speed: Some(&s.speed_cm_s),
    };
    let (comp, comp_name) = if a.pair {
        (Comparison::Pair(1, 2), "s1_vs_s2")
    } else {
        (Comparison::VsRest(1), "s1_vs_rest")
    };
    let speeds = a
        .speeds
        .iter()
        .map(|v| format!("{v}"))
        .collect::<Vec<_>>()
        .join("/");
    let mut out = String::new();
    for v in &a.variants {
        let r = analyze(
            &input,
            &[comp],
            &params(a, v)?,
            AUROC_ANALYSIS_ID,
            &mut |_| Control::Continue,
        )
        .map_err(|e| e.to_string())?;
        let c = &r.comparisons[0];
        for cell in 0..s.n_cells {
            let t = s.tuning[cell];
            out.push_str(&format!(
                "{}\t{}\t{}\t{speeds}\t{comp_name}\t{seed}\t{v}\t{cell}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
                a.regime,
                a.activity,
                a.duration_s,
                t.state_gain,
                t.speed_gain,
                c.auroc[cell],
                c.p[cell],
                c.p_adj[cell],
                c.n_shuffles,
                c.speed_ks.unwrap_or(f64::NAN),
                u8::from(c.speed_confound_warn),
            ));
        }
    }
    Ok(out)
}

fn main() {
    let a = match parse() {
        Ok(a) => a,
        Err(e) => {
            eprintln!("auroc_eval: {e}");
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
                eprintln!("auroc_eval: {e}");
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

//! Calibration and power of the PETH analysis on simulated sessions: one
//! row per cell, seed and variant, for `tools/cabana-eval/summarize_peth.py`.
//!
//! Every variant of a seed analyses the same simulated session, so variants
//! compare paired by seed. Seeds run in parallel threads; each seed's output
//! depends only on its seed.
//!
//! ```text
//! cargo run --release --example peth_eval -- \
//!   --regime markov --activity events --duration-s 600 --seeds 0-9 \
//!   --events random:20:10 --drift none --groups 0:60,1:20,-0.9:20 \
//!   --latency-s 0.3 --response-s 1.0 --shuffles 500 \
//!   --variants default,keep,null_seed --threads 4 --out runs/x.tsv
//! ```
//!
//! `--events random:MEAN:MIN` (mean and shortest interval, s) or
//! `periodic:ITI:JITTER` (s); `--drift none` or `PERIOD:DEPTH:COUPLING`
//! (`simulate_events::Drift`). `--groups GAIN:N,...`: every group responds
//! `--latency-s` after each event for `--response-s`; `--base-rate-hz` is the
//! median base rate.
//!
//! Variants: `default` (the shipped parameters), `keep` (overlapping windows
//! kept), `unequal` (baseline [−4, −1) s against the response [0, 2) s),
//! `null_seed` (another null seed: paired against `default`, its differences
//! must cover zero), `bin<S>` (curve bins of S seconds), `hold<S>` (latency
//! hold of S seconds).

use std::io::Write;

use calab_cabana::nullplan::{circular_shift_plan, CircularSpec};
use calab_cabana::params::peth::Overlap;
use calab_cabana::params::CabanaParams;
use calab_cabana::peth::{
    analyze, tail_of, PethInput, PethResult, PethStatistic, PETH_ANALYSIS_ID, STAT_RESPONSE,
};
use calab_cabana::rng::{stream, StreamKind};
use calab_cabana::shuffle::{run, Control, PlanSlice, RunOptions};
use calab_cabana::simulate::{ActivityKind, Regime};
use calab_cabana::simulate_events::{
    simulate_events, Drift, EventSimSpec, EventTiming, ResponseGroup,
};
use calab_cabana::stats::wilcoxon::signed_rank;

struct Args {
    regime: String,
    activity: String,
    duration_s: f64,
    seeds: Vec<u64>,
    events: String,
    drift: String,
    groups: Vec<(f64, usize)>,
    latency_s: f64,
    response_s: f64,
    base_rate_hz: f64,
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
        events: "random:20:10".into(),
        drift: "none".into(),
        groups: vec![(0.0, 60), (1.0, 20), (2.0, 20), (4.0, 20)],
        latency_s: 0.3,
        response_s: 1.0,
        base_rate_hz: EventSimSpec::default().base_rate_hz,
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
            "--events" => a.events = val,
            "--drift" => a.drift = val,
            "--groups" => {
                a.groups = val
                    .split(',')
                    .map(|g| {
                        let (gain, n) = g.split_once(':').ok_or("--groups is GAIN:N,...")?;
                        Ok((num(gain)?, n.parse().map_err(|e| format!("--groups: {e}"))?))
                    })
                    .collect::<Result<_, String>>()?
            }
            "--latency-s" => a.latency_s = num(&val)?,
            "--response-s" => a.response_s = num(&val)?,
            "--base-rate-hz" => a.base_rate_hz = num(&val)?,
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

fn floats(s: &str, n: usize, what: &str) -> Result<Vec<f64>, String> {
    let v: Vec<f64> = s
        .split(':')
        .map(|x| x.parse::<f64>().map_err(|e| format!("{what}: {e}")))
        .collect::<Result<_, _>>()?;
    if v.len() == n {
        Ok(v)
    } else {
        Err(format!("{what} needs {n} numbers"))
    }
}

fn spec(a: &Args, seed: u64) -> Result<EventSimSpec, String> {
    let regime = match a.regime.as_str() {
        "markov" => EventSimSpec::default().regime,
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
    let timing = match a.events.split_once(':') {
        Some(("random", rest)) => {
            let v = floats(rest, 2, "--events random")?;
            EventTiming::Random {
                mean_iti_s: v[0],
                min_iti_s: v[1],
            }
        }
        Some(("periodic", rest)) => {
            let v = floats(rest, 2, "--events periodic")?;
            EventTiming::Periodic {
                iti_s: v[0],
                jitter_s: v[1],
            }
        }
        _ => return Err(format!("unknown --events {}", a.events)),
    };
    let drift = match a.drift.as_str() {
        "none" => None,
        d => {
            let v = floats(d, 3, "--drift")?;
            Some(Drift {
                period_s: v[0],
                depth: v[1],
                coupling: v[2],
            })
        }
    };
    Ok(EventSimSpec {
        seed,
        duration_s: a.duration_s,
        timing,
        drift,
        base_rate_hz: a.base_rate_hz,
        groups: a
            .groups
            .iter()
            .map(|&(gain, n)| ResponseGroup {
                n,
                gain,
                latency_s: a.latency_s,
                duration_s: a.response_s,
            })
            .collect(),
        regime,
        activity,
        ..EventSimSpec::default()
    })
}

fn params(a: &Args, variant: &str) -> Result<CabanaParams, String> {
    let mut p = CabanaParams::default();
    p.null.n_shuffles = a.shuffles;
    let num = |v: &str, at: usize| v[at..].parse::<f64>().map_err(|e| format!("{v}: {e}"));
    match variant {
        "default" => {}
        "keep" => p.peth.overlap = Overlap::Keep,
        "unequal" => {
            p.peth.baseline_start_s = -4.0;
            p.peth.baseline_end_s = -1.0;
        }
        "null_seed" => p.null.seed = 1,
        v if v.starts_with("bin") => p.peth.bin_s = num(v, 3)?,
        v if v.starts_with("hold") => p.peth.latency_hold_s = num(v, 4)?,
        v => return Err(format!("unknown variant {v}")),
    }
    Ok(p)
}

const HEADER: &str = "regime\tactivity\tduration_s\tbase_rate_hz\tevents\tdrift\tseed\tvariant\tcell\tgain\t\
n_events\tn_edge\tn_overlap\tresponse\tp_response\tpadj_response\tresponsive\tresponse_t\tp_meandiff\twilcoxon_p\t\
latency_s\tlatency_sign\tplanted_latency_s";

/// The p-values of the plain mean difference ([`STAT_RESPONSE`]) on the same
/// events and plan as `r`: the statistic the studentised test replaced,
/// measured here only (see the results note).
fn meandiff_p(
    activity: &[f64],
    n_cells: usize,
    r: &PethResult,
    p: &CabanaParams,
) -> Result<Vec<f64>, String> {
    if !r.enough_events {
        return Ok(vec![f64::NAN; n_cells]);
    }
    let stat = PethStatistic::new(activity, n_cells, r.event_frames.clone(), r.geometry)
        .map_err(|e| e.to_string())?;
    let spec = CircularSpec {
        n_frames: (activity.len() / n_cells) as u32,
        min_shift: r.min_shift_frames,
        n_shuffles: p.null.n_shuffles,
    };
    let plan = circular_shift_plan(
        &stream(p.null.seed, PETH_ANALYSIS_ID, StreamKind::ShiftPlan),
        &spec,
    )
    .map_err(|e| e.to_string())?;
    let shuffled = run(
        &stat,
        0..n_cells,
        PlanSlice {
            shifts: &plan.shifts,
            first: 0,
        },
        RunOptions {
            batch: 100,
            keep_null: false,
        },
        &mut |_| Control::Continue,
    )
    .map_err(|e| e.to_string())?;
    Ok(shuffled.p_values(STAT_RESPONSE, tail_of(p.peth.direction)))
}

fn rows_of_seed(a: &Args, seed: u64) -> Result<String, String> {
    let s = simulate_events(&spec(a, seed)?);
    let input = PethInput {
        activity: &s.activity,
        n_cells: s.n_cells,
        neural_t: &s.neural_t,
        events_s: &s.events_s,
    };
    let mut out = String::new();
    for v in &a.variants {
        let p = params(a, v)?;
        let tail = tail_of(p.peth.direction);
        let r = analyze(&input, &p, PETH_ANALYSIS_ID, &mut |_| Control::Continue)
            .map_err(|e| e.to_string())?;
        // The Wilcoxon signed-rank test of the per-event differences, measured
        // here only: the analysis does not report it.
        let n_ev = r.event_frames.len();
        let wilcoxon: Vec<f64> = (0..s.n_cells)
            .map(|c| signed_rank(&r.trial_diffs[c * n_ev..(c + 1) * n_ev], tail).p)
            .collect();
        let meandiff = meandiff_p(&s.activity, s.n_cells, &r, &p)?;
        for c in 0..s.n_cells {
            out.push_str(&format!(
                "{}\t{}\t{}\t{}\t{}\t{}\t{seed}\t{v}\t{c}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
                a.regime,
                a.activity,
                a.duration_s,
                a.base_rate_hz,
                a.events,
                a.drift,
                s.gain[c],
                r.event_frames.len(),
                r.n_edge,
                r.n_overlap,
                r.response[c],
                r.response_p[c],
                r.response_p_adj[c],
                u8::from(r.responsive[c]),
                r.response_t[c],
                meandiff[c],
                wilcoxon[c],
                r.latency_s[c],
                r.latency_sign[c],
                s.latency_s[c],
            ));
        }
    }
    Ok(out)
}

fn main() {
    let a = match parse() {
        Ok(a) => a,
        Err(e) => {
            eprintln!("peth_eval: {e}");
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
                eprintln!("peth_eval: {e}");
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

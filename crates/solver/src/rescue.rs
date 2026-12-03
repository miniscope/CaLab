//! Put back dropped stretches of activity that stand out from the cell's own noise.
//!
//! The fit's output is mostly zero, with short stretches of activity (frames in a row above zero; `Event` in
//! event_mass.rs). The final pass keeps each stretch as an event or drops it as noise, and a dropped stretch gets zero
//! counts. Dim single spikes often get dropped. This module gives every dropped stretch a second look.
//!
//! The score: what's left of the trace after the fit (with every stretch removed, re-centred by a running median) is
//! scored at each frame for how much it looks like one more spike starting there (a matched filter with the kernel),
//! plus what the fit itself had placed at that spot (its dropped output within the kernel's time to peak).
//!
//! The bar comes from the cell, not from a set number: a spike can only push the trace up, so the biggest score noise
//! reaches in the downward direction is the bar a dropped stretch has to beat. It must also not sit on top of a kept
//! event, and once it is back, nothing spike-like above the noise may be left right after it (otherwise the bump
//! probably belongs to the next event).
//!
//! Stretches that were kept keep their counts; a stretch that comes back gets its size in units of one spike, rounded.
use crate::event_mass::Event;

/// Biexp kernel on a 5 s support, peak-normalised (l22common.kern).
fn kern(tau_r: f64, tau_d: f64, fs: f64) -> Vec<f64> {
    let l = (5.0 * fs) as usize;
    let mut k: Vec<f64> = (0..l)
        .map(|i| {
            let t = i as f64 / fs;
            (-t / tau_d).exp() - (-t / tau_r).exp()
        })
        .collect();
    let m = k.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    if m > 0.0 {
        for v in k.iter_mut() {
            *v /= m;
        }
    }
    k
}

/// Linear convolution truncated to the first n samples.
fn conv(v: &[f64], k: &[f64], n: usize) -> Vec<f64> {
    let mut o = vec![0.0; n];
    for (i, &a) in v.iter().enumerate() {
        if a == 0.0 {
            continue;
        }
        for (j, &b) in k.iter().enumerate() {
            let t = i + j;
            if t >= n {
                break;
            }
            o[t] += a * b;
        }
    }
    o
}

/// Matched filter: out[t] = sum_j v[t+j] k[j] (onset-aligned).
fn mf(v: &[f64], k: &[f64]) -> Vec<f64> {
    let n = v.len();
    (0..n)
        .map(|t| {
            let mut s = 0.0;
            for (j, &b) in k.iter().enumerate() {
                if t + j >= n {
                    break;
                }
                s += v[t + j] * b;
            }
            s
        })
        .collect()
}

fn median(v: &[f64]) -> f64 {
    if v.is_empty() {
        return f64::NAN;
    }
    let mut w = v.to_vec();
    w.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = w.len();
    if n % 2 == 1 {
        w[n / 2]
    } else {
        0.5 * (w[n / 2 - 1] + w[n / 2])
    }
}

/// Running median, odd window, edges replicated (scipy.ndimage.median_filter mode='nearest').
fn median_filter(v: &[f64], size: usize) -> Vec<f64> {
    let n = v.len();
    let h = size / 2;
    let at = |i: isize| v[i.clamp(0, n as isize - 1) as usize];
    let mut win: Vec<f64> = (-(h as isize)..=(h as isize)).map(at).collect();
    win.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let mut out = vec![0.0; n];
    for t in 0..n {
        out[t] = win[h];
        if t + 1 < n {
            let old = at(t as isize - h as isize);
            let new = at(t as isize + 1 + h as isize);
            let p = win.partition_point(|&x| x < old);
            win.remove(p);
            let q = win.partition_point(|&x| x < new);
            win.insert(q, new);
        }
    }
    out
}

/// Centre at the median; bound = largest -v at local minima below zero (l22x7.anti_thr).
fn anti_thr(v: &[f64]) -> (f64, Vec<f64>) {
    let m = median(v);
    let c: Vec<f64> = v.iter().map(|x| x - m).collect();
    let n = c.len();
    let mut thr = f64::NEG_INFINITY;
    let mut any = false;
    for i in 1..n.saturating_sub(1) {
        if c[i] < c[i - 1] && c[i] <= c[i + 1] && c[i] < 0.0 {
            any = true;
            thr = thr.max(-c[i]);
        }
    }
    (if any { thr } else { f64::INFINITY }, c)
}

/// Symmetric Toeplitz solve (Levinson), first column c, rhs b. None if a leading minor is singular.
fn solve_toeplitz(c: &[f64], b: &[f64]) -> Option<Vec<f64>> {
    let n = c.len();
    if n == 0 || c[0] == 0.0 {
        return None;
    }
    let mut f = vec![1.0 / c[0]];
    let mut x = vec![b[0] / c[0]];
    for m in 1..n {
        let ef: f64 = (0..m).map(|i| c[m - i] * f[i]).sum();
        let d = 1.0 - ef * ef;
        if d == 0.0 || !d.is_finite() {
            return None;
        }
        let mut nf = vec![0.0; m + 1];
        for i in 0..=m {
            let fi = if i < m { f[i] } else { 0.0 };
            let bi = if i > 0 { f[m - i] } else { 0.0 };
            nf[i] = (fi - ef * bi) / d;
        }
        let ex: f64 = (0..m).map(|i| c[m - i] * x[i]).sum();
        let mut nx = x.clone();
        nx.push(0.0);
        for i in 0..=m {
            nx[i] += (b[m] - ex) * nf[m - i];
        }
        f = nf;
        x = nx;
        if !x.iter().all(|v| v.is_finite()) {
            return None;
        }
    }
    Some(x)
}

/// Mass-conserving counts over the selected stretches in time order (l22common.cum_counts).
fn cum_counts(events: &[Event], a: f64, sel: &[bool]) -> Vec<usize> {
    let mut out = vec![0usize; events.len()];
    let (mut acc, mut done) = (0.0_f64, 0i64);
    for (i, e) in events.iter().enumerate() {
        if !sel[i] {
            continue;
        }
        acc += e.mass / a;
        let tot = (acc + 0.5).floor() as i64;
        out[i] = (tot - done).max(0) as usize;
        done = tot;
    }
    out
}

/// Per-event counts after the rescue. `cur` = counts from the keep/drop step, `placed` = those counts placed per frame
/// (place_all of `cur`). Returns `cur` unchanged when there is nothing to test.
pub(crate) fn rescue_dropped(
    events: &[Event],
    x32: &[f32],
    y32: &[f32],
    a: f64,
    cur: &[usize],
    placed: &[f32],
    tau_r: f64,
    tau_d: f64,
    fs: f64,
) -> Vec<usize> {
    let n = x32.len();
    if events.is_empty()
        || y32.len() != n
        || a.partial_cmp(&0.0) != Some(std::cmp::Ordering::Greater)
    {
        return cur.to_vec();
    }
    let x: Vec<f64> = x32.iter().map(|&v| v as f64).collect();
    let y: Vec<f64> = y32.iter().map(|&v| v as f64).collect();
    let k = kern(tau_r, tau_d, fs);
    let l = k.len();
    let kk: f64 = k.iter().map(|v| v * v).sum();
    // fit_scale: y ~ g (k*x) + b
    let cx = conv(&x, &k, n);
    let (s11, s1) = (
        cx.iter().map(|v| v * v).sum::<f64>(),
        cx.iter().sum::<f64>(),
    );
    let s2 = n as f64;
    let sxy: f64 = cx.iter().zip(&y).map(|(a, b)| a * b).sum();
    let sy: f64 = y.iter().sum();
    let det = s11 * s2 - s1 * s1;
    let (mut g, b) = if det != 0.0 {
        ((sxy * s2 - s1 * sy) / det, (s11 * sy - s1 * sxy) / det)
    } else {
        (1.0, 0.0)
    };
    if g.partial_cmp(&0.0) != Some(std::cmp::Ordering::Greater) {
        g = 1.0;
    }
    let yx: Vec<f64> = y.iter().map(|v| (v - b) / g).collect();
    let r: Vec<f64> = yx.iter().zip(&cx).map(|(a, c)| a - c).collect();
    let cen: Vec<usize> = events
        .iter()
        .map(|e| {
            let (mut sw, mut s) = (0.0, 0.0);
            for t in e.start..e.end {
                sw += t as f64 * x[t];
                s += x[t];
            }
            let c = (sw / s.max(1e-300) + 0.5).floor();
            (c.max(e.start as f64) as usize).min(e.end - 1)
        })
        .collect();
    let kept: Vec<bool> = cur.iter().map(|&c| c > 0).collect();
    let (mut xk, mut xd) = (vec![0.0; n], vec![0.0; n]);
    for (i, e) in events.iter().enumerate() {
        for t in e.start..e.end {
            if kept[i] {
                xk[t] = x[t];
            } else {
                xd[t] = x[t];
            }
        }
    }
    let e: Vec<f64> = placed.iter().map(|&v| v as f64).collect();
    if e.iter().sum::<f64>() > 0.0 {
        let ae: Vec<f64> = (0..l)
            .map(|lg| (0..n.saturating_sub(lg)).map(|t| e[t + lg] * e[t]).sum())
            .collect();
        let cxd: Vec<f64> = (0..l)
            .map(|lg| (0..n.saturating_sub(lg)).map(|t| xd[t + lg] * e[t]).sum())
            .collect();
        let c0 = ae[0];
        let col: Vec<f64> = ae.iter().map(|v| v + 1e-12 * c0).collect();
        let h: Vec<f64> = solve_toeplitz(&col, &cxd)
            .unwrap_or_else(|| vec![0.0; l])
            .into_iter()
            .map(|v| v.max(0.0))
            .collect();
        let p = conv(&e, &h, n);
        for t in 0..n {
            let pt = p[t].min(xd[t]);
            xk[t] += pt;
            xd[t] -= pt;
        }
    }
    let ck = conv(&xk, &k, n);
    let mut res0: Vec<f64> = yx.iter().zip(&ck).map(|(a, c)| a - c).collect();
    let mfl = median_filter(&res0, 2 * l + 1);
    for t in 0..n {
        res0[t] -= mfl[t];
    }
    let sc = a * kk;
    // thr: bar for the after-check (biggest downward score of what is left after the kept stretches).
    let thr = anti_thr(&mf(&res0, &k).iter().map(|v| v / sc).collect::<Vec<_>>()).0;
    let rthr = anti_thr(&r).0;
    // Score: matched filter of what's left after removing EVERY stretch (re-centred) plus the fit's own dropped output
    // within the kernel time to peak; bar tau = the biggest downward score (noise only).
    let rmf = median_filter(&r, 2 * l + 1);
    let rr: Vec<f64> = r.iter().zip(&rmf).map(|(a_, b_)| a_ - b_).collect();
    let mut zres: Vec<f64> = mf(&rr, &k).iter().map(|v| v / sc).collect();
    let zm = median(&zres);
    for v in zres.iter_mut() {
        *v -= zm;
    }
    let mut tp = 0usize;
    for (i, &v) in k.iter().enumerate() {
        if v > k[tp] {
            tp = i;
        }
    }
    let tp = tp.max(1);
    let rk: Vec<f64> = (0..=tp)
        .map(|d| (0..l - d).map(|j| k[j] * k[j + d]).sum::<f64>() / kk)
        .collect();
    let loc: Vec<f64> = (0..n)
        .map(|t| {
            let lo = t.saturating_sub(tp);
            let hi = (t + tp).min(n - 1);
            (lo..=hi)
                .map(|m| xd[m] / a * rk[if m >= t { m - t } else { t - m }])
                .sum()
        })
        .collect();
    let mut tau = f64::INFINITY;
    let mut any = false;
    for t in 1..n.saturating_sub(1) {
        let (p, c0, q) = (-zres[t - 1], -zres[t], -zres[t + 1]);
        if c0 > p && c0 >= q && zres[t] < 0.0 {
            if !any || c0 > tau {
                tau = c0;
            }
            any = true;
        }
    }
    if !any {
        tau = f64::INFINITY;
    }
    let sup: Vec<bool> = (0..n)
        .map(|t| zres[t] + loc[t] > tau && loc[t] > 0.0 && ck[t] < rthr)
        .collect();
    let (mut s_, mut e_) = (vec![], vec![]);
    for t in 0..=n {
        let cu = t < n && sup[t];
        let pr = t > 0 && sup[t - 1];
        if cu && !pr {
            s_.push(t);
        }
        if !cu && pr {
            e_.push(t);
        }
    }
    let mut iv = vec![-1i64; n];
    for (j, (&u, &v)) in s_.iter().zip(&e_).enumerate() {
        for t in u..v {
            iv[t] = j as i64;
        }
    }
    let run_iv: Vec<i64> = cen.iter().map(|&c| iv[c]).collect();
    let add: Vec<bool> = (0..events.len())
        .map(|i| run_iv[i] >= 0 && !kept[i])
        .collect();
    let mut out = cur.to_vec();
    let mut js: Vec<i64> = (0..events.len())
        .filter(|&i| add[i])
        .map(|i| run_iv[i])
        .collect();
    js.sort();
    js.dedup();
    // uncentred MF of res0 (post check recomputes it with the rescue removed)
    let st0: Vec<f64> = mf(&res0, &k).iter().map(|v| v / sc).collect();
    for j in js {
        let sel: Vec<bool> = (0..events.len())
            .map(|i| add[i] && run_iv[i] == j)
            .collect();
        let cnt = cum_counts(events, a, &sel);
        if (0..events.len())
            .filter(|&i| sel[i])
            .map(|i| cnt[i])
            .sum::<usize>()
            == 0
        {
            continue;
        }
        let mut xa = vec![0.0; n];
        let (mut u, mut v) = (usize::MAX, 0usize);
        for i in 0..events.len() {
            if sel[i] {
                let ev = &events[i];
                xa[ev.start..ev.end].copy_from_slice(&x[ev.start..ev.end]);
                u = u.min(ev.start);
                v = v.max(ev.end);
            }
        }
        // post: after removing the rescue, no centred MF evidence above thr between v and the next interval / one kernel support
        let nx = s_.iter().cloned().filter(|&s| s >= v).min().unwrap_or(n);
        let e = nx.min(v + l).min(n);
        let ok = if e <= v {
            true
        } else {
            let ca = conv(&xa, &k, n);
            let lo = u.saturating_sub(l);
            let hi = (v + l).min(n);
            let mut st = st0.clone();
            for t in lo..hi {
                let mut s = 0.0;
                for (jj, &bk) in k.iter().enumerate() {
                    if t + jj >= n {
                        break;
                    }
                    s += ca[t + jj] * bk;
                }
                st[t] -= s / sc;
            }
            let m = median(&st);
            (v..e).map(|t| st[t] - m).fold(f64::NEG_INFINITY, f64::max) <= thr
        };
        if ok {
            for i in 0..events.len() {
                if sel[i] {
                    out[i] = cnt[i];
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Deterministic Gaussian noise (LCG + Box-Muller), so the test needs no rand crate.
    fn noise(n: usize, sd: f64) -> Vec<f64> {
        let mut st: u64 = 12345;
        let mut u = || {
            st = st
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((st >> 11) as f64 + 0.5) / (1u64 << 53) as f64
        };
        (0..n)
            .map(|_| {
                let (a, b) = (u(), u());
                sd * (-2.0 * a.ln()).sqrt() * (2.0 * std::f64::consts::PI * b).cos()
            })
            .collect()
    }

    /// A clear dropped single spike comes back as one count; a kept stretch keeps its count.
    #[test]
    fn puts_back_a_clear_dropped_single_and_keeps_kept_counts() {
        let (fs, tr, td, n) = (30.0, 0.1, 0.6, 900);
        let k = kern(tr, td, fs);
        let mut spikes = vec![0.0; n];
        spikes[300] = 1.0; // dropped as noise
        spikes[600] = 2.0; // kept, 2 counts
        let clean = conv(&spikes, &k, n);
        let y: Vec<f32> = clean
            .iter()
            .zip(noise(n, 0.08))
            .map(|(c, e)| (c + e) as f32)
            .collect();
        let x: Vec<f32> = spikes.iter().map(|&v| v as f32).collect();
        let ev = |t: usize, m: f64| Event {
            mass: m,
            centre: t as f64,
            start: t,
            end: t + 1,
            peak: m,
        };
        let events = [ev(300, 1.0), ev(600, 2.0)];
        let cur = [0usize, 2];
        let placed: Vec<f32> = (0..n).map(|t| if t == 600 { 2.0 } else { 0.0 }).collect();
        let out = rescue_dropped(&events, &x, &y, 1.0, &cur, &placed, tr, td, fs);
        assert_eq!(out[1], 2, "kept counts must not change");
        assert_eq!(
            out[0], 1,
            "a clear dropped single should come back as one count"
        );
    }
}

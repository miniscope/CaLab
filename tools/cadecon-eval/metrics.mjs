// Truth metrics of spike counts against simulated ground truth, and free-kernel shape statistics.
// Frames throughout; `fs` converts where seconds are needed.

/** apps/cadecon/src/lib/math-utils.ts median: 0 for empty, keeps non-finite. */
export function median(arr) {
  if (arr.length === 0) return 0;
  const s = [...arr].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
}

/** Gaussian smoothing of a spike train, sigma in frames, truncated at 4 sigma. */
function smooth(x, sigma) {
  const h = Math.max(1, Math.ceil(4 * sigma));
  const k = [];
  let z = 0;
  for (let i = -h; i <= h; i++) {
    const v = Math.exp((-0.5 * i * i) / (sigma * sigma));
    k.push(v);
    z += v;
  }
  const y = new Float64Array(x.length);
  for (let t = 0; t < x.length; t++) {
    if (x[t] === 0) continue;
    for (let i = -h; i <= h; i++) {
      const u = t + i;
      if (u >= 0 && u < x.length) y[u] += (x[t] * k[i + h]) / z;
    }
  }
  return y;
}

/** Pearson correlation; NaN when either input is constant. */
function pearson(a, b) {
  let ma = 0,
    mb = 0;
  for (let i = 0; i < a.length; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= a.length;
  mb /= b.length;
  let sab = 0,
    saa = 0,
    sbb = 0;
  for (let i = 0; i < a.length; i++) {
    const da = a[i] - ma,
      db = b[i] - mb;
    sab += da * db;
    saa += da * da;
    sbb += db * db;
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : NaN;
}

/** Sub-frame (parabolic) peak of a cross-correlation over lags -L..L; `edge` when it sits at +-L. */
function peakLag(xc, L) {
  let bi = 0;
  for (let i = 1; i < xc.length; i++) if (xc[i] > xc[bi]) bi = i;
  let lag = bi - L;
  if (bi > 0 && bi < xc.length - 1) {
    const den = xc[bi - 1] - 2 * xc[bi] + xc[bi + 1];
    if (den < 0) lag += (0.5 * (xc[bi - 1] - xc[bi + 1])) / den;
  }
  return { lag, edge: bi === 0 || bi === xc.length - 1 };
}

/**
 * Onset lags (frames): true bursts = nonzero true frames with gaps <= 3; isolated = 15 frames of
 * silence before the burst. Lag = first count frame in [t0 - 10, burst end + 3] minus t0. Also the
 * count-mass centroid minus the true-spike centroid over the same window.
 */
function onsetStats(c, g, acc) {
  const n = g.length;
  let t = 0;
  let prevEnd = -1000;
  while (t < n) {
    if (g[t] === 0) {
      t++;
      continue;
    }
    const t0 = t;
    let end = t;
    let u = t + 1;
    while (u < n && u - end <= 3) {
      if (g[u] !== 0) end = u;
      u++;
    }
    const nextStart = (() => {
      let v = end + 4;
      while (v < n && g[v] === 0) v++;
      return v;
    })();
    if (t0 - prevEnd >= 15 && t0 - 10 >= 0 && end + 3 < n && nextStart - end >= 15) {
      let first = -1,
        cm = 0,
        cw = 0,
        gm = 0,
        gw = 0;
      for (let v = t0 - 10; v <= end + 3; v++) {
        if (c[v] > 0) {
          if (first < 0) first = v;
          cm += v * c[v];
          cw += c[v];
        }
        if (g[v] > 0) {
          gm += v * g[v];
          gw += g[v];
        }
      }
      if (first >= 0) {
        acc.onset.push(first - t0);
        acc.centroid.push(cm / cw - gm / gw);
        acc.mass.push(cw / gw);
      } else acc.missed++;
    }
    prevEnd = end;
    t = end + 1;
  }
}

/**
 * Truth metrics over (counts c, truth g, relaxed masses f) pairs: lag = sub-frame peak of the
 * pooled cross-correlation in frames (positive = counts later than the true spikes; the count lag),
 * corr0 = median over cells of the zero-lag correlation of both trains smoothed at sigma 50 ms,
 * onset and centroid lags of isolated bursts (onsetStats).
 */
export function truthMetrics(pairs, fs) {
  const L = 30;
  const xc = new Float64Array(2 * L + 1);
  const xf = new Float64Array(2 * L + 1);
  let haveF = false;
  const acc = { onset: [], centroid: [], mass: [], missed: 0 };
  const corrs = [];
  const sig = 0.05 * fs;
  for (const { c, g, f } of pairs) {
    if (f) haveF = true;
    for (let t = 0; t < g.length; t++) {
      if (g[t] === 0) continue;
      for (let l = -L; l <= L; l++) {
        const u = t + l;
        if (u >= 0 && u < c.length) {
          xc[l + L] += g[t] * c[u];
          if (f) xf[l + L] += g[t] * f[u];
        }
      }
    }
    onsetStats(c, g, acc);
    let any = false;
    for (let t = 0; t < g.length; t++)
      if (g[t] !== 0) {
        any = true;
        break;
      }
    if (any) {
      const r = pearson(smooth(g, sig), smooth(c, sig));
      if (Number.isFinite(r)) corrs.push(r);
    }
  }
  const pc = peakLag(xc, L);
  const pf = haveF ? peakLag(xf, L) : null;
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  return {
    lag: pc.lag,
    lagAtEdge: pc.edge,
    lagSfit: pf ? pf.lag : null,
    lagSfitAtEdge: pf ? pf.edge : null,
    onsetMed: acc.onset.length ? median(acc.onset) : null,
    onsetMean: mean(acc.onset),
    centroidMean: mean(acc.centroid),
    centroidMed: acc.centroid.length ? median(acc.centroid) : null,
    massRatioMed: acc.mass.length ? median(acc.mass) : null,
    nEvents: acc.onset.length,
    missed: acc.missed,
    corr0: corrs.length ? median(corrs) : null,
    nCells: corrs.length,
  };
}

/**
 * Count statistics over the interior [pad, n - pad) of each pair: total count ratio (counts over
 * true spikes), burst windows (true frames with gaps <= 3, window [t0 - 3, end + 3]), counts far
 * (> 10 frames) from any true spike, isolated bursts by true size, and the solve's alpha over the
 * cell's true alpha (`alphaTrue[cell]`, from the sim's meta).
 */
export function countStats(pairs, pad, alphaTrue) {
  let sc = 0,
    sg = 0,
    inB = 0,
    gB = 0,
    far = 0,
    farFrames = 0,
    nB = 0;
  const perBurstC = [],
    perBurstG = [],
    alphaRel = [];
  // Isolated bursts (15 silent frames before and after), window [t0 - 8, end + 3], by true size.
  const strat = { s1: [0, 0], s2to4: [0, 0], s5up: [0, 0] };
  for (const p of pairs) {
    const { c, g } = p;
    const n = g.length;
    const lo = Math.min(pad, Math.floor(n / 4)),
      hi = n - lo;
    // distance to nearest true spike
    const dist = new Int32Array(n).fill(1 << 20);
    let last = -(1 << 20);
    for (let t = 0; t < n; t++) {
      if (g[t] > 0) last = t;
      dist[t] = t - last;
    }
    last = 1 << 20;
    for (let t = n - 1; t >= 0; t--) {
      if (g[t] > 0) last = t;
      dist[t] = Math.min(dist[t], last - t);
    }
    for (let t = lo; t < hi; t++) {
      sc += c[t];
      sg += g[t];
      if (dist[t] > 10) {
        far += c[t];
        farFrames++;
      }
    }
    let t = lo;
    while (t < hi) {
      if (g[t] === 0) {
        t++;
        continue;
      }
      const t0 = t;
      let end = t;
      let u = t + 1;
      while (u < hi && u - end <= 3) {
        if (g[u] !== 0) end = u;
        u++;
      }
      let cs = 0,
        gs = 0;
      for (let v = Math.max(lo, t0 - 3); v <= Math.min(hi - 1, end + 3); v++) cs += c[v];
      for (let v = t0; v <= end; v++) gs += g[v];
      inB += cs;
      gB += gs;
      nB++;
      perBurstC.push(cs);
      perBurstG.push(gs);
      {
        let before = true,
          after = true;
        for (let v = Math.max(0, t0 - 15); v < t0; v++) if (g[v] > 0) before = false;
        for (let v = end + 1; v <= Math.min(n - 1, end + 15); v++) if (g[v] > 0) after = false;
        if (before && after && t0 - 8 >= lo && end + 3 < hi) {
          let ci = 0;
          for (let v = t0 - 8; v <= end + 3; v++) ci += c[v];
          const k = gs <= 1 ? 's1' : gs <= 4 ? 's2to4' : 's5up';
          strat[k][0] += ci;
          strat[k][1] += gs;
        }
      }
      t = end + 1;
    }
    if (alphaTrue && p.cell !== undefined) {
      const at = alphaTrue[p.cell];
      if (at > 0 && p.alpha > 0) alphaRel.push(p.alpha / at);
    }
  }
  return {
    countRatio: sg > 0 ? sc / sg : null,
    burstCountRatio: gB > 0 ? inB / gB : null,
    countsPerBurstMed: perBurstC.length ? median(perBurstC) : null,
    trueSpikesPerBurstMed: perBurstG.length ? median(perBurstG) : null,
    nBursts: nB,
    farFrac: sc > 0 ? far / sc : null,
    farPer1kSilent: farFrames > 0 ? (1000 * far) / farFrames : null,
    alphaRelMed: alphaRel.length ? median(alphaRel) : null,
    isoRatio: Object.fromEntries(
      Object.entries(strat).map(([k, [ci, gi]]) => [k, gi > 0 ? ci / gi : null]),
    ),
    isoTrue: Object.fromEntries(Object.entries(strat).map(([k, [, gi]]) => [k, gi])),
  };
}

/** Median over cells of the best correlation within +-5 frames (both trains smoothed at sigma 1.5 frames). */
export function lagTolCorr(pairs) {
  const out = [];
  for (const { c, g } of pairs) {
    let any = false;
    for (let t = 0; t < g.length; t++)
      if (g[t] !== 0) {
        any = true;
        break;
      }
    if (!any) continue;
    const G = smooth(g, 1.5),
      C = smooth(c, 1.5);
    let best = -Infinity;
    for (let l = -5; l <= 5; l++) {
      const n = G.length - Math.abs(l);
      const a = l >= 0 ? G.subarray(0, n) : G.subarray(-l);
      const b = l >= 0 ? C.subarray(l) : C.subarray(0, n);
      const r = pearson(a, b);
      if (Number.isFinite(r) && r > best) best = r;
    }
    if (best > -Infinity) out.push(best);
  }
  return out.length ? median(out) : null;
}

/** Free-kernel shape in frames: sub-frame peak (parabolic), FWHM (linear crossings), share of mass at lags 0-2. */
export function freeStats(h) {
  let bi = 0,
    tot = 0;
  for (let i = 0; i < h.length; i++) {
    tot += h[i];
    if (h[i] > h[bi]) bi = i;
  }
  let tp = bi;
  if (bi > 0 && bi < h.length - 1) {
    const den = h[bi - 1] - 2 * h[bi] + h[bi + 1];
    if (den < 0) tp += (0.5 * (h[bi - 1] - h[bi + 1])) / den;
  }
  const half = h[bi] / 2;
  let lo = 0;
  for (let i = bi; i > 0; i--)
    if (h[i - 1] < half) {
      lo = i - 1 + (half - h[i - 1]) / (h[i] - h[i - 1]);
      break;
    }
  let hi = h.length - 1;
  for (let i = bi; i < h.length - 1; i++)
    if (h[i + 1] < half) {
      hi = i + (h[i] - half) / (h[i] - h[i + 1]);
      break;
    }
  return {
    tp,
    fwhm: hi - lo,
    early: tot > 0 ? (h[0] + (h[1] ?? 0) + (h[2] ?? 0)) / tot : null,
    tail: tot > 0 ? h[h.length - 1] / h[bi] : null,
  };
}

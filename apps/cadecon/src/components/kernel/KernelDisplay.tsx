/**
 * Kernel display: shows per-subset h_free curves, slow/fast fit components,
 * and the full two-component model overlaid.
 *
 * Normalization strategy:
 * - Free kernels: each peak-normalized independently (different subsets have different scales)
 * - Fit curves (slow, fast, full): all normalized by a single factor — the peak of the
 *   full model — so their relative amplitudes are preserved and they add up visually.
 * - Ground truth: peak-normalized independently (reference shape)
 *
 * Over several sessions the subset curves take their session's colour, faint, with one median
 * free kernel per session over them and the run's kernel drawn bold.
 */

import { createMemo, For, Show, type JSX } from 'solid-js';
import { SolidUplot } from '@dschz/solid-uplot';
import type uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import '@calab/ui/chart/chart-theme.css';
import {
  convergenceHistory,
  currentTauRise,
  currentTauDecay,
  kernelLimits,
  allDataSteps,
} from '../../lib/iteration-store.ts';
import { limitNotes } from '../../lib/kernel-limits.ts';
import { stepNote } from '../../lib/all-data-step.ts';
import { Badge } from '@calab/ui';
import { viewedIteration } from '../../lib/viz-store.ts';
import {
  samplingRate,
  groundTruthVisible,
  isDemo,
  groundTruthTauRise,
  groundTruthTauDecay,
} from '../../lib/data-store.ts';
import { selectedSubsetIdx, subsetRectangles } from '../../lib/subset-store.ts';
import { sessionMeta } from '../../lib/session-display.ts';
import { medianKernel } from '../../lib/session-view.ts';
import {
  createKernelFitSlowSeries,
  createKernelFitFastSeries,
  createKernelFitFullSeries,
  peakNormalize,
} from '../../lib/chart/series-config.ts';
import {
  subsetColor,
  KERNEL_FIT_COLORS,
  GROUND_TRUTH_COLORS,
  withOpacity,
  wheelZoomPlugin,
  chartAxis,
  labeledAxis,
  syncCursor,
  kernelAnnotationsPlugin,
  createGroundTruthKernelSeries,
  type KernelAnnotations,
} from '@calab/ui/chart';
import { tauToShape, computeKernelAnnotations } from '@calab/compute';

/** Format a tau value in seconds to a display string in ms with 1 decimal. */
function formatTauMs(tau: number | null, fallback: string = '--'): string {
  return tau != null ? (tau * 1000).toFixed(1) : fallback;
}

/** Format seconds to whole ms string (e.g. "120"). */
function formatMs(seconds: number): string {
  return (seconds * 1000).toFixed(0);
}

export function KernelDisplay(): JSX.Element {
  /** Whether ground truth overlay should be shown on this chart. */
  const showGroundTruth = createMemo(
    () => groundTruthVisible() && isDemo() && groundTruthTauRise() != null,
  );

  const snapshot = createMemo(() => {
    const history = convergenceHistory();
    if (history.length === 0) return null;
    const viewIter = viewedIteration();
    if (viewIter != null) {
      return history.find((s) => s.iteration === viewIter) ?? history[history.length - 1];
    }
    return history[history.length - 1];
  });

  /** Over several sessions: per session, its colour, label and the subsets of the snapshot it holds. */
  const sessionGroups = createMemo(() => {
    const meta = sessionMeta();
    const snap = snapshot();
    if (!meta || !snap) return null;
    const rects = subsetRectangles();
    return meta.map((row) => ({
      color: row.color,
      label: row.label,
      members: snap.subsets.flatMap((sub, i) =>
        rects[sub.subsetIdx]?.session === row.index ? [i] : [],
      ),
    }));
  });
  /** The session of each subset curve of the snapshot (by array position), or null. */
  const sessionOfCurve = createMemo(() => {
    const groups = sessionGroups();
    if (!groups) return null;
    const out = new Map<number, number>();
    groups.forEach((g, k) => g.members.forEach((i) => out.set(i, k)));
    return out;
  });

  const hasFastComponent = createMemo(() => {
    const snap = snapshot();
    return snap != null && snap.tauRiseFast > 0 && snap.tauDecayFast > 0 && snap.betaFast > 0;
  });

  // --- Derived shape metrics ---

  const slowShape = createMemo(() => {
    const tauR = currentTauRise();
    const tauD = currentTauDecay();
    if (tauR == null || tauD == null) return null;
    return tauToShape(tauR, tauD);
  });

  const fastRatio = createMemo(() => {
    const snap = snapshot();
    if (!snap || !hasFastComponent()) return null;
    const energySlow = snap.beta * (snap.tauDecay - snap.tauRise);
    const energyFast = snap.betaFast * (snap.tauDecayFast - snap.tauRiseFast);
    const total = energySlow + energyFast;
    if (total <= 0) return null;
    return (energyFast / total) * 100;
  });

  // How many subset kernel fits at this iteration were degenerate/empty
  // (no usable bi-exponential). A nonzero count means the displayed kernel is
  // built from at least one untrustworthy subset fit.
  const degenerateFits = createMemo(() => {
    const snap = snapshot();
    if (!snap || snap.totalSubsetFits === 0) return null;
    return snap.degenerateSubsets > 0
      ? { bad: snap.degenerateSubsets, total: snap.totalSubsetFits }
      : null;
  });

  /** Badges of the run kernel's limit readout (set when the loop ends). */
  const notes = createMemo(() => {
    const l = kernelLimits();
    return l ? limitNotes(l) : null;
  });

  /** One badge per session of the all-data step (set after the final pass). */
  const stepNotes = createMemo(() => {
    const r = allDataSteps();
    if (!r) return [];
    if (r.skipped) return [{ label: 'All-data step skipped', title: r.skipped, moves: false }];
    const meta = sessionMeta();
    return r.sessions.flatMap((s) => {
      const prefix = r.sessions.length > 1 ? `${meta?.[s.session]?.label ?? s.session + 1}: ` : '';
      const n = stepNote(s, prefix);
      return n ? [n] : [];
    });
  });

  const gtShape = createMemo(() => {
    const tauR = groundTruthTauRise();
    const tauD = groundTruthTauDecay();
    if (tauR == null || tauD == null) return null;
    return tauToShape(tauR, tauD);
  });

  const annotations = createMemo((): KernelAnnotations | null => {
    const tauR = currentTauRise();
    const tauD = currentTauDecay();
    const fs = samplingRate();
    if (tauR == null || tauD == null || fs == null) return null;
    const ann = computeKernelAnnotations(tauR, tauD, fs);
    if (!ann) return null;
    return {
      peakTime: ann.peakTime * 1000,
      halfRiseTime: ann.halfRiseTime * 1000,
      halfDecayTime: ann.halfDecayTime * 1000,
      fwhm: ann.fwhm * 1000,
    };
  });

  // --- Chart data ---

  const chartData = createMemo((): uPlot.AlignedData => {
    const snap = snapshot();
    if (!snap || snap.subsets.length === 0) return [[]];

    const fs = samplingRate() ?? snap.fs;
    const tauR = snap.tauRise;
    const tauD = snap.tauDecay;
    const beta = snap.beta;
    const tauRF = snap.tauRiseFast;
    const tauDF = snap.tauDecayFast;
    const betaF = snap.betaFast;

    // Find the max kernel length across subsets
    const maxLen = Math.max(...snap.subsets.map((s) => s.hFree.length));
    if (maxLen === 0) return [[]];

    // X-axis in ms
    const xAxis = new Array(maxLen);
    for (let i = 0; i < maxLen; i++) {
      xAxis[i] = (i / fs) * 1000;
    }

    // Per-subset h_free arrays (peak-normalized independently, padded with null)
    const subsetArrays: (number | null)[][] = snap.subsets.map((s) => {
      const raw = s.hFree.slice();
      peakNormalize(raw);
      const arr: (number | null)[] = new Array(maxLen).fill(null);
      for (let i = 0; i < raw.length; i++) {
        arr[i] = raw[i];
      }
      return arr;
    });

    // Over several sessions: one median free kernel per session.
    const sessionArrays: (number | null)[][] = (sessionGroups() ?? []).map((g) => {
      const med = medianKernel(g.members.map((i) => snap.subsets[i].hFree));
      const arr: (number | null)[] = new Array(maxLen).fill(null);
      for (let i = 0; i < med.length && i < maxLen; i++)
        arr[i] = Number.isFinite(med[i]) ? med[i] : null;
      return arr;
    });

    // Build raw (un-normalized) fit curves.
    // Slow = calcium kernel. Fast = compressed biexponential that absorbs the
    // noise artifact produced by the spike↔kernel feedback loop (same shape as
    // the slow kernel, time-scaled by compression ratio rF).
    const rawSlow: (number | null)[] = new Array(maxLen);
    const rawFast: (number | null)[] = new Array(maxLen);
    const rawFull: (number | null)[] = new Array(maxLen);
    const hasFast = tauRF > 0 && tauDF > tauRF && betaF > 0;

    for (let i = 0; i < maxLen; i++) {
      const t = i / fs; // time in seconds
      rawSlow[i] = beta * (Math.exp(-t / tauD) - Math.exp(-t / tauR));
      rawFast[i] = hasFast ? betaF * (Math.exp(-t / tauDF) - Math.exp(-t / tauRF)) : 0;
      rawFull[i] = (rawSlow[i] as number) + (rawFast[i] as number);
    }

    // Normalize all fit curves by the same factor: peak of the full model.
    // This preserves relative amplitudes so slow + fast = full visually.
    let fullPeak = 0;
    for (let i = 0; i < maxLen; i++) {
      if ((rawFull[i] as number) > fullPeak) fullPeak = rawFull[i] as number;
    }
    if (fullPeak > 1e-10) {
      for (let i = 0; i < maxLen; i++) {
        rawSlow[i] = (rawSlow[i] as number) / fullPeak;
        rawFast[i] = (rawFast[i] as number) / fullPeak;
        rawFull[i] = (rawFull[i] as number) / fullPeak;
      }
    }

    // Columns: [subsets..., slow, fast, full] — fast+full only when present
    const columns: (number | null)[][] = [...subsetArrays, ...sessionArrays, rawSlow];
    if (hasFast) {
      columns.push(rawFast, rawFull);
    }

    // Ground truth kernel overlay (peak-normalized independently)
    if (showGroundTruth()) {
      const gtTauR = groundTruthTauRise()!;
      const gtTauD = groundTruthTauDecay()!;
      const gtArray = new Array(maxLen);
      for (let i = 0; i < maxLen; i++) {
        const t = i / fs;
        gtArray[i] = Math.exp(-t / gtTauD) - Math.exp(-t / gtTauR);
      }
      peakNormalize(gtArray);
      columns.push(gtArray);
    }

    return [xAxis, ...columns] as uPlot.AlignedData;
  });

  const series = createMemo((): uPlot.Series[] => {
    const snap = snapshot();
    if (!snap) return [{}];
    const selected = selectedSubsetIdx();
    const s: uPlot.Series[] = [{}];
    const bySession = sessionOfCurve();
    const groups = sessionGroups();
    for (let i = 0; i < snap.subsets.length; i++) {
      const k = bySession?.get(i);
      const color = groups && k !== undefined ? groups[k].color : subsetColor(i);
      const isSelected = selected === i;
      const hasSelection = selected != null;
      const rest = groups ? 0.15 : 0.4;
      s.push({
        label: `Subset ${i}`,
        stroke: withOpacity(color, hasSelection ? (isSelected ? 1.0 : 0.15) : rest),
        width: isSelected ? 2.5 : 1,
      });
    }
    for (const g of groups ?? [])
      s.push({ label: `Session ${g.label}`, stroke: g.color, width: 1.5 });
    // Over several sessions the run's kernel (the full model, or the slow one alone) is bold.
    const bold = (x: uPlot.Series): uPlot.Series => (groups ? { ...x, width: 3 } : x);
    if (hasFastComponent()) {
      s.push(createKernelFitSlowSeries());
      s.push(createKernelFitFastSeries());
      s.push(bold(createKernelFitFullSeries()));
    } else {
      s.push(bold(createKernelFitSlowSeries()));
    }
    if (showGroundTruth()) {
      s.push(createGroundTruthKernelSeries());
    }
    return s;
  });

  const axes: uPlot.Axis[] = [labeledAxis('Time (ms)'), chartAxis()];

  const scales: uPlot.Scales = { x: { time: false } };
  const plugins = createMemo(() => [
    wheelZoomPlugin(),
    // The getter is the bridge from Solid into the uPlot plugin API; the
    // plugin invokes it at draw time.
    kernelAnnotationsPlugin(() => annotations()),
  ]);
  const cursor = syncCursor('cadecon-kernel');

  const tauRMs = () => formatTauMs(currentTauRise());
  const tauDMs = () => formatTauMs(currentTauDecay());
  const gtTauRMs = () => formatTauMs(groundTruthTauRise());
  const gtTauDMs = () => formatTauMs(groundTruthTauDecay());

  return (
    <Show
      when={snapshot() != null}
      fallback={
        <div class="kernel-display__empty">
          <span>No kernel data yet.</span>
        </div>
      }
    >
      <div class="kernel-display">
        {/* Primary stats — biologically meaningful shape metrics */}
        <div class="kernel-display__stats--primary">
          <Show when={slowShape()} keyed>
            {(shape) => (
              <>
                <span>
                  tPeak: <strong>{formatMs(shape.tPeak)}</strong> ms
                </span>
                <span>
                  FWHM: <strong>{formatMs(shape.fwhm)}</strong> ms
                </span>
              </>
            )}
          </Show>
          <Show when={fastRatio()}>
            <span>
              Fast: <strong>{fastRatio()!.toFixed(0)}%</strong>
            </span>
          </Show>
          <Show when={degenerateFits()} keyed>
            {(info) => (
              <span
                class="kernel-display__warning"
                title="Subset fits with no usable bi-exponential (degenerate/empty); the displayed kernel is less reliable."
              >
                ⚠ {info.bad}/{info.total} fits degenerate
              </span>
            )}
          </Show>
          <Show when={showGroundTruth() && gtShape()} keyed>
            {(shape) => (
              <>
                <span class="kernel-display__gt-stat">
                  true tPeak: <strong>{formatMs(shape.tPeak)}</strong> ms
                </span>
                <span class="kernel-display__gt-stat">
                  true FWHM: <strong>{formatMs(shape.fwhm)}</strong> ms
                </span>
              </>
            )}
          </Show>
        </div>

        {/* Secondary stats — raw tau parameters */}
        <div class="kernel-display__stats--secondary">
          <span>
            τ_r: <strong>{tauRMs()}</strong>
          </span>
          <span>
            τ_d: <strong>{tauDMs()}</strong>
          </span>
          <Show when={hasFastComponent()}>
            <span>
              τ_r_f: <strong>{formatTauMs(snapshot()?.tauRiseFast ?? null)}</strong>
            </span>
            <span>
              τ_d_f: <strong>{formatTauMs(snapshot()?.tauDecayFast ?? null)}</strong>
            </span>
          </Show>
          <Show when={showGroundTruth()}>
            <span class="kernel-display__gt-stat">
              true τ_r: <strong>{gtTauRMs()}</strong>
            </span>
            <span class="kernel-display__gt-stat">
              true τ_d: <strong>{gtTauDMs()}</strong>
            </span>
          </Show>
        </div>

        {/* Readouts of the run's kernel: which fit limit it rests on, and how far all the data
            would move it (results unchanged) */}
        <Show when={notes()?.rise || notes()?.fast || stepNotes().length > 0}>
          <div class="kernel-display__flags">
            <Show when={notes()?.rise} keyed>
              {(n) => (
                <Badge tone="warning" title={n.title} testid="kernel-rise-not-resolved">
                  {n.label}
                </Badge>
              )}
            </Show>
            <Show when={notes()?.fast} keyed>
              {(n) => (
                <Badge title={n.title} testid="kernel-fast-at-limit">
                  {n.label}
                </Badge>
              )}
            </Show>
            <For each={stepNotes()}>
              {(n) => (
                <Badge
                  tone={n.moves ? 'warning' : 'neutral'}
                  class="kernel-display__step"
                  title={n.title}
                  testid="kernel-all-data-step"
                >
                  {n.label}
                </Badge>
              )}
            </For>
          </div>
        </Show>

        <SolidUplot
          data={chartData()}
          series={series()}
          scales={scales}
          axes={axes}
          plugins={plugins()}
          cursor={cursor}
          height={200}
          autoResize={true}
        />

        {/* Inline legend */}
        <div class="kernel-display__legend">
          <span class="kernel-display__legend-item">
            <span
              class="kernel-display__legend-swatch kernel-display__legend-swatch--dashed"
              style={{ 'border-color': KERNEL_FIT_COLORS.slow }}
            />
            Slow
          </span>
          <Show when={hasFastComponent()}>
            <span class="kernel-display__legend-item">
              <span
                class="kernel-display__legend-swatch kernel-display__legend-swatch--dashed"
                style={{ 'border-color': KERNEL_FIT_COLORS.fast }}
              />
              Fast
            </span>
            <span class="kernel-display__legend-item">
              <span
                class="kernel-display__legend-swatch"
                style={{ background: KERNEL_FIT_COLORS.full }}
              />
              Full
            </span>
          </Show>
          <For each={sessionGroups() ?? []}>
            {(g) => (
              <span class="kernel-display__legend-item" data-testid="kernel-session-legend">
                <span class="kernel-display__legend-swatch" style={{ background: g.color }} />
                {g.label}
              </span>
            )}
          </For>
          <Show when={showGroundTruth()}>
            <span class="kernel-display__legend-item">
              <span
                class="kernel-display__legend-swatch kernel-display__legend-swatch--dashed"
                style={{ 'border-color': withOpacity(GROUND_TRUTH_COLORS.kernel, 0.8) }}
              />
              True
            </span>
          </Show>
        </div>
      </div>
    </Show>
  );
}

// Runs under the default jsdom environment so solid-js resolves to its browser
// build: vite-plugin-solid 2.11.15 stopped adding the `browser` condition to the
// node (ssr) test environment, where solid-js would resolve to the server stubs
// and the iteration store would read back empty.
//
// TextEncoder is stubbed with Node's: fflate checks `instanceof Uint8Array`, and
// jsdom's TextEncoder returns arrays from another realm, so results.json would
// silently zip as a directory tree of byte-indexed entries.

/**
 * Tests for the standalone results download.
 *
 * downloadResults() is fire-and-forget from the UI's point of view -- it hands
 * the browser a Blob and nothing reads the archive back -- so a wrong shape,
 * a wrong row order or an entirely empty payload would ship silently. These
 * tests unzip the Blob and parse the array back out to close that gap.
 *
 * data-store is mocked because the export only reads three signals from it
 * (rawFile, numTimepoints, samplingRate) and importing the real module pulls
 * in the WASM solver. iteration-store is driven for real, so the row ordering
 * and per-cell scalars come from the same memo the app uses.
 */

import { TextEncoder as NodeTextEncoder } from 'node:util';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRoot } from 'solid-js';
import { unzipSync } from 'fflate';
import { parseMat, parseNpy, processNpyResult } from '@calab/io';
import { downloadResults, FIELD_DESCRIPTIONS } from '../results-export.ts';
import {
  buildCaDeconResultsPayload,
  buildCaDeconActivityFitMatrix,
  subsetsUsed,
} from '../export-utils.ts';
import type { RunSnapshot } from '../cadecon-app.ts';
import {
  resetIterationState,
  updateTraceResult,
  cellSubsetKey,
  addConvergenceSnapshot,
  setCurrentTauRise,
  setCurrentTauDecay,
  type KernelSnapshot,
} from '../iteration-store.ts';

// Hoisted above the imports by vitest, so the mocked data-store is what
// results-export.ts and export-utils.ts see.
const store = vi.hoisted(() => ({
  file: null as File | null,
  timepoints: 0,
  fs: 30,
  nonFinite: null as Uint32Array | null,
}));

vi.mock('../data-store.ts', () => ({
  rawFile: () => store.file,
  numTimepoints: () => store.timepoints,
  numCells: () => 0,
  samplingRate: () => store.fs,
  nonFiniteCounts: () => store.nonFinite,
}));

/** Register one finalized cell result (subsetIdx -1) with a recognizable trace. */
function addCell(
  cellIndex: number,
  sCounts: number[],
  alpha: number,
  activityFit?: number[],
): void {
  updateTraceResult(cellSubsetKey(cellIndex, -1), {
    cellIndex,
    subsetIdx: -1,
    sCounts: new Float32Array(sCounts),
    activityFit: activityFit && new Float32Array(activityFit),
    alpha,
    baseline: 0,
    threshold: 0,
    pve: 0.5,
  });
}

/** Captured side effects of the anchor-click download dance. */
interface Download {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
  revokedUrl: string | null;
}

/**
 * Stand-in for Blob that keeps its parts addressable, so the archive bytes can
 * be read back synchronously instead of awaiting Blob.arrayBuffer().
 */
class FakeBlob {
  constructor(
    readonly parts: ArrayBuffer[],
    readonly options?: { type?: string },
  ) {}
}

let blobs: FakeBlob[];
let anchor: { href: string; download: string; click: () => void };
let created: string[];
let appended: unknown[];
let removed: unknown[];
let revoked: string[];
let clicked: number;

beforeEach(() => {
  resetIterationState();
  store.file = null;
  store.timepoints = 0;
  store.fs = 30;
  store.nonFinite = null;

  blobs = [];
  created = [];
  appended = [];
  removed = [];
  revoked = [];
  clicked = 0;
  anchor = {
    href: '',
    download: '',
    click: () => {
      clicked++;
    },
  };

  vi.stubGlobal('document', {
    createElement: (tag: string) => {
      created.push(tag);
      return anchor;
    },
    body: {
      appendChild: (el: unknown) => appended.push(el),
      removeChild: (el: unknown) => removed.push(el),
    },
  });
  vi.stubGlobal('Blob', FakeBlob);
  vi.stubGlobal('TextEncoder', NodeTextEncoder);
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
    blobs.push(blob as unknown as FakeBlob);
    return `blob:mock-${blobs.length}`;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
    revoked.push(url);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Call downloadResults() inside a root so the store memos are read under an owner. */
function runDownload(): void {
  createRoot((dispose) => {
    try {
      downloadResults();
    } finally {
      dispose();
    }
  });
}

/** Run the download and return what hit the browser. */
function download(): Download {
  runDownload();
  expect(blobs).toHaveLength(1);
  return {
    filename: anchor.download,
    mimeType: blobs[0].options?.type ?? '',
    bytes: new Uint8Array(blobs[0].parts[0]),
    revokedUrl: revoked[0] ?? null,
  };
}

describe('downloadResults', () => {
  describe('happy path', () => {
    it('downloads a zip of activity.npy + results.json named after the source file', () => {
      store.file = new File([], 'traces.npy');
      store.timepoints = 3;
      addCell(0, [1, 2, 3], 1.5);
      addCell(1, [4, 5, 6], 2.5);

      const { filename, bytes } = download();

      expect(filename).toBe('traces_cadecon_results.zip');
      expect(Object.keys(unzipSync(bytes)).sort()).toEqual(['activity.npy', 'results.json']);
    });

    it('writes the activity matrix as [n_cells, n_timepoints] in C order', () => {
      store.file = new File([], 'traces.npy');
      store.timepoints = 3;
      addCell(0, [1, 2, 3], 1);
      addCell(1, [4, 5, 6], 2);

      const entries = unzipSync(download().bytes);
      const activity = parseNpy(new Uint8Array(entries['activity.npy']).buffer as ArrayBuffer);

      expect(activity.shape).toEqual([2, 3]);
      expect(activity.fortranOrder).toBe(false);
      expect(Array.from(activity.data)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it('orders rows by ascending cell index, matching the per-cell scalars', () => {
      // Registered out of order: the export contract promises row i lines up
      // with alphas[i], which only holds if both sort the same way.
      store.file = new File([], 'traces.npy');
      store.timepoints = 2;
      addCell(5, [50, 51], 5);
      addCell(2, [20, 21], 2);

      const entries = unzipSync(download().bytes);
      const activity = parseNpy(new Uint8Array(entries['activity.npy']).buffer as ArrayBuffer);
      const results = JSON.parse(new TextDecoder().decode(entries['results.json']));

      expect(Array.from(activity.data)).toEqual([20, 21, 50, 51]);
      expect(results.alphas).toEqual([2, 5]);
    });

    it('embeds the results payload plus field descriptions in results.json', () => {
      store.file = new File([], 'traces.npy');
      store.timepoints = 2;
      store.fs = 15;
      addCell(0, [1, 0], 1);

      const entries = unzipSync(download().bytes);
      const results = JSON.parse(new TextDecoder().decode(entries['results.json']));

      expect(results.fs).toBe(15);
      expect(results.schema_version).toBe(2);
      for (const key of Object.keys(buildCaDeconResultsPayload())) {
        expect(results).toHaveProperty(key);
      }
      expect(Object.keys(results.field_descriptions).sort()).toEqual(
        Object.keys(FIELD_DESCRIPTIONS).sort(),
      );
    });

    it('writes activity.mat for a .mat import, transposing back to C order', () => {
      store.file = new File([], 'session.mat');
      store.timepoints = 3;
      addCell(0, [1, 2, 3], 1);
      addCell(1, [4, 5, 6], 2);

      const { filename, bytes } = download();
      const entries = unzipSync(bytes);

      expect(filename).toBe('session_cadecon_results.zip');
      expect(Object.keys(entries).sort()).toEqual(['activity.mat', 'results.json']);

      const parsed = parseMat(new Uint8Array(entries['activity.mat']).buffer as ArrayBuffer);
      const activity = processNpyResult(parsed.arrays['activity']);
      expect(activity.shape).toEqual([2, 3]);
      expect(Array.from(activity.data)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it('matches the .mat extension case-insensitively', () => {
      store.file = new File([], 'Session.MAT');
      store.timepoints = 1;
      addCell(0, [1], 1);

      const { filename, bytes } = download();

      expect(filename).toBe('Session_cadecon_results.zip');
      expect(Object.keys(unzipSync(bytes))).toContain('activity.mat');
    });

    it('falls back to .npy for .npz imports rather than nesting a zip', () => {
      store.file = new File([], 'traces.npz');
      store.timepoints = 1;
      addCell(0, [1], 1);

      expect(Object.keys(unzipSync(download().bytes))).toContain('activity.npy');
    });

    it('names the archive without a source file (demo and bridge runs)', () => {
      store.file = null;
      store.timepoints = 1;
      addCell(0, [1], 1);

      const { filename, bytes } = download();

      expect(filename).toBe('cadecon_cadecon_results.zip');
      expect(Object.keys(unzipSync(bytes))).toContain('activity.npy');
    });

    it('appends and removes the anchor and revokes the object URL', () => {
      // The appendChild/removeChild pair is the Firefox workaround; the revoke
      // keeps the Blob from leaking for the life of the page.
      store.file = new File([], 'traces.npy');
      store.timepoints = 1;
      addCell(0, [1], 1);

      const { revokedUrl, mimeType } = download();

      expect(mimeType).toBe('application/zip');
      expect(created).toEqual(['a']);
      expect(clicked).toBe(1);
      expect(appended).toEqual([anchor]);
      expect(removed).toEqual([anchor]);
      expect(anchor.href).toBe('blob:mock-1');
      expect(revokedUrl).toBe('blob:mock-1');
    });
  });

  describe('cells skipped for NaN/Inf samples', () => {
    it('exports a NaN activity row, null scalars and a skipped_reason for each', () => {
      store.file = new File([], 'traces.npy');
      store.timepoints = 2;
      store.nonFinite = new Uint32Array([0, 3, 0]);
      addCell(0, [1, 2], 1);
      addCell(2, [5, 6], 3);

      const entries = unzipSync(download().bytes);
      const activity = parseNpy(new Uint8Array(entries['activity.npy']).buffer as ArrayBuffer);
      const results = JSON.parse(new TextDecoder().decode(entries['results.json']));

      expect(activity.shape).toEqual([3, 2]);
      const rows = Array.from(activity.data);
      expect(rows.slice(0, 2)).toEqual([1, 2]);
      expect(rows.slice(2, 4).every(Number.isNaN)).toBe(true);
      expect(rows.slice(4)).toEqual([5, 6]);
      expect(results.alphas).toEqual([1, null, 3]);
      expect(results.baselines).toEqual([0, null, 0]);
      expect(results.pves).toEqual([0.5, null, 0.5]);
      expect(results.skipped_reason).toEqual([null, 'non_finite_samples', null]);
      expect(results.field_descriptions.skipped_reason).toMatch(/NaN or Inf/);
    });

    it('still refuses to export when nothing was solved', () => {
      store.file = new File([], 'traces.npy');
      store.timepoints = 2;
      store.nonFinite = new Uint32Array([4]);

      expect(runDownload).toThrow('No results to export');
    });
  });

  describe('error cases', () => {
    it('throws instead of downloading an empty archive when there are no results', () => {
      store.file = new File([], 'traces.npy');
      store.timepoints = 100;

      expect(runDownload).toThrow('No results to export');
      expect(blobs).toHaveLength(0);
    });

    it('throws when cells exist but no timepoints are known', () => {
      store.file = new File([], 'traces.npy');
      store.timepoints = 0;
      addCell(0, [1, 2, 3], 1);

      expect(runDownload).toThrow('No results to export');
      expect(blobs).toHaveLength(0);
    });
  });
});

/**
 * FIELD_DESCRIPTIONS lives in results-export.ts while the payload it documents
 * is built in export-utils.ts, so nothing but this test stops a newly added
 * field from shipping undocumented (or a renamed one from leaving a stale
 * description behind). The key set is state-independent, so an empty store is
 * enough to enumerate it.
 */
const SIBLING_FILE_KEYS = ['activity', 'activity_fit']; // sibling files, not results.json keys

describe('FIELD_DESCRIPTIONS', () => {
  describe('happy path', () => {
    it('documents every results.json key and nothing else', () => {
      const payloadKeys = Object.keys(buildCaDeconResultsPayload()).sort();
      const documented = Object.keys(FIELD_DESCRIPTIONS)
        .filter((k) => !SIBLING_FILE_KEYS.includes(k))
        .sort();
      expect(documented).toEqual(payloadKeys);
    });

    it('documents the sibling activity array', () => {
      for (const key of SIBLING_FILE_KEYS) {
        expect(FIELD_DESCRIPTIONS[key]).toBeTruthy();
      }
    });
  });
});

// ── A run that produced no fit ─────────────────────────────────────────────

describe('buildCaDeconResultsPayload: nothing fitted', () => {
  beforeEach(() => {
    resetIterationState();
  });

  /**
   * Stopping during the seed phase returns before iteration 0 is recorded
   * (`iteration-manager.ts` sets runState 'complete' and returns above the
   * snapshot), so the history is empty while the export button is enabled.
   */
  it('reports null rather than a plausible number when no snapshot exists', () => {
    const payload = buildCaDeconResultsPayload();

    for (const key of [
      'tau_rise',
      'tau_decay',
      'beta',
      'tau_rise_fast',
      'tau_decay_fast',
      'beta_fast',
      'residual',
    ]) {
      expect(payload[key]).toBeNull();
    }
    expect(payload.num_iterations).toBe(0);
    expect(payload.converged).toBe(false);
  });

  /**
   * The wider window: stopping any time during the first iteration leaves the
   * iteration-0 snapshot as the latest one. It holds the seed kernel, which was
   * never fitted, so its residual is null and must stay null through the export.
   *
   * A residual of 0 is the worst possible value to invent — `field_descriptions` in this same file tells the reader that
   * lower is a better fit, so a run that fitted nothing claimed the best score
   * available.
   */
  it('keeps the iteration-0 seed snapshot from reporting a residual of 0', () => {
    addConvergenceSnapshot({
      iteration: 0,
      tauRise: 0.2,
      tauDecay: 1.0,
      beta: 0,
      residual: null,
      tauRiseFast: 0,
      tauDecayFast: 0,
      betaFast: 0,
      fs: 30,
      tPeak: null,
      fwhm: null,
      kernelRmse: null,
      riseUnresolved: false,
      kernelFitR2: null,
      medianPve: null,
      traceStability: null,
      degenerateSubsets: 0,
      totalSubsetFits: 0,
      subsets: [],
    });

    const payload = buildCaDeconResultsPayload();

    expect(payload.residual).toBeNull();
    // The seed taus are real values and do come through — the snapshot records
    // the kernel the run started from, and that is not a fabrication.
    expect(payload.tau_decay).toBe(1.0);
    expect(payload.num_iterations).toBe(1);
  });
});

// ── Finalized kernel ───────────────────────────────────────────────────────

/** A kernel snapshot with a fitted residual and the given slow taus (s). */
function snapshot(iteration: number, tauRise: number, tauDecay: number): KernelSnapshot {
  return {
    iteration,
    tauRise,
    tauDecay,
    beta: 1.5,
    residual: 0.02,
    tauRiseFast: 0,
    tauDecayFast: 0,
    betaFast: 0,
    fs: 30,
    tPeak: null,
    fwhm: null,
    kernelRmse: null,
    riseUnresolved: false,
    kernelFitR2: null,
    medianPve: null,
    traceStability: null,
    degenerateSubsets: 0,
    totalSubsetFits: 0,
    subsets: [],
  };
}

describe('buildCaDeconResultsPayload: finalized kernel', () => {
  /**
   * Finalization solves every cell with the median shape of the last iterates,
   * which is not the last iterate. The export must name the kernel it used.
   */
  it('reports the finalized kernel when the last iterate differs from it', () => {
    addConvergenceSnapshot(snapshot(1, 0.0343, 0.5778));
    setCurrentTauRise(0.036);
    setCurrentTauDecay(0.562);

    const payload = buildCaDeconResultsPayload();

    expect(payload.tau_rise).toBe(0.036);
    expect(payload.tau_decay).toBe(0.562);
    // Fit terms the final pass does not use stay the last iteration's.
    expect(payload.beta).toBe(1.5);
    expect(payload.residual).toBe(0.02);
  });
});

// ── activity_fit ───────────────────────────────────────────────────────────

describe('activity_fit export', () => {
  it('writes activity_fit as [n_cells, n_timepoints] beside the counts, NaN for skipped cells', () => {
    store.file = new File([], 'traces.npy');
    store.timepoints = 3;
    store.nonFinite = new Uint32Array([0, 0, 1]);
    addCell(0, [0, 1, 0], 1, [0, 0.75, 0]);
    addCell(1, [2, 0, 0], 2, [1.5, 0.25, 0]);

    const entries = unzipSync(download().bytes);
    const fit = parseNpy(new Uint8Array(entries['activity_fit.npy']).buffer as ArrayBuffer);

    expect(fit.shape).toEqual([3, 3]);
    const rows = Array.from(fit.data);
    expect(rows.slice(0, 6)).toEqual([0, 0.75, 0, 1.5, 0.25, 0]);
    expect(rows.slice(6).every(Number.isNaN)).toBe(true);
  });

  it('writes no activity_fit file when a solved cell has no fit', () => {
    store.file = new File([], 'traces.npy');
    store.timepoints = 2;
    addCell(0, [1, 0], 1, [0.9, 0]);
    addCell(1, [0, 1], 1);

    expect(buildCaDeconActivityFitMatrix()).toBeNull();
    const entries = unzipSync(download().bytes);
    expect(entries['activity_fit.npy']).toBeUndefined();
    expect(entries['activity.npy']).toBeDefined();
  });
});

// ── subset count ───────────────────────────────────────────────────────────

describe('buildCaDeconResultsPayload: subset count', () => {
  it('reports the default number of subsets (8, not one per worker)', () => {
    expect(buildCaDeconResultsPayload().num_subsets).toBe(8);
  });

  it('reports the total placed for a run over several sessions', () => {
    const run = (perSession: number[]) =>
      ({
        params: { subsets: { num_subsets: 8 } },
        subsets: { perSession },
      }) as unknown as RunSnapshot;
    expect(subsetsUsed(run([8]), 4)).toBe(8);
    expect(subsetsUsed(run([3, 5, 4]), 4)).toBe(12);
    expect(subsetsUsed(null, 4)).toBe(4);
  });
});

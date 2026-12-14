/**
 * A saved cala export (`cala-export.npz`) as the read-only result viewer shows it
 * (docs/projects.md, "View results"): `openCalaExport` in `@calab/io` reads the file (format
 * version 10 only; any other is refused with the reason), and this module turns its columns into
 * the viewer's library, QC, stages, images and history. Parts a run legitimately leaves out (QC,
 * the FOV images, the flat field, the history, the signed traces) are listed in `missing` so the
 * viewer can say "not in this export".
 */
import { parseBoundaryFlag, type BoundaryFlag } from './boundary-flags.ts';
import { openCalaExport, type CalaExport, type ZipSource } from '@calab/io';
import type { HistoryExport } from '@calab/compute';
import type { NumericTypedArray } from '@calab/core';
import type { LibraryView } from '../workers/slow-types.ts';
import { FLAT_FIELD_DISPLAY_RANGE } from './flat-field.ts';
import { fovDisplayRanges, storedRange } from './fov-display.ts';
import type { DisplayRange } from './frame-display.ts';
import { FLAG_UNMEASURED, type CellQcRow, type QcSnapshot } from './qc.ts';
import type { RunEvent } from './run-events.ts';
import type { RecordedStageName, StageRun } from './run-stages.ts';

/** One field-of-view image of the export with the fixed range it is drawn with. */
export interface ResultImage {
  key: string;
  width: number;
  height: number;
  data: Float32Array;
  range: DisplayRange;
  /** What the image is (from `meta_json`). */
  domain: string;
}

/** The parts of the viewer a result can lack (shown as "not in this export"). */
export type ResultPart = 'fov' | 'flatfield' | 'history' | 'stages' | 'qc';

export interface LoadedResult {
  formatVersion: number;
  meta: Record<string, unknown>;
  label: string;
  width: number;
  height: number;
  frames: number;
  /** Frames per second (0: unknown). */
  fps: number;
  ids: Uint32Array;
  library: LibraryView;
  firstSeen: Map<number, number>;
  qc: QcSnapshot | null;
  stages: StageRun[];
  /** Mean, then max, when the export holds them. */
  images: ResultImage[];
  flatField: (ResultImage & { gainSd: number | null }) | null;
  history: { bins: HistoryExport; events: RunEvent[] } | null;
  missing: Set<ResultPart>;
  /** Frames `[from, to)` of every cell, frame after frame (`(to - from) * cells` values). */
  readFrames(from: number, to: number): Promise<Float32Array>;
  /** The same from `traces_signed` (format 4; null when absent, e.g. a live run). */
  readSignedFrames: ((from: number, to: number) => Promise<Float32Array>) | null;
  /** Joint, sessions 2..: the health flag of the boundary the session starts with (format 6). */
  boundary: BoundaryFlag | null;
  /** The final keep region (`keep_mask`, 1 = kept, `width * height`); null when the export has none. */
  keep: Uint8Array | null;
}

const asF32 = (a: NumericTypedArray): Float32Array =>
  a instanceof Float32Array ? a : Float32Array.from(a);

const num = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

/** `meta_json.stages` (snake_case) as stage runs. */
export function stagesFromMeta(v: unknown): StageRun[] {
  if (!Array.isArray(v)) return [];
  return v.map((x: Record<string, unknown>) => {
    const r: StageRun = {
      stage: String(x.stage) as RecordedStageName,
      index: num(x.index, 1),
      startedAt: String(x.started_at ?? ''),
      endedAt: typeof x.ended_at === 'string' ? x.ended_at : null,
      outcome: (x.outcome as StageRun['outcome']) ?? 'done',
      frames: num(x.frames, 0),
      cells: num(x.cells, 0),
      libraryVersion: num(x.library_version, 0),
    };
    const opt: [keyof StageRun, string][] = [
      ['refines', 'refines'],
      ['refinesPerMin', 'refines_per_min'],
      ['adds', 'adds'],
      ['merges', 'merges'],
      ['deletes', 'deletes'],
      ['splits', 'splits'],
    ];
    for (const [k, key] of opt)
      if (key in x) (r as unknown as Record<string, unknown>)[k] = x[key] as number | null;
    if (x.settle_source === 'factors' || x.settle_source === 'file')
      r.settleSource = x.settle_source;
    if (x.source === 'factors' || x.source === 'file') r.source = x.source;
    if (x.extract_engine === 'factors')
      r.extractor = {
        projected: num(x.factor_windows_projected, 0),
        rebuilt: num(x.factor_windows_rebuilt, 0),
        workers: num(x.extract_workers, 0),
      };
    return r;
  });
}

/**
 * The QC snapshot the viewer's panels read, from the exported columns: peak
 * SNR, the verdict and the flag bits. The export holds no other QC metric,
 * so those are NaN (shown as "n/a"), and no residual map or neighbours.
 */
export function qcFromColumns(
  ids: Uint32Array,
  snr: ArrayLike<number>,
  pass: ArrayLike<number>,
  flags: ArrayLike<number>,
  frame: number,
  version: number,
): QcSnapshot {
  const rows: CellQcRow[] = [];
  const byId = new Map<number, CellQcRow>();
  for (let i = 0; i < ids.length; i++) {
    const measured = pass[i] >= 0;
    const row: CellQcRow = {
      id: ids[i],
      slot: i,
      ageFrames: NaN,
      frames: NaN,
      peakSnr: snr[i],
      eventRate: NaN,
      projR: NaN,
      vif: NaN,
      maxOverlap: NaN,
      maxNeighbourR: NaN,
      maxNeighbourId: -1,
      fpError: NaN,
      motionR2: NaN,
      nNeighbours: NaN,
      fpLastR: NaN,
      slowFrac: NaN,
      zeroFrac: NaN,
      diffSkew: NaN,
      fpRadiusPx: NaN,
      flags: measured ? flags[i] : flags[i] | FLAG_UNMEASURED,
      pass: pass[i] === 1,
    };
    rows.push(row);
    byId.set(row.id, row);
  }
  const measured = rows.filter((r) => !(r.flags & FLAG_UNMEASURED));
  const snrs = measured
    .map((r) => r.peakSnr)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  return {
    frame,
    version,
    rows,
    byId,
    neighbours: new Map(),
    global: {
      frames: frame,
      cells: ids.length,
      cellsMeasured: measured.length,
      explained: NaN,
      residualExcess: NaN,
      addsPerMin: NaN,
      removesPerMin: NaN,
      footprintChangesPerMin: NaN,
      snrMedian: snrs.length ? snrs[Math.floor(snrs.length / 2)] : NaN,
      passFrac: measured.length ? measured.filter((r) => r.pass).length / measured.length : NaN,
      pairFrac: NaN,
      stableCells: NaN,
      fpStability: NaN,
      traceSigmaChange: NaN,
      stableFrac: NaN,
    },
    residual: { blocksWide: 0, blocksHigh: 0, blockPx: 0, values: new Float32Array(0) },
    buildMs: 0,
  };
}

/** The history arrays (format 2+), or null when the export has none. */
async function readHistory(x: CalaExport): Promise<LoadedResult['history']> {
  const hm = x.meta.history as Record<string, unknown> | undefined;
  if (!hm || !Array.isArray(hm.levels)) return null;
  const levels: HistoryExport['levels'] = [];
  const bands: { k: number; data: Float32Array }[] = [];
  for (const l of hm.levels as { k: number; bin_s: number; t0_s: number; n: number }[]) {
    if (!x.has(`history_L${l.k}`)) return null;
    const data = asF32(await x.array(`history_L${l.k}`));
    levels.push({ k: l.k, binS: l.bin_s, t0: l.t0_s, n: l.n, data });
    if (x.has(`history_band_L${l.k}`))
      bands.push({ k: l.k, data: asF32(await x.array(`history_band_L${l.k}`)) });
  }
  const events = x.has('run_events_json') ? ((await x.json('run_events_json')) as RunEvent[]) : [];
  return { bins: { levels, bands: bands.length ? bands : null, meta: hm }, events };
}

/** A float32 [H, W] image of the export, or null when absent or the wrong size. */
async function readImage(x: CalaExport, key: string) {
  if (!x.has(key)) return null;
  const a = await x.array(key);
  if (a.length !== x.width * x.height) return null;
  return asF32(a);
}

/** Open a saved export. Throws with a readable message when it is not a cala export of format 10. */
export async function openResult(src: ZipSource, label = ''): Promise<LoadedResult> {
  const x = await openCalaExport(src, label);
  const { meta, ids, width, height, frames } = x;
  const n = ids.length;
  const libraryVersion = num(meta.library_version, 0);
  const library: LibraryView = {
    version: libraryVersion,
    frame: frames,
    width,
    height,
    ids,
    centers: x.centroidsYx,
    radii: x.radiiPx,
    starts: x.footprints.starts,
    pixels: x.footprints.pixels,
    values: x.footprints.values,
    ...(x.skirt ? { skirt: x.skirt } : {}),
  };
  const missing = new Set<ResultPart>();

  const firstSeen = new Map<number, number>();
  for (let i = 0; i < n; i++)
    if (x.firstSeenFrame[i] >= 0) firstSeen.set(ids[i], x.firstSeenFrame[i]);

  const qc: QcSnapshot | null = qcFromColumns(
    ids,
    x.qc.peakSnr,
    x.qc.pass,
    x.qc.flags,
    frames,
    libraryVersion,
  );

  const stages = stagesFromMeta(meta.stages);
  if (!Array.isArray(meta.stages)) missing.add('stages');

  // The FOV images are drawn with the range stored with them, else the fixed rule.
  const fov = meta.fov_images as
    { images?: { key: string; domain?: string; display_range?: unknown }[] } | undefined;
  const rule = fovDisplayRanges(num(meta.bit_depth, 8));
  const images: ResultImage[] = [];
  for (const key of ['fov_mean', 'fov_max']) {
    const data = await readImage(x, key);
    if (!data) continue;
    const m = fov?.images?.find((i) => i.key === key);
    const fallback = key === 'fov_mean' ? rule.mean : rule.max;
    images.push({
      key,
      width,
      height,
      data,
      range: storedRange(m?.display_range) ?? { lo: fallback[0], hi: fallback[1] },
      domain: m?.domain ?? '',
    });
  }
  if (images.length === 0) missing.add('fov');

  const ffMeta = meta.flat_field as Record<string, unknown> | undefined;
  const gain = await readImage(x, 'flat_field_gain');
  const flatField = gain
    ? {
        key: 'flat_field_gain',
        width,
        height,
        data: gain,
        range: storedRange(ffMeta?.display_range) ?? {
          lo: FLAT_FIELD_DISPLAY_RANGE[0],
          hi: FLAT_FIELD_DISPLAY_RANGE[1],
        },
        domain: 'sensor gain (1 = nominal)',
        gainSd: typeof ffMeta?.gain_sd === 'number' ? ffMeta.gain_sd : null,
      }
    : null;
  if (!flatField) missing.add('flatfield');

  const history = await readHistory(x);
  if (!history) missing.add('history');

  return {
    formatVersion: x.formatVersion,
    meta,
    label: x.label,
    width,
    height,
    frames,
    fps: x.fps,
    ids,
    library,
    firstSeen,
    qc,
    stages,
    images,
    flatField,
    history,
    missing,
    readFrames: (from, to) => x.readFrames(from, to),
    readSignedFrames: x.traceKinds.includes('traces_signed')
      ? (from, to) => x.readFrames(from, to, 'traces_signed')
      : null,
    keep: x.keepMask,
    boundary: parseBoundaryFlag((meta.session as Record<string, unknown> | undefined)?.boundary),
  };
}

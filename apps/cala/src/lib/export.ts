/**
 * Export of a finished cala run (after Extract): the footprints, the full-length
 * traces and the per-frame motion and flicker, as one self-describing `.npz`
 * (`writeCalaExport`), and the traces alone in the layout CaDecon already
 * imports (`writeCaDeconExport`).
 *
 * Both are plain NumPy archives (stored uncompressed like `np.savez`), so
 * `np.load` reads them and CaDecon's existing `.npz` import path takes the
 * second one as is: its trace-matrix finder auto-selects a lone cells x
 * timepoints array, so the CaDecon file holds exactly one matrix (`traces`)
 * next to 1-D arrays. CaDecon asks for the sampling rate on import; it is in
 * the file as `sampling_rate_hz` and in the button's tooltip.
 *
 * Streaming. The archive is written incrementally (`ZipStreamWriter` in
 * `@calab/io`, ZIP64-capable) to a `ByteSink`, so nothing the size of the
 * trace matrix is ever in memory: the matrix is read from Extract's
 * `TraceFile` in blocks of about 16 MB and written as it goes. That file
 * is frame-major, which is byte for byte the layout of a Fortran-order `.npy`
 * of shape (N, T), so `traces.npy` is written with `fortran_order: True` and
 * needs no transpose. `np.load` returns the same (N, T) array a C-order file
 * would (only its memory layout differs; `np.ascontiguousarray` converts), and
 * `@calab/io`'s npy parser flips Fortran order on import. `saveExport` picks
 * where the bytes go: a user-chosen file through the File System Access API
 * (`showSaveFilePicker`, Chrome and Edge), else a file built in OPFS and then
 * downloaded (Firefox, Safari: disk-backed, no RAM), else memory for small
 * archives.
 *
 * Format of `cala-export.npz`, format version 10 (N cells, T frames, H x W field of view);
 * `openCalaExport` in `@calab/io` reads it, and no other version. `traces` is stored in
 * Fortran memory order (see above):
 *
 *   traces              float32 [N, T]   Extract's traces, one row per cell (preprocessed grey levels);
 *                                        stored Fortran-order (column per frame)
 *   cell_ids            uint32  [N]      library ids, row order of `traces`
 *   centroids_yx        float32 [N, 2]   footprint centre, (row, column) in pixels
 *   radii_px            float32 [N]      footprint radius
 *   footprint_starts    uint32  [N+1]    sparse footprints, CSR: cell i owns entries
 *   footprint_pixels    uint32  [nnz]      starts[i]..starts[i+1] of these (flat index
 *   footprint_values    float32 [nnz]      row * W + column) and their weights (unfiltered)
 *   fov_shape           int32   [2]      (H, W)
 *   motion_shift_yx     float32 [T, 2]   rigid shift registering each frame, pixels
 *   motion_flags        uint8   [T]      motion flags (1 template updated, 2 anomalous, 4 held,
 *                                        8 bootstrap, 16 brightness outlier, 32 low quality)
 *   flicker_offset      float32 [T]      global additive flicker removed, grey levels
 *   flicker_gain        float32 [T]      global relative flicker gain removed (frame / (1 + gain))
 *   first_seen_frame    int32   [N]      frame at which the cell first appeared (-1 unknown)
 *   qc_peak_snr         float32 [N]      peak SNR (NaN: not measured)
 *   qc_pass             int8    [N]      1 pass, 0 fail, -1 not measured
 *   qc_flags            uint32  [N]      QC flag bits (1 low SNR, 2 correlated pair, 4 likely duplicate, 8 unmeasured)
 *   sampling_rate_hz    float32 [1]      frame rate (0: unknown)
 *   frame_times_s       float64 [T]      time of each frame, seconds on the session clock
 *   um_per_pixel        float64 [1]      size of one frame pixel at the sample, µm (NaN: unknown)
 *   keep_mask           uint8   [H, W]   the final keep region: 1 where the registered frame held data
 *                                        in every frame of Discover (Extract solved every frame inside
 *                                        it and nothing outside); absent when the run reported none
 *   meta_json           uint8   [bytes]  UTF-8 JSON: provenance and the cell table
 *
 * Frame times. `frame_times_s` is the recording's `timeStamps.csv` (ms ÷ 1000, as recorded:
 * a behaviour camera's `timeStamps.csv` in the same session is on the same clock), or the
 * acquisition side's times for a live stream; when the session gave no time per frame (no
 * file, or its rows do not match its frames) it is frame index ÷ the frame rate, from the
 * session's first frame, and NaN without a rate. `meta_json.frame_times.source` says which
 * (`timestamps`, `stream`, `rate`, `none`). `meta_json.um_per_pixel_source` says where
 * `um_per_pixel` comes from: the run's optics (`optics`) or the Miniscope V4 assumed without
 * them (`assumed:miniscope-v4`); null when unknown (a pixel diameter set without the optics).
 *
 * Run history (absent when the run kept none):
 *
 *   history_L{k}        float32 [S, n_k, 4]   level-k bins of every series over stream time:
 *                                           min, max, mean, last (NaN: empty bin)
 *   history_band_L{k}   float32 [Sb, n_k, 2]  lo, hi of the band series (when any)
 *   run_events_json     uint8   [bytes]       UTF-8 JSON array of the run's events
 *
 * `meta_json.history` gives the layout: the time base (stream seconds =
 * frame / sampling rate), each level's bin width, first bin time and count,
 * and each series' key, label, unit, kind, group, initial and final display
 * range (see `StreamHistory.toExport`).
 *
 * Run stages: `meta_json.stages` lists the runs of the
 * stages (docs/stages.md) since Discover started, in order: `stage`
 * (discover, extract),
 * `index` (1-based per stage), `started_at`,
 * `ended_at` (ISO), `outcome`, `frames`, `cells`, `library_version`, and
 * Discover's counts (refines, refines_per_min, adds, merges, deletes, splits).
 * The stage's duration is `extract_seconds`; the flat field's entries are
 * `extract` / `discover_maps`.
 *
 * Field-of-view images (absent when the run kept none). Both are projections over every frame of the export's span
 * (`fov-projection.ts`), at full resolution in preprocessed grey levels, NaN
 * where a pixel never had data. Their frames are Extract's (the final flat
 * field and Discover's motion) when Extract replayed the recording, and
 * Discover's (the flat field in force at each frame) when Extract read the
 * factors; `fov_images.pass` names which:
 *
 *   fov_mean            float32 [H, W]   mean of the registered, preprocessed frames, before the
 *                                        background floor is removed (anatomy; the glow is
 *                                        already flattened, so it sits near 0)
 *   fov_max             float32 [H, W]   max of the same frames with the background floor removed
 *                                        (every cell that fired)
 *   flat_field_gain     float32 [H, W]   the sensor gain map Extract divided out (1 = nominal);
 *                                        present when a flat field was applied
 *
 * `meta_json.keep` describes `keep_mask`: `area_px` (pixels kept), `fov_px` (pixels of the sensor
 * FOV mask), `bounds_px` (band lost per side of the frame: `top`, `bottom`, `left`, `right`) and
 * `cells_dropped` (cells the slow loop removed because their centre left keep; null: not known).
 * Every session of a Joint run carries the run's keep.
 *
 * `meta_json.fov_images` describes them: per image its `key`, `domain`,
 * `frames` and `display_range` [lo, hi] (the fixed transfer the viewer
 * draws it with; see `fov-display.ts`), and `full_scale` (2^bit depth - 1).
 * `meta_json.flat_field.map` names the gain array, with `gain_sd` (SD of the
 * log gain inside the FOV) and its `display_range`.
 *
 * QC (`qc_*`) is the snapshot named by `meta_json.qc_basis`: `extract` (Extract's
 * QC, recomputed on the export's own traces over all its frames), `discover` (a
 * run with no Extract: Discover's QC at its end) or `provisional` (the live QC of
 * Discover, written when Extract's QC failed); null when the file has no QC. In the
 * live QC, cells added after its last snapshot are "not measured". A file without
 * the key does not say which QC it holds. First-seen is the frame count when the
 * library that first held the cell arrived.
 *
 * ZIP64. Entries of 4 GiB or more (the trace matrix of a long recording:
 * 4000 cells x 270k frames) get ZIP64 records, which Python's `zipfile`,
 * `np.load`, `unzip` and 7-zip read.
 *
 * Signed traces (absent from live runs, which have no Extract):
 *
 *   traces_signed       float32 [N, T]   Extract's signed (unclipped) traces, same layout and units
 *                                        as `traces`: each trace plus the residual's projection on
 *                                        the cell (CNMF's C + YrA), so a quiet cell sits at 0 with
 *                                        symmetric noise where `traces` is clipped at 0
 *
 * Both trace sets of a `?factors` stream: `traces` and `traces_signed` are Extract's,
 * which solved frames rebuilt from the stream's own factors; `traces_live` (same cells x
 * frames layout) holds the traces Discover solved as the frames came in. `meta_json.notes`
 * says so, and the stage records carry `settle_source` (Discover's Final settle read the
 * factors) and `source`, `factor_tiling`, `factor_windows` (their count) and
 * `factor_mean_rank` (Extract). Discover's record of a factor run also carries its
 * compress pool: `compress_workers` (while Discover read), `compress_workers_after`,
 * `compress_behind_frames` (not compressed at Discover's end), `compress_backlog_peak_bytes`
 * (window files waiting for compression, at their peak), `compress_fps_after`,
 * `compress_window` (frames per window), `compress_ring` (frames the GPU's ring holds),
 * `compress_backend` ('cpu', or 'gpu' on a GPU factor run) and, on the GPU,
 * `compress_wait_s` and `compress_waits` (Discover waited for room in the GPU's ring:
 * seconds in all, and how many times). Extract's
 * record of a factor run solved by the extractor carries `extract_engine` ('factors'),
 * `factor_windows_projected` (solved from the factors), `factor_windows_rebuilt` (on rebuilt
 * frames: a pixel without data lay under a cell) and `extract_workers`.
 *
 * Footprint skirts (absent when the library carried none): the block means of the light a cell's column
 * carries outside its support, on the moat grid of side `footprint_skirt_block_px` (block index
 * `by * ceil(W / side) + bx`). With them the footprint arrays rebuild the run's final library
 * exactly against the same calibration, which seeding and Apply rely on
 * (`crates/cala/src/discover/seed.rs`):
 *
 *   footprint_skirt_starts    uint32  [N+1]  cell i owns entries starts[i]..starts[i+1]
 *   footprint_skirt_blocks    uint32  [m]    moat grid block, ascending within a cell
 *   footprint_skirt_values    float32 [m]    block mean
 *   footprint_skirt_block_px  int32   [1]    block side, px
 *
 * Session-boundary flags (Joint runs, sessions 2..):
 * `meta_json.session.boundary` is the health flag of the boundary the session
 * starts with (`boundary-flags.ts`, docs/stages.md "Boundary flags"):
 * `session_index`, `frame` (on the run's axis), `severity` (ok, warning,
 * failed), `pending` (the run ended before a check's window played),
 * `reason` (plain language), `suggestion` (failed: run Separate), and
 * `checks`: per check its `key`, `group` (alignment, change, outcome),
 * `severity`, `judged`, `value`, `null_centre`, `null_spread`, `z` and
 * `reason`. Observers only: nothing else in the export depends on them.
 *
 * `traces` stays the solver's non-negative estimate (the solve itself clips
 * at 0, for stability and against crosstalk); `traces_signed` is what a
 * deconvolution wants (a zero baseline with symmetric noise).
 *
 * CaDecon hand-off. The CaDecon file carries the signed traces as its
 * `traces` when the result has them (Extract), else the non-negative ones
 * (a live run). For ordinary sizes (the selected traces up to
 * `CADECON_MEMORY_BYTES`) the file is the classic one: C-order `traces`,
 * non-ZIP64. Above that it is written streaming, Fortran-order, ZIP64 when
 * needed. CaDecon's own importer (fflate, 1 GiB decompressed cap, no ZIP64)
 * cannot open a file that large: use the cala `.npz` with `np.load` for very
 * long recordings, or export fewer cells (QC-passing only).
 */
import {
  CALA_EXPORT_FORMAT,
  CALA_EXPORT_FORMAT_VERSION,
  memorySink,
  qcPassRows,
  writeNpy,
  writeNpyHeader,
  ZipStreamWriter,
  type ByteSink,
  type FrameTimeSource,
  type NpyWritable,
  type PixelScaleSource,
} from '@calab/io';
import { verdict, type QcSnapshot } from './qc.ts';
import type { QcBasis } from './qc-view.ts';
import type { Pass2Result } from './pass2-store.ts';
import type { TraceFile } from './trace-file.ts';
import { opfsUsable, OpfsWriterClient } from './opfs-writer.ts';
import {
  FLAT_FIELD_DISPLAY_RANGE,
  type FlatFieldApplied,
  type FlatFieldMap,
} from './flat-field.ts';
import { projectionFor } from './fov-projection.ts';
import { fovDisplayRanges } from './fov-display.ts';
import type { RunSpan } from './run-record.ts';
import type { StageRun } from './run-stages.ts';
import type { HistoryExport } from '@calab/compute';
import type { RunFile } from '@calab/project';

/** The export format this build writes (the only one `openCalaExport` in `@calab/io` reads). */
export const EXPORT_FORMAT_VERSION = CALA_EXPORT_FORMAT_VERSION;

export const FACTORS_EXPORT_NOTE =
  "Settle and Extract read the factors Discover wrote during the stream; there was no file to re-read. Extract's traces (traces, traces_signed) are solved on low-rank frames and carry less per-frame noise than the live traces (traces_live).";

/** `meta_json.notes` of a Discover-only run (`stages.extract` off). */
export const DISCOVER_ONLY_EXPORT_NOTE =
  "Discover only (stages.extract off): Extract was skipped. The traces are the ones Discover solved as the frames were read (no traces_signed); a cell's frames before it was found, and early frames a long run's trace memory did not keep, are NaN.";

/** `meta_json.notes` of a stream's factor export whose live traces are for other cells than Extract's. */
export const LIVE_TRACES_LEFT_OUT_NOTE =
  "The live traces are for other cells than Extract's, so they are left out (no traces_live).";

export function factorTailNote(frames: number, of: number): string {
  return `The stream's last ${of - frames} frame(s) formed a window too short to compress; this export covers frames 0-${frames - 1}.`;
}

/** Largest CaDecon trace matrix written the classic in-memory way (C order, no ZIP64), bytes. */
export const CADECON_MEMORY_BYTES = 512 * 1048576;
/** Trace block read per step while streaming, bytes. */
const CHUNK_BYTES = 16 * 1048576;

/** Everything an export is built from. */
export interface ExportInput {
  /** Recording label (the folder name). */
  label: string;
  width: number;
  height: number;
  /** Frame rate, Hz (0 or undefined: unknown). */
  fps: number;
  /**
   * Per-frame times on the run's frame axis, ms on each session's clock (`timeStamps.csv`, or
   * the acquisition side of a live stream); NaN where a session gave no time per frame (no
   * file, or its rows did not match its frames). Omit: none. Those frames get frame index ÷
   * `fps` on the session's own axis.
   */
  frameTimesMs?: Float64Array | null;
  /** Where `frameTimesMs` comes from (default `timestamps`). */
  frameTimesSource?: Extract<FrameTimeSource, 'timestamps' | 'stream'>;
  /** Size of one frame pixel at the sample, µm, and where it comes from (omit or null: unknown). */
  umPerPixel?: { value: number; source: PixelScaleSource } | null;
  /**
   * The run's spatial binning (`input.spatial_binning`) and the recording's frame as saved, px:
   * `width` × `height` are that frame binned (omit: 1, the frame as saved).
   */
  spatialBinning?: { factor: number; recordedWidth: number; recordedHeight: number };
  result: Pass2Result;
  /** A `?factors` stream: the traces Discover solved live, written as `traces_live` beside Extract's. */
  liveTraces?: TraceFile;
  /** Lines for `meta_json.notes`. */
  notes?: readonly string[];
  /** Cells the slow loop removed because their centre left keep (`meta_json.keep.cells_dropped`; omit or null: not known). */
  keepCellsDropped?: number | null;
  /** Discover's per-frame motion and flicker (at least `result.frames` long). */
  run: RunSpan;
  /**
   * The sensor flat field of Discover (omit: none): the maps that took effect
   * and the frame each did. Extract (the traces here) corrected every frame
   * with the last map, from frame 0.
   */
  flatField?: readonly FlatFieldApplied[];
  /** The flat-field map Extract applied (omit: none; written as `flat_field_gain`). */
  flatFieldMap?: FlatFieldMap | null;
  /** Bits per pixel of the recording (sets the FOV images' display ranges; default 8). */
  bitDepth?: number;
  /** The runs of the stages since Discover started (omit: none recorded). */
  stages?: readonly StageRun[];
  /** The QC snapshot the export writes (`qc_*` columns), if any. */
  qc: QcSnapshot | null;
  /** Where `qc` comes from (`qc-view.ts` `QcBasis`), written as `meta_json.qc_basis`; null without `qc`. */
  qcBasis: QcBasis | null;
  /** Frame at which a cell was first seen. */
  firstSeen: (id: number) => number | undefined;
  /** The run's history and event log (omit: none written). */
  history?: { bins: HistoryExport; eventsJson: string };
  /** App version string. */
  version: string;
  /** ISO timestamp. */
  createdAt?: string;
  /**
   * Write only frames `[start, end)` of the result (one session of a Joint
   * run): traces (both files), motion and flicker are sliced; frame numbers elsewhere
   * (`first_seen_frame`, stages, history) stay on the run's axis.
   */
  frameRange?: { start: number; end: number };
  /** Extra `meta_json.session` block (a multi-session run; see `session-export.ts`). */
  session?: Record<string, unknown>;
  /**
   * The run file (`run-file.ts`) as it is when this export is written, as `meta_json.run`:
   * `run.id` names the run folder's `calab-run.json`, and the copy keeps a lone export
   * self-describing.
   */
  runFile?: RunFile;
}

/** Options of the writers. */
export interface ExportWriteOptions {
  /** Write ZIP64 records even for small entries (testing). */
  forceZip64?: boolean;
  /** Largest CaDecon matrix written the classic in-memory way (default `CADECON_MEMORY_BYTES`). */
  cadeconMemoryBytes?: number;
  /** Called as trace bytes are written. */
  onProgress?: (doneBytes: number, totalBytes: number) => void;
}

/** One stage run in `meta_json.stages` (snake_case; absent counts omitted). */
export function stageMeta(r: StageRun): Record<string, unknown> {
  const out: Record<string, unknown> = {
    stage: r.stage,
    index: r.index,
    started_at: r.startedAt,
    ended_at: r.endedAt,
    outcome: r.outcome,
    frames: r.frames,
    cells: r.cells,
    library_version: r.libraryVersion,
  };
  const counts: [string, number | null | undefined][] = [
    ['refines', r.refines],
    ['refines_per_min', r.refinesPerMin],
    ['adds', r.adds],
    ['merges', r.merges],
    ['deletes', r.deletes],
    ['splits', r.splits],
  ];
  for (const [k, v] of counts) if (v !== undefined) out[k] = v;
  if (r.settleSource) out.settle_source = r.settleSource;
  if (r.settleSourceReason) out.settle_source_reason = r.settleSourceReason;
  if (r.source) out.source = r.source;
  if (r.sourceReason) out.source_reason = r.sourceReason;
  if (r.motionBackend) out.motion_backend = r.motionBackend;
  if (r.factors) {
    out.factor_tiling = r.factors.tiling;
    out.factor_windows = r.factors.windows.length;
    out.factor_mean_rank = r.factors.meanRank;
  }
  if (r.extractor) {
    out.extract_engine = 'factors';
    out.factor_windows_projected = r.extractor.projected;
    out.factor_windows_rebuilt = r.extractor.rebuilt;
    out.extract_workers = r.extractor.workers;
  }
  if (r.compress) {
    out.compress_workers = r.compress.workers;
    out.compress_workers_after = r.compress.workersAfter;
    out.compress_behind_frames = r.compress.behindFrames;
    out.compress_backlog_peak_bytes = r.compress.backlogPeakBytes;
    out.compress_fps_after = r.compress.fpsAfter;
    if (r.compress.window !== undefined) out.compress_window = r.compress.window;
    if (r.compress.ring !== undefined) out.compress_ring = r.compress.ring;
    if (r.compress.backend !== undefined) out.compress_backend = r.compress.backend;
    if (r.compress.waitS !== undefined) out.compress_wait_s = r.compress.waitS;
    if (r.compress.waits !== undefined) out.compress_waits = r.compress.waits;
  }
  return out;
}

/**
 * The export's per-frame times, seconds, for frames `[F0, F0 + T)` of the run: the recorded
 * times when every one of them is known, else frame index (from the slice's start) ÷ the frame
 * rate, else NaN.
 */
export function frameTimes(
  input: Pick<ExportInput, 'frameTimesMs' | 'frameTimesSource' | 'fps'>,
  F0: number,
  T: number,
): { seconds: Float64Array; source: FrameTimeSource } {
  const ms = input.frameTimesMs;
  const seconds = new Float64Array(T);
  if (ms && ms.length >= F0 + T) {
    let all = true;
    for (let t = 0; t < T && all; t++) all = Number.isFinite(ms[F0 + t]);
    if (all) {
      for (let t = 0; t < T; t++) seconds[t] = ms[F0 + t] / 1000;
      return { seconds, source: input.frameTimesSource ?? 'timestamps' };
    }
  }
  if (input.fps > 0) {
    for (let t = 0; t < T; t++) seconds[t] = t / input.fps;
    return { seconds, source: 'rate' };
  }
  seconds.fill(NaN);
  return { seconds, source: 'none' };
}

/**
 * The export's pixel scale from the run's resolved footprint diameter: the optics' µm per
 * pixel, or the assumed Miniscope V4's when the diameter came through it; null when the run set
 * a pixel diameter without the optics (no scale was used).
 */
export function pixelScaleOf(
  d: { source: 'px' | 'optics' | 'assumed:miniscope-v4'; um_per_px: number | null } | undefined,
): ExportInput['umPerPixel'] {
  if (!d || d.um_per_px === null) return null;
  return {
    value: d.um_per_px,
    source: d.source === 'assumed:miniscope-v4' ? 'assumed:miniscope-v4' : 'optics',
  };
}

/** One cell's row in `meta_json`. */
export interface CellMeta {
  id: number;
  centroid_y: number;
  centroid_x: number;
  radius_px: number;
  first_seen_frame: number | null;
  peak_snr: number | null;
  qc_pass: boolean | null;
  qc_flags: number | null;
}

function npy(data: NpyWritable, shape: number[]): Uint8Array {
  return new Uint8Array(writeNpy(data, shape));
}

const finite = (v: number | undefined): number | null =>
  v !== undefined && Number.isFinite(v) ? v : null;

/** Per-cell QC columns for the cells of `ids`. */
export function qcColumns(ids: Uint32Array, qc: QcSnapshot | null) {
  const n = ids.length;
  const snr = new Float32Array(n).fill(NaN);
  const pass = new Int8Array(n).fill(-1);
  const flags = new Uint32Array(n);
  if (qc) {
    for (let i = 0; i < n; i++) {
      const row = qc.byId.get(ids[i]);
      if (!row) continue;
      snr[i] = row.peakSnr;
      flags[i] = row.flags;
      const v = verdict(row).kind;
      pass[i] = v === 'pass' ? 1 : v === 'fail' ? 0 : -1;
    }
  }
  return { snr, pass, flags };
}

/** The cell table of the export (also `meta_json.cells`). */
export function cellTable(input: ExportInput): CellMeta[] {
  const { result, qc } = input;
  const { library, ids } = result;
  const { snr, pass, flags } = qcColumns(ids, qc);
  const out: CellMeta[] = [];
  for (let i = 0; i < ids.length; i++) {
    const seen = input.firstSeen(ids[i]);
    const measured = pass[i] >= 0;
    out.push({
      id: ids[i],
      centroid_y: library.centers[2 * i],
      centroid_x: library.centers[2 * i + 1],
      radius_px: library.radii[i],
      first_seen_frame: seen ?? null,
      peak_snr: finite(snr[i]),
      qc_pass: measured ? pass[i] === 1 : null,
      qc_flags: qc?.byId.has(ids[i]) ? flags[i] : null,
    });
  }
  return out;
}

/**
 * `traces` as byte chunks in Fortran order for the cells `cols` (all cells
 * when null): one frame after another, so a chunk is a run of whole frames.
 * Reads one block ahead of the consumer.
 */
export async function* traceChunks(
  file: TraceFile,
  cols: readonly number[] | null,
  onBytes?: (n: number) => void,
  range: { start: number; end: number } = { start: 0, end: file.frames },
): AsyncGenerator<Uint8Array> {
  const T = range.end;
  const width = cols ? cols.length : file.cells;
  const step = Math.max(1, Math.floor(CHUNK_BYTES / (4 * Math.max(file.cells, 1))));
  const read = (f: number): Promise<Float32Array> | null => {
    if (f >= T) return null;
    const p = file.readFrames(f, Math.min(T, f + step));
    p.catch(() => {}); // surfaced when awaited; no unhandled rejection if the consumer stops early
    return p;
  };
  let next = read(range.start);
  for (let f = range.start; next; f += step) {
    const block = await next;
    next = read(f + step);
    const frames = Math.min(T, f + step) - f;
    let out: Float32Array;
    if (cols) {
      out = new Float32Array(frames * width);
      for (let k = 0; k < frames; k++)
        for (let j = 0; j < width; j++) out[k * width + j] = block[k * file.cells + cols[j]];
    } else {
      out = block;
    }
    const bytes = new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
    onBytes?.(bytes.length);
    yield bytes;
  }
}

/** The `history_*` and `run_events_json` entries of an export. */
function historyEntries(h: ExportInput['history']): Record<string, Uint8Array> {
  if (!h) return {};
  const out: Record<string, Uint8Array> = {};
  const series = (h.bins.meta.series as unknown[] | undefined)?.length ?? 0;
  const bands = (h.bins.meta.series as { band_index?: number | null }[] | undefined)?.filter(
    (x) => x.band_index !== null && x.band_index !== undefined,
  ).length;
  for (const l of h.bins.levels) out[`history_L${l.k}.npy`] = npy(l.data, [series, l.n, 4]);
  for (const b of h.bins.bands ?? []) {
    const n = h.bins.levels.find((l) => l.k === b.k)?.n ?? 0;
    out[`history_band_L${b.k}.npy`] = npy(b.data, [bands ?? 0, n, 2]);
  }
  const ev = new TextEncoder().encode(h.eventsJson);
  out['run_events_json.npy'] = npy(ev, [ev.length]);
  return out;
}

export function calaExportBytes(input: ExportInput): number {
  const { result } = input;
  const nnz = result.library.pixels.length;
  return (
    result.frames * result.ids.length * 4 * (result.signed ? 2 : 1) +
    8 * nnz +
    17 * result.frames +
    1000 * result.ids.length +
    13 * input.width * input.height +
    (input.history
      ? input.history.bins.levels.reduce((a, l) => a + l.data.byteLength, 0) +
        input.history.eventsJson.length
      : 0) +
    4096
  );
}

/**
 * The self-describing archive (see the file header for the layout), streamed
 * to `sink`.
 */
export async function writeCalaExport(
  input: ExportInput,
  sink: ByteSink,
  options: ExportWriteOptions = {},
): Promise<void> {
  const { result, run, width, height } = input;
  const { ids, library } = result;
  const n = ids.length;
  const range = input.frameRange ?? { start: 0, end: result.frames };
  if (range.start < 0 || range.end > result.frames || range.end <= range.start)
    throw new RangeError(`Frames ${range.start}..${range.end} are not in the result.`);
  const F0 = range.start;
  const T = range.end - range.start;
  if (run.dy.length < range.end)
    throw new RangeError('The motion record is shorter than the traces.');
  const motion = new Float32Array(2 * T);
  for (let t = 0; t < T; t++) {
    motion[2 * t] = run.dy[F0 + t];
    motion[2 * t + 1] = run.dx[F0 + t];
  }
  const seen = new Int32Array(n);
  for (let i = 0; i < n; i++) seen[i] = input.firstSeen(ids[i]) ?? -1;
  const times = frameTimes(input, F0, T);
  const { snr, pass, flags } = qcColumns(ids, input.qc);
  const fovImages = projectionFor(result.projection, range);
  const gain =
    input.flatFieldMap && input.flatFieldMap.gain.length === width * height
      ? input.flatFieldMap
      : null;
  const ranges = fovDisplayRanges(input.bitDepth ?? 8);
  const keep = run.keep && run.keep.mask.length === width * height ? run.keep : null;
  const meta = {
    format: CALA_EXPORT_FORMAT,
    format_version: EXPORT_FORMAT_VERSION,
    app: 'cala',
    app_version: input.version,
    created: input.createdAt ?? new Date().toISOString(),
    recording: input.label,
    frames: T,
    cells: n,
    fov_height: height,
    fov_width: width,
    spatial_binning: input.spatialBinning?.factor ?? 1,
    recorded_height: input.spatialBinning?.recordedHeight ?? height,
    recorded_width: input.spatialBinning?.recordedWidth ?? width,
    sampling_rate_hz: input.fps > 0 ? input.fps : null,
    frame_times: {
      source: times.source,
      unit: 's',
      clock:
        times.source === 'stream'
          ? "the acquisition side's"
          : 'the session (timeStamps.csv; frame 0 of the session when from the rate)',
    },
    um_per_pixel: input.umPerPixel?.value ?? null,
    um_per_pixel_source: input.umPerPixel?.source ?? null,
    library_version: result.version,
    trace_units:
      'preprocessed grey levels (flicker removed, flattened, background floor subtracted)',
    traces_layout: 'cells x frames, float32 (stored in Fortran order)',
    ...(result.signed
      ? {
          traces_signed:
            'traces plus the residual projection on each cell (C + YrA): unclipped, zero baseline, symmetric noise',
        }
      : {}),
    ...(input.liveTraces
      ? {
          traces_live: 'the traces Discover solved as the frames came in (same cells and units)',
        }
      : {}),
    ...(input.notes?.length ? { notes: input.notes } : {}),
    footprints: 'sparse CSR over flat pixel index row * width + column, unfiltered weights',
    extract_seconds: result.seconds,
    stages: (input.stages ?? []).map(stageMeta),
    qc_basis: input.qc ? input.qcBasis : null,
    ...(input.runFile ? { run: input.runFile } : {}),
    ...(input.flatField && input.flatField.length > 0
      ? {
          flat_field: {
            extract: 'every frame divided by the last map of Discover, from frame 0',
            discover_maps: input.flatField.map((a) => ({
              frame: a.frame,
              source: a.source,
              first: a.first,
            })),
            ...(gain
              ? {
                  map: 'flat_field_gain',
                  gain_sd: gain.gainSd,
                  display_range: [...FLAT_FIELD_DISPLAY_RANGE],
                }
              : {}),
          },
        }
      : {}),
    ...(fovImages
      ? {
          fov_images: {
            pass: result.projection?.pass ?? 'extract',
            full_scale: ranges.fullScale,
            images: [
              {
                key: 'fov_mean',
                domain:
                  'mean of the registered, preprocessed frames before the background floor is removed',
                frames: fovImages.frames,
                display_range: ranges.mean,
              },
              {
                key: 'fov_max',
                domain: 'max of the registered frames with the background floor removed',
                frames: fovImages.frames,
                display_range: ranges.max,
              },
            ],
          },
        }
      : {}),
    ...(keep
      ? {
          keep: {
            mask: 'keep_mask',
            area_px: keep.areaPx,
            fov_px: keep.fovPx,
            bounds_px: {
              top: keep.bounds[0],
              bottom: keep.bounds[1],
              left: keep.bounds[2],
              right: keep.bounds[3],
            },
            cells_dropped: input.keepCellsDropped ?? null,
          },
        }
      : {}),
    bit_depth: input.bitDepth ?? null,
    ...(input.history ? { history: input.history.bins.meta } : {}),
    ...(input.session ? { session: input.session } : {}),
    cell_table: cellTable(input),
  };
  const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
  const small: Record<string, Uint8Array> = {
    'cell_ids.npy': npy(ids, [n]),
    'centroids_yx.npy': npy(library.centers.slice(0, 2 * n), [n, 2]),
    'radii_px.npy': npy(library.radii.slice(0, n), [n]),
    'footprint_starts.npy': npy(library.starts, [library.starts.length]),
    'footprint_pixels.npy': npy(library.pixels, [library.pixels.length]),
    'footprint_values.npy': npy(library.values, [library.values.length]),
    ...(library.skirt && library.skirt.starts.length === n + 1
      ? {
          'footprint_skirt_starts.npy': npy(library.skirt.starts, [n + 1]),
          'footprint_skirt_blocks.npy': npy(library.skirt.blocks, [library.skirt.blocks.length]),
          'footprint_skirt_values.npy': npy(library.skirt.values, [library.skirt.values.length]),
          'footprint_skirt_block_px.npy': npy(Int32Array.of(library.skirt.blockPx), [1]),
        }
      : {}),
    'fov_shape.npy': npy(Int32Array.of(height, width), [2]),
    'motion_shift_yx.npy': npy(motion, [T, 2]),
    'motion_flags.npy': npy(run.flags.slice(F0, F0 + T), [T]),
    'flicker_offset.npy': npy(run.flickerOffset.slice(F0, F0 + T), [T]),
    'flicker_gain.npy': npy(run.flickerGain.slice(F0, F0 + T), [T]),
    'first_seen_frame.npy': npy(seen, [n]),
    'qc_peak_snr.npy': npy(snr, [n]),
    'qc_pass.npy': npy(pass, [n]),
    'qc_flags.npy': npy(flags, [n]),
    'sampling_rate_hz.npy': npy(Float32Array.of(input.fps > 0 ? input.fps : 0), [1]),
    'frame_times_s.npy': npy(times.seconds, [T]),
    'um_per_pixel.npy': npy(Float64Array.of(input.umPerPixel?.value ?? NaN), [1]),
    'meta_json.npy': npy(metaBytes, [metaBytes.length]),
    ...historyEntries(input.history),
    ...(fovImages
      ? {
          'fov_mean.npy': npy(fovImages.mean, [height, width]),
          'fov_max.npy': npy(fovImages.max, [height, width]),
        }
      : {}),
    ...(gain ? { 'flat_field_gain.npy': npy(gain.gain, [height, width]) } : {}),
    ...(keep ? { 'keep_mask.npy': npy(keep.mask, [height, width]) } : {}),
  };
  const zip = new ZipStreamWriter(sink, { forceZip64: options.forceZip64 });
  const matrices: [string, TraceFile][] = [['traces.npy', result.traces]];
  if (result.signed) matrices.push(['traces_signed.npy', result.signed]);
  if (input.liveTraces) matrices.push(['traces_live.npy', input.liveTraces]);
  // One progress over all trace matrices.
  const each = n * T * 4;
  for (const [k, [name, file]] of matrices.entries()) {
    const onProgress = options.onProgress
      ? (done: number) => options.onProgress?.(k * each + done, matrices.length * each)
      : undefined;
    await addTraces(zip, name, file, null, { ...options, onProgress }, range);
  }
  for (const [name, bytes] of Object.entries(small)) await zip.addFile(name, bytes);
  await zip.finish();
}

/** `traces.npy` as a Fortran-order (cells, frames) float32 entry streamed from `file`. */
async function addTraces(
  zip: ZipStreamWriter,
  name: string,
  file: TraceFile,
  cols: readonly number[] | null,
  options: ExportWriteOptions,
  range: { start: number; end: number } = { start: 0, end: file.frames },
): Promise<void> {
  const width = cols ? cols.length : file.cells;
  const frames = range.end - range.start;
  const header = writeNpyHeader('<f4', [width, frames], true);
  const total = width * frames * 4;
  let done = 0;
  async function* chunks(): AsyncGenerator<Uint8Array> {
    yield header;
    for await (const c of traceChunks(
      file,
      cols,
      (b) => {
        done += b;
        options.onProgress?.(done, total);
      },
      range,
    ))
      yield c;
  }
  await zip.addStream(name, header.length + total, chunks());
}

/** The cells a CaDecon export keeps: those that pass QC, or all when QC has not judged any. */
export function cadeconCells(input: ExportInput, passOnly: boolean): number[] {
  return qcPassRows(qcColumns(input.result.ids, input.qc).pass, passOnly).rows;
}

/**
 * How many of the cells `cadeconCells` keeps CaDecon can use. CaDecon skips every cell with a
 * non-finite sample, and live traces (`signed === null`) hold NaN before a cell was found and for
 * frames a bounded history lost. A result with signed traces (Extract) is read as complete: all
 * its kept cells. Counts over the exported frame range.
 */
export async function cadeconUsableCells(input: ExportInput, passOnly: boolean): Promise<number> {
  const { result } = input;
  const keep = cadeconCells(input, passOnly);
  if (result.signed !== null) return keep.length;
  const range = input.frameRange ?? { start: 0, end: result.frames };
  const gapped = new Set<number>();
  const step = Math.max(1, Math.floor(CHUNK_BYTES / (4 * Math.max(result.cells, 1))));
  for (let f = range.start; f < range.end; f += step) {
    const block = await result.traces.readFrames(f, Math.min(range.end, f + step));
    for (let i = 0; i < block.length; i += result.cells)
      for (const c of keep) if (!Number.isFinite(block[i + c])) gapped.add(c);
  }
  return keep.length - gapped.size;
}

/** Whether a CaDecon export of `cells` cells is the classic in-memory file (else it streams). */
export function cadeconIsClassic(
  frames: number,
  cells: number,
  limit = CADECON_MEMORY_BYTES,
): boolean {
  return cells * frames * 4 <= limit;
}

/**
 * The traces in the layout CaDecon imports (`.npz`, one cells x timepoints
 * matrix named `traces`, plus the 1-D `cell_ids` and `sampling_rate_hz`):
 * the signed traces when the result has them (Extract), else the clipped ones (live traces,
 * with NaN where a cell had no trace yet: CaDecon skips those cells, see `cadeconUsableCells`).
 * Classic C-order file for ordinary sizes; streamed Fortran-order (and ZIP64
 * when needed) above `CADECON_MEMORY_BYTES`, which CaDecon's importer cannot
 * open (see the file header).
 */
export async function writeCaDeconExport(
  input: ExportInput,
  sink: ByteSink,
  passOnly = true,
  options: ExportWriteOptions = {},
): Promise<void> {
  const { result } = input;
  const range = input.frameRange ?? { start: 0, end: result.frames };
  if (range.start < 0 || range.end > result.frames || range.end <= range.start)
    throw new RangeError(`Frames ${range.start}..${range.end} are not in the result.`);
  const T = range.end - range.start;
  // CaDecon wants a zero baseline with symmetric noise: the signed traces when there are any.
  const source = result.signed ?? result.traces;
  const keep = cadeconCells(input, passOnly);
  const ids = new Uint32Array(keep.length);
  keep.forEach((c, k) => (ids[k] = result.ids[c]));
  const zip = new ZipStreamWriter(sink, { forceZip64: options.forceZip64 });
  if (cadeconIsClassic(T, keep.length, options.cadeconMemoryBytes)) {
    // C order, gathered block by block from the frame-major file.
    const traces = new Float32Array(keep.length * T);
    const step = Math.max(1, Math.floor(CHUNK_BYTES / (4 * Math.max(result.cells, 1))));
    for (let f = 0; f < T; f += step) {
      const to = Math.min(T, f + step);
      const block = await source.readFrames(range.start + f, range.start + to);
      for (let k = 0; k < to - f; k++)
        for (let j = 0; j < keep.length; j++)
          traces[j * T + f + k] = block[k * result.cells + keep[j]];
      options.onProgress?.(to * keep.length * 4, T * keep.length * 4);
    }
    await zip.addFile('traces.npy', npy(traces, [keep.length, T]));
  } else {
    await addTraces(zip, 'traces.npy', source, keep, options, range);
  }
  await zip.addFile('cell_ids.npy', npy(ids, [keep.length]));
  await zip.addFile(
    'sampling_rate_hz.npy',
    npy(Float32Array.of(input.fps > 0 ? input.fps : 0), [1]),
  );
  // The run file as a vector beside the traces (a matrix among vectors stays the one candidate).
  if (input.runFile) {
    const rec = new TextEncoder().encode(JSON.stringify(input.runFile));
    await zip.addFile('run_json.npy', npy(rec, [rec.length]));
  }
  await zip.finish();
}

/** The archive as one buffer (small runs, tests). */
export async function buildCalaExport(
  input: ExportInput,
  options?: ExportWriteOptions,
): Promise<ArrayBuffer> {
  const sink = memorySink();
  await writeCalaExport(input, sink, options);
  return sink.toArrayBuffer();
}

/** The CaDecon file as one buffer (small runs, tests). */
export async function buildCaDeconExport(
  input: ExportInput,
  passOnly = true,
  options?: ExportWriteOptions,
): Promise<ArrayBuffer> {
  const sink = memorySink();
  await writeCaDeconExport(input, sink, passOnly, options);
  return sink.toArrayBuffer();
}

/** A file name stem from the recording label. */
export function fileStem(label: string): string {
  const s = label.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return s || 'recording';
}

/** Offer `bytes` as a download. */
export function downloadBytes(name: string, bytes: ArrayBuffer): void {
  downloadBlob(name, new Blob([bytes], { type: 'application/octet-stream' }));
}

/** Offer a `Blob` (or a disk-backed `File`) as a download. */
export function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // The browser has started reading by the next task; revoking earlier can cancel the save.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The File System Access API's save dialog (Chromium), if present. */
interface SaveFilePicker {
  (options: {
    suggestedName: string;
    types: { description: string; accept: Record<string, string[]> }[];
  }): Promise<{ createWritable(): Promise<WritableStream & { abort(): Promise<void> }> }>;
}

/** How `saveExport` delivered the file. */
export type SaveMethod = 'picker' | 'opfs-download' | 'memory-download' | 'cancelled';

/** The OPFS file behind the last download, deleted when the next export starts. */
let lastExportFile: string | null = null;

/** Memory-fallback ceiling when the browser has neither a save dialog nor OPFS, bytes. */
const MEMORY_DOWNLOAD_BYTES = 1_000_000_000;

/**
 * Write an export to the user's disk without holding it in memory:
 *
 *   1. File System Access API (`showSaveFilePicker`, Chrome/Edge): the user
 *      picks the file first (this must run inside the click that asked for
 *      it), bytes stream straight into it.
 *   2. Otherwise a file built in OPFS by a worker, then handed to the browser
 *      as a disk-backed `File` download (Firefox, Safari).
 *   3. Otherwise memory, for archives under about 1 GB; larger ones throw an
 *      error telling the user which browsers can do it.
 *
 * `write` receives the sink and produces the archive; `sizeHint` (bytes)
 * guards option 3.
 */
export async function saveExport(
  name: string,
  sizeHint: number,
  write: (sink: ByteSink) => Promise<void>,
): Promise<SaveMethod> {
  const picker = (globalThis as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker;
  if (typeof picker === 'function') {
    let handle: Awaited<ReturnType<SaveFilePicker>>;
    try {
      handle = await picker({
        suggestedName: name,
        types: [{ description: 'NumPy archive', accept: { 'application/zip': ['.npz'] } }],
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return 'cancelled';
      throw err;
    }
    const writable = await handle.createWritable();
    const w = writable.getWriter();
    try {
      await write({ write: (chunk) => w.write(chunk) });
      await w.close();
    } catch (err) {
      await w.abort().catch(() => {});
      throw err;
    }
    return 'picker';
  }
  if (await opfsUsable()) {
    const client = OpfsWriterClient.shared();
    const file = `cala-export-${Date.now().toString(36)}.npz`;
    // The previous export's file has been handed to the browser by now.
    if (lastExportFile) await client.remove(lastExportFile).catch(() => {});
    lastExportFile = null;
    await client.sweep().catch(() => {});
    await client.open(file);
    let pos = 0;
    try {
      await write({
        async write(chunk) {
          await client.write(file, pos, chunk);
          pos += chunk.length;
        },
      });
      await client.close(file);
    } catch (err) {
      await client.remove(file).catch(() => {});
      if (err instanceof Error && err.name === 'QuotaExceededError') {
        throw new Error(
          'The browser ran out of storage while building the export. Free some disk space and try again.',
          { cause: err },
        );
      }
      throw err;
    }
    lastExportFile = file;
    downloadBlob(name, await client.getFile(file));
    return 'opfs-download';
  }
  if (sizeHint > MEMORY_DOWNLOAD_BYTES) {
    throw new Error(
      'This browser cannot save an export this large. Use Chrome or Edge, or a current Firefox or Safari.',
    );
  }
  const sink = memorySink();
  await write(sink);
  downloadBytes(name, sink.toArrayBuffer());
  return 'memory-download';
}

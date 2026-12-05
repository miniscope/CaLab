/**
 * Factor runs: a live stream's Final settle and Extract read the factors
 * Discover wrote during the stream (a stream has no file). A recording's windows are
 * compressed on the GPU while Discover runs and its Final settle reads those factors
 * when complete (the GPU route, what `?factors=gpu` asks for); its Extract always
 * replays the file (`EXTRACT_FILE_REASON`). Both routes are the default;
 * `?factors=0` turns them off. `?factors=file` selects the recording's
 * factor run on the CPU, and `?factors` on a recording is a `?compress` run.
 * A Joint run of several sessions takes the same route a recording does (the GPU by
 * default) and takes it as a whole: every session's settle reads the factors, or every
 * session's reads the files (`?factors=0` asks for the files); every session's Extract
 * replays its file.
 */
import type { CompressTiling } from '../workers/compress-types.ts';
import type { StageRun } from './run-stages.ts';
import { windowCuts } from './window-cuts.ts';

/** The tiling a factor run compresses on (two offset grids: no tile-line jump). */
export const FACTOR_TILING: CompressTiling = 'offset';

/** What the page's switches mean for one run. */
export interface FactorRunPlan {
  /** Compress the run's frames, on this tiling (null: no compression). */
  compress: CompressTiling | null;
  /** The slow loop settles on the factors after the stream ends (`SlowInit.factorSettle`). */
  factorSettle: boolean;
  /**
   * A recording's or Joint run's factor run: the Final settle reads the factors when complete
   * (`SlowInit.factorFile`); Extract replays the file (`EXTRACT_FILE_REASON`).
   */
  factorFile: boolean;
  /** A factor file run compressed on the GPU (the default, `?factors=gpu`; absent: on the CPU, `?factors=file`). */
  gpu?: boolean;
  /**
   * With `gpu`: the factors are kept however long Discover waits for the GPU (a streamed
   * recording, whose re-read is a download; `CompressInit.gpuKeepOnWait`).
   */
  gpuKeepOnWait?: boolean;
  /**
   * With `factorFile` and `compress` null: a factor run refused at its start. Nothing is
   * compressed, and the Final settle reads the file, for this reason (Discover's stage record's
   * `settle_source_reason`).
   */
  fileReason?: string;
}

/**
 * The smallest factor window the params allow (`factors.window_frames`). `windowCuts` gives the
 * same null for every window of at least 3 frames: only a session of one frame cannot be cut.
 */
const MIN_FACTOR_WINDOW = 20;

/** Why a Joint run refuses the factor route at its start: its windows cannot be cut. */
export const FACTOR_CUTS_FILE =
  'A session of one frame cannot be cut into factor windows, so the Final settle of this Joint run reads the files.';

/**
 * Which route a run takes. A Joint run takes the route a recording takes: the GPU factor route
 * without a switch, the CPU one with `?factors=file`, the files with `?factors=0`. It refuses the
 * route at its start (`fileReason`) when its windows cannot be cut at every session start.
 */
export function factorRunPlan(o: {
  live: boolean;
  /** `?factors` (or `?factors=file`) on the page. */
  factors: boolean;
  /** A recording's or Joint run's factor run (`?factors=file`, `?factors=gpu` or no switch). */
  factorsFile?: boolean;
  /** A factor file run compresses on the GPU (`?factors=gpu` or no switch). */
  factorsGpu?: boolean;
  /** No factor switch on the page: a stream is a factor run by default (`factorsFromPage`). */
  factorsDefault?: boolean;
  /** `?compress` on the page. */
  compress: boolean;
  discover: boolean;
  /**
   * A Joint run of several sessions: the first stream frame of sessions 1.. (the plan's
   * boundaries) and the run's frame count. Absent: a single recording or a stream.
   */
  joint?: { sessionStarts: readonly number[]; frameCount: number };
  /** The recording is read from a web host (`UrlFile`s), not from local files. */
  streamed?: boolean;
}): FactorRunPlan {
  const none = { factorSettle: false, factorFile: false };
  if ((o.factors || o.factorsDefault) && o.live && o.discover)
    return { compress: FACTOR_TILING, factorSettle: true, factorFile: false };
  // A Joint run's route is a recording's factor file route: `?factors=file`, `?factors=gpu` or
  // no switch (`factorsFile` is false with `?factors=0` and a bare `?factors`).
  const jointRoute =
    o.joint !== undefined && o.factorsFile === true && (o.factors || o.factorsDefault === true);
  if (
    jointRoute &&
    o.discover &&
    windowCuts(o.joint!.sessionStarts, o.joint!.frameCount, MIN_FACTOR_WINDOW) === null
  )
    return fileFromStart(FACTOR_CUTS_FILE);
  if (o.factorsFile && !o.live && o.discover && (o.joint === undefined || jointRoute))
    return {
      compress: FACTOR_TILING,
      factorSettle: false,
      factorFile: true,
      ...(o.factorsGpu ? { gpu: true } : {}),
      ...(o.factorsGpu && o.streamed ? { gpuKeepOnWait: true } : {}),
    };
  if (o.factors || o.compress) return { compress: 'plain', ...none };
  return { compress: null, ...none };
}

/** A factor file run that reads the file from its start, for `reason` (`FactorRunPlan.fileReason`). */
export function fileFromStart(reason: string): FactorRunPlan {
  return { compress: null, factorSettle: false, factorFile: true, fileReason: reason };
}

/**
 * Bytes of factors per pixel and frame a run is assumed to need on disk (the offset grids):
 * the measured size on a real recording, rounded up for data of higher rank. See
 * tools/cala-eval/results/2026-11-29-factors-default.md (Memory).
 */
export const FACTOR_BYTES_PER_PIXEL_FRAME = 0.2;

/**
 * The share of the origin's free storage the factors of one run may claim: the rest is left to
 * the window files waiting for compression (`backlogCap`, half of the free storage) and
 * Extract's trace files.
 */
export const FACTOR_QUOTA_SHARE = 0.5;

/** The factors' expected size on disk for `frames` frames of `width` x `height` px, bytes. */
export function factorBytes(frames: number, width: number, height: number): number {
  return frames * width * height * FACTOR_BYTES_PER_PIXEL_FRAME;
}

/** Why a factor run reads the file from its start: its factors would not fit in the browser's storage. */
export function factorStorageText(need: number, free: number): string {
  const gb = (b: number) => (b / 2 ** 30).toFixed(1);
  return `The factors of this run would need about ${gb(need)} GB of browser storage and ${gb(free)} GB is free, so the Final settle reads the file.`;
}

/**
 * The storage check at a factor run's start: null when the run's factors fit in
 * `FACTOR_QUOTA_SHARE` of what the origin may still store (or the browser does not tell),
 * else why the whole run reads the file. `reclaim`: bytes counted in the usage that the run's
 * start removes (the previous run's factors, `CompressStore.heldBytes`).
 */
export async function factorStorageReason(
  run: { frames: number; width: number; height: number },
  estimate: () => Promise<{ quota?: number; usage?: number }>,
  reclaim = 0,
): Promise<string | null> {
  let e: { quota?: number; usage?: number };
  try {
    e = await estimate();
  } catch {
    return null;
  }
  if (e.quota === undefined || !Number.isFinite(e.quota)) return null;
  const need = factorBytes(run.frames, run.width, run.height);
  const usage = Math.max(0, (e.usage ?? 0) - Math.max(0, reclaim));
  const free = Math.max(0, e.quota - usage);
  return need > free * FACTOR_QUOTA_SHARE ? factorStorageText(need, free) : null;
}

/**
 * Why a recording's factors miss its last frame: the frames Discover read end one frame into a
 * window (Discover finished early, or a last session of one frame; `windowCuts`).
 */
export const FACTOR_TAIL_FILE =
  'The last frame is not in the factors (a window of one frame cannot be compressed).';

/** Why a recording's settle re-reads the file: how far the compressor was behind at Discover's end. */
export function fileBehindText(behind: number, msPerFrame: number, workers = 1): string {
  const n = Math.max(1, workers);
  const pool = n > 1 ? ` with ${n} workers` : '';
  const s =
    msPerFrame > 0 ? `, about ${Math.round((behind * msPerFrame) / 1000 / n)} s${pool},` : '';
  return `the compressor was ${behind.toLocaleString('en-US')} frames${s} behind when Discover ended`;
}

/** What the page's factor, compress and review switches ask for. */
export interface PageFactors {
  /** `?factors` or `?factors=file` (not `?factors=0`). */
  factors: boolean;
  /** A recording is a factor run: `?factors=file`, `?factors=gpu`, or the default. */
  factorsFile: boolean;
  /** A recording's windows are compressed on the GPU: `?factors=gpu`, or the default. */
  factorsGpu: boolean;
  /** No factor switch: a live stream is a factor run, a recording a GPU one. */
  factorsDefault: boolean;
  /** `?compress`. */
  compressAsked: boolean;
  /** The page needs the compress worker (every page but `?factors=0` without `?compress`). */
  compressWorker: boolean;
  /**
   * `?review` (not `=0`) on a page that compresses (every page but `?factors=0` without
   * `?compress`): every run reviews its history, whatever its `factors.history_review`.
   */
  review: boolean;
  /** `?review=0` on a page that compresses: no run reviews its history. */
  reviewOff: boolean;
}

/**
 * Read the page's switches once. A stream is a factor run and a recording a GPU
 * factor run unless `?factors=0`. The history review (a run's
 * `factors.history_review`, off by default) reads whatever the run compresses
 * (offset grids on the factor routes, plain tiles with `?factors=0&compress`);
 * `?review` turns it on for every run of the page, `?review=0` off.
 */
export function factorsFromPage(p: URLSearchParams): PageFactors {
  const off = p.get('factors') === '0';
  const factors = p.has('factors') && !off;
  const compressAsked = p.has('compress');
  const factorsDefault = !p.has('factors');
  const compressWorker = compressAsked || factors || factorsDefault;
  return {
    factors,
    factorsFile: p.get('factors') === 'file' || p.get('factors') === 'gpu' || factorsDefault,
    factorsGpu: p.get('factors') === 'gpu' || factorsDefault,
    factorsDefault,
    compressAsked,
    compressWorker,
    review: compressWorker && p.has('review') && p.get('review') !== '0',
    reviewOff: compressWorker && p.get('review') === '0',
  };
}

/**
 * Why a recording's or Joint run's Extract replays the file although the run compressed factors
 * (Extract's stage record's `source_reason`). Extract solved on the factors scales a cell's weak
 * events down in windows where that cell has no large event; see
 * tools/cala-eval/results/2026-12-04-factor-trace-error.md and
 * tools/cala-eval/results/2026-12-05-factor-footprint-retention.md.
 */
export const EXTRACT_FILE_REASON =
  "Extract reads the file of a recording: solved on the factors, a cell's weak events in windows without a large event come out too small.";

/** The Results note of a `?factors` stream (the plain stream says `LIVE_NOTE`). */
export const FACTORS_LIVE_NOTE =
  "A live stream settles and extracts on the factors Discover wrote during the stream (there is no file to re-read; ?factors=0 turns this off). The export keeps the live traces beside Extract's.";

/** `meta_json.notes` of a recording's factor run (GPU or `?factors=file`): what the Final settle and Extract read. */
export function fileFactorNotes(
  stages: readonly Pick<StageRun, 'stage' | 'settleSource' | 'source'>[],
): string[] {
  const d = [...stages].reverse().find((r) => r.stage === 'discover');
  const e = [...stages].reverse().find((r) => r.stage === 'extract');
  if (!d?.settleSource && !e?.source) return [];
  const settle =
    d?.settleSource === 'factors'
      ? 'the Final settle read the factors'
      : d?.settleSource === 'file'
        ? 'the Final settle re-read the file'
        : 'there was no Final settle';
  const extract = e?.source === 'file' ? 'Extract replayed the file' : 'Extract did not run';
  return [
    `A recording's factor run: ${settle}; ${extract} (stage records: settle_source, source and their reasons).`,
  ];
}
